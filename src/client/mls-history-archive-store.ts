import type { EncryptedEnvelope } from "../auth/validation.js";
import {
  decodeMlsHistoryBackupBase64Url,
  encodeMlsHistoryBackupManifest,
  type MlsHistoryBackupManifest,
} from "../mls/history-backup-protocol.js";

const DATABASE_NAME = "sky-messenger-mls-history-archive";
const DATABASE_VERSION = 2;
const STORE_NAME = "active-snapshots";
const PENDING_STORE_NAME = "pending-uploads";
const MAX_CIPHERTEXT_CHARS = 11_200_000;
const ACCOUNT_ID_PATTERN = /^(?:1|[0-9]{9})$/u;
const SNAPSHOT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export interface MlsHistoryArchiveSnapshot {
  accountPublicId: string;
  snapshotId: string;
  revision: number;
  createdAt: number;
  envelope: EncryptedEnvelope;
}

export interface MlsHistoryPendingUpload {
  accountPublicId: string;
  createdAt: number;
  manifest: MlsHistoryBackupManifest;
  signature: string;
  envelope: EncryptedEnvelope;
}

export interface MlsHistoryPendingUploadStore {
  getPendingUpload(accountPublicId: string): Promise<MlsHistoryPendingUpload | null>;
  putPendingUpload(upload: MlsHistoryPendingUpload): Promise<boolean>;
  removePendingUpload(accountPublicId: string, snapshotId: string): Promise<boolean>;
}

export interface MlsHistoryArchiveStore extends MlsHistoryPendingUploadStore {
  getActive(accountPublicId: string): Promise<MlsHistoryArchiveSnapshot | null>;
  /** Atomically replaces the active snapshot only when the expected revision matches. */
  compareAndSwap(
    snapshot: MlsHistoryArchiveSnapshot,
    expectedRevision: number | null,
  ): Promise<boolean>;
  /** Removes the active snapshot only when its revision still matches. */
  removeActive(accountPublicId: string, expectedRevision: number): Promise<boolean>;
}

function isSafeInteger(value: unknown, minimum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
}

function isEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const envelope = value as Record<string, unknown>;
  return envelope.version === 1 &&
    typeof envelope.salt === "string" && /^[A-Za-z0-9_-]{22}$/u.test(envelope.salt) &&
    typeof envelope.nonce === "string" && /^[A-Za-z0-9_-]{16}$/u.test(envelope.nonce) &&
    typeof envelope.ciphertext === "string" &&
    /^[A-Za-z0-9_-]{22,11200000}$/u.test(envelope.ciphertext);
}

function validateAccountId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !ACCOUNT_ID_PATTERN.test(value)) {
    throw new Error("Invalid MLS history archive account ID");
  }
}

function validateSnapshot(value: unknown): asserts value is MlsHistoryArchiveSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid MLS history archive snapshot");
  }
  const snapshot = value as Record<string, unknown>;
  if (Object.keys(snapshot).sort().join(",") !== "accountPublicId,createdAt,envelope,revision,snapshotId" ||
      typeof snapshot.accountPublicId !== "string" || !ACCOUNT_ID_PATTERN.test(snapshot.accountPublicId) ||
      typeof snapshot.snapshotId !== "string" || !SNAPSHOT_ID_PATTERN.test(snapshot.snapshotId) ||
      !isSafeInteger(snapshot.revision, 1) ||
      !isSafeInteger(snapshot.createdAt, 0) ||
      !isEnvelope(snapshot.envelope)) {
    throw new Error("Malformed MLS history archive snapshot metadata or ciphertext envelope");
  }
}
function validatePendingUpload(value: unknown): asserts value is MlsHistoryPendingUpload {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid MLS history pending upload");
  }
  const upload = value as Record<string, unknown>;
  if (Object.keys(upload).sort().join(",") !== "accountPublicId,createdAt,envelope,manifest,signature" ||
      typeof upload.accountPublicId !== "string" || !ACCOUNT_ID_PATTERN.test(upload.accountPublicId) ||
      !isSafeInteger(upload.createdAt, 0) ||
      typeof upload.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/u.test(upload.signature) ||
      !isEnvelope(upload.envelope) ||
      !upload.manifest || typeof upload.manifest !== "object" || Array.isArray(upload.manifest)) {
    throw new Error("Malformed MLS history pending upload metadata");
  }
  const manifest = upload.manifest as MlsHistoryBackupManifest;
  let canonical: Uint8Array | null = null;
  let ciphertext: Uint8Array | null = null;
  try {
    canonical = encodeMlsHistoryBackupManifest(manifest);
    if (manifest.accountPublicId !== upload.accountPublicId ||
        upload.envelope.salt !== manifest.salt ||
        upload.envelope.nonce !== manifest.nonce) {
      throw new Error("MLS history pending upload context does not match its encrypted envelope");
    }
    ciphertext = decodeMlsHistoryBackupBase64Url(upload.envelope.ciphertext, manifest.totalBytes);
    if (!ciphertext) throw new Error("MLS history pending upload ciphertext length is invalid");
  } catch {
    throw new Error("Malformed MLS history pending upload manifest or ciphertext");
  } finally {
    canonical?.fill(0);
    ciphertext?.fill(0);
  }
}


