import {
  createMlsConversationGroup,
  loadMlsConversationGroup,
  mlsConversationGroupRecordId,
  MlsWelcomeKeyPackageNotFoundError,
} from "./mls-group-manager.js";
import type {
  MlsGroupManager,
  MlsStoredApplicationMessage,
  PendingMlsWelcome,
} from "./mls-group-manager.js";
import type { AvailableMlsKeyPackage } from "./mls-transport-api.js";
import {
  decodeMlsInvitationOperation,
  encodeMlsInvitationOperation,
  mlsInvitationOperationRecordId,
} from "./mls-invitation-ledger.js";
import type { MlsInvitationOperation } from "./mls-invitation-ledger.js";

function logAndroidDiagnostic(
  category: string,
  event: string,
  metadata: Record<string, string | number | boolean | null> = {},
  severity: "debug" | "info" | "warning" | "error" = "info",
  correlationId?: string,
): void {
  if (import.meta.env?.["VITE_SKY_ANDROID_DIAGNOSTICS"] !== "1") return;
  void import("./android-diagnostics.js").then(({ androidDiagnostics }) => {
    androidDiagnostics.log(category, event, metadata, severity, correlationId);
  }).catch(() => {
    // Diagnostic capture is best-effort and must never block MLS.
  });
}

const CONVERSATION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SKY_ID_PATTERN = /^(?:1|[0-9]{9})$/u;
const KEY_PACKAGE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

/**
 * A pending group invitee may press Send before Welcome is available. This
 * only queues a local draft intent; it must never authorize MLS encryption or
 * server delivery before this exact account has joined the current group.
 */
export function canQueuePendingMlsGroupMessage(input: {
  conversationKind: "direct" | "group" | null;
  invitationRole: "initiator" | "recipient" | null;
  joined: boolean;
  joinedAccount: boolean;
  pendingInvitePublicId: string | null;
  activeAccountPublicId: string | null;
  archiveAllowsDraft: boolean;
}): boolean {
  const isExactPendingInvitee =
    input.invitationRole === "recipient" &&
    input.pendingInvitePublicId === input.activeAccountPublicId;
  // An account already present in the server-confirmed group roster may queue
  // a local draft while this additional device receives its targeted Welcome.
  // This is only a local intent: encryption and server delivery still require
  // this exact device to become MLS-joined.
  const isJoinedAccountRejoiningDevice = input.joinedAccount;
  // This is a newly typed message, not part of the restored archive.
  // It may be held locally even while archived history remains read-only.
  // The pending intent is encrypted/delivered only after this device accepts
  // its targeted Welcome and has a usable MLS group state.
  return input.conversationKind === "group" &&
    !input.joined &&
    input.activeAccountPublicId !== null &&
    (isExactPendingInvitee || isJoinedAccountRejoiningDevice);
}

/**
 * The read-only restored archive must not block new messages once the current
 * device has a valid MLS group state. Before joining, only an explicitly
 * permitted local draft can enable Send; no packet is delivered at this stage.
 */
export function canEnableMlsMessageSend(input: {
  joined: boolean;
  canQueueDraft: boolean;
  busy: boolean;
}): boolean {
  return !input.busy && (input.joined || input.canQueueDraft);
}

/**
 * Classifies why a group composer is blocked before the current device joins.
 * A different member's serialized invite takes precedence over this account's
 * same-account device rejoin, because only one Commit/Welcome transition may
 * be outstanding for a group at a time.
 */
export type GroupMlsSendBlockCode =
  | "GROUP_ROSTER_NOT_VERIFIED"
  | "GROUP_INVITATION_IN_PROGRESS"
  | "MLS_DEVICE_REJOIN_PENDING"
  | "MLS_WELCOME_PENDING"
  | "MLS_DEVICE_NOT_JOINED";

