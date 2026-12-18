import {
  createApplicationMessage,
  createCommit,
  defaultCredentialTypes,
  defaultProposalTypes,
  nodeTypes,
  createGroup as createMlsGroup,
  joinGroup as joinMlsGroup,
  processKeyPackage,
  processMessage,
  zeroOutUint8Array,
  type ClientState,
  type KeyPackage,
  type PrivateKeyPackage,
  type MlsContext,
  wireformats,
  type MlsFramedMessage,
  type MlsWelcomeMessage,
  type RatchetTree,
  type Welcome,
} from "ts-mls";
import type { ActiveDeviceSession } from "./device-registration.js";
import { createDeviceKeyPackage } from "./mls-key-package.js";
import { createMlsAuthenticationService } from "./mls-authentication.js";
import { decodeMlsInvitationOperation, encodeMlsInvitationOperation } from "./mls-invitation-ledger.js";
import type { MlsInvitationOperation } from "./mls-invitation-ledger.js";
import { mlsStateVault, type MlsQueueRecordInput, type MlsStateVault } from "./mls-vault.js";
import { encodeMlsWireMessage } from "./mls-wire.js";
import { createMlsTransportApi, type AvailableMlsKeyPackage, type ClaimedMlsKeyPackage, type MlsPacketType, type MlsTransportApi } from "./mls-transport-api.js";
import type { DecryptedMlsState } from "./mls-private-state.js";
import { acquireMlsGroupLock, type MlsGroupLockLease } from "./mls-group-lock.js";
import { decodeMlsInboxRecord, encodeMlsInboxRecord } from "./mls-inbox-record.js";
import { parseMlsDeviceIdentity } from "../mls/device-identity.js";

const MAX_GROUP_ID_BYTES = 256;
const RECORD_ID_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/u;
const DELIVERY_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CLIENT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{16,80}$/u;
const CONVERSATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const DEVICE_ID_PATTERN = CONVERSATION_ID_PATTERN;
const CONVERSATION_GROUP_ID_PREFIX = "SKY-MESSENGER|MLS-CONVERSATION|v1|";

export interface PreparedMlsKeyPackage {
  recordId: string;
  publicPackage: KeyPackage;
}

export interface JoinMlsGroupInput {
  groupRecordId: string;
  privateKeyPackageRecordId: string;
  keyPackage: KeyPackage;
  welcome: Welcome;
  ratchetTree?: RatchetTree;
}

export type MlsIncomingResult =
  | {
      kind: "applicationMessage";
      message: Uint8Array;
      authenticatedData: Uint8Array;
      senderLeafIndex: number | undefined;
    }
  | {
      kind: "newState";
      authenticatedData: Uint8Array;
      senderLeafIndex: number | undefined;
      actionTaken: unknown;
    };

export interface MlsStoredApplicationMessage {
  deliveryId: string;
  direction: "inbound" | "outbound";
  createdAt: number;
  message: Uint8Array;
  authenticatedData: Uint8Array;
  senderLeafIndex: number | undefined;
}

export interface MlsAddMemberDelivery {
  conversationId: string;
  recipientPublicId: string;
  keyPackageId: string;
  invitationOperation?: { recordId: string; payload: Uint8Array };
  onProgress?: (stage:
    | "validating-key-package"
    | "creating-commit"
    | "persisting-state"
    | "state-persisted"
  ) => void;
}

export interface MlsDeviceRemovalResult {
  removedLeafIndices: number[];
  epoch: bigint;
  coordinatorStatus?: "owned_elsewhere" | "committed";
}

export interface MlsDeviceRevocationGroupResult {
  conversationId: string;
  removedLeafIndices: number[];
  epoch: string;
  deliveryStatus: "submitted" | "queued" | "awaiting_coordinator";
  deliveredPackets: number;
}

export interface MlsDeviceRevocationResult {
  targetDeviceId: string;
  scannedConversationGroups: number;
  groups: MlsDeviceRevocationGroupResult[];
}

export interface MlsGroupSession {
  readonly recordId: string;
  readonly epoch: bigint;
  /** Resolves a sender leaf to an account only after verifying its MLS device credential. */
  resolveSenderAccountPublicId(senderLeafIndex: number): Promise<string | null>;
  /** Creates a standard MLS Remove/Commit for every leaf bound to this account device. */
  removeDevice(deviceId: string, conversationId: string): Promise<MlsDeviceRemovalResult>;
  /** Removes every MLS leaf bound to one joined member account without revoking that account device. */
  removeMember(memberPublicId: string, conversationId: string): Promise<MlsDeviceRemovalResult>;
  addMember(keyPackage: KeyPackage, delivery: MlsAddMemberDelivery): Promise<{
    commit: MlsFramedMessage;
    welcome: MlsWelcomeMessage | undefined;
    ratchetTree: RatchetTree;
    epoch: bigint;
  }>;
  /** Conversation-bound sends are retained in the encrypted local message history. */
  send(message: Uint8Array, authenticatedData?: Uint8Array, conversationId?: string): Promise<MlsFramedMessage>;
  processIncoming(message: MlsFramedMessage): Promise<MlsIncomingResult>;
  /** Processes a server delivery once; null means its durable marker already exists. */
  processIncomingDelivery(message: MlsFramedMessage, deliveryId: string): Promise<MlsIncomingResult | null>;
  /** Sends prepared outbox records in order; failed records remain queued for an idempotent retry. */
  flushOutbox(conversationId: string, deviceRemovalTargetId?: string, groupMemberRemovalTargetPublicId?: string): Promise<number>;
  /** Polls opaque deliveries, commits MLS state locally, then acknowledges each delivery. */
  syncInbox(conversationId: string, after?: string, limit?: number): Promise<{ processed: number; acknowledged: number; nextCursor: string | null }>;
  /** Returns locally decrypted application messages recovered from encrypted inbox records. */
  listStoredMessages(conversationId: string, limit?: number): Promise<MlsStoredApplicationMessage[]>;
  close(): Promise<void>;
}

export interface PendingMlsWelcome {
  deliveryId: string;
  senderPublicId: string;
  keyPackageId: string;
  createdAt: number;
  expiresAt: number;
}

/** A Welcome addressed to a different device in the same account. */
export class MlsWelcomeKeyPackageNotFoundError extends Error {
  constructor() {
    super("This device does not own the KeyPackage targeted by the Welcome");
    this.name = "MlsWelcomeKeyPackageNotFoundError";
  }
}

export interface MlsGroupManager {
  saveInvitationOperation(recordId: string, payload: Uint8Array): Promise<void>;
  loadInvitationOperation(recordId: string): Promise<Uint8Array | null>;
  listInvitationOperations(): Promise<Array<{ recordId: string; payload: Uint8Array }>>;
  /** Lists only safe metadata for pending targeted Welcome deliveries; payload bytes stay internal. */
  listPendingWelcomes(conversationId: string, limit?: number, after?: string): Promise<PendingMlsWelcome[]>;
  /** Lists unclaimed public KeyPackages visible to the active account in a shared conversation. */
  listKeyPackages(conversationId: string, limit?: number): Promise<AvailableMlsKeyPackage[]>;
  /** Atomically claims one public KeyPackage; the returned object contains no private key material. */
  claimKeyPackage(conversationId: string, packageId: string): Promise<ClaimedMlsKeyPackage>;
  /** Requests a targeted Welcome for this device from another joined device of the same account. */
  requestGroupDeviceJoin(conversationId: string): Promise<{ status: "pending" | "joined"; duplicate: boolean }>;
  requestDirectDeviceJoin(conversationId: string): Promise<{
    status: "pending" | "joined" | "source_required";
    duplicate: boolean;
  }>;
  prepareKeyPackage(recordId: string): Promise<PreparedMlsKeyPackage>;
  publishKeyPackage(packageId: string): Promise<{ packageId: string; digest: string; createdAt: number; expiresAt: number }>;
  createGroup(groupId: Uint8Array, recordId?: string): Promise<MlsGroupSession>;
  joinGroup(input: JoinMlsGroupInput): Promise<MlsGroupSession>;
  loadGroup(recordId: string): Promise<MlsGroupSession | null>;
  /** Removes a revoked device from every locally stored conversation group and durably queues each Commit. */
  removeDeviceFromConversations(deviceId: string): Promise<MlsDeviceRevocationResult>;
  /** Accepts a targeted Welcome, atomically stores the joined state and inbox marker, then ACKs. */
  acceptWelcomeDelivery(conversationId: string, deliveryId: string, after?: string): Promise<string>;
}

type MlsGroupTransport =
  Pick<MlsTransportApi, "sendDelivery" | "pollDeliveries" | "acknowledgeDelivery"> &
  Partial<Pick<MlsTransportApi, "requestGroupDeviceJoin" | "requestDirectDeviceJoin" | "claimDeviceRevocation" | "claimGroupMemberRemoval" | "finalizeGroupInvitation">>;

export interface MlsGroupManagerOptions {
  session: ActiveDeviceSession;
  masterKey: CryptoKey;
  vault?: MlsStateVault;
  fetcher?: typeof fetch;
  transport?: MlsGroupTransport &
    Partial<Pick<MlsTransportApi,
      "publishKeyPackage" | "listKeyPackages" | "claimKeyPackage" | "requestDirectDeviceJoin" | "finalizeGroupInvitation">>;
  /** Optional Web Locks implementation for deterministic tests; browsers use navigator.locks. */
  locks?: LockManager;
}

function isRecordId(value: unknown): value is string {
  return typeof value === "string" && RECORD_ID_PATTERN.test(value);
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

export function mlsPrivateKeyPackageRecordId(packageId: string): string {
  if (!DELIVERY_ID_PATTERN.test(packageId)) throw new Error("Invalid MLS KeyPackage ID");
  return `key-package:${packageId}`;
}

export function mlsPublicKeyPackageRecordId(packageId: string): string {
  if (!DELIVERY_ID_PATTERN.test(packageId)) throw new Error("Invalid MLS KeyPackage ID");
  return `public-key-package:${packageId}`;
}

/** Stable, opaque IndexedDB key for one MLS group. */
export function mlsGroupRecordId(groupId: Uint8Array): string {
  if (
    !(groupId instanceof Uint8Array) ||
    groupId.byteLength === 0 ||
    groupId.byteLength > MAX_GROUP_ID_BYTES
  ) {
    throw new Error("Invalid MLS group ID");
  }
  return `group:${toBase64Url(groupId)}`;
}

/** Derives the same opaque MLS Group ID on every device for one SKY conversation. */
export function mlsConversationGroupId(conversationId: string): Uint8Array {
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) {
    throw new Error("Invalid MLS conversation ID");
  }
  return new TextEncoder().encode(
    `SKY-MESSENGER|MLS-CONVERSATION|v1|${conversationId.toLowerCase()}`,
  );
}

/** Stable encrypted-vault record key corresponding to a SKY conversation. */
export function mlsConversationGroupRecordId(conversationId: string): string {
  return mlsGroupRecordId(mlsConversationGroupId(conversationId));
}

/** Creates the inviter's initial MLS group using the conversation-derived ID. */
export function createMlsConversationGroup(
  manager: Pick<MlsGroupManager, "createGroup">,
  conversationId: string,
): Promise<MlsGroupSession> {
  const groupId = mlsConversationGroupId(conversationId);
  return manager.createGroup(groupId, mlsGroupRecordId(groupId));
}

