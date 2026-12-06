import type { ClientState, PrivateKeyPackage } from "ts-mls";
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

    remove(accountPublicId, recordId) {
      return store.remove(accountPublicId, recordId);
    },
  };
}

export const mlsStateVault = createMlsStateVault();