export function getGroupMlsSendBlockCode(input: {
  rosterVerified: boolean;
  pendingInvitePublicId: string | null;
  activeAccountPublicId: string | null;
  pendingRejoin: boolean;
}): GroupMlsSendBlockCode {
  if (!input.rosterVerified) return "GROUP_ROSTER_NOT_VERIFIED";
  if (input.pendingInvitePublicId !== null &&
      input.activeAccountPublicId !== null &&
      input.pendingInvitePublicId !== input.activeAccountPublicId) {
    return "GROUP_INVITATION_IN_PROGRESS";
  }
  if (input.pendingRejoin) return "MLS_DEVICE_REJOIN_PENDING";
  if (input.pendingInvitePublicId !== null) return "MLS_WELCOME_PENDING";
  return "MLS_DEVICE_NOT_JOINED";
}

/**
 * A locally joined, device-scoped MLS epoch remains usable when the roster
 * metadata endpoint is temporarily unavailable. A known rejoin requirement
 * still wins: an old local epoch must not unlock a device waiting for Welcome.
 * The server independently validates device membership when accepting packets.
 */
export function canUseLocalMlsGroupState(input: {
  conversationKind: "direct" | "group";
  localMlsJoined: boolean;
  groupPendingRejoin: boolean;
}): boolean {
  return input.localMlsJoined &&
    (input.conversationKind !== "group" || !input.groupPendingRejoin);
}

/**
 * A group creator discovers KeyPackages only while the exact pending invite
 * still waits for one. Once Welcome is issued or acknowledged, polling the
 * package endpoint is unnecessary and can exhaust the MLS delivery rate limit.
 */
export function shouldDiscoverMlsKeyPackages(
  conversationKind: "direct" | "group",
  invitationRole: "initiator" | "recipient" | null,
  joined: boolean,
  pendingInviteStage: "waiting_for_key_package" | "waiting_for_welcome_ack" | null = null,
): boolean {
  if (invitationRole !== "initiator") return false;
  return conversationKind === "group"
    ? pendingInviteStage === "waiting_for_key_package"
    : !joined;
}

/**
 * A joined group creator must retry discovery when an invitee's KeyPackage
 * was not published yet. Live events are an optimization, not the only
 * recovery path: a creator may miss the event while its tab is suspended.
 */
/**
 * KeyPackage publication emits an account-wide conversation.changed event.
 * Joined sibling devices must use that signal to reconcile pending group
 * invitations; a null conversation ID is not a reason to skip group work.
 */
export function shouldReconcileMlsGroupsAfterAccountWideChange(
  eventType: string,
  conversationId: string | null,
): boolean {
  return eventType === "conversation.changed" && conversationId === null;
}

/**
 * Background sync starts the invitation reconciler only after its own group
 * session has been closed. That reconciler must not wait for the background
 * sync flag held by its own caller, but it must still wait for foreground sync
 * and sends. Otherwise the invitation waits on the task that is waiting on it.
 */
export function shouldWaitForMlsGroupOperationIdle(input: {
  syncInFlight: boolean;
  backgroundSyncInFlight: boolean;
  sendInFlight: boolean;
  backgroundSyncOwnsIdleSlot?: boolean;
}): boolean {
  return input.syncInFlight ||
    input.sendInFlight ||
    (input.backgroundSyncInFlight && input.backgroundSyncOwnsIdleSlot !== true);
}

export function shouldRetryMlsGroupKeyPackageDiscovery(
  conversationKind: "direct" | "group",
  invitationRole: "initiator" | "recipient" | null,
  pendingInviteStage: "waiting_for_key_package" | "waiting_for_welcome_ack" | null,
  packageFound: boolean,
): boolean {
  return conversationKind === "group" &&
    invitationRole === "initiator" &&
    pendingInviteStage === "waiting_for_key_package" &&
    !packageFound;
}