/** Loads a conversation's previously joined or created MLS group, without creating one. */
export function loadMlsConversationGroup(
  manager: Pick<MlsGroupManager, "loadGroup">,
  conversationId: string,
): Promise<MlsGroupSession | null> {
  return manager.loadGroup(mlsConversationGroupRecordId(conversationId));
}

function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/u.test(value) || value.length % 4 === 1) throw new Error("Invalid MLS outbox wire bytes");
  const base64 = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (toBase64Url(bytes) !== value) { bytes.fill(0); throw new Error("Non-canonical MLS outbox wire bytes"); }
  return bytes;
}
function clearConsumed(consumed: Uint8Array[]): void {
  for (const bytes of consumed) zeroOutUint8Array(bytes);
}

/**
 * Returns the SKY conversation ID for a conversation-derived MLS group record.
 * Other application-defined MLS groups are deliberately ignored by account-device cleanup.
 */
export function mlsConversationIdFromGroupRecordId(recordId: string): string | null {
  if (!isRecordId(recordId) || !recordId.startsWith("group:")) return null;
  let groupId: Uint8Array | null = null;
  try {
    groupId = decodeBase64Url(recordId.slice("group:".length));
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(groupId);
    if (!decoded.startsWith(CONVERSATION_GROUP_ID_PREFIX)) return null;
    const conversationId = decoded.slice(CONVERSATION_GROUP_ID_PREFIX.length);
    return CONVERSATION_ID_PATTERN.test(conversationId) ? conversationId : null;
  } catch {
    return null;
  } finally {
    groupId?.fill(0);
  }
}

