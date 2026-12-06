import type { EncryptedEnvelope } from "../auth/validation.js";

const DATABASE_NAME = "sky-messenger-device-vault";
const DATABASE_VERSION = 1;
const STORE_NAME = "device-keys";

export interface DeviceKeyEnvelopeRecord {
  accountPublicId: string;
  envelope: EncryptedEnvelope;
}

export interface DeviceKeyStore {
  get(accountPublicId: string): Promise<DeviceKeyEnvelopeRecord | null>;
  put(record: DeviceKeyEnvelopeRecord): Promise<void>;
  remove(accountPublicId: string): Promise<void>;
}

function validAccountPublicId(value: unknown): value is string {
  return typeof value === "string" && /^(?:1|[0-9]{9})$/u.test(value);
}

function openDatabase(factory?: IDBFactory): Promise<IDBDatabase> {
  const indexedDb = factory ?? globalThis.indexedDB;
  if (!indexedDb) {
    return Promise.reject(new Error("IndexedDB is unavailable in this browser"));
  }

  return new Promise((resolve, reject) => {
    const request = indexedDb.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "accountPublicId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Unable to open device key storage"));
    request.onblocked = () => reject(new Error("Device key storage upgrade is blocked"));
  });
}

async function runStoreOperation<T>(
  factory: IDBFactory | undefined,
  mode: IDBTransactionMode,
  createRequest: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase(factory);

  return new Promise((resolve, reject) => {
    let result: T | undefined;
    let settled = false;
    const transaction = database.transaction(STORE_NAME, mode);

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      database.close();
      reject(error instanceof Error ? error : new Error("Device key storage failed"));
    };

    let request: IDBRequest<T>;
    try {
      request = createRequest(transaction.objectStore(STORE_NAME));
    } catch (error) {
      fail(error);
      return;
    }

    request.onsuccess = () => {
      result = request.result;
    };
    request.onerror = () => fail(request.error);
    transaction.onabort = () => fail(transaction.error);
    transaction.onerror = () => fail(transaction.error);
    transaction.oncomplete = () => {
      if (settled) return;
      settled = true;
      database.close();
      resolve(result as T);
    };
  });
}

/**
 * Stores only the AES-GCM envelope. Private signing-key bytes are never written
 * to IndexedDB in plaintext; the envelope is bound to the account master key.
 */
export function createIndexedDbDeviceKeyStore(factory?: IDBFactory): DeviceKeyStore {
  return {
    async get(accountPublicId) {
      if (!validAccountPublicId(accountPublicId)) {
        throw new Error("Invalid account public ID");
      }

      const value = await runStoreOperation<unknown>(
        factory,
        "readonly",
        (store) => store.get(accountPublicId),
      );
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;

      const record = value as Record<string, unknown>;
      if (
        record.accountPublicId !== accountPublicId ||
        !record.envelope ||
        typeof record.envelope !== "object" ||
        Array.isArray(record.envelope)
      ) {
        return null;
      }

      const envelope = record.envelope as Record<string, unknown>;
      if (
        envelope.version !== 1 ||
        typeof envelope.salt !== "string" ||
        typeof envelope.nonce !== "string" ||
        typeof envelope.ciphertext !== "string"
      ) {
        return null;
      }

      return {
        accountPublicId,
        envelope: envelope as unknown as EncryptedEnvelope,
      };
    },

    async put(record) {
      if (
        !record ||
        !validAccountPublicId(record.accountPublicId) ||
        !record.envelope ||
        record.envelope.version !== 1
      ) {
        throw new Error("Invalid encrypted device key record");
      }

      await runStoreOperation<IDBValidKey>(
        factory,
        "readwrite",
        (store) => store.put({
          accountPublicId: record.accountPublicId,
          envelope: record.envelope,
        }),
      );
    },

    async remove(accountPublicId) {
      if (!validAccountPublicId(accountPublicId)) {
        throw new Error("Invalid account public ID");
      }

      await runStoreOperation<undefined>(
        factory,
        "readwrite",
        (store) => store.delete(accountPublicId) as IDBRequest<undefined>,
      );
    },
  };
}