/**
 * An initial creator-only MLS epoch may be created only while the server says
 * the original creator is the sole joined account and its first invite has not
 * yet been bound to a KeyPackage. Never create a fresh epoch over an existing
 * multi-member group whose local creator state is missing.
 */
export function canInitializeCreatorOnlyMlsGroup(input: {
  isCreatorDevice: boolean;
  activeAccountPublicId: string | null;
  pendingInviteStage: "waiting_for_key_package" | "waiting_for_welcome_ack" | null;
  members: readonly {
    public_id: string;
    status: "joined" | "pending" | "not_joined";
  }[];
}): boolean {
  if (!input.isCreatorDevice || !input.activeAccountPublicId ||
      input.pendingInviteStage === "waiting_for_welcome_ack") return false;
  const joined = input.members.filter((member) => member.status === "joined");
  if (joined.length !== 1 || joined[0]?.public_id !== input.activeAccountPublicId) return false;
  // A cancelled, still-unadvanced invite leaves no pendingInvite row. That is
  // also an empty epoch and is safe to initialize; an orphaned "pending" roster
  // without a pendingInvite row is treated as inconsistent and fails closed.
  if (input.pendingInviteStage === null &&
      input.members.some((member) => member.status === "pending")) return false;
  return true;
}

/**
 * Creates the original creator device's MLS group as soon as the server group
 * exists. The creator must be able to send while an invited member is offline
 * or has not published a KeyPackage yet; invitation/Welcome delivery remains
 * a separate operation and adds members to this existing epoch.
 *
 * Returns true only when this call created the initial local group state.
 */
export async function ensureMlsConversationGroup(
  manager: Pick<MlsGroupManager, "loadGroup" | "createGroup">,
  conversationId: string,
): Promise<boolean> {
  const existing = await loadMlsConversationGroup(manager, conversationId);
  if (existing) {
    await existing.close();
    return false;
  }

  let created: Awaited<ReturnType<typeof createMlsConversationGroup>> | null = null;
  try {
    created = await createMlsConversationGroup(manager, conversationId);
    return true;
  } catch (error) {
    // Another tab/device session for the same registered creator device may
    // have won the Web Lock and persisted the group first. Re-read it rather
    // than treating a harmless concurrent initialization as a send failure.
    const recovered = await loadMlsConversationGroup(manager, conversationId);
    if (!recovered) throw error;
    await recovered.close();
    return false;
  } finally {
    await created?.close();
  }
}

export interface PreparedMlsConversationInvitation {
  operationId: string;
  conversationId: string;
  recipientPublicId: string;
  deviceId: string;
  keyPackageId: string;
  groupRecordId: string;
  epoch: bigint;
  queuedPacketCount: 2;
}

export interface SyncedMlsConversation {
  joined: boolean;
  acceptedWelcomes: PendingMlsWelcome[];
  skippedWelcomes: PendingMlsWelcome[];
  processed: number;
  acknowledged: number;
  nextCursor: string | null;
  messages: MlsStoredApplicationMessage[];
}

/**
 * Claims the explicitly selected device KeyPackage and durably queues its
 * Commit + targeted Welcome. The caller first lists available packages and
 * keeps the selected packageId so an uncertain claim response can be retried
 * for the same recipient. Network delivery is intentionally separate; call
 * flushMlsConversationOutbox instead of repeating this epoch-changing step.
 */