function createGroupSession(
  recordId: string,
  initialLease: DecryptedMlsState<ClientState>,
  context: MlsContext,
  deviceSession: ActiveDeviceSession,
  fetcher: typeof fetch,
  accountPublicId: string,
  activeDeviceId: string,
  masterKey: CryptoKey,
  vault: MlsStateVault,
  transport: MlsGroupTransport,
  groupLock: MlsGroupLockLease,
): MlsGroupSession {
  let stateLease = initialLease;
  let closed = false;
  let poisoned = false;
  let queue: Promise<void> = Promise.resolve();
  let closePromise: Promise<void> | null = null;

  function assertUsable(): void {
    if (closed) throw new Error("MLS group session is closed");
    if (poisoned) throw new Error("MLS group session is unavailable after a state persistence error");
  }

  function runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(async () => {
      assertUsable();
      return operation();
    });
    queue = result.then(() => undefined, () => undefined);
    return result;
  }

  async function persistAndReplaceWithQueueRecords(
    nextState: ClientState,
    queueRecords: MlsQueueRecordInput[],
  ): Promise<void> {
    let nextLease: DecryptedMlsState<ClientState> | null = null;
    try {
      await vault.saveClientStateWithQueueRecords(
        masterKey, accountPublicId, recordId, nextState, queueRecords,
      );
      nextLease = await vault.loadClientState(masterKey, accountPublicId, recordId);
      if (!nextLease) throw new Error("Persisted MLS group state could not be restored");
    } catch (error) {
      poisoned = true;
      stateLease.dispose();
      throw error;
    }
    const previous = stateLease;
    stateLease = nextLease;
    previous.dispose();
  }

  async function persistAndReplaceWithQueueRecordsAndInvitationOperation(
    nextState: ClientState,
    queueRecords: MlsQueueRecordInput[],
    invitation: { recordId: string; payload: Uint8Array },
  ): Promise<void> {
    let nextLease: DecryptedMlsState<ClientState> | null = null;
    try {
      await vault.saveClientStateWithQueueRecordsAndInvitationOperation(
        masterKey, accountPublicId, recordId, nextState, queueRecords, invitation,
      );
      nextLease = await vault.loadClientState(masterKey, accountPublicId, recordId);
      if (!nextLease) throw new Error("Persisted MLS group state could not be restored");
    } catch (error) {
      poisoned = true;
      stateLease.dispose();
      throw error;
    }
    const previous = stateLease;
    stateLease = nextLease;
    previous.dispose();
  }

  async function persistAndReplaceWithQueue(
    nextState: ClientState,
    queueRecordId: string,
    queueKind: "transport-outbox" | "transport-inbox",
    queuePayload: Uint8Array,
  ): Promise<void> {
    await persistAndReplaceWithQueueRecords(nextState, [
      { recordId: queueRecordId, kind: queueKind, payload: queuePayload },
    ]);
  }

  async function persistAndReplace(nextState: ClientState): Promise<void> {
    let nextLease: DecryptedMlsState<ClientState> | null = null;
    try {
      await vault.saveClientState(masterKey, accountPublicId, recordId, nextState);
      nextLease = await vault.loadClientState(masterKey, accountPublicId, recordId);
      if (!nextLease) throw new Error("Persisted MLS group state could not be restored");
    } catch (error) {
      // The vault may now contain a newer epoch. Never continue from a possibly
      // stale in-memory epoch when persistence/restore has become uncertain.
      poisoned = true;
      stateLease.dispose();
      throw error;
    }

    const previous = stateLease;
    stateLease = nextLease;
    previous.dispose();
  }

  async function processIncomingInternal(
    message: MlsFramedMessage,
    deliveryId?: string,
    deliveryMetadata?: { conversationId: string; createdAt: number; digest: string },
    transportPayload?: Uint8Array,
  ): Promise<MlsIncomingResult | null> {
    let wireBytes: Uint8Array | null = null;
    let markerPayload: Uint8Array | null = null;
    let queueRecordId: string | null = null;
    let digest: string | null = null;
    try {
      if (deliveryId !== undefined) {
        if (!DELIVERY_ID_PATTERN.test(deliveryId)) throw new Error("Invalid MLS delivery ID");
        if (deliveryMetadata &&
            (!CONVERSATION_ID_PATTERN.test(deliveryMetadata.conversationId) ||
             !Number.isSafeInteger(deliveryMetadata.createdAt) || deliveryMetadata.createdAt < 0 ||
             !/^[A-Za-z0-9_-]{43}$/u.test(deliveryMetadata.digest))) {
          throw new Error("Invalid MLS delivery metadata");
        }
        if (transportPayload !== undefined &&
            (!(transportPayload instanceof Uint8Array) ||
             transportPayload.byteLength === 0 || transportPayload.byteLength > 512 * 1024)) {
          throw new Error("MLS incoming transport payload is invalid or oversized");
        }
        wireBytes = transportPayload === undefined
          ? encodeMlsWireMessage(message)
          : transportPayload.slice();
        const digestInput = new ArrayBuffer(wireBytes.byteLength);
        new Uint8Array(digestInput).set(wireBytes);
        digest = toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", digestInput)));
        if (deliveryMetadata && digest !== deliveryMetadata.digest) {
          throw new Error("MLS incoming delivery bytes do not match the authenticated transport digest");
        }
        queueRecordId = "inbox:" + recordId + ":" + deliveryId;
        const existing = await vault.loadQueueRecord(masterKey, accountPublicId, queueRecordId);
        if (existing) {
          try {
            if (existing.kind !== "transport-inbox") throw new Error("MLS delivery ID collides with a non-inbox queue record");
            const marker = decodeMlsInboxRecord(existing.payload);
            try {
              if (marker.header.direction !== "inbound" || marker.header.status !== "processed" ||
                  marker.header.deliveryId !== deliveryId || marker.header.digest !== digest ||
                  marker.header.groupRecordId !== recordId || marker.header.queueRecordId !== queueRecordId) {
                throw new Error("MLS delivery ID collision or corrupt inbox marker");
              }
              return null;
            } finally {
              marker.applicationMessage?.fill(0);
              marker.authenticatedData.fill(0);
            }
          } finally {
            existing.payload.fill(0);
          }
        }
      }
      const messageContext = deliveryId !== undefined && deliveryMetadata !== undefined
        ? {
            ...context,
            authService: createMlsAuthenticationService(fetcher, deviceSession, {
              conversationId: deliveryMetadata.conversationId,
              deliveryId,
              messageDigest: deliveryMetadata.digest,
            }),
          }
        : context;
      const result = await processMessage({
        context: messageContext,
        state: stateLease.value,
        message,
      });
      const authenticatedData = result.aad.slice();
      const senderLeafIndex = result.senderLeafIndex;
      const applicationData = result.kind === "applicationMessage" ? result.message.slice() : undefined;
      const actionTaken = result.kind === "newState" ? structuredClone(result.actionTaken) : undefined;
      try {
        if (deliveryId !== undefined && queueRecordId && digest) {
          markerPayload = encodeMlsInboxRecord({
            groupRecordId: recordId,
            queueRecordId,
            deliveryId,
            digest,
            processedAt: Date.now(),
            messageKind: result.kind,
            ...(deliveryMetadata ? {
              conversationId: deliveryMetadata.conversationId,
              createdAt: deliveryMetadata.createdAt,
            } : {}),
            ...(senderLeafIndex === undefined ? {} : { senderLeafIndex }),
          }, applicationData ?? null, authenticatedData);
          await persistAndReplaceWithQueue(result.newState, queueRecordId, "transport-inbox", markerPayload);
        } else {
          await persistAndReplace(result.newState);
        }
        if (result.kind === "applicationMessage") {
          return { kind: "applicationMessage" as const, message: applicationData!, authenticatedData, senderLeafIndex };
        }
        return { kind: "newState" as const, authenticatedData, senderLeafIndex, actionTaken };
      } finally {
        clearConsumed(result.consumed);
      }
    } finally {
      wireBytes?.fill(0);
      markerPayload?.fill(0);
    }
  }

  return {
    recordId,
    get epoch() {
      assertUsable();
      return stateLease.value.groupContext.epoch;
    },

    resolveSenderAccountPublicId(senderLeafIndex) {
      return runExclusive(async () => {
        if (!Number.isSafeInteger(senderLeafIndex) || senderLeafIndex < 0) return null;
        const node = stateLease.value.ratchetTree[senderLeafIndex * 2];
        if (node?.nodeType !== nodeTypes.leaf) return null;
        const credential = node.leaf.credential;
        if (credential.credentialType !== defaultCredentialTypes.basic ||
            !("identity" in credential) ||
            !(credential.identity instanceof Uint8Array)) return null;
        const identity = await parseMlsDeviceIdentity(
          credential.identity,
          node.leaf.signaturePublicKey,
        );
        return identity?.accountPublicId ?? null;
      });
    },

    addMember(keyPackage, delivery) {
      return runExclusive(async () => {
        if (!CONVERSATION_ID_PATTERN.test(delivery.conversationId) ||
            !/^(?:1|[0-9]{9})$/u.test(delivery.recipientPublicId) ||
            !DELIVERY_ID_PATTERN.test(delivery.keyPackageId)) {
          throw new Error("Invalid MLS member delivery context");
        }
        if (mlsConversationGroupRecordId(delivery.conversationId) !== recordId) {
          throw new Error("MLS invitation conversation does not match the stored group");
        }
        if (delivery.invitationOperation &&
            (!/^invitation:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(delivery.invitationOperation.recordId) ||
             !(delivery.invitationOperation.payload instanceof Uint8Array))) {
          throw new Error("Invalid MLS invitation operation binding");
        }
        let invitationOperation: MlsInvitationOperation | null = null;
        if (delivery.invitationOperation) {
          invitationOperation = decodeMlsInvitationOperation(delivery.invitationOperation.payload);
          if (invitationOperation.status !== "prepared" ||
              invitationOperation.conversationId !== delivery.conversationId ||
              invitationOperation.recipientPublicId !== delivery.recipientPublicId ||
              invitationOperation.keyPackageId !== delivery.keyPackageId ||
              invitationOperation.groupRecordId !== recordId ||
              invitationOperation.deviceId === null ||
              invitationOperation.deviceId !== invitationOperation.deviceId.toLowerCase()) {
            throw new Error("MLS invitation ledger entry does not match the requested member delivery");
          }
        }

        if (delivery.invitationOperation) {
          const stored = await vault.loadInvitationOperation(masterKey, accountPublicId, delivery.invitationOperation.recordId);
          if (stored) {
            try {
              const operation = decodeMlsInvitationOperation(stored);
              const requested = decodeMlsInvitationOperation(delivery.invitationOperation.payload);
              if (operation.operationId !== requested.operationId ||
                  operation.conversationId !== delivery.conversationId ||
                  operation.recipientPublicId !== delivery.recipientPublicId ||
                  operation.keyPackageId !== delivery.keyPackageId ||
                  operation.groupRecordId !== recordId) {
                throw new Error("MLS invitation operation identity conflicts with the durable ledger");
              }
              if (operation.status === "committed") {
                throw new Error("MLS_INVITATION_ALREADY_COMMITTED");
              }
            } finally {
              stored.fill(0);
            }
          }
        }

        // Stable IDs are generated before advancing the MLS group state.
        const createdAt = Date.now();
        const commitQueueRecordId = `outbox:${recordId}:${crypto.randomUUID()}`;
        const welcomeQueueRecordId = `outbox:${recordId}:${crypto.randomUUID()}`;
        const commitClientMessageId = crypto.randomUUID();
        const welcomeClientMessageId = crypto.randomUUID();
        delivery.onProgress?.("validating-key-package");
        const proposal = await processKeyPackage({
          context,
          state: stateLease.value,
          keyPackage,
        });
        delivery.onProgress?.("creating-commit");
        const result = await createCommit({
          context,
          state: stateLease.value,
          extraProposals: [proposal],
          // The Welcome travels through the opaque transport without an
          // out-of-band ratchet-tree channel, so include the tree extension.
          ratchetTreeExtension: true,
        });

        // The serialized Commit and Welcome are immutable retry inputs. Both
        // must be queued with the advanced epoch before this method returns.
        const commitMessage = structuredClone(result.commit);
        const welcomeMessage = result.welcome ? structuredClone(result.welcome) : undefined;
        let commitWireBytes: Uint8Array | null = null;
        let welcomeWireBytes: Uint8Array | null = null;
        let commitQueuePayload: Uint8Array | null = null;
        let welcomeQueuePayload: Uint8Array | null = null;

        try {
          if (!welcomeMessage) throw new Error("MLS add-member operation did not produce a Welcome");
          commitWireBytes = encodeMlsWireMessage(commitMessage);
          welcomeWireBytes = encodeMlsWireMessage(welcomeMessage);
          if (commitWireBytes.byteLength > 256 * 1024 || welcomeWireBytes.byteLength > 256 * 1024) {
            throw new Error("MLS Commit or Welcome exceeds the transport size limit");
          }
          commitQueuePayload = new TextEncoder().encode(JSON.stringify({
            version: 1,
            direction: "outbound",
            status: "prepared",
            groupRecordId: recordId,
            queueRecordId: commitQueueRecordId,
            clientMessageId: commitClientMessageId,
            packetType: "commit",
            createdAt,
            conversationId: delivery.conversationId,
            excludedRecipientPublicId: delivery.recipientPublicId,
            keyPackageId: delivery.keyPackageId,
            ...(delivery.invitationOperation && invitationOperation ? {
              invitationOperationRecordId: delivery.invitationOperation.recordId,
              invitationOperationId: invitationOperation.operationId,
              invitationDeviceId: invitationOperation.deviceId,
            } : {}),
            wireBytes: toBase64Url(commitWireBytes),
          }));
          welcomeQueuePayload = new TextEncoder().encode(JSON.stringify({
            version: 1,
            direction: "outbound",
            status: "prepared",
            groupRecordId: recordId,
            queueRecordId: welcomeQueueRecordId,
            clientMessageId: welcomeClientMessageId,
            packetType: "welcome",
            createdAt: createdAt + 1,
            conversationId: delivery.conversationId,
            recipientPublicId: delivery.recipientPublicId,
            keyPackageId: delivery.keyPackageId,
            ...(delivery.invitationOperation && invitationOperation ? {
              invitationOperationRecordId: delivery.invitationOperation.recordId,
              invitationOperationId: invitationOperation.operationId,
              invitationDeviceId: invitationOperation.deviceId,
            } : {}),
            wireBytes: toBase64Url(welcomeWireBytes),
          }));
          const queueRecords: MlsQueueRecordInput[] = [
            { recordId: commitQueueRecordId, kind: "transport-outbox", payload: commitQueuePayload },
            { recordId: welcomeQueueRecordId, kind: "transport-outbox", payload: welcomeQueuePayload },
          ];
          if (delivery.invitationOperation && invitationOperation) {
            delivery.onProgress?.("persisting-state");
            const committedAt = Date.now();
            const committed: MlsInvitationOperation = {
              ...invitationOperation,
              status: "committed",
              updatedAt: committedAt,
              committedAt,
              epoch: result.newState.groupContext.epoch.toString(),
              commitQueueRecordId,
              welcomeQueueRecordId,
            };
            const committedPayload = encodeMlsInvitationOperation(committed);
            try {
              await persistAndReplaceWithQueueRecordsAndInvitationOperation(
                result.newState, queueRecords,
                { recordId: delivery.invitationOperation.recordId, payload: committedPayload },
              );
            } finally {
              committedPayload.fill(0);
            }
          } else {
            delivery.onProgress?.("persisting-state");
            await persistAndReplaceWithQueueRecords(result.newState, queueRecords);
          }
          delivery.onProgress?.("state-persisted");
          return {
            commit: commitMessage,
            welcome: welcomeMessage,
            // The joining device receives this public tree alongside Welcome.
            // ts-mls validates it against the signed GroupInfo tree hash.
            ratchetTree: structuredClone(stateLease.value.ratchetTree),
            epoch: stateLease.value.groupContext.epoch,
          };
        } finally {
          commitWireBytes?.fill(0);
          welcomeWireBytes?.fill(0);
          commitQueuePayload?.fill(0);
          welcomeQueuePayload?.fill(0);
          // consumedOnReject includes rollback material. Do not wipe shared
          // successful ClientState arrays before that state is persisted.
          clearConsumed(result.consumed);
        }
      });
    },

    removeDevice(deviceId, conversationId) {
      return runExclusive(async () => {
        if (!DEVICE_ID_PATTERN.test(deviceId) || !CONVERSATION_ID_PATTERN.test(conversationId)) {
          throw new Error("Invalid MLS device-removal context");
        }
        const normalizedDeviceId = deviceId.toLowerCase();
        if (normalizedDeviceId === activeDeviceId.toLowerCase()) {
          throw new Error("The current MLS device cannot remove its own leaf");
        }
        if (mlsConversationGroupRecordId(conversationId) !== recordId) {
          throw new Error("MLS device-removal conversation does not match the stored group");
        }

        const state = stateLease.value;
        const ownNodeIndex = state.privatePath.leafIndex * 2;
        const ownNode = state.ratchetTree[ownNodeIndex];
        if (ownNode?.nodeType !== nodeTypes.leaf) {
          throw new Error("The current MLS device has no active leaf in this group");
        }
        const ownCredential = ownNode.leaf.credential;
        if (ownCredential.credentialType !== defaultCredentialTypes.basic ||
            !("identity" in ownCredential) || !(ownCredential.identity instanceof Uint8Array)) {
          throw new Error("The current MLS device leaf has no supported device identity");
        }
        const ownIdentity = await parseMlsDeviceIdentity(
          ownCredential.identity,
          ownNode.leaf.signaturePublicKey,
        );
        if (!ownIdentity || ownIdentity.accountPublicId !== accountPublicId ||
            ownIdentity.deviceId.toLowerCase() !== activeDeviceId.toLowerCase()) {
          throw new Error("Stored MLS group state is not bound to the active registered device");
        }

        const removedLeafIndices: number[] = [];
        for (let nodeIndex = 0; nodeIndex < state.ratchetTree.length; nodeIndex += 1) {
          const node = state.ratchetTree[nodeIndex];
          if (node?.nodeType !== nodeTypes.leaf) continue;
          if (nodeIndex % 2 !== 0) throw new Error("MLS ratchet tree contains a leaf at an invalid node index");
          const credential = node.leaf.credential;
          if (credential.credentialType !== defaultCredentialTypes.basic ||
              !("identity" in credential) || !(credential.identity instanceof Uint8Array)) continue;

          const identity = await parseMlsDeviceIdentity(
            credential.identity,
            node.leaf.signaturePublicKey,
          );
          if (!identity) {
            // Do not silently skip a malformed credential that claims to be the requested
            // account/device. A mismatched fingerprint must stop the removal attempt.
            let claimsTarget = false;
            try {
              const claimed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(credential.identity));
              if (claimed && typeof claimed === "object" && !Array.isArray(claimed)) {
                const candidate = claimed as Record<string, unknown>;
                claimsTarget = candidate.accountPublicId === accountPublicId &&
                  typeof candidate.deviceId === "string" &&
                  candidate.deviceId.toLowerCase() === normalizedDeviceId;
              }
            } catch {
              // An unrelated malformed/non-SKY credential is not an authenticated match.
            }
            if (claimsTarget) {
              throw new Error("Target MLS device credential has an invalid signing-key fingerprint");
            }
            continue;
          }
          if (identity.accountPublicId === accountPublicId &&
              identity.deviceId.toLowerCase() === normalizedDeviceId) {
            removedLeafIndices.push(nodeIndex / 2);
          }
        }

        if (removedLeafIndices.length === 0) {
          return { removedLeafIndices: [], epoch: state.groupContext.epoch };
        }
        if (!transport.claimDeviceRevocation) {
          throw new Error("MLS device revocation coordinator is unavailable in this transport");
        }
        const coordinator = await transport.claimDeviceRevocation(conversationId, normalizedDeviceId);
        if (coordinator.status !== "claimed") {
          return {
            removedLeafIndices: [],
            epoch: state.groupContext.epoch,
            coordinatorStatus: coordinator.status,
          };
        }

        const extraProposals = removedLeafIndices.map((leafIndex) => ({
          proposalType: defaultProposalTypes.remove,
          remove: { removed: leafIndex },
        }));
        const result = await createCommit({ context, state, extraProposals });
        const commitMessage = structuredClone(result.commit);
        let commitWireBytes: Uint8Array | null = null;
        let queuePayload: Uint8Array | null = null;
        try {
          if (result.welcome !== undefined) {
            throw new Error("MLS Remove/Commit must not create a Welcome");
          }
          commitWireBytes = encodeMlsWireMessage(commitMessage);
          if (commitWireBytes.byteLength === 0 || commitWireBytes.byteLength > 256 * 1024) {
            throw new Error("MLS Remove Commit exceeds the transport size limit");
          }
          const queueRecordId = `outbox:${recordId}:${crypto.randomUUID()}`;
          const clientMessageId = crypto.randomUUID();
          const createdAt = Date.now();
          queuePayload = new TextEncoder().encode(JSON.stringify({
            version: 1,
            direction: "outbound",
            status: "prepared",
            groupRecordId: recordId,
            queueRecordId,
            clientMessageId,
            packetType: "commit",
            createdAt,
            conversationId,
            deviceRemovalTargetId: normalizedDeviceId,
            wireBytes: toBase64Url(commitWireBytes),
          }));
          await persistAndReplaceWithQueueRecords(result.newState, [
            { recordId: queueRecordId, kind: "transport-outbox", payload: queuePayload },
          ]);
          return {
            removedLeafIndices,
            epoch: stateLease.value.groupContext.epoch,
          };
        } finally {
          commitWireBytes?.fill(0);
          queuePayload?.fill(0);
          clearConsumed(result.consumed);
        }
      });
    },

    removeMember(memberPublicId, conversationId) {
      return runExclusive(async () => {
        if (!/^(?:1|[0-9]{9})$/u.test(memberPublicId) ||
            !CONVERSATION_ID_PATTERN.test(conversationId)) {
          throw new Error("Invalid MLS group-member removal context");
        }
        if (memberPublicId === accountPublicId) {
          throw new Error("The group creator cannot remove its own MLS identity");
        }
        if (mlsConversationGroupRecordId(conversationId) !== recordId) {
          throw new Error("MLS member-removal conversation does not match the stored group");
        }
        if (!transport.claimGroupMemberRemoval) {
          throw new Error("MLS group-member removal coordinator is unavailable in this transport");
        }

        const state = stateLease.value;
        const ownNodeIndex = state.privatePath.leafIndex * 2;
        const ownNode = state.ratchetTree[ownNodeIndex];
        if (ownNode?.nodeType !== nodeTypes.leaf) {
          throw new Error("The current MLS device has no active leaf in this group");
        }
        const ownCredential = ownNode.leaf.credential;
        if (ownCredential.credentialType !== defaultCredentialTypes.basic ||
            !("identity" in ownCredential) || !(ownCredential.identity instanceof Uint8Array)) {
          throw new Error("The current MLS device leaf has no supported device identity");
        }
        const ownIdentity = await parseMlsDeviceIdentity(
          ownCredential.identity,
          ownNode.leaf.signaturePublicKey,
        );
        if (!ownIdentity || ownIdentity.accountPublicId !== accountPublicId ||
            ownIdentity.deviceId.toLowerCase() !== activeDeviceId.toLowerCase()) {
          throw new Error("Stored MLS group state is not bound to the active registered device");
        }

        // If a prior attempt already persisted the epoch advance, retry the same
        // immutable outbox packet instead of constructing a second Remove Commit.
        const existingOutbox = await vault.listQueueRecords(
          masterKey, accountPublicId, "transport-outbox",
        );
        let queuedTargetDeviceId: string | null = null;
        try {
          for (const record of existingOutbox) {
            if (!record.recordId.startsWith("outbox:" + recordId + ":")) continue;
            const payload = JSON.parse(
              new TextDecoder("utf-8", { fatal: true }).decode(record.payload),
            ) as Record<string, unknown>;
            if (payload.packetType !== "commit" ||
                payload.groupMemberRemovalTargetPublicId !== memberPublicId ||
                payload.conversationId !== conversationId) continue;
            if (typeof payload.groupMemberRemovalTargetDeviceId !== "string" ||
                !DEVICE_ID_PATTERN.test(payload.groupMemberRemovalTargetDeviceId) ||
                payload.groupMemberRemovalTargetDeviceId !== payload.groupMemberRemovalTargetDeviceId.toLowerCase()) {
              throw new Error("Malformed encrypted MLS group-member removal outbox target");
            }
            if (queuedTargetDeviceId !== null &&
                queuedTargetDeviceId !== payload.groupMemberRemovalTargetDeviceId) {
              throw new Error("Multiple conflicting MLS member-removal commits are queued");
            }
            queuedTargetDeviceId = payload.groupMemberRemovalTargetDeviceId;
          }
        } catch {
          throw new Error("Malformed encrypted MLS group-member removal outbox record");
        } finally {
          for (const record of existingOutbox) record.payload.fill(0);
        }

        if (queuedTargetDeviceId !== null) {
          const coordinator = await transport.claimGroupMemberRemoval(conversationId, memberPublicId);
          if (coordinator.targetDeviceId.toLowerCase() !== queuedTargetDeviceId) {
            throw new Error("The queued MLS member-removal target changed; refusing stale retry");
          }
          return {
            removedLeafIndices: [],
            epoch: state.groupContext.epoch,
            ...(coordinator.status === "committed" ? { coordinatorStatus: "committed" as const } : {}),
          };
        }

        const removedLeafIndices: number[] = [];
        const targetDeviceIds = new Set<string>();
        let normalizedDeviceId: string | null = null;
        for (let nodeIndex = 0; nodeIndex < state.ratchetTree.length; nodeIndex += 1) {
          const node = state.ratchetTree[nodeIndex];
          if (node?.nodeType !== nodeTypes.leaf) continue;
          if (nodeIndex % 2 !== 0) {
            throw new Error("MLS ratchet tree contains a leaf at an invalid node index");
          }
          const credential = node.leaf.credential;
          if (credential.credentialType !== defaultCredentialTypes.basic ||
              !("identity" in credential) || !(credential.identity instanceof Uint8Array)) continue;

          const identity = await parseMlsDeviceIdentity(
            credential.identity,
            node.leaf.signaturePublicKey,
          );
          if (!identity) {
            let claimsTarget = false;
            try {
              const claimed: unknown = JSON.parse(
                new TextDecoder("utf-8", { fatal: true }).decode(credential.identity),
              );
              if (claimed && typeof claimed === "object" && !Array.isArray(claimed)) {
                claimsTarget = (claimed as Record<string, unknown>).accountPublicId === memberPublicId;
              }
            } catch {
              // An unrelated malformed/non-SKY credential is not an authenticated match.
            }
            if (claimsTarget) {
              throw new Error("Target group member credential has an invalid signing-key fingerprint");
            }
            continue;
          }
          if (identity.accountPublicId !== memberPublicId) continue;
          const candidateDeviceId = identity.deviceId.toLowerCase();
          targetDeviceIds.add(candidateDeviceId);
          normalizedDeviceId ??= candidateDeviceId;
          // Remove every MLS leaf owned by this account in one Commit. The
          // server coordinator uses one deterministic active device as the
          // durable account-removal anchor, but membership is retired for all.
          removedLeafIndices.push(nodeIndex / 2);
        }

        if (removedLeafIndices.length === 0 || targetDeviceIds.size === 0) {
          throw new Error("The selected account has no joined MLS leaf in this group");
        }
        // The server's durable removal coordinator picks the smallest device ID;
        // use the same deterministic anchor regardless of MLS ratchet-tree order.
        normalizedDeviceId = [...targetDeviceIds].sort()[0] ?? null;
        if (normalizedDeviceId === null) {
          throw new Error("The selected account has no joined MLS leaf in this group");
        }
        if (normalizedDeviceId === activeDeviceId.toLowerCase()) {
          throw new Error("The current MLS device cannot remove its own leaf");
        }

        const coordinator = await transport.claimGroupMemberRemoval(conversationId, memberPublicId);
        if (!targetDeviceIds.has(coordinator.targetDeviceId.toLowerCase())) {
          throw new Error("The selected group member device set changed; refresh the member list and retry");
        }
        if (coordinator.status === "committed") {
          throw new Error("The server already committed this removal; refresh the group before retrying");
        }

        const extraProposals = removedLeafIndices.map((leafIndex) => ({
          proposalType: defaultProposalTypes.remove,
          remove: { removed: leafIndex },
        }));
        const result = await createCommit({ context, state, extraProposals });
        const commitMessage = structuredClone(result.commit);
        let commitWireBytes: Uint8Array | null = null;
        let queuePayload: Uint8Array | null = null;
        try {
          if (result.welcome !== undefined) {
            throw new Error("MLS group-member Remove/Commit must not create a Welcome");
          }
          commitWireBytes = encodeMlsWireMessage(commitMessage);
          if (commitWireBytes.byteLength === 0 || commitWireBytes.byteLength > 256 * 1024) {
            throw new Error("MLS group-member Remove Commit exceeds the transport size limit");
          }
          const queueRecordId = "outbox:" + recordId + ":" + crypto.randomUUID();
          const clientMessageId = crypto.randomUUID();
          const createdAt = Date.now();
          queuePayload = new TextEncoder().encode(JSON.stringify({
            version: 1,
            direction: "outbound",
            status: "prepared",
            groupRecordId: recordId,
            queueRecordId,
            clientMessageId,
            packetType: "commit",
            createdAt,
            conversationId,
            groupMemberRemovalTargetPublicId: memberPublicId,
            groupMemberRemovalTargetDeviceId: normalizedDeviceId,
            wireBytes: toBase64Url(commitWireBytes),
          }));
          await persistAndReplaceWithQueueRecords(result.newState, [
            { recordId: queueRecordId, kind: "transport-outbox", payload: queuePayload },
          ]);
          return {
            removedLeafIndices,
            epoch: stateLease.value.groupContext.epoch,
          };
        } finally {
          commitWireBytes?.fill(0);
          queuePayload?.fill(0);
          clearConsumed(result.consumed);
        }
      });
    },

    send(message, authenticatedData, conversationId) {
      return runExclusive(async () => {
        if (!(message instanceof Uint8Array) || message.byteLength === 0) {
          throw new Error("MLS application message must be a non-empty byte array");
        }
        if (conversationId !== undefined && !CONVERSATION_ID_PATTERN.test(conversationId)) {
          throw new Error("Invalid MLS conversation ID");
        }
        if (conversationId !== undefined &&
            mlsConversationGroupRecordId(conversationId) !== recordId) {
          throw new Error("MLS send conversation does not match the stored group");
        }
        if (conversationId !== undefined &&
            message.byteLength + (authenticatedData?.byteLength ?? 0) > 480 * 1024) {
          throw new Error("MLS application message exceeds the local history size limit");
        }
        const result = await createApplicationMessage({
          context,
          state: stateLease.value,
          message,
          ...(authenticatedData === undefined ? {} : { authenticatedData }),
        });

        // Preserve the wire message independently of the state lease that
        // persistAndReplace will dispose.
        const outgoingMessage = structuredClone(result.message);
        let wireBytes: Uint8Array | null = null;
        let queuePayload: Uint8Array | null = null;
        let historyPayload: Uint8Array | null = null;
        let historyMessage: Uint8Array | null = null;
        let historyAuthenticatedData: Uint8Array | null = null;
        let digestInput: Uint8Array | null = null;
        let digestBytes: Uint8Array | null = null;
        try {
          // Serialize once and atomically persist exact retry bytes with the
          // advanced sender state before exposing the packet to transport.
          wireBytes = encodeMlsWireMessage(outgoingMessage);
          const queueRecordId = `outbox:${recordId}:${crypto.randomUUID()}`;
          const clientMessageId = crypto.randomUUID();
          const createdAt = Date.now();
          queuePayload = new TextEncoder().encode(JSON.stringify({
            version: 1,
            direction: "outbound",
            status: "prepared",
            groupRecordId: recordId,
            queueRecordId,
            clientMessageId,
            packetType: "application",
            createdAt,
            wireBytes: toBase64Url(wireBytes),
          }));

          const queueRecords: MlsQueueRecordInput[] = [
            { recordId: queueRecordId, kind: "transport-outbox", payload: queuePayload },
          ];
          if (conversationId !== undefined) {
            const historyRecordId = `inbox:${recordId}:${clientMessageId}`;
            digestInput = new Uint8Array(wireBytes.byteLength);
            digestInput.set(wireBytes);
            digestBytes = new Uint8Array(await crypto.subtle.digest(
              "SHA-256", digestInput.buffer as ArrayBuffer,
            ));
            historyMessage = message.slice();
            historyAuthenticatedData = authenticatedData?.slice() ?? new Uint8Array(0);
            historyPayload = encodeMlsInboxRecord({
              groupRecordId: recordId,
              queueRecordId: historyRecordId,
              deliveryId: clientMessageId,
              digest: toBase64Url(digestBytes),
              processedAt: createdAt,
              direction: "outbound",
              status: "sent",
              messageKind: "applicationMessage",
              conversationId,
              createdAt,
            }, historyMessage, historyAuthenticatedData);
            queueRecords.push({
              recordId: historyRecordId,
              kind: "transport-inbox",
              payload: historyPayload,
            });
          }
          // Sender epoch, retryable ciphertext and local plaintext history are
          // committed together; the server receives only the outbox bytes.
          await persistAndReplaceWithQueueRecords(result.newState, queueRecords);
          return outgoingMessage;
        } finally {
          wireBytes?.fill(0);
          queuePayload?.fill(0);
          historyPayload?.fill(0);
          historyMessage?.fill(0);
          historyAuthenticatedData?.fill(0);
          digestInput?.fill(0);
          digestBytes?.fill(0);
          clearConsumed(result.consumed);
        }
      });
    },

    processIncoming(message) {
      return runExclusive(async () => {
        const result = await processIncomingInternal(message);
        if (!result) throw new Error("Unexpected duplicate result without a delivery ID");
        return result;
      });
    },

    processIncomingDelivery(message, deliveryId) {
      return runExclusive(() => processIncomingInternal(message, deliveryId));
    },

    syncInbox(conversationId, after, limit = 25) {
      return runExclusive(async () => {
        if (!CONVERSATION_ID_PATTERN.test(conversationId) ||
            mlsConversationGroupRecordId(conversationId) !== recordId) {
          throw new Error("MLS inbox conversation does not match the stored group");
        }
        const batch = await transport.pollDeliveries(conversationId, after, limit);
        let processed = 0;
        let acknowledged = 0;
        let nextCursor = after ?? null;
        let cursorBlockedByWelcome = false;
        for (const delivery of batch.deliveries) {
          try {
            if (delivery.type === "welcome") {
              // A Welcome is handled by acceptWelcomeDelivery, not this inbox.
              // It must pin the cursor until the targeted device accepts it;
              // otherwise the next poll would advance past an unacknowledged
              // Welcome and the joining device could never discover it again.
              cursorBlockedByWelcome = true;
              continue;
            }
            const result = await processIncomingInternal(delivery.message as MlsFramedMessage, delivery.deliveryId, {
              conversationId,
              createdAt: delivery.createdAt,
              digest: delivery.digest,
            }, delivery.bytes);
            if (result !== null) processed += 1;
            // ACK only after the encrypted ClientState + inbox marker commit.
            // If this request fails, a later poll is deduplicated by deliveryId.
            await transport.acknowledgeDelivery(conversationId, delivery.deliveryId);
            acknowledged += 1;
            if (!cursorBlockedByWelcome) {
              nextCursor = `${String(delivery.createdAt)}:${delivery.deliveryId}`;
            }
          } finally {
            delivery.bytes.fill(0);
          }
        }
        return {
          processed,
          acknowledged,
          nextCursor: batch.deliveries.length > 0 ? nextCursor : batch.nextCursor,
        };
      });
    },
    listStoredMessages(conversationId, limit = 100) {
      return runExclusive(async () => {
        if (!CONVERSATION_ID_PATTERN.test(conversationId)) throw new Error("Invalid MLS conversation ID");
        if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
          throw new Error("Invalid stored MLS message page size");
        }

        const records = await vault.listQueueRecords(masterKey, accountPublicId, "transport-inbox");
        const prefix = "inbox:" + recordId + ":";
        const messages: MlsStoredApplicationMessage[] = [];
        try {
          for (const record of records) {
            if (!record.recordId.startsWith(prefix)) continue;
            const decoded = decodeMlsInboxRecord(record.payload);
            try {
              const header = decoded.header;
              const validHistoryState =
                (header.direction === "inbound" && header.status === "processed") ||
                (header.direction === "outbound" && header.status === "sent");
              if (header.groupRecordId !== recordId ||
                  header.queueRecordId !== record.recordId ||
                  !validHistoryState) {
                throw new Error("MLS message history record does not match its encrypted storage key");
              }
              if (header.version !== 2 ||
                  header.messageKind !== "applicationMessage" ||
                  header.conversationId !== conversationId ||
                  typeof header.createdAt !== "number" ||
                  !decoded.applicationMessage) {
                continue;
              }
              messages.push({
                deliveryId: header.deliveryId,
                direction: header.direction,
                createdAt: header.createdAt,
                message: decoded.applicationMessage.slice(),
                authenticatedData: decoded.authenticatedData.slice(),
                senderLeafIndex: header.senderLeafIndex,
              });
            } finally {
              decoded.applicationMessage?.fill(0);
              decoded.authenticatedData.fill(0);
            }
          }
          messages.sort((left, right) =>
            left.createdAt - right.createdAt || left.deliveryId.localeCompare(right.deliveryId),
          );
          if (messages.length > limit) {
            const removed = messages.splice(0, messages.length - limit);
            for (const item of removed) {
              item.message.fill(0);
              item.authenticatedData.fill(0);
            }
          }
          return messages;
        } catch (error) {
          for (const item of messages) {
            item.message.fill(0);
            item.authenticatedData.fill(0);
          }
          throw error;
        } finally {
          for (const record of records) record.payload.fill(0);
        }
      });
    },
    flushOutbox(conversationId, deviceRemovalTargetId, groupMemberRemovalTargetPublicId) {
      return runExclusive(async () => {
        if (!CONVERSATION_ID_PATTERN.test(conversationId) ||
            mlsConversationGroupRecordId(conversationId) !== recordId) {
          throw new Error("MLS outbox conversation does not match the stored group");
        }
        if (deviceRemovalTargetId !== undefined &&
            (!DEVICE_ID_PATTERN.test(deviceRemovalTargetId) ||
             deviceRemovalTargetId !== deviceRemovalTargetId.toLowerCase())) {
          throw new Error("Invalid MLS device-removal retry identity");
        }
        if (deviceRemovalTargetId !== undefined && groupMemberRemovalTargetPublicId !== undefined) {
          throw new Error("MLS outbox flush cannot target device revocation and group-member removal together");
        }
        if (groupMemberRemovalTargetPublicId !== undefined &&
            !/^(?:1|[0-9]{9})$/u.test(groupMemberRemovalTargetPublicId)) {
          throw new Error("Invalid MLS group-member removal retry identity");
        }
        const records = await vault.listQueueRecords(masterKey, accountPublicId, "transport-outbox");
        const prefix = "outbox:" + recordId + ":";
        const pending: Array<{
          queueRecordId: string;
          clientMessageId: string;
          packetType: MlsPacketType;
          createdAt: number;
          wireBytes: Uint8Array;
          recipientPublicId?: string;
          keyPackageId?: string;
          excludedRecipientPublicId?: string;
          deviceRemovalTargetId?: string;
          groupMemberRemovalTargetPublicId?: string;
          groupMemberRemovalTargetDeviceId?: string;
          invitationOperationRecordId?: string;
          invitationOperationId?: string;
          invitationDeviceId?: string;
        }> = [];
        try {
          for (const record of records) {
            if (!record.recordId.startsWith(prefix)) continue;
            const payload = JSON.parse(new TextDecoder().decode(record.payload)) as Record<string, unknown>;
            const packetType = payload.packetType;
            const recipientPublicId = payload.recipientPublicId;
            const keyPackageId = payload.keyPackageId;
            const excludedRecipientPublicId = payload.excludedRecipientPublicId;
            const queuedDeviceRemovalTargetId = payload.deviceRemovalTargetId;
            const queuedGroupMemberRemovalTargetPublicId = payload.groupMemberRemovalTargetPublicId;
            const queuedGroupMemberRemovalTargetDeviceId = payload.groupMemberRemovalTargetDeviceId;
            const invitationOperationRecordId = payload.invitationOperationRecordId;
            const invitationOperationId = payload.invitationOperationId;
            const invitationDeviceId = payload.invitationDeviceId;
            const hasInvitationMetadata =
              invitationOperationRecordId !== undefined ||
              invitationOperationId !== undefined ||
              invitationDeviceId !== undefined;
            const validInvitationMetadata = !hasInvitationMetadata ||
              (typeof invitationOperationRecordId === "string" &&
               /^invitation:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(invitationOperationRecordId) &&
               typeof invitationOperationId === "string" &&
               DELIVERY_ID_PATTERN.test(invitationOperationId) &&
               invitationOperationRecordId === "invitation:" + invitationOperationId &&
               typeof invitationDeviceId === "string" &&
               DEVICE_ID_PATTERN.test(invitationDeviceId) &&
               invitationDeviceId === invitationDeviceId.toLowerCase() &&
               (packetType === "commit" || packetType === "welcome"));
            const validWelcomeRouting = packetType === "welcome" &&
              typeof recipientPublicId === "string" &&
              /^(?:1|[0-9]{9})$/u.test(recipientPublicId) &&
              typeof keyPackageId === "string" && DELIVERY_ID_PATTERN.test(keyPackageId) &&
              excludedRecipientPublicId === undefined &&
              queuedDeviceRemovalTargetId === undefined &&
              queuedGroupMemberRemovalTargetPublicId === undefined &&
              queuedGroupMemberRemovalTargetDeviceId === undefined;
            const validCommitExclusion = packetType === "commit" &&
              recipientPublicId === undefined &&
              typeof excludedRecipientPublicId === "string" &&
              /^(?:1|[0-9]{9})$/u.test(excludedRecipientPublicId) &&
              typeof keyPackageId === "string" && DELIVERY_ID_PATTERN.test(keyPackageId) &&
              queuedDeviceRemovalTargetId === undefined &&
              queuedGroupMemberRemovalTargetPublicId === undefined &&
              queuedGroupMemberRemovalTargetDeviceId === undefined;
            const validDeviceRemovalRouting = packetType === "commit" &&
              typeof queuedDeviceRemovalTargetId === "string" &&
              DEVICE_ID_PATTERN.test(queuedDeviceRemovalTargetId) &&
              queuedDeviceRemovalTargetId === queuedDeviceRemovalTargetId.toLowerCase() &&
              recipientPublicId === undefined && keyPackageId === undefined &&
              excludedRecipientPublicId === undefined &&
              queuedGroupMemberRemovalTargetPublicId === undefined &&
              queuedGroupMemberRemovalTargetDeviceId === undefined;
            const validGroupMemberRemovalRouting = packetType === "commit" &&
              typeof queuedGroupMemberRemovalTargetPublicId === "string" &&
              /^(?:1|[0-9]{9})$/u.test(queuedGroupMemberRemovalTargetPublicId) &&
              typeof queuedGroupMemberRemovalTargetDeviceId === "string" &&
              DEVICE_ID_PATTERN.test(queuedGroupMemberRemovalTargetDeviceId) &&
              queuedGroupMemberRemovalTargetDeviceId === queuedGroupMemberRemovalTargetDeviceId.toLowerCase() &&
              queuedDeviceRemovalTargetId === undefined &&
              recipientPublicId === undefined && keyPackageId === undefined &&
              excludedRecipientPublicId === undefined &&
              !hasInvitationMetadata;
            const validBroadcastRouting = packetType !== "welcome" &&
              !(packetType === "commit" && excludedRecipientPublicId !== undefined) &&
              recipientPublicId === undefined && keyPackageId === undefined &&
              excludedRecipientPublicId === undefined &&
              queuedDeviceRemovalTargetId === undefined &&
              queuedGroupMemberRemovalTargetPublicId === undefined &&
              queuedGroupMemberRemovalTargetDeviceId === undefined;
            if (payload.version !== 1 || payload.direction !== "outbound" || payload.status !== "prepared" ||
                payload.groupRecordId !== recordId || payload.queueRecordId !== record.recordId ||
                (packetType !== "application" && packetType !== "commit" && packetType !== "welcome") ||
                typeof payload.clientMessageId !== "string" ||
                !CLIENT_MESSAGE_ID_PATTERN.test(payload.clientMessageId) || typeof payload.createdAt !== "number" ||
                !Number.isSafeInteger(payload.createdAt) || payload.createdAt < 0 ||
                typeof payload.wireBytes !== "string" ||
                !validInvitationMetadata ||
                (payload.conversationId !== undefined &&
                  (typeof payload.conversationId !== "string" ||
                   !CONVERSATION_ID_PATTERN.test(payload.conversationId) ||
                   payload.conversationId !== conversationId)) ||
                !(validWelcomeRouting || validCommitExclusion || validDeviceRemovalRouting || validGroupMemberRemovalRouting || validBroadcastRouting)) {
              throw new Error("Malformed encrypted MLS outbox record");
            }
            const wireBytes = decodeBase64Url(payload.wireBytes);
            const maxWireBytes = packetType === "application" ? 512 * 1024 : 256 * 1024;
            if (wireBytes.byteLength === 0 || wireBytes.byteLength > maxWireBytes) {
              wireBytes.fill(0);
              throw new Error("MLS outbox packet is empty or oversized");
            }
            if (deviceRemovalTargetId !== undefined &&
                queuedDeviceRemovalTargetId !== deviceRemovalTargetId) {
              wireBytes.fill(0);
              continue;
            }
            if (groupMemberRemovalTargetPublicId !== undefined &&
                queuedGroupMemberRemovalTargetPublicId !== groupMemberRemovalTargetPublicId) {
              wireBytes.fill(0);
              continue;
            }
            pending.push({
              queueRecordId: record.recordId,
              clientMessageId: payload.clientMessageId,
              packetType,
              createdAt: payload.createdAt,
              wireBytes,
              ...(recipientPublicId === undefined ? {} : { recipientPublicId: recipientPublicId as string }),
              ...(keyPackageId === undefined ? {} : { keyPackageId: keyPackageId as string }),
              ...(excludedRecipientPublicId === undefined ? {} : {
                excludedRecipientPublicId: excludedRecipientPublicId as string,
              }),
              ...(queuedDeviceRemovalTargetId === undefined ? {} : {
                deviceRemovalTargetId: queuedDeviceRemovalTargetId as string,
              }),
              ...(queuedGroupMemberRemovalTargetPublicId === undefined ? {} : {
                groupMemberRemovalTargetPublicId: queuedGroupMemberRemovalTargetPublicId as string,
                groupMemberRemovalTargetDeviceId: queuedGroupMemberRemovalTargetDeviceId as string,
              }),
              ...(hasInvitationMetadata ? {
                invitationOperationRecordId: invitationOperationRecordId as string,
                invitationOperationId: invitationOperationId as string,
                invitationDeviceId: invitationDeviceId as string,
              } : {}),
            });
          }
        } catch (error) {
          for (const item of pending) item.wireBytes.fill(0);
          throw error;
        } finally {
          for (const record of records) record.payload.fill(0);
        }
        pending.sort((left, right) => left.createdAt - right.createdAt);
        let sent = 0;
        const invitationBatches = new Map<string, {
          operationId: string;
          deviceId: string;
          commit?: typeof pending[number];
          welcome?: typeof pending[number];
        }>();
        try {
          for (const item of pending) {
            if (item.invitationOperationRecordId !== undefined) {
              const batch = invitationBatches.get(item.invitationOperationRecordId) ?? {
                operationId: item.invitationOperationId!,
                deviceId: item.invitationDeviceId!,
              };
              if (batch.operationId !== item.invitationOperationId ||
                  batch.deviceId !== item.invitationDeviceId) {
                throw new Error("MLS invitation outbox records have conflicting operation identities");
              }
              if (item.packetType === "commit") {
                if (batch.commit) throw new Error("MLS invitation outbox contains duplicate Commit records");
                if (item.excludedRecipientPublicId === undefined ||
                    item.keyPackageId === undefined ||
                    item.recipientPublicId !== undefined ||
                    item.deviceRemovalTargetId !== undefined) {
                  throw new Error("MLS invitation Commit routing metadata is malformed");
                }
                batch.commit = item;
              } else if (item.packetType === "welcome") {
                if (batch.welcome) throw new Error("MLS invitation outbox contains duplicate Welcome records");
                if (item.recipientPublicId === undefined ||
                    item.keyPackageId === undefined ||
                    item.excludedRecipientPublicId !== undefined ||
                    item.deviceRemovalTargetId !== undefined) {
                  throw new Error("MLS invitation Welcome routing metadata is malformed");
                }
                batch.welcome = item;
              } else {
                throw new Error("MLS invitation outbox contains an unsupported packet type");
              }
              if (batch.commit && batch.welcome &&
                  (batch.commit.keyPackageId !== batch.welcome.keyPackageId ||
                   batch.commit.excludedRecipientPublicId !== batch.welcome.recipientPublicId)) {
                throw new Error("MLS invitation Commit and Welcome target different recipients");
              }
              invitationBatches.set(item.invitationOperationRecordId, batch);
            }

            if (item.deviceRemovalTargetId !== undefined) {
              if (!transport.claimDeviceRevocation) {
                throw new Error("MLS device revocation coordinator is unavailable in this transport");
              }
              const coordinator = await transport.claimDeviceRevocation(
                conversationId, item.deviceRemovalTargetId,
              );
              if (coordinator.status === "committed" && coordinator.coordinatorIsCurrent === true) {
                // The original request reached D1 but its response was lost. This
                // exact outbox record is already accepted and must not be re-created.
                await vault.remove(accountPublicId, item.queueRecordId);
                sent += 1;
                continue;
              }
              if (coordinator.status !== "claimed") {
                throw new Error("Another active device currently coordinates this MLS removal");
              }
            }

            if (item.groupMemberRemovalTargetPublicId !== undefined) {
              if (!transport.claimGroupMemberRemoval) {
                throw new Error("MLS group-member removal coordinator is unavailable in this transport");
              }
              const coordinator = await transport.claimGroupMemberRemoval(
                conversationId, item.groupMemberRemovalTargetPublicId,
              );
              if (coordinator.targetDeviceId.toLowerCase() !== item.groupMemberRemovalTargetDeviceId) {
                throw new Error("MLS group-member removal target changed; refusing stale outbox delivery");
              }
              if (coordinator.status === "committed") {
                await vault.remove(accountPublicId, item.queueRecordId);
                sent += 1;
                continue;
              }
            }

            await transport.sendDelivery(
              conversationId, item.packetType, item.wireBytes, item.clientMessageId,
              item.recipientPublicId, item.keyPackageId, item.excludedRecipientPublicId,
              item.deviceRemovalTargetId,
              item.groupMemberRemovalTargetPublicId,
            );

            // Keep both invitation packets durable until the server confirms the
            // exact targeted Commit/Welcome pair. This makes lost responses retryable.
            if (item.invitationOperationRecordId === undefined) {
              await vault.remove(accountPublicId, item.queueRecordId);
              sent += 1;
            }
          }

          for (const invitation of invitationBatches.values()) {
            const commit = invitation.commit;
            const welcome = invitation.welcome;
            if (!commit || !welcome) {
              throw new Error("MLS invitation outbox is missing its Commit or targeted Welcome");
            }
            if (!transport.finalizeGroupInvitation) {
              throw new Error("MLS group invitation finalization is unavailable in this transport");
            }
            const finalized = await transport.finalizeGroupInvitation(conversationId, {
              keyPackageId: commit.keyPackageId!,
              commitClientMessageId: commit.clientMessageId,
              welcomeClientMessageId: welcome.clientMessageId,
            });
            if (!finalized.finalized) {
              throw new Error("MLS invitation was not finalized by the server");
            }
            // Finalization is idempotent. Only now may the immutable handshake
            // ciphertexts be removed from the local encrypted outbox.
            await vault.remove(accountPublicId, commit.queueRecordId);
            await vault.remove(accountPublicId, welcome.queueRecordId);
            sent += 2;
          }
          return sent;
        } finally {
          for (const item of pending) item.wireBytes.fill(0);
        }
      });
    },

    close() {
      if (!closePromise) {
        closed = true;
        closePromise = queue.then(async () => {
          try {
            stateLease.dispose();
          } finally {
            await groupLock.release();
          }
        });
      }
      return closePromise;
    },
  };
}

