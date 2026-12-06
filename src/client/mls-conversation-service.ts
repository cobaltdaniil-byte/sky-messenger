import {
  createMlsConversationGroup,
  loadMlsConversationGroup,
} from "./mls-group-manager.js";
import type {
  MlsGroupManager,
  MlsStoredApplicationMessage,
  PendingMlsWelcome,
} from "./mls-group-manager.js";

const CONVERSATION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SKY_ID_PATTERN = /^(?:1|[0-9]{9})$/u;
const KEY_PACKAGE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export interface PreparedMlsConversationInvitation {
  conversationId: string;
  recipientPublicId: string;
  deviceId: string;
  keyPackageId: string;
  groupRecordId: string;
  epoch: bigint;
  queuedPacketCount: 2;
}

export interface SyncedMlsConversation {
  acceptedWelcomes: PendingMlsWelcome[];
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
  manager: Pick<MlsGroupManager, "claimKeyPackage" | "loadGroup" | "createGroup">,
  conversationId: string,
  recipientPublicId: string,
  packageId: string,
): Promise<PreparedMlsConversationInvitation> {
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) {
    throw new Error("Invalid MLS conversation ID");
  }
  if (!SKY_ID_PATTERN.test(recipientPublicId)) {
    throw new Error("Invalid recipient SKY ID");
  }
  if (!KEY_PACKAGE_ID_PATTERN.test(packageId)) {
    throw new Error("Invalid MLS KeyPackage ID");
  }

  // Claim first: if the response is lost, the caller can retry this exact ID.
  const claimed = await manager.claimKeyPackage(conversationId, packageId);
  if (claimed.packageId !== packageId || claimed.ownerPublicId !== recipientPublicId) {
    throw new Error("Claimed MLS KeyPackage metadata does not match the selected recipient");
  }

  const group = await loadMlsConversationGroup(manager, conversationId) ??
    await createMlsConversationGroup(manager, conversationId);
  try {
    if (claimed.deviceId.length === 0) {
      throw new Error("Claimed MLS KeyPackage has no device identity");
    }

    const addition = await group.addMember(claimed.publicPackage, {
      conversationId,
      recipientPublicId,
      keyPackageId: claimed.packageId,
    });
    if (!addition.welcome) {
      throw new Error("MLS member addition did not produce a targeted Welcome");
    }

    return {
      conversationId,
      recipientPublicId,
      deviceId: claimed.deviceId,
      keyPackageId: claimed.packageId,
      groupRecordId: group.recordId,
      epoch: addition.epoch,
      queuedPacketCount: 2,
    };
  } finally {
    await group.close();
  }
}

/** Accepts every currently pending targeted Welcome, retrying safely by delivery ID. */
export async function acceptPendingMlsWelcomes(
  manager: Pick<MlsGroupManager, "listPendingWelcomes" | "acceptWelcomeDelivery">,
  conversationId: string,
  limit = 50,
): Promise<PendingMlsWelcome[]> {
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) {
    throw new Error("Invalid MLS conversation ID");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error("Invalid MLS Welcome page size");
  }

  const pending = await manager.listPendingWelcomes(conversationId, limit);
  const accepted: PendingMlsWelcome[] = [];
  for (const welcome of pending) {
    await manager.acceptWelcomeDelivery(conversationId, welcome.deliveryId);
    accepted.push(welcome);
  }
  return accepted;
}

/** Flushes durable application/Commit/Welcome packets for an existing conversation group. */
export async function flushMlsConversationOutbox(
  manager: Pick<MlsGroupManager, "loadGroup">,
  conversationId: string,
): Promise<number> {
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) {
    throw new Error("Invalid MLS conversation ID");
  }
  const group = await loadMlsConversationGroup(manager, conversationId);
  if (!group) return 0;
  try {
    return await group.flushOutbox(conversationId);
  } finally {
    await group.close();
  }
}

/**
 * Stores an outgoing message in encrypted local history, then attempts outbox
 * delivery. If delivery fails, the exact ciphertext remains queued; retry by
 * calling flushMlsConversationOutbox instead of sending the plaintext again.
 */
export async function sendMlsConversationMessage(
  manager: Pick<MlsGroupManager, "loadGroup">,
  conversationId: string,
  message: Uint8Array,
  authenticatedData?: Uint8Array,
): Promise<number> {
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) {
    throw new Error("Invalid MLS conversation ID");
  }
  const group = await loadMlsConversationGroup(manager, conversationId);
  if (!group) throw new Error("This device has not joined the MLS conversation");
  try {
    await group.send(message, authenticatedData, conversationId);
    return await group.flushOutbox(conversationId);
  } finally {
    await group.close();
  }
}

/**
 * Accepts pending Welcomes before syncing application deliveries. Returned
 * plaintext message buffers belong to the caller and must be cleared after use.
 */
export async function syncMlsConversation(
  manager: Pick<MlsGroupManager,
    "listPendingWelcomes" | "acceptWelcomeDelivery" | "loadGroup">,
  conversationId: string,
  options: { after?: string; deliveryLimit?: number; messageLimit?: number } = {},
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

  const acceptedWelcomes = await acceptPendingMlsWelcomes(
    manager, conversationId, 50,
  );
  const group = await loadMlsConversationGroup(manager, conversationId);
  if (!group) {
    return {
      acceptedWelcomes,
      processed: 0,
      acknowledged: 0,
      nextCursor: null,
      messages: [],
    };
  }

  try {
    const sync = await group.syncInbox(conversationId, options.after, deliveryLimit);
    const messages = await group.listStoredMessages(conversationId, messageLimit);
    return { acceptedWelcomes, ...sync, messages };
  } finally {
    await group.close();
  }
}