export async function prepareMlsConversationInvitation(
  manager: Pick<MlsGroupManager,
    "claimKeyPackage" | "loadGroup" | "createGroup" |
    "saveInvitationOperation" | "loadInvitationOperation">,
  conversationId: string,
  recipientPublicId: string,
  packageId: string,
  operationId: string = crypto.randomUUID(),
  onProgress?: (stage:
    | "loading-operation"
    | "saving-operation"
    | "claiming-key-package"
    | "opening-group"
    | "creating-commit-welcome"
    | "validating-key-package"
    | "creating-commit"
    | "persisting-state"
    | "state-persisted"
    | "closing-group"
  ) => void,
): Promise<PreparedMlsConversationInvitation> {
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) throw new Error("Invalid MLS conversation ID");
  if (!SKY_ID_PATTERN.test(recipientPublicId)) throw new Error("Invalid recipient SKY ID");
  if (!KEY_PACKAGE_ID_PATTERN.test(packageId)) throw new Error("Invalid MLS KeyPackage ID");
  const recordId = mlsInvitationOperationRecordId(operationId);
  const groupRecordId = mlsConversationGroupRecordId(conversationId);
  let operation: MlsInvitationOperation;
  onProgress?.("loading-operation");
  const existing = await manager.loadInvitationOperation(recordId);
  if (existing) {
    try {
      operation = decodeMlsInvitationOperation(existing);
    } finally {
      existing.fill(0);
    }
    if (operation.operationId !== operationId || operation.conversationId !== conversationId ||
        operation.recipientPublicId !== recipientPublicId || operation.keyPackageId !== packageId ||
        operation.groupRecordId !== groupRecordId) {
      throw new Error("MLS invitation operation ID is already bound to different metadata");
    }
    if (operation.status === "committed") {
      return {
        operationId,
        conversationId,
        recipientPublicId,
        deviceId: operation.deviceId!,
        keyPackageId: packageId,
        groupRecordId,
        epoch: BigInt(operation.epoch!),
        queuedPacketCount: 2,
      };
    }
  } else {
    const now = Date.now();
    operation = {
      version: 1,
      operationId,
      status: "prepared",
      conversationId,
      recipientPublicId,
      keyPackageId: packageId,
      deviceId: null,
      groupRecordId,
      createdAt: now,
      updatedAt: now,
      committedAt: null,
      epoch: null,
      commitQueueRecordId: null,
      welcomeQueueRecordId: null,
    };
    onProgress?.("saving-operation");
    const initialPayload = encodeMlsInvitationOperation(operation);
    try {
      await manager.saveInvitationOperation(recordId, initialPayload);
    } finally {
      initialPayload.fill(0);
    }
  }

  // Retrying the exact same KeyPackage ID is safe after an uncertain claim response.
  onProgress?.("claiming-key-package");
  const claimed = await manager.claimKeyPackage(conversationId, packageId);
  if (claimed.packageId !== packageId || claimed.ownerPublicId !== recipientPublicId ||
      !claimed.deviceId) {
    throw new Error("Claimed MLS KeyPackage metadata does not match the selected recipient");
  }
  // Keep the durable prepared record immutable until the atomic commit batch.
  // The claimed device ID is carried only in the in-memory payload passed to addMember.
  operation = { ...operation, deviceId: claimed.deviceId, updatedAt: Date.now() };

  onProgress?.("opening-group");
  const group = await loadMlsConversationGroup(manager, conversationId) ??
    await createMlsConversationGroup(manager, conversationId);
  const operationPayload = encodeMlsInvitationOperation(operation);
  try {
    onProgress?.("creating-commit-welcome");
    const addition = await group.addMember(claimed.publicPackage, {
      conversationId,
      recipientPublicId,
      keyPackageId: claimed.packageId,
      invitationOperation: { recordId, payload: operationPayload },
      onProgress: (stage) => onProgress?.(stage),
    });
    if (!addition.welcome) throw new Error("MLS member addition did not produce a targeted Welcome");
    return {
      operationId,
      conversationId,
      recipientPublicId,
      deviceId: claimed.deviceId,
      keyPackageId: claimed.packageId,
      groupRecordId: group.recordId,
      epoch: addition.epoch,
      queuedPacketCount: 2,
    };
  } catch (error) {
    // The IndexedDB transaction may have committed even if the UI lost the
    // response. Re-read the ledger before deciding whether the operation failed.
    const recovered = await manager.loadInvitationOperation(recordId);
    if (recovered) {
      try {
        const committed = decodeMlsInvitationOperation(recovered);
        if (committed.status === "committed" && committed.operationId === operationId) {
          return {
            operationId,
            conversationId,
            recipientPublicId,
            deviceId: committed.deviceId!,
            keyPackageId: packageId,
            groupRecordId,
            epoch: BigInt(committed.epoch!),
            queuedPacketCount: 2,
          };
        }
      } finally {
        recovered.fill(0);
      }
    }
    throw error;
  } finally {
    operationPayload.fill(0);
    onProgress?.("closing-group");
    await group.close();
  }
}