/**
 * Application-layer MLS lifecycle. All group operations use the registered
 * device identity and fail-closed remote AuthenticationService. State changes
 * are written to the encrypted vault and read back before an operation returns.
 */
export function createMlsGroupManager(options: MlsGroupManagerOptions): MlsGroupManager {
  if (import.meta.env?.["VITE_SKY_ANDROID_DIAGNOSTICS"] === "1") {
    void import("./android-diagnostics.js").then(({ androidDiagnostics }) => {
      androidDiagnostics.log("mls-runtime", "runtime_initialized", {
        runtimeReady: true,
        source: "mls_group_manager",
        operation: "create_manager",
      });
    }).catch(() => {
      // Diagnostic capture is best-effort and must never block MLS.
    });
  }
  const { session, masterKey } = options;
  const vault = options.vault ?? mlsStateVault;
  const fetcher = options.fetcher ?? fetch;
  const defaultTransport = createMlsTransportApi(fetcher, session);
  const transport: MlsGroupTransport = options.transport ?? defaultTransport;
  const publishKeyPackageTransport = options.transport?.publishKeyPackage ?? defaultTransport.publishKeyPackage;
  const listKeyPackagesTransport = options.transport?.listKeyPackages ?? defaultTransport.listKeyPackages;
  const claimKeyPackageTransport = options.transport?.claimKeyPackage ?? defaultTransport.claimKeyPackage;
  const context: MlsContext = {
    cipherSuite: session.cipherSuite,
    authService: createMlsAuthenticationService(fetcher),
  };
  const accountPublicId = session.accountPublicId;
  const lockManager = options.locks ?? globalThis.navigator?.locks;

  async function assertUnusedRecord(recordId: string, kind: "group" | "key-package"): Promise<void> {
    if (!isRecordId(recordId)) throw new Error("Invalid MLS state record ID");
    if (kind === "group") {
      const existing = await vault.loadClientState(masterKey, accountPublicId, recordId);
      if (existing) {
        existing.dispose();
        throw new Error("MLS group state record already exists");
      }
    } else {
      const existing = await vault.loadPrivateKeyPackage(masterKey, accountPublicId, recordId);
      if (existing) {
        existing.dispose();
        throw new Error("MLS private KeyPackage record already exists");
      }
    }
  }

  return {
    async saveInvitationOperation(recordId, payload) {
      await vault.saveInvitationOperation(masterKey, accountPublicId, recordId, payload);
    },
    async loadInvitationOperation(recordId) {
      return vault.loadInvitationOperation(masterKey, accountPublicId, recordId);
    },
    async listInvitationOperations() {
      return vault.listInvitationOperations(masterKey, accountPublicId);
    },

    listKeyPackages(conversationId, limit) {
      return listKeyPackagesTransport(conversationId, limit);
    },

    claimKeyPackage(conversationId, packageId) {
      return claimKeyPackageTransport(conversationId, packageId);
    },

    async requestGroupDeviceJoin(conversationId) {
      if (!transport.requestGroupDeviceJoin) {
        throw new Error("MLS same-account device join transport is unavailable");
      }
      return transport.requestGroupDeviceJoin(conversationId);
    },

    async requestDirectDeviceJoin(conversationId) {
      if (!transport.requestDirectDeviceJoin) {
        throw new Error("MLS direct-chat device join transport is unavailable");
      }
      return transport.requestDirectDeviceJoin(conversationId);
    },

    async prepareKeyPackage(recordId) {
      await assertUnusedRecord(recordId, "key-package");
      const generated = await createDeviceKeyPackage(session);
      try {
        await vault.savePrivateKeyPackage(
          masterKey,
          accountPublicId,
          recordId,
          generated.privatePackage,
        );
        return { recordId, publicPackage: generated.publicPackage };
      } finally {
        // init/hpke keys are held only in the encrypted vault after this
        // method returns. signaturePrivateKey belongs to the active device
        // session and must remain live for signing.
        generated.privatePackage.initPrivateKey.fill(0);
        generated.privatePackage.hpkePrivateKey.fill(0);
      }
    },

    async publishKeyPackage(packageId) {
      if (!DELIVERY_ID_PATTERN.test(packageId)) throw new Error("Invalid MLS KeyPackage ID");
      const privateRecordId = mlsPrivateKeyPackageRecordId(packageId);
      const publicRecordId = mlsPublicKeyPackageRecordId(packageId);
      const packageLock = await acquireMlsGroupLock(
        lockManager, accountPublicId, `key-package:${packageId}`,
      );
      let privateLease: DecryptedMlsState<PrivateKeyPackage> | null = null;
      let publicLease: DecryptedMlsState<KeyPackage> | null = null;
      try {
        privateLease = await vault.loadPrivateKeyPackage(masterKey, accountPublicId, privateRecordId);
        publicLease = await vault.loadPublicKeyPackage(masterKey, accountPublicId, publicRecordId);
        if (Boolean(privateLease) !== Boolean(publicLease)) {
          throw new Error("Stored MLS KeyPackage pair is incomplete; refusing to generate replacement keys");
        }
        if (!privateLease && !publicLease) {
          const generated = await createDeviceKeyPackage(session);
          try {
            await vault.saveKeyPackagePair(
              masterKey, accountPublicId, privateRecordId,
              generated.privatePackage, publicRecordId, generated.publicPackage,
            );
          } finally {
            generated.privatePackage.initPrivateKey.fill(0);
            generated.privatePackage.hpkePrivateKey.fill(0);
          }
          privateLease = await vault.loadPrivateKeyPackage(masterKey, accountPublicId, privateRecordId);
          publicLease = await vault.loadPublicKeyPackage(masterKey, accountPublicId, publicRecordId);
          if (!privateLease || !publicLease) {
            throw new Error("Persisted MLS KeyPackage pair could not be restored");
          }
        }

        const credential = publicLease!.value.leafNode.credential;
        if (!("identity" in credential) || !(credential.identity instanceof Uint8Array)) {
          throw new Error("Stored MLS KeyPackage has no Basic Credential identity");
        }
        let identity: unknown;
        try {
          identity = JSON.parse(new TextDecoder().decode(credential.identity));
        } catch {
          throw new Error("Stored MLS KeyPackage Credential identity is malformed");
        }
        const identityRecord = identity && typeof identity === "object" && !Array.isArray(identity)
          ? identity as Record<string, unknown> : null;
        const signaturePublicKeyBuffer = new ArrayBuffer(
          publicLease!.value.leafNode.signaturePublicKey.byteLength,
        );
        new Uint8Array(signaturePublicKeyBuffer).set(publicLease!.value.leafNode.signaturePublicKey);
        const actualFingerprint = toBase64Url(new Uint8Array(
          await crypto.subtle.digest("SHA-256", signaturePublicKeyBuffer),
        ));
        if (!identityRecord || identityRecord.version !== 1 ||
            identityRecord.accountPublicId !== accountPublicId ||
            identityRecord.deviceId !== session.deviceId ||
            identityRecord.signingKeyFingerprint !== session.fingerprint ||
            actualFingerprint !== session.fingerprint ||
            toBase64Url(publicLease!.value.leafNode.signaturePublicKey) !==
              toBase64Url(session.signatureKeyPair.publicKey)) {
          throw new Error("Stored MLS KeyPackage does not belong to the active registered device");
        }

        privateLease!.dispose();
        privateLease = null;
        return await publishKeyPackageTransport(packageId, session, publicLease!.value);
      } finally {
        try {
          privateLease?.dispose();
          publicLease?.dispose();
        } finally {
          await packageLock.release();
        }
      }
    },

    async createGroup(groupId, recordId = mlsGroupRecordId(groupId)) {
      if (!isRecordId(recordId)) throw new Error("Invalid MLS group state record ID");
      const groupLock = await acquireMlsGroupLock(lockManager, accountPublicId, recordId);
      let transferredLock = false;
      try {
        await assertUnusedRecord(recordId, "group");
        const generated = await createDeviceKeyPackage(session);
        try {
          const state = await createMlsGroup({
            context,
            groupId: groupId.slice(),
            keyPackage: generated.publicPackage,
            privateKeyPackage: generated.privatePackage,
          });
          await vault.saveClientState(masterKey, accountPublicId, recordId, state);
          const lease = await vault.loadClientState(masterKey, accountPublicId, recordId);
          if (!lease) throw new Error("Created MLS group state could not be restored");
          const groupSession = createGroupSession(
            recordId, lease, context, session, fetcher,
            accountPublicId, session.deviceId, masterKey, vault, transport, groupLock,
          );
          transferredLock = true;
          return groupSession;
        } finally {
          // The persisted/reloaded ClientState has its own secret backing buffer.
          // Clear the temporary HPKE material used during group construction.
          generated.privatePackage.initPrivateKey.fill(0);
          generated.privatePackage.hpkePrivateKey.fill(0);
        }
      } finally {
        if (!transferredLock) await groupLock.release();
      }
    },

    async joinGroup(input) {
      if (!isRecordId(input.groupRecordId) || !isRecordId(input.privateKeyPackageRecordId)) {
        throw new Error("Invalid MLS group or private KeyPackage record ID");
      }
      const groupLock = await acquireMlsGroupLock(lockManager, accountPublicId, input.groupRecordId);
      let transferredLock = false;
      try {
        await assertUnusedRecord(input.groupRecordId, "group");
        const privateLease = await vault.loadPrivateKeyPackage(
          masterKey,
          accountPublicId,
          input.privateKeyPackageRecordId,
        );
        if (!privateLease) throw new Error("One-time MLS private KeyPackage was not found");

        let groupLease: DecryptedMlsState<ClientState> | null = null;
        try {
          const state = await joinMlsGroup({
            context,
            welcome: input.welcome,
            keyPackage: input.keyPackage,
            privateKeys: privateLease.value,
            ...(input.ratchetTree === undefined ? {} : { ratchetTree: input.ratchetTree }),
          });
          await vault.saveClientState(masterKey, accountPublicId, input.groupRecordId, state);
          groupLease = await vault.loadClientState(masterKey, accountPublicId, input.groupRecordId);
          if (!groupLease) throw new Error("Joined MLS group state could not be restored");

          // A successful Welcome consumes this private KeyPackage. Delete the
          // encrypted record only after the joined state is durably restorable.
          await vault.remove(accountPublicId, input.privateKeyPackageRecordId);
          privateLease.dispose();
          const groupSession = createGroupSession(
            input.groupRecordId, groupLease, context, session, fetcher,
            accountPublicId, session.deviceId, masterKey, vault, transport, groupLock,
          );
          transferredLock = true;
          return groupSession;
        } catch (error) {
          groupLease?.dispose();
          privateLease.dispose();
          throw error;
        }
      } finally {
        if (!transferredLock) await groupLock.release();
      }
    },

    async loadGroup(recordId) {
      if (!isRecordId(recordId)) throw new Error("Invalid MLS group state record ID");
      const groupLock = await acquireMlsGroupLock(lockManager, accountPublicId, recordId);
      let transferredLock = false;
      try {
        const lease = await vault.loadClientState(masterKey, accountPublicId, recordId);
        if (!lease) return null;
        const groupSession = createGroupSession(
          recordId, lease, context, session, fetcher,
          accountPublicId, session.deviceId, masterKey, vault, transport, groupLock,
        );
        transferredLock = true;
        return groupSession;
      } finally {
        if (!transferredLock) await groupLock.release();
      }
    },

    async listPendingWelcomes(conversationId, limit = 50, after) {
      if (!CONVERSATION_ID_PATTERN.test(conversationId)) {
        throw new Error("Invalid MLS conversation ID");
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new Error("Invalid MLS Welcome page size");
      }
      const batch = await transport.pollDeliveries(conversationId, after, limit);
      try {
        return batch.deliveries
          .filter((delivery) => delivery.type === "welcome" && delivery.keyPackageId !== null)
          .map((delivery) => ({
            deliveryId: delivery.deliveryId,
            senderPublicId: delivery.senderPublicId,
            keyPackageId: delivery.keyPackageId!,
            createdAt: delivery.createdAt,
            expiresAt: delivery.expiresAt,
          }));
      } finally {
        // The UI receives metadata only. Clear every opaque frame returned by the poll.
        for (const delivery of batch.deliveries) delivery.bytes.fill(0);
      }
    },

    async removeDeviceFromConversations(deviceId) {
      if (!DEVICE_ID_PATTERN.test(deviceId)) throw new Error("Invalid MLS device ID");
      if (deviceId.toLowerCase() === session.deviceId.toLowerCase()) {
        throw new Error("The current device cannot be removed from its own MLS groups");
      }
      const recordIds = await vault.listClientStateRecordIds(accountPublicId);
      const conversationGroups = recordIds
        .map((recordId) => ({ recordId, conversationId: mlsConversationIdFromGroupRecordId(recordId) }))
        .filter((item) => item.conversationId !== null);
      const groups: MlsDeviceRevocationGroupResult[] = [];

      for (const item of conversationGroups) {
        const conversationId = item.conversationId!;
        const groupLock = await acquireMlsGroupLock(lockManager, accountPublicId, item.recordId);
        let transferredLock = false;
        try {
          const lease = await vault.loadClientState(masterKey, accountPublicId, item.recordId);
          if (!lease) continue;
          const group = createGroupSession(
            item.recordId, lease, context, session, fetcher, accountPublicId, session.deviceId,
            masterKey, vault, transport, groupLock,
          );
          transferredLock = true;
          try {
            // Commit creation must use the current local epoch. Apply all previously
            // queued MLS deliveries before inspecting the ratchet tree or claiming
            // the durable server coordinator.
            await group.syncInbox(conversationId);
            const removal = await group.removeDevice(deviceId, conversationId);
            if (removal.coordinatorStatus !== undefined) {
              // Another device has the durable claim or has already accepted the
              // canonical Commit. Try to process that Commit from this device's inbox.
              try { await group.syncInbox(conversationId); } catch { /* Retry on the next inventory refresh. */ }
              groups.push({
                conversationId,
                removedLeafIndices: [],
                epoch: group.epoch.toString(),
                deliveryStatus: "awaiting_coordinator",
                deliveredPackets: 0,
              });
              continue;
            }
            let deliveredPackets = 0;
            let deliveryFailed = false;
            let coordinatorPending = false;
            try {
              // Always retry only the exact Remove Commit for this device. When the
              // leaf is already absent, this reuses the saved clientMessageId and bytes.
              deliveredPackets = await group.flushOutbox(conversationId, deviceId.toLowerCase());
            } catch (error) {
              deliveryFailed = true;
              coordinatorPending = error instanceof Error &&
                error.message.includes("currently coordinates this MLS removal");
              // The exact Commit bytes remain encrypted in the durable outbox for retry.
            }
            if (removal.removedLeafIndices.length === 0 && !deliveryFailed && deliveredPackets === 0) continue;
            groups.push({
              conversationId,
              removedLeafIndices: removal.removedLeafIndices,
              epoch: removal.epoch.toString(),
              deliveryStatus: coordinatorPending
                ? "awaiting_coordinator"
                : deliveredPackets > 0 ? "submitted" : "queued",
              deliveredPackets,
            });
          } finally {
            await group.close();
          }
        } finally {
          if (!transferredLock) await groupLock.release();
        }
      }

      return {
        targetDeviceId: deviceId.toLowerCase(),
        scannedConversationGroups: conversationGroups.length,
        groups,
      };
    },

    async acceptWelcomeDelivery(conversationId, deliveryId, after) {
      if (!CONVERSATION_ID_PATTERN.test(conversationId) || !DELIVERY_ID_PATTERN.test(deliveryId)) {
        throw new Error("Invalid MLS Welcome delivery identity");
      }
      const packageLock = await acquireMlsGroupLock(
        lockManager, accountPublicId, `welcome-delivery:${deliveryId}`,
      );
      let batchBytes: Uint8Array[] = [];
      let privateLease: DecryptedMlsState<PrivateKeyPackage> | null = null;
      let publicLease: DecryptedMlsState<KeyPackage> | null = null;
      let joinedGroupLock: MlsGroupLockLease | null = null;
      let markerPayload: Uint8Array | null = null;
      try {
        // Check the authenticated local commit marker before polling the server.
        // A successful server ACK removes this delivery from subsequent polls;
        // if its HTTP response was lost, polling first would hide the marker-based
        // recovery path even though the joined ClientState was already committed.
        const inboxRecords = await vault.listQueueRecords(masterKey, accountPublicId, "transport-inbox");
        let acceptedGroupRecordId: string | null = null;
        try {
          for (const record of inboxRecords) {
            if (!record.recordId.startsWith("inbox:")) continue;
            const marker = decodeMlsInboxRecord(record.payload);
            try {
              if (marker.header.deliveryId !== deliveryId) continue;
              if (marker.header.version !== 2 ||
                  marker.header.direction !== "inbound" ||
                  marker.header.status !== "processed" ||
                  !("messageKind" in marker.header) ||
                  marker.header.messageKind !== "newState" ||
                  marker.header.conversationId !== conversationId ||
                  marker.header.queueRecordId !== record.recordId ||
                  !record.recordId.startsWith(`inbox:${marker.header.groupRecordId}:`)) {
                throw new Error("MLS Welcome delivery ID collides with another inbox record");
              }
              if (acceptedGroupRecordId && acceptedGroupRecordId !== marker.header.groupRecordId) {
                throw new Error("MLS Welcome delivery ID appears in multiple group inbox records");
              }
              acceptedGroupRecordId = marker.header.groupRecordId;
            } finally {
              marker.applicationMessage?.fill(0);
              marker.authenticatedData.fill(0);
            }
          }
        } finally {
          for (const record of inboxRecords) record.payload.fill(0);
        }

        if (acceptedGroupRecordId) {
          const restored = await vault.loadClientState(masterKey, accountPublicId, acceptedGroupRecordId);
          if (!restored) throw new Error("MLS Welcome inbox marker exists without its committed group state");
          restored.dispose();
          // The original attempt commits and consumes its one-time KeyPackage pair
          // before sending the ACK. A retry therefore only needs to repeat the ACK.
          await transport.acknowledgeDelivery(conversationId, deliveryId);
          return acceptedGroupRecordId;
        }

        // No local commit marker exists, so the exact targeted Welcome must still
        // be available from the server and is required to perform the MLS join.
        const batch = await transport.pollDeliveries(conversationId, after, 50);
        batchBytes = batch.deliveries.map((delivery) => delivery.bytes);
        const delivery = batch.deliveries.find((item) => item.deliveryId === deliveryId);
        if (!delivery) throw new Error("MLS Welcome delivery was not found in the current inbox page");
        if (delivery.type !== "welcome" ||
            delivery.keyPackageId === null ||
            delivery.message.wireformat !== wireformats.mls_welcome ||
            !("welcome" in delivery.message) ||
            !Number.isSafeInteger(delivery.createdAt) ||
            delivery.createdAt < 0) {
          throw new Error("Requested MLS delivery is not a valid targeted Welcome");
        }

        privateLease = await vault.loadPrivateKeyPackage(
          masterKey, accountPublicId, mlsPrivateKeyPackageRecordId(delivery.keyPackageId),
        );
        publicLease = await vault.loadPublicKeyPackage(
          masterKey, accountPublicId, mlsPublicKeyPackageRecordId(delivery.keyPackageId),
        );
        if (!privateLease && !publicLease) {
          throw new MlsWelcomeKeyPackageNotFoundError();
        }
        if (!privateLease || !publicLease) {
          throw new Error("Local private/public KeyPackage pair for this Welcome is incomplete");
        }

        const credential = publicLease.value.leafNode.credential;
        if (!("identity" in credential) || !(credential.identity instanceof Uint8Array)) {
          throw new Error("Stored MLS KeyPackage has no Basic Credential identity");
        }
        let identity: unknown;
        try {
          identity = JSON.parse(new TextDecoder().decode(credential.identity));
        } catch {
          throw new Error("Stored MLS KeyPackage Credential identity is malformed");
        }
        const identityRecord = identity && typeof identity === "object" && !Array.isArray(identity)
          ? identity as Record<string, unknown> : null;
        const signingPublicKey = publicLease.value.leafNode.signaturePublicKey;
        const signingKeyBuffer = new ArrayBuffer(signingPublicKey.byteLength);
        new Uint8Array(signingKeyBuffer).set(signingPublicKey);
        const fingerprint = toBase64Url(new Uint8Array(
          await crypto.subtle.digest("SHA-256", signingKeyBuffer),
        ));
        if (!identityRecord ||
            identityRecord.version !== 1 ||
            identityRecord.accountPublicId !== accountPublicId ||
            identityRecord.deviceId !== session.deviceId ||
            identityRecord.signingKeyFingerprint !== session.fingerprint ||
            fingerprint !== session.fingerprint ||
            toBase64Url(signingPublicKey) !== toBase64Url(session.signatureKeyPair.publicKey)) {
          throw new Error("Stored MLS KeyPackage does not belong to the active registered device");
        }

        const nextState = await joinMlsGroup({
          context,
          welcome: delivery.message.welcome as Welcome,
          keyPackage: publicLease.value,
          privateKeys: privateLease.value,
        });
        const groupRecordId = mlsGroupRecordId(nextState.groupContext.groupId);
        joinedGroupLock = await acquireMlsGroupLock(lockManager, accountPublicId, groupRecordId);
        const existingGroup = await vault.loadClientState(masterKey, accountPublicId, groupRecordId);
        if (existingGroup) {
          // A fresh targeted Welcome is issued only for a device that is not
          // currently joined in this group. If this device has an old ClientState,
          // it belongs to a previous membership epoch (for example, the account
          // was removed and later invited back). Replace only the live group state.
          // Keep transport-inbox records so the old encrypted history remains
          // visible, but discard queued ciphertext from the obsolete epoch.
          existingGroup.dispose();
          const obsoleteOutbox = await vault.listQueueRecords(
            masterKey, accountPublicId, "transport-outbox",
          );
          try {
            const outboxPrefix = `outbox:${groupRecordId}:`;
            for (const record of obsoleteOutbox) {
              if (record.recordId.startsWith(outboxPrefix)) {
                await vault.remove(accountPublicId, record.recordId);
              }
            }
          } finally {
            for (const record of obsoleteOutbox) record.payload.fill(0);
          }
        }

        const queueRecordId = `inbox:${groupRecordId}:${deliveryId}`;
        markerPayload = encodeMlsInboxRecord({
          groupRecordId,
          queueRecordId,
          deliveryId,
          digest: delivery.digest,
          processedAt: Date.now(),
          messageKind: "newState",
          conversationId,
          createdAt: delivery.createdAt,
        }, null, new Uint8Array(0));
        await vault.saveClientStateWithQueueRecords(
          masterKey,
          accountPublicId,
          groupRecordId,
          nextState,
          [{ recordId: queueRecordId, kind: "transport-inbox", payload: markerPayload }],
        );
        const persisted = await vault.loadClientState(masterKey, accountPublicId, groupRecordId);
        if (!persisted) throw new Error("Joined MLS group state could not be restored");
        persisted.dispose();

        // The one-time local KeyPackage pair is consumed only after state+marker commit.
        await vault.remove(accountPublicId, mlsPrivateKeyPackageRecordId(delivery.keyPackageId));
        await vault.remove(accountPublicId, mlsPublicKeyPackageRecordId(delivery.keyPackageId));
        await transport.acknowledgeDelivery(conversationId, deliveryId);
        return groupRecordId;
      } finally {
        privateLease?.dispose();
        publicLease?.dispose();
        markerPayload?.fill(0);
        for (const bytes of batchBytes) bytes.fill(0);
        try {
          await joinedGroupLock?.release();
        } finally {
          await packageLock.release();
        }
      }
    },
  };
}
