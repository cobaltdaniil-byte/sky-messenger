import type { EncryptedEnvelope } from "../auth/validation.js";

const DATABASE_NAME = "sky-messenger-account-key-vault";
const DATABASE_VERSION = 1;
const STORE_NAME = "account-keys";

export interface AccountKeyRecord {
  accountPublicId: string;
  masterKey: CryptoKey;
  proof: EncryptedEnvelope;
  savedAt: number;
}

export interface AccountKeyStore {
  get(accountPublicId: string): Promise<AccountKeyRecord | null>;
  put(record: AccountKeyRecord): Promise<void>;
  remove(accountPublicId: string): Promise<void>;
}

function validAccountPublicId(value: unknown): value is string {
  return typeof value === "string" && /^(?:1|[0-9]{9})$/u.test(value);
}

function isNonExtractableAccountMasterKey(value: unknown): value is CryptoKey {
  if (!value || typeof value !== "object") return false;
  const key = value as CryptoKey;
  const algorithm = key.algorithm as KeyAlgorithm | undefined;
  return key.type === "secret" &&
    key.extractable === false &&
    algorithm?.name === "HKDF" &&
    Array.isArray(key.usages) &&
    key.usages.length === 1 &&
    key.usages[0] === "deriveKey";
}

function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const envelope = value as Record<string, unknown>;
  return envelope.version === 1 &&
    typeof envelope.salt === "string" &&
    envelope.salt.length <= 64 &&
    typeof envelope.nonce === "string" &&
    envelope.nonce.length <= 64 &&
    typeof envelope.ciphertext === "string" &&
    envelope.ciphertext.length >= 16 &&
    envelope.ciphertext.length <= 512;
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
    request.onerror = () => reject(request.error ?? new Error("Unable to open account key storage"));
    request.onblocked = () => reject(new Error("Account key storage upgrade is blocked"));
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
      reject(error instanceof Error ? error : new Error("Account key storage failed"));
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
 * Persists only a structured-cloneable, non-extractable HKDF CryptoKey and a
 * purpose-bound encrypted self-check. Passwords and recovery phrases are never
 * accepted by this storage layer.
 */
export function createIndexedDbAccountKeyStore(factory?: IDBFactory): AccountKeyStore {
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
        !isNonExtractableAccountMasterKey(record.masterKey) ||
        !isEncryptedEnvelope(record.proof) ||
        typeof record.savedAt !== "number" ||
        !Number.isSafeInteger(record.savedAt) ||
        record.savedAt <= 0
      ) {
        return null;
      }

      return {
        accountPublicId,
        masterKey: record.masterKey,
        proof: record.proof,
        savedAt: record.savedAt,
      };
    },

    async put(record) {
      if (
        !record ||
        !validAccountPublicId(record.accountPublicId) ||
        !isNonExtractableAccountMasterKey(record.masterKey) ||
        !isEncryptedEnvelope(record.proof) ||
        !Number.isSafeInteger(record.savedAt) ||
        record.savedAt <= 0
      ) {
        throw new Error("Invalid remembered account key record");
      }

      await runStoreOperation<IDBValidKey>(
        factory,
        "readwrite",
        (store) => store.put({
          accountPublicId: record.accountPublicId,
          masterKey: record.masterKey,
          proof: record.proof,
          savedAt: record.savedAt,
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