/** Lists every validated durable invitation operation without requiring a network conversation index. */
export async function listMlsInvitationOperations(
  manager: Pick<MlsGroupManager, "listInvitationOperations">,
): Promise<MlsInvitationOperation[]> {
  const records = await manager.listInvitationOperations();
  const operations: MlsInvitationOperation[] = [];
  try {
    for (const record of records) {
      try {
        const operation = decodeMlsInvitationOperation(record.payload);
        if (record.recordId !== mlsInvitationOperationRecordId(operation.operationId)) {
          throw new Error("MLS invitation ledger record ID does not match its payload");
        }
        operations.push(operation);
      } finally {
        record.payload.fill(0);
      }
    }
    return operations;
  } catch (error) {
    throw error;
  }
}

/** Lists validated durable invitation operations for one conversation. */
export async function listMlsConversationInvitationOperations(
  manager: Pick<MlsGroupManager, "listInvitationOperations">,
  conversationId: string,
): Promise<MlsInvitationOperation[]> {
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) throw new Error("Invalid MLS conversation ID");
  return (await listMlsInvitationOperations(manager))
    .filter((operation) => operation.conversationId === conversationId);
}

/** Accepts every currently pending targeted Welcome, retrying safely by delivery ID. */
export interface MlsWelcomeSyncResult {
  acceptedWelcomes: PendingMlsWelcome[];
  skippedWelcomes: PendingMlsWelcome[];
}

export async function acceptPendingMlsWelcomes(
  manager: Pick<MlsGroupManager, "listPendingWelcomes" | "acceptWelcomeDelivery">,
  conversationId: string,
  limit = 50,
  after?: string,
): Promise<MlsWelcomeSyncResult> {
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) {
    throw new Error("Invalid MLS conversation ID");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error("Invalid MLS Welcome page size");
  }

  logAndroidDiagnostic("mls-welcome", "welcome_queue_poll_started", { conversationId, count: limit });
  let pending: PendingMlsWelcome[];
  try {
    pending = await manager.listPendingWelcomes(conversationId, limit, after);
    logAndroidDiagnostic("mls-welcome", "welcome_queue_poll_completed", { conversationId, count: pending.length });
  } catch (error) {
    const details = error instanceof Error ? error : new Error(String(error));
    logAndroidDiagnostic("mls-welcome", "welcome_queue_poll_failed", {
      conversationId,
      errorName: details.name,
      errorCode: "mls_welcome_queue_poll_failed",
      errorMessage: details.message,
      stack: details.stack || "",
    }, "error");
    throw error;
  }
  const acceptedWelcomes: PendingMlsWelcome[] = [];
  const skippedWelcomes: PendingMlsWelcome[] = [];
  for (const welcome of pending) {
    const operationId = "welcome-" + Math.random().toString(36).slice(2, 12);
    logAndroidDiagnostic("mls-welcome", "welcome_processing_started", { conversationId }, "debug", operationId);
    try {
      await manager.acceptWelcomeDelivery(conversationId, welcome.deliveryId, after);
      acceptedWelcomes.push(welcome);
      logAndroidDiagnostic("mls-welcome", "welcome_accepted", { conversationId }, "info", operationId);
    } catch (error) {
      const details = error instanceof Error ? error : new Error(String(error));
      // Legacy account-level receipts may be backfilled to multiple active devices.
      // Only the device with the matching private KeyPackage can accept a Welcome.
      if (error instanceof MlsWelcomeKeyPackageNotFoundError) {
        skippedWelcomes.push(welcome);
        logAndroidDiagnostic("mls-welcome", "welcome_skipped_key_package_not_found", {
          conversationId, errorName: details.name, errorCode: "mls_welcome_key_package_not_found",
          errorMessage: details.message, stack: details.stack || "",
        }, "warning", operationId);
        continue;
      }
      logAndroidDiagnostic("mls-welcome", "welcome_processing_failed", {
        conversationId,
        errorName: details.name,
        errorCode: "mls_welcome_accept_failed",
        errorMessage: details.message,
        stack: details.stack || "",
      }, "error", operationId);
      throw error;
    }
  }
  return { acceptedWelcomes, skippedWelcomes };
}

