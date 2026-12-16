import type { EncryptedEnvelope } from "../auth/validation.js";

const DATABASE_NAME = "sky-messenger-mls-state-vault";
const DATABASE_VERSION = 1;
const STORE_NAME = "mls-records";
const MAX_CIPHERTEXT_CHARS = 5_600_000;

export type MlsStateRecordKind = "private-key-package" | "public-key-package" | "client-state" | "transport-outbox" | "transport-inbox" | "invitation-operation" | "pending-message-draft";

export interface MlsStateRecord {
  accountPublicId: string;
  recordId: string;
  kind: MlsStateRecordKind;
  envelope: EncryptedEnvelope;
}

export interface MlsStateStore {
  get(accountPublicId: string, recordId: string): Promise<MlsStateRecord | null>;
  listByAccount(accountPublicId: string): Promise<MlsStateRecord[]>;
  put(record: MlsStateRecord): Promise<void>;
  /** Atomically writes a bounded set of encrypted records in one IndexedDB transaction. */
  putBatch(records: MlsStateRecord[]): Promise<void>;
  remove(accountPublicId: string, recordId: string): Promise<void>;
}

function isAccountPublicId(value: unknown): value is string {
  return typeof value === "string" && /^(?:1|[0-9]{9})$/u.test(value);
}

function isRecordId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,256}$/u.test(value);
}

function isRecordKind(value: unknown): value is MlsStateRecordKind {
  return value === "private-key-package" || value === "public-key-package" || value === "client-state" || value === "transport-outbox" || value === "transport-inbox" || value === "invitation-operation" || value === "pending-message-draft";
}

function isMlsEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const envelope = value as Record<string, unknown>;
  return (
    envelope.version === 1 &&
    typeof envelope.salt === "string" &&
    /^[A-Za-z0-9_-]{22}$/u.test(envelope.salt) &&
    typeof envelope.nonce === "string" &&
    /^[A-Za-z0-9_-]{16}$/u.test(envelope.nonce) &&
    typeof envelope.ciphertext === "string" &&
    /^[A-Za-z0-9_-]{22,5600000}$/u.test(envelope.ciphertext)
  );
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
        const store = database.createObjectStore(STORE_NAME, {
          keyPath: ["accountPublicId", "recordId"],
        });
        store.createIndex("by-account", "accountPublicId", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Unable to open MLS state storage"));
    request.onblocked = () => reject(new Error("MLS state storage upgrade is blocked"));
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
      reject(error instanceof Error ? error : new Error("MLS state storage failed"));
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


async function runStoreBatch(
  factory: IDBFactory | undefined,
  records: MlsStateRecord[],
): Promise<void> {
  const database = await openDatabase(factory);
  return new Promise((resolve, reject) => {
    let settled = false;
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      database.close();
      if (error) reject(error instanceof Error ? error : new Error("MLS state batch write failed"));
      else resolve();
    };
    transaction.onabort = () => finish(transaction.error);
    transaction.onerror = () => finish(transaction.error);
    transaction.oncomplete = () => finish();
    try {
      const store = transaction.objectStore(STORE_NAME);
      for (const record of records) {
        store.put({
          accountPublicId: record.accountPublicId,
          recordId: record.recordId,
          kind: record.kind,
          envelope: record.envelope,
        });
      }
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      finish(error);
    }
  });
}

function validateRecord(record: MlsStateRecord): void {
  if (
    !record ||
    !isAccountPublicId(record.accountPublicId) ||
    !isRecordId(record.recordId) ||
    !isRecordKind(record.kind) ||
    !isMlsEnvelope(record.envelope)
  ) {
    throw new Error("Invalid encrypted MLS state record");
  }
}

/**
 * Persists MLS secrets only as account-bound AES-GCM envelopes. Public record
 * IDs and kinds are IndexedDB metadata; the encryption layer authenticates
 * both accountPublicId and recordId as HKDF info and AES-GCM associated data.
 */
export function createIndexedDbMlsStateStore(factory?: IDBFactory): MlsStateStore {
  return {
    async get(accountPublicId, recordId) {
      if (!isAccountPublicId(accountPublicId) || !isRecordId(recordId)) {
        throw new Error("Invalid MLS state record key");
      }

      const value = await runStoreOperation<unknown>(
        factory,
        "readonly",
        (store) => store.get([accountPublicId, recordId]),
      );
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;

      const record = value as Record<string, unknown>;
      if (
        record.accountPublicId !== accountPublicId ||
        record.recordId !== recordId ||
        !isRecordKind(record.kind) ||
        !isMlsEnvelope(record.envelope)
      ) {
        return null;
      }

      return {
        accountPublicId,
        recordId,
        kind: record.kind,
        envelope: record.envelope,
      };
    },

    async listByAccount(accountPublicId) {
      if (!isAccountPublicId(accountPublicId)) throw new Error("Invalid MLS account ID");
      const values = await runStoreOperation<MlsStateRecord[]>(
        factory,
        "readonly",
        (objectStore) => objectStore.index("by-account").getAll(accountPublicId),
      );
      if (!Array.isArray(values)) throw new Error("MLS account record listing is malformed");
      const records: MlsStateRecord[] = [];
      for (const value of values) {
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("MLS account record listing contains an invalid record");
        const record = value as MlsStateRecord;
        validateRecord(record);
        if (record.accountPublicId !== accountPublicId) throw new Error("MLS account record index returned a foreign account record");
        records.push({ accountPublicId: record.accountPublicId, recordId: record.recordId, kind: record.kind, envelope: record.envelope });
      }
      return records;
    },
    async put(record) {
      validateRecord(record);
      await runStoreOperation<IDBValidKey>(
        factory,
        "readwrite",
        (store) => store.put({
          accountPublicId: record.accountPublicId,
          recordId: record.recordId,
          kind: record.kind,
          envelope: record.envelope,
        }),
      );
    },

    async putBatch(records) {
      if (!Array.isArray(records) || records.length < 1 || records.length > 8) {
        throw new Error("MLS state batch must contain between 1 and 8 records");
      }
      for (const record of records) validateRecord(record);
      const keys = records.map((record) => `${record.accountPublicId}:${record.recordId}`);
      if (new Set(keys).size !== keys.length) {
        throw new Error("MLS state batch contains duplicate record keys");
      }
      await runStoreBatch(factory, records);
    },

    async remove(accountPublicId, recordId) {
      if (!isAccountPublicId(accountPublicId) || !isRecordId(recordId)) {
        throw new Error("Invalid MLS state record key");
      }

      await runStoreOperation<undefined>(
        factory,
        "readwrite",
        (store) => store.delete([accountPublicId, recordId]) as IDBRequest<undefined>,
      );
    },
  };
}
