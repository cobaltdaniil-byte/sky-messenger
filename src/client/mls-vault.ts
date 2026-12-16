import type { ClientState, KeyPackage, PrivateKeyPackage } from "ts-mls";
import {
  decryptMlsInvitationOperationBytes,
  decryptMlsPendingMessageDraftBytes,
  decryptMlsQueueBytes,
  encryptMlsInvitationOperationBytes,
  encryptMlsPendingMessageDraftBytes,
  encryptMlsQueueBytes,
} from "./key-envelopes.js";
import type { DecryptedMlsState } from "./mls-private-state.js";
import {
  decryptClientState,
  decryptPrivateKeyPackage,
  decryptPublicKeyPackage,
  encryptClientState,
  encryptPrivateKeyPackage,
  encryptPublicKeyPackage,
} from "./mls-private-state.js";
import {
  createIndexedDbMlsStateStore,
  type MlsStateStore,
} from "./mls-state-store.js";

const PENDING_DRAFT_CONVERSATION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function pendingMessageDraftRecordId(conversationId: string): string {
  if (!PENDING_DRAFT_CONVERSATION_ID_PATTERN.test(conversationId)) {
    throw new Error("Invalid MLS pending message draft conversation ID");
  }
  return "pending-message-draft:" + conversationId.toLowerCase();
}

export interface MlsQueueRecordInput {
  recordId: string;
  kind: "transport-outbox" | "transport-inbox";
  payload: Uint8Array;
}

export interface MlsInvitationOperationInput {
  recordId: string;
  payload: Uint8Array;
}

export interface MlsStateVault {
  savePrivateKeyPackage(
    masterKey: CryptoKey,
    accountPublicId: string,
    recordId: string,
    value: PrivateKeyPackage,
  ): Promise<void>;
  loadPrivateKeyPackage(
    masterKey: CryptoKey,
    accountPublicId: string,
    recordId: string,
  ): Promise<DecryptedMlsState<PrivateKeyPackage> | null>;
  saveKeyPackagePair(
    masterKey: CryptoKey,
    accountPublicId: string,
    privateRecordId: string,
    privatePackage: PrivateKeyPackage,
    publicRecordId: string,
    publicPackage: KeyPackage,
  ): Promise<void>;
  loadPublicKeyPackage(
    masterKey: CryptoKey,
    accountPublicId: string,
    recordId: string,
  ): Promise<DecryptedMlsState<KeyPackage> | null>;
  saveClientState(
    masterKey: CryptoKey,
    accountPublicId: string,
    recordId: string,
    value: ClientState,
  ): Promise<void>;
  loadClientState(
    masterKey: CryptoKey,
    accountPublicId: string,
    recordId: string,
  ): Promise<DecryptedMlsState<ClientState> | null>;
  /** Reads and decrypts all queue items of one direction for an account. */
  /** Lists opaque IDs of encrypted group-state records without decrypting them. */
  listClientStateRecordIds(accountPublicId: string): Promise<string[]>;
  listQueueRecords(
    masterKey: CryptoKey,
    accountPublicId: string,
    kind: "transport-outbox" | "transport-inbox",
  ): Promise<Array<{ recordId: string; payload: Uint8Array }>>;
  /** Reads and decrypts one account-bound transport queue item. */
  loadQueueRecord(
    masterKey: CryptoKey,
    accountPublicId: string,
    queueRecordId: string,
  ): Promise<{ kind: "transport-outbox" | "transport-inbox"; payload: Uint8Array } | null>;
  /** Atomically persists a new group epoch and one encrypted queue item. */
  saveClientStateWithQueueRecord(
    masterKey: CryptoKey,
    accountPublicId: string,
    groupRecordId: string,
    state: ClientState,
    queueRecordId: string,
    queueKind: "transport-outbox" | "transport-inbox",
    queuePayload: Uint8Array,
  ): Promise<void>;
  /** Atomically persists a new group epoch and a bounded set of encrypted queue items. */
  saveClientStateWithQueueRecords(
    masterKey: CryptoKey,
    accountPublicId: string,
    groupRecordId: string,
    state: ClientState,
    queueRecords: MlsQueueRecordInput[],
  ): Promise<void>;
  /** Atomically persists a new group epoch, Commit/Welcome outbox and committed invitation ledger entry. */
  saveClientStateWithQueueRecordsAndInvitationOperation(
    masterKey: CryptoKey,
    accountPublicId: string,
    groupRecordId: string,
    state: ClientState,
    queueRecords: MlsQueueRecordInput[],
    invitation: MlsInvitationOperationInput,
  ): Promise<void>;
  saveInvitationOperation(masterKey: CryptoKey, accountPublicId: string, recordId: string, payload: Uint8Array): Promise<void>;
  loadInvitationOperation(masterKey: CryptoKey, accountPublicId: string, recordId: string): Promise<Uint8Array | null>;
  listInvitationOperations(masterKey: CryptoKey, accountPublicId: string): Promise<Array<{ recordId: string; payload: Uint8Array }>>;
  savePendingMessageDraft(
    masterKey: CryptoKey,
    accountPublicId: string,
    conversationId: string,
    payload: Uint8Array,
  ): Promise<void>;
  loadPendingMessageDraft(
    masterKey: CryptoKey,
    accountPublicId: string,
    conversationId: string,
  ): Promise<Uint8Array | null>;
  removePendingMessageDraft(accountPublicId: string, conversationId: string): Promise<void>;
  remove(accountPublicId: string, recordId: string): Promise<void>;
}