/**
 * Background delivery sync for a conversation that is not currently open.
 * It accepts targeted Welcomes and persists/ACKs inbound MLS deliveries without
 * returning plaintext history or marking the conversation as read.
 */
export interface SyncedMlsConversationInbox {
  joined: boolean;
  acceptedWelcomes: PendingMlsWelcome[];
  skippedWelcomes: PendingMlsWelcome[];
  processed: number;
  acknowledged: number;
  nextCursor: string | null;
}

export async function syncMlsConversationInbox(
  manager: Pick<MlsGroupManager, "listPendingWelcomes" | "acceptWelcomeDelivery" | "loadGroup">,
  conversationId: string,
  options: { after?: string; deliveryLimit?: number } = {},
): Promise<SyncedMlsConversationInbox> {
  const deliveryLimit = options.deliveryLimit ?? 25;
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) {
    throw new Error("Invalid MLS conversation ID");
  }
  if (!Number.isInteger(deliveryLimit) || deliveryLimit < 1 || deliveryLimit > 50) {
    throw new Error("Invalid MLS delivery page size");
  }

  const welcomes = await acceptPendingMlsWelcomes(manager, conversationId, 50, options.after);
  const group = await loadMlsConversationGroup(manager, conversationId);
  if (!group) {
    return {
      joined: false,
      acceptedWelcomes: welcomes.acceptedWelcomes,
      skippedWelcomes: welcomes.skippedWelcomes,
      processed: 0,
      acknowledged: 0,
      nextCursor: null,
    };
  }
  try {
    const sync = await group.syncInbox(conversationId, options.after, deliveryLimit);
    const joined = welcomes.acceptedWelcomes.length > 0 || welcomes.skippedWelcomes.length === 0;
    return {
      joined,
      acceptedWelcomes: welcomes.acceptedWelcomes,
      skippedWelcomes: welcomes.skippedWelcomes,
      ...sync,
    };
  } finally {
    await group.close();
  }
}

/**
 * Recovers one durable invitation operation. A committed record only flushes
 * its exact persisted outbox; a prepared record resumes with the same
 * operation ID and KeyPackage ID before flushing.
 */
export async function recoverMlsConversationInvitation(
  manager: Pick<MlsGroupManager,
    "claimKeyPackage" | "loadGroup" | "createGroup" |
    "saveInvitationOperation" | "loadInvitationOperation">,
  operation: MlsInvitationOperation,
): Promise<number> {
  const validated = encodeMlsInvitationOperation(operation);
  validated.fill(0);
  if (operation.status === "prepared") {
    await prepareMlsConversationInvitation(
      manager,
      operation.conversationId,
      operation.recipientPublicId,
      operation.keyPackageId,
      operation.operationId,
    );
  }
  return flushMlsConversationOutbox(manager, operation.conversationId);
}

