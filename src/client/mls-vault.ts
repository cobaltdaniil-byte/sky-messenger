import type { ClientState, PrivateKeyPackage } from "ts-mls";
import { decryptMlsQueueBytes, encryptMlsQueueBytes } from "./key-envelopes.js";
import type { DecryptedMlsState } from "./mls-private-state.js";
import {
  decryptClientState,
  decryptPrivateKeyPackage,
  encryptClientState,
  encryptPrivateKeyPackage,
} from "./mls-private-state.js";
import {
  createIndexedDbMlsStateStore,
  type MlsStateStore,
} from "./mls-state-store.js";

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
  /** Atomically persists a new group epoch and its encrypted transport queue item. */
  saveClientStateWithQueueRecord(
    masterKey: CryptoKey,
    accountPublicId: string,
    groupRecordId: string,
    state: ClientState,
    queueRecordId: string,
    queueKind: "transport-outbox" | "transport-inbox",
    queuePayload: Uint8Array,
  ): Promise<void>;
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
      if (queueKind !== "transport-outbox" && queueKind !== "transport-inbox") {
        throw new Error("Invalid MLS transport queue direction");
      }
      const stateBinding = { accountPublicId, recordId: groupRecordId };
      const queueBinding = { accountPublicId, recordId: queueRecordId };
      const [stateEnvelope, queueEnvelope] = await Promise.all([
        encryptClientState(masterKey, stateBinding, state),
        encryptMlsQueueBytes(masterKey, queueBinding, queuePayload),
      ]);
      await store.putBatch([
        { accountPublicId, recordId: groupRecordId, kind: "client-state", envelope: stateEnvelope },
        { accountPublicId, recordId: queueRecordId, kind: queueKind, envelope: queueEnvelope },
      ]);
    },

    remove(accountPublicId, recordId) {
      return store.remove(accountPublicId, recordId);
    },
  };
}

export const mlsStateVault = createMlsStateVault();