/**
 * Stores only opaque encrypted snapshots in a dedicated IndexedDB database.
 * The account key maps to one active revision, so CAS updates and removal are
 * serialized by IndexedDB readwrite transactions. No MLS ClientState is stored
 * in this database.
 */
export function createIndexedDbMlsHistoryArchiveStore(
  factory?: IDBFactory,
): MlsHistoryArchiveStore {
  function openDatabase(): Promise<IDBDatabase> {
    const indexedDb = factory ?? globalThis.indexedDB;
    if (!indexedDb) return Promise.reject(new Error("IndexedDB is unavailable in this browser"));
    return new Promise((resolve, reject) => {
      const request = indexedDb.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) {
          database.createObjectStore(STORE_NAME, { keyPath: "accountPublicId" });
        }
        if (!database.objectStoreNames.contains(PENDING_STORE_NAME)) {
          database.createObjectStore(PENDING_STORE_NAME, { keyPath: "accountPublicId" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("Unable to open MLS history archive storage"));
      request.onblocked = () => reject(new Error("MLS history archive storage upgrade is blocked"));
    });
  }

  return {
    async getActive(accountPublicId) {
      validateAccountId(accountPublicId);
      const database = await openDatabase();
      return new Promise((resolve, reject) => {
        let settled = false;
        let result: MlsHistoryArchiveSnapshot | null = null;
        const transaction = database.transaction(STORE_NAME, "readonly");
        const finish = (error?: unknown) => {
          if (settled) return;
          settled = true;
          database.close();
          if (error) reject(error instanceof Error ? error : new Error("MLS history archive read failed"));
          else resolve(result);
        };
        transaction.onabort = () => finish(transaction.error);
        transaction.onerror = () => finish(transaction.error);
        transaction.oncomplete = () => finish();
        const request = transaction.objectStore(STORE_NAME).get(accountPublicId);
        request.onsuccess = () => {
          const value = request.result;
          if (value === undefined) return;
          try {
            validateSnapshot(value);
            if (value.accountPublicId !== accountPublicId) {
              throw new Error("MLS history archive account key does not match its stored snapshot");
            }
            result = {
              accountPublicId: value.accountPublicId,
              snapshotId: value.snapshotId,
              revision: value.revision,
              createdAt: value.createdAt,
              envelope: {
                version: value.envelope.version,
                salt: value.envelope.salt,
                nonce: value.envelope.nonce,
                ciphertext: value.envelope.ciphertext,
              },
            };
          } catch (error) {
            try { transaction.abort(); } catch { /* transaction may already be inactive */ }
            finish(error);
          }
        };
        request.onerror = () => finish(request.error);
      });
    },

    async compareAndSwap(snapshot, expectedRevision) {
      validateSnapshot(snapshot);
      if (expectedRevision !== null && !isSafeInteger(expectedRevision, 1)) {
        throw new Error("Invalid expected MLS history archive revision");
      }
      if (snapshot.revision <= (expectedRevision ?? 0)) {
        throw new Error("MLS history archive revision must advance beyond the cached revision");
      }

      const database = await openDatabase();
      return new Promise((resolve, reject) => {
        let settled = false;
        let applied = false;
        const transaction = database.transaction(STORE_NAME, "readwrite");
        const finish = (error?: unknown) => {
          if (settled) return;
          settled = true;
          database.close();
          if (error) reject(error instanceof Error ? error : new Error("MLS history archive update failed"));
          else resolve(applied);
        };
        transaction.onabort = () => finish(transaction.error);
        transaction.onerror = () => finish(transaction.error);
        transaction.oncomplete = () => finish();
        const store = transaction.objectStore(STORE_NAME);
        const request = store.get(snapshot.accountPublicId);
        request.onsuccess = () => {
          try {
            const current = request.result as unknown;
            if (current === undefined) {
              if (expectedRevision !== null) return;
            } else {
              validateSnapshot(current);
              if (current.accountPublicId !== snapshot.accountPublicId) {
                throw new Error("MLS history archive account key does not match its stored snapshot");
              }
              if (expectedRevision === null || current.revision !== expectedRevision) return;
            }
            const put = store.put({
              accountPublicId: snapshot.accountPublicId,
              snapshotId: snapshot.snapshotId,
              revision: snapshot.revision,
              createdAt: snapshot.createdAt,
              envelope: snapshot.envelope,
            });
            put.onsuccess = () => { applied = true; };
            put.onerror = () => {
              try { transaction.abort(); } catch { /* transaction may already be inactive */ }
              finish(put.error);
            };
          } catch (error) {
            try { transaction.abort(); } catch { /* transaction may already be inactive */ }
            finish(error);
          }
        };
        request.onerror = () => finish(request.error);
      });
    },

    async getPendingUpload(accountPublicId) {
      validateAccountId(accountPublicId);
      const database = await openDatabase();
      return new Promise((resolve, reject) => {
        let settled = false;
        let result: MlsHistoryPendingUpload | null = null;
        const transaction = database.transaction(PENDING_STORE_NAME, "readonly");
        const finish = (error?: unknown) => {
          if (settled) return;
          settled = true;
          database.close();
          if (error) reject(error instanceof Error ? error : new Error("MLS pending upload read failed"));
          else resolve(result);
        };
        transaction.onabort = () => finish(transaction.error);
        transaction.onerror = () => finish(transaction.error);
        transaction.oncomplete = () => finish();
        const request = transaction.objectStore(PENDING_STORE_NAME).get(accountPublicId);
        request.onsuccess = () => {
          const value = request.result;
          if (value === undefined) return;
          try {
            validatePendingUpload(value);
            if (value.accountPublicId !== accountPublicId) {
              throw new Error("MLS pending upload account key does not match its record");
            }
            result = {
              accountPublicId: value.accountPublicId,
              createdAt: value.createdAt,
              manifest: { ...value.manifest },
              signature: value.signature,
              envelope: {
                version: value.envelope.version,
                salt: value.envelope.salt,
                nonce: value.envelope.nonce,
                ciphertext: value.envelope.ciphertext,
              },
            };
          } catch (error) {
            try { transaction.abort(); } catch { /* transaction may already be inactive */ }
            finish(error);
          }
        };
        request.onerror = () => finish(request.error);
      });
    },

    async putPendingUpload(upload) {
      validatePendingUpload(upload);
      const database = await openDatabase();
      return new Promise((resolve, reject) => {
        let settled = false;
        let applied = false;
        const transaction = database.transaction(PENDING_STORE_NAME, "readwrite");
        const finish = (error?: unknown) => {
          if (settled) return;
          settled = true;
          database.close();
          if (error) reject(error instanceof Error ? error : new Error("MLS pending upload write failed"));
          else resolve(applied);
        };
        transaction.onabort = () => finish(transaction.error);
        transaction.onerror = () => finish(transaction.error);
        transaction.oncomplete = () => finish();
        const pendingStore = transaction.objectStore(PENDING_STORE_NAME);
        const request = pendingStore.get(upload.accountPublicId);
        request.onsuccess = () => {
          try {
            const current = request.result as unknown;
            if (current !== undefined) {
              validatePendingUpload(current);
              if (current.manifest.snapshotId !== upload.manifest.snapshotId) return;
              if (JSON.stringify(current) !== JSON.stringify(upload)) {
                throw new Error("MLS pending upload snapshot ID is already bound to different encrypted data");
              }
              applied = true;
              return;
            }
            const put = pendingStore.put({
              accountPublicId: upload.accountPublicId,
              createdAt: upload.createdAt,
              manifest: { ...upload.manifest },
              signature: upload.signature,
              envelope: { ...upload.envelope },
            });
            put.onsuccess = () => { applied = true; };
            put.onerror = () => {
              try { transaction.abort(); } catch { /* transaction may already be inactive */ }
              finish(put.error);
            };
          } catch (error) {
            try { transaction.abort(); } catch { /* transaction may already be inactive */ }
            finish(error);
          }
        };
        request.onerror = () => finish(request.error);
      });
    },

    async removePendingUpload(accountPublicId, snapshotId) {
      validateAccountId(accountPublicId);
      if (typeof snapshotId !== "string" || !SNAPSHOT_ID_PATTERN.test(snapshotId)) {
        throw new Error("Invalid MLS history pending snapshot ID");
      }
      const database = await openDatabase();
      return new Promise((resolve, reject) => {
        let settled = false;
        let removed = false;
        const transaction = database.transaction(PENDING_STORE_NAME, "readwrite");
        const finish = (error?: unknown) => {
          if (settled) return;
          settled = true;
          database.close();
          if (error) reject(error instanceof Error ? error : new Error("MLS pending upload removal failed"));
          else resolve(removed);
        };
        transaction.onabort = () => finish(transaction.error);
        transaction.onerror = () => finish(transaction.error);
        transaction.oncomplete = () => finish();
        const pendingStore = transaction.objectStore(PENDING_STORE_NAME);
        const request = pendingStore.get(accountPublicId);
        request.onsuccess = () => {
          try {
            const current = request.result as unknown;
            if (current === undefined) return;
            validatePendingUpload(current);
            if (current.manifest.snapshotId !== snapshotId) return;
            const deletion = pendingStore.delete(accountPublicId);
            deletion.onsuccess = () => { removed = true; };
            deletion.onerror = () => {
              try { transaction.abort(); } catch { /* transaction may already be inactive */ }
              finish(deletion.error);
            };
          } catch (error) {
            try { transaction.abort(); } catch { /* transaction may already be inactive */ }
            finish(error);
          }
        };
        request.onerror = () => finish(request.error);
      });
    },

    async removeActive(accountPublicId, expectedRevision) {
      validateAccountId(accountPublicId);
      if (!isSafeInteger(expectedRevision, 1)) {
        throw new Error("Invalid expected MLS history archive revision");
      }
      const database = await openDatabase();
      return new Promise((resolve, reject) => {
        let settled = false;
        let removed = false;
        const transaction = database.transaction(STORE_NAME, "readwrite");
        const finish = (error?: unknown) => {
          if (settled) return;
          settled = true;
          database.close();
          if (error) reject(error instanceof Error ? error : new Error("MLS history archive removal failed"));
          else resolve(removed);
        };
        transaction.onabort = () => finish(transaction.error);
        transaction.onerror = () => finish(transaction.error);
        transaction.oncomplete = () => finish();
        const store = transaction.objectStore(STORE_NAME);
        const request = store.get(accountPublicId);
        request.onsuccess = () => {
          try {
            const current = request.result as unknown;
            if (current === undefined) return;
            validateSnapshot(current);
            if (current.accountPublicId !== accountPublicId) {
              throw new Error("MLS history archive account key does not match its stored snapshot");
            }
            if (current.revision !== expectedRevision) return;
            const deletion = store.delete(accountPublicId);
            deletion.onsuccess = () => { removed = true; };
            deletion.onerror = () => {
              try { transaction.abort(); } catch { /* transaction may already be inactive */ }
              finish(deletion.error);
            };
          } catch (error) {
            try { transaction.abort(); } catch { /* transaction may already be inactive */ }
            finish(error);
          }
        };
        request.onerror = () => finish(request.error);
      });
    },
  };
}