/** Flushes durable application/Commit/Welcome packets for an existing conversation group. */
export async function flushMlsConversationOutbox(
  manager: Pick<MlsGroupManager, "loadGroup">,
  conversationId: string,
): Promise<number> {
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) {
    throw new Error("Invalid MLS conversation ID");
  }
  logAndroidDiagnostic("mls-outbox", "flush_started", { conversationId });
  const group = await loadMlsConversationGroup(manager, conversationId);
  if (!group) {
    logAndroidDiagnostic("mls-outbox", "flush_blocked_no_local_group", { conversationId }, "warning");
    return 0;
  }
  try {
    const delivered = await group.flushOutbox(conversationId);
    logAndroidDiagnostic("mls-outbox", "flush_completed", { conversationId, count: delivered });
    return delivered;
  } finally {
    await group.close();
  }
}

/**
 * Encrypts and atomically stores one outgoing message with the advanced MLS
 * state, exact ciphertext outbox bytes and encrypted local history. Delivery
 * is deliberately separate so callers can safely retry flush without
 * generating a second MLS application message.
 */
export async function queueMlsConversationMessage(
  manager: Pick<MlsGroupManager, "loadGroup">,
  conversationId: string,
  message: Uint8Array,
  authenticatedData?: Uint8Array,
): Promise<void> {
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) {
    throw new Error("Invalid MLS conversation ID");
  }
  logAndroidDiagnostic("mls-message", "encryption_queue_started", { conversationId, count: message.byteLength });
  const group = await loadMlsConversationGroup(manager, conversationId);
  if (!group) {
    logAndroidDiagnostic("mls-message", "encryption_blocked_no_local_group", { conversationId }, "error");
    throw new Error("This device has not joined the MLS conversation");
  }
  try {
    await group.send(message, authenticatedData, conversationId);
    logAndroidDiagnostic("mls-message", "encrypted_and_queued", { conversationId, count: message.byteLength });
  } finally {
    await group.close();
  }
}

/**
 * Convenience API for callers that don't need distinct local-save and
 * delivery feedback. UI clients should prefer queue + flush separately.
 */
export async function sendMlsConversationMessage(
  manager: Pick<MlsGroupManager, "loadGroup">,
  conversationId: string,
  message: Uint8Array,
  authenticatedData?: Uint8Array,
): Promise<number> {
  await queueMlsConversationMessage(manager, conversationId, message, authenticatedData);
  return flushMlsConversationOutbox(manager, conversationId);
}

/**
 * Accepts pending Welcomes before syncing application deliveries. Returned
 * plaintext message buffers belong to the caller and must be cleared after use.
 */