/**
 * Coordinates encryption and IndexedDB persistence. Only encrypted envelopes
 * cross the store boundary; plaintext TLS encodings are wiped by the codec
 * helpers before these methods resolve.
 */
export function createMlsStateVault(
  store: MlsStateStore = createIndexedDbMlsStateStore(),
): MlsStateVault {
  async function saveStateWithQueueRecordsAndInvitationOperation(
    masterKey: CryptoKey,
    accountPublicId: string,
    groupRecordId: string,
    state: ClientState,
    queueRecords: MlsQueueRecordInput[],
    invitation: MlsInvitationOperationInput,
  ): Promise<void> {
    if (!Array.isArray(queueRecords) || queueRecords.length !== 2 ||
        queueRecords.some(record => !record ||
          (record.kind !== "transport-outbox" && record.kind !== "transport-inbox") ||
          typeof record.recordId !== "string" || record.recordId.length < 1 ||
          !(record.payload instanceof Uint8Array) || record.payload.byteLength === 0)) {
      throw new Error("MLS invitation commit must contain exactly two valid queue records");
    }
    if (!invitation || typeof invitation.recordId !== "string" || invitation.recordId.length < 1 ||
        !(invitation.payload instanceof Uint8Array) || invitation.payload.byteLength === 0) {
      throw new Error("Invalid MLS invitation operation record");
    }
    const ids = [groupRecordId, invitation.recordId, ...queueRecords.map(record => record.recordId)];
    if (new Set(ids).size !== ids.length) throw new Error("MLS invitation batch contains duplicate record IDs");
    const [stateEnvelope, ...otherEnvelopes] = await Promise.all([
      encryptClientState(masterKey, { accountPublicId, recordId: groupRecordId }, state),
      ...queueRecords.map(record => encryptMlsQueueBytes(masterKey,
        { accountPublicId, recordId: record.recordId }, record.payload)),
      encryptMlsInvitationOperationBytes(masterKey,
        { accountPublicId, recordId: invitation.recordId }, invitation.payload),
    ]);
    const invitationEnvelope = otherEnvelopes.pop()!;
    await store.putBatch([
      { accountPublicId, recordId: groupRecordId, kind: "client-state", envelope: stateEnvelope },
      ...queueRecords.map((record, index) => ({
        accountPublicId, recordId: record.recordId, kind: record.kind, envelope: otherEnvelopes[index]!,
      })),
      { accountPublicId, recordId: invitation.recordId, kind: "invitation-operation", envelope: invitationEnvelope },
    ]);
  }

  async function saveStateWithQueueRecords(
    masterKey: CryptoKey,
    accountPublicId: string,
    groupRecordId: string,
    state: ClientState,
    queueRecords: MlsQueueRecordInput[],
  ): Promise<void> {
    if (!Array.isArray(queueRecords) || queueRecords.length < 1 || queueRecords.length > 7) {
      throw new Error("MLS state batch must contain between 1 and 7 queue records");
    }
    const seen = new Set<string>();
    for (const record of queueRecords) {
      if (!record || (record.kind !== "transport-outbox" && record.kind !== "transport-inbox") ||
          typeof record.recordId !== "string" || record.recordId.length < 1 ||
          !(record.payload instanceof Uint8Array) || record.payload.byteLength === 0) {
        throw new Error("Invalid MLS transport queue record input");
      }
      if (seen.has(record.recordId)) throw new Error("Duplicate MLS transport queue record ID");
      seen.add(record.recordId);
    }
    const stateEnvelopePromise = encryptClientState(
      masterKey, { accountPublicId, recordId: groupRecordId }, state,
    );
    const queueEnvelopePromises = queueRecords.map(record =>
      encryptMlsQueueBytes(masterKey, { accountPublicId, recordId: record.recordId }, record.payload),
    );
    const [stateEnvelope, ...queueEnvelopes] = await Promise.all([
      stateEnvelopePromise, ...queueEnvelopePromises,
    ]);
    await store.putBatch([
      { accountPublicId, recordId: groupRecordId, kind: "client-state", envelope: stateEnvelope },
      ...queueRecords.map((record, index) => ({
        accountPublicId,
        recordId: record.recordId,
        kind: record.kind,
        envelope: queueEnvelopes[index]!,
      })),
    ]);
  }

  return {
    async savePrivateKeyPackage(masterKey, accountPublicId, recordId, value) {
      const binding = { accountPublicId, recordId };
      const envelope = await encryptPrivateKeyPackage(masterKey, binding, value);
      await store.put({
        accountPublicId,
        recordId,
        kind: "private-key-package",
        envelope,
      });
    },

    async loadPrivateKeyPackage(masterKey, accountPublicId, recordId) {
      const record = await store.get(accountPublicId, recordId);
      if (!record) return null;
      if (record.kind !== "private-key-package") {
        throw new Error("MLS state record has the wrong private-state kind");
      }
      return decryptPrivateKeyPackage(
        masterKey,
        { accountPublicId, recordId },
        record.envelope,
      );
    },

    async saveKeyPackagePair(masterKey, accountPublicId, privateRecordId, privatePackage, publicRecordId, publicPackage) {
      if (privateRecordId === publicRecordId) throw new Error("MLS KeyPackage pair requires distinct record IDs");
      const [privateEnvelope, publicEnvelope] = await Promise.all([
        encryptPrivateKeyPackage(masterKey, { accountPublicId, recordId: privateRecordId }, privatePackage),
        encryptPublicKeyPackage(masterKey, { accountPublicId, recordId: publicRecordId }, publicPackage),
      ]);
      await store.putBatch([
        { accountPublicId, recordId: privateRecordId, kind: "private-key-package", envelope: privateEnvelope },
        { accountPublicId, recordId: publicRecordId, kind: "public-key-package", envelope: publicEnvelope },
      ]);
    },

    async loadPublicKeyPackage(masterKey, accountPublicId, recordId) {
      const record = await store.get(accountPublicId, recordId);
      if (!record) return null;
      if (record.kind !== "public-key-package") {
        throw new Error("MLS state record has the wrong public KeyPackage kind");
      }
      return decryptPublicKeyPackage(masterKey, { accountPublicId, recordId }, record.envelope);
    },

    async saveClientState(masterKey, accountPublicId, recordId, value) {
      const binding = { accountPublicId, recordId };
      const envelope = await encryptClientState(masterKey, binding, value);
      await store.put({
        accountPublicId,
        recordId,
        kind: "client-state",
        envelope,
      });
    },

    async loadClientState(masterKey, accountPublicId, recordId) {
      const record = await store.get(accountPublicId, recordId);
      if (!record) return null;
      if (record.kind !== "client-state") {
        throw new Error("MLS state record has the wrong private-state kind");
      }
      return decryptClientState(
        masterKey,
        { accountPublicId, recordId },
        record.envelope,
      );
    },

    async listClientStateRecordIds(accountPublicId) {
      const records = await store.listByAccount(accountPublicId);
      return records.filter((record) => record.kind === "client-state").map((record) => record.recordId);
    },

    async listQueueRecords(masterKey, accountPublicId, kind) {
      const records = await store.listByAccount(accountPublicId);
      const decrypted: Array<{ recordId: string; payload: Uint8Array }> = [];
      try {
        for (const record of records) {
          if (record.kind !== kind) continue;
          const payload = await decryptMlsQueueBytes(masterKey, { accountPublicId, recordId: record.recordId }, record.envelope);
          decrypted.push({ recordId: record.recordId, payload });
        }
        return decrypted;
      } catch (error) {
        for (const record of decrypted) record.payload.fill(0);
        throw error;
      }
    },
    async saveClientStateWithQueueRecordsAndInvitationOperation(masterKey, accountPublicId, groupRecordId, state, queueRecords, invitation) {
      await saveStateWithQueueRecordsAndInvitationOperation(masterKey, accountPublicId, groupRecordId, state, queueRecords, invitation);
    },

    async savePendingMessageDraft(masterKey, accountPublicId, conversationId, payload) {
      const recordId = pendingMessageDraftRecordId(conversationId);
      const envelope = await encryptMlsPendingMessageDraftBytes(
        masterKey, { accountPublicId, recordId }, payload,
      );
      await store.put({
        accountPublicId,
        recordId,
        kind: "pending-message-draft",
        envelope,
      });
    },

    async loadPendingMessageDraft(masterKey, accountPublicId, conversationId) {
      const recordId = pendingMessageDraftRecordId(conversationId);
      const record = await store.get(accountPublicId, recordId);
      if (!record) return null;
      if (record.kind !== "pending-message-draft") {
        throw new Error("MLS state record has the wrong pending-draft kind");
      }
      return decryptMlsPendingMessageDraftBytes(
        masterKey, { accountPublicId, recordId }, record.envelope,
      );
    },

    removePendingMessageDraft(accountPublicId, conversationId) {
      return store.remove(accountPublicId, pendingMessageDraftRecordId(conversationId));
    },

    async saveInvitationOperation(masterKey, accountPublicId, recordId, payload) {
      if (!(payload instanceof Uint8Array) || payload.byteLength === 0) throw new Error("Invalid MLS invitation operation payload");
      const envelope = await encryptMlsInvitationOperationBytes(masterKey, { accountPublicId, recordId }, payload);
      await store.put({ accountPublicId, recordId, kind: "invitation-operation", envelope });
    },

    async loadInvitationOperation(masterKey, accountPublicId, recordId) {
      const record = await store.get(accountPublicId, recordId);
      if (!record) return null;
      if (record.kind !== "invitation-operation") throw new Error("MLS state record has the wrong invitation-operation kind");
      return decryptMlsInvitationOperationBytes(masterKey, { accountPublicId, recordId }, record.envelope);
    },

    async listInvitationOperations(masterKey, accountPublicId) {
      const records = await store.listByAccount(accountPublicId);
      const decrypted = [];
      try {
        for (const record of records) {
          if (record.kind !== "invitation-operation") continue;
          const payload = await decryptMlsInvitationOperationBytes(masterKey,
            { accountPublicId, recordId: record.recordId }, record.envelope);
          decrypted.push({ recordId: record.recordId, payload });
        }
        return decrypted;
      } catch (error) {
        for (const record of decrypted) record.payload.fill(0);
        throw error;
      }
    },

    async loadQueueRecord(masterKey, accountPublicId, queueRecordId) {
      const record = await store.get(accountPublicId, queueRecordId);
      if (!record) return null;
      if (record.kind !== "transport-outbox" && record.kind !== "transport-inbox") {
        throw new Error("MLS queue record has the wrong record kind");
      }
      const payload = await decryptMlsQueueBytes(
        masterKey,
        { accountPublicId, recordId: queueRecordId },
        record.envelope,
      );
      return { kind: record.kind, payload };
    },

    async saveClientStateWithQueueRecord(masterKey, accountPublicId, groupRecordId, state, queueRecordId, queueKind, queuePayload) {
      await saveStateWithQueueRecords(masterKey, accountPublicId, groupRecordId, state, [
        { recordId: queueRecordId, kind: queueKind, payload: queuePayload },
      ]);
    },

    async saveClientStateWithQueueRecords(masterKey, accountPublicId, groupRecordId, state, queueRecords) {
      await saveStateWithQueueRecords(masterKey, accountPublicId, groupRecordId, state, queueRecords);
    },

    remove(accountPublicId, recordId) {
      return store.remove(accountPublicId, recordId);
    },
  };
}

export const mlsStateVault = createMlsStateVault();