export async function syncMlsConversation(
  manager: Pick<MlsGroupManager,
    "listPendingWelcomes" | "acceptWelcomeDelivery" | "loadGroup">,
  conversationId: string,
  options: { after?: string; deliveryLimit?: number; messageLimit?: number; requireFreshWelcome?: boolean } = {},
): Promise<SyncedMlsConversation> {
  const deliveryLimit = options.deliveryLimit ?? 25;
  const messageLimit = options.messageLimit ?? 100;
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) {
    throw new Error("Invalid MLS conversation ID");
  }
  if (!Number.isInteger(deliveryLimit) || deliveryLimit < 1 || deliveryLimit > 50) {
    throw new Error("Invalid MLS delivery page size");
  }
  if (!Number.isInteger(messageLimit) || messageLimit < 1 || messageLimit > 200) {
    throw new Error("Invalid stored MLS message page size");
  }

  logAndroidDiagnostic("mls-sync", "sync_started", {
    conversationId,
    operation: "sync_direct_or_group_inbox",
    count: deliveryLimit,
  });
  const welcomes = await acceptPendingMlsWelcomes(
    manager, conversationId, 50, options.after,
  );
  const acceptedWelcomes = welcomes.acceptedWelcomes;
  const skippedWelcomes = welcomes.skippedWelcomes;
  logAndroidDiagnostic("mls-welcome", "pending_welcomes_processed", {
    conversationId,
    processed: acceptedWelcomes.length + skippedWelcomes.length,
    count: acceptedWelcomes.length,
    welcomeState: acceptedWelcomes.length > 0 ? "accepted" : skippedWelcomes.length > 0 ? "skipped" : "none_available",
  }, skippedWelcomes.length > 0 ? "warning" : "info");
  const group = await loadMlsConversationGroup(manager, conversationId);
  if (!group) {
    logAndroidDiagnostic("mls-sync", "local_group_state_missing", { conversationId }, "warning");
    return {
      joined: false,
      acceptedWelcomes,
      skippedWelcomes,
      processed: 0,
      acknowledged: 0,
      nextCursor: null,
      messages: [],
    };
  }

  try {
    logAndroidDiagnostic("mls-sync", "inbox_poll_started", { conversationId, count: deliveryLimit });
    const sync = await group.syncInbox(conversationId, options.after, deliveryLimit);
    logAndroidDiagnostic("mls-sync", "inbox_poll_completed", {
      conversationId,
      processed: sync.processed,
      acknowledged: sync.acknowledged,
    });
    const messages = await group.listStoredMessages(conversationId, messageLimit);
    logAndroidDiagnostic("mls-sync", "local_history_loaded", { conversationId, count: messages.length });
    // A skipped Welcome may belong to a sibling device of an account that is
    // already a member. Only gate the existing local state when the Worker has
    // confirmed that this account is specifically waiting to rejoin this group.
    const joined = options.requireFreshWelcome === true
      ? acceptedWelcomes.length > 0
      : options.requireFreshWelcome === false
        ? true
        : acceptedWelcomes.length > 0 || skippedWelcomes.length === 0;
    return { joined, acceptedWelcomes, skippedWelcomes, ...sync, messages };
  } finally {
    await group.close();
  }
}


/**
 * Finds a pending same-account device KeyPackage for an existing direct MLS
 * conversation. A local ClientState is required: a newly-created epoch is
 * never used to repair an established direct conversation.
 */
export async function findPendingDirectDeviceKeyPackage(
  manager: Pick<MlsGroupManager, "loadGroup" | "listKeyPackages">,
  conversationId: string,
  activeAccountPublicId: string,
  activeDeviceId: string,
): Promise<AvailableMlsKeyPackage | null> {
  logAndroidDiagnostic("mls-device-rejoin", "direct_rejoin_probe_started", { conversationId });
  const localGroup = await loadMlsConversationGroup(manager, conversationId);
  if (!localGroup) {
    logAndroidDiagnostic("mls-device-rejoin", "direct_rejoin_blocked_no_local_group", { conversationId }, "warning");
    return null;
  }

  // Release the state lock before the authenticated server KeyPackage query.
  await localGroup.close();
  logAndroidDiagnostic("mls-device-rejoin", "key_package_lookup_started", { conversationId, count: 20 });
  const packages = await manager.listKeyPackages(conversationId, 20);
  const target = packages.find((item) =>
    item.ownerPublicId === activeAccountPublicId &&
    item.deviceId !== activeDeviceId) ?? null;
  logAndroidDiagnostic("mls-device-rejoin", target ? "sibling_device_key_package_found" : "sibling_device_key_package_missing", {
    conversationId,
    count: packages.length,
    deviceCount: target ? 1 : 0,
    packageIdHash: target ? "present_redacted" : "none",
  }, target ? "info" : "warning");
  return target;
}


/** True when a previously queued encrypted MLS packet was successfully retried. */
export function shouldMarkMlsOutboxDeliveryRecovered(
  statusText: string | null,
  deliveredCount: number,
): boolean {
  return Number.isSafeInteger(deliveredCount) && deliveredCount > 0 &&
    (statusText?.startsWith("Сообщение сохранено") === true ||
      statusText?.startsWith("ОШИБКА MLS_DELIVERY_RETRY:") === true);
}
