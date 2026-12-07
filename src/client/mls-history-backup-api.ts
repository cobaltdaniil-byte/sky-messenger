import { toBase64Url } from "../auth/encoding.js";
import type { EncryptedEnvelope } from "../auth/validation.js";
import type { ActiveDeviceSession } from "./device-registration.js";
import {
  createEncryptedMlsHistoryBackupFromVault,
  restoreEncryptedMlsHistoryBackup,
  type MlsHistoryArchiveRecord,
} from "./mls-history-backup.js";
import type { MlsStateVault } from "./mls-vault.js";
import {
  decodeMlsHistoryBackupBase64Url,
  encodeMlsHistoryBackupBase64Url,
  encodeMlsHistoryBackupManifest,
  verifyMlsHistoryBackupManifestSignature,
  type MlsHistoryBackupManifest,
} from "../mls/history-backup-protocol.js";
import type {
  MlsHistoryArchiveSnapshot,
  MlsHistoryArchiveStore,
} from "./mls-history-archive-store.js";

const BASE_PATH = "/api/v1/mls/history-backups";
const CHUNK_BYTES = 256 * 1024;
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024;
const MAX_CHUNKS = 32;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const ACCOUNT_ID_PATTERN = /^(?:1|[0-9]{9})$/u;

export interface UploadedMlsHistoryBackup {
  snapshotId: string;
  revision: number;
  createdAt: number;
  cachedLocally: boolean;
}

export interface DownloadedMlsHistoryBackup extends UploadedMlsHistoryBackup {
  records: MlsHistoryArchiveRecord[];
}

export interface UploadMlsHistoryBackupInput {
  session: ActiveDeviceSession;
  vault: Pick<MlsStateVault, "listQueueRecords">;
  masterKey: CryptoKey;
  /** Optional IndexedDB cache; a successful remote upload does not depend on it. */
  archiveStore?: Pick<MlsHistoryArchiveStore, "getActive" | "compareAndSwap">;
}

export interface DownloadMlsHistoryBackupInput {
  accountPublicId: string;
  masterKey: CryptoKey;
  /** Optional IndexedDB cache for the authenticated encrypted snapshot. */
  archiveStore?: Pick<MlsHistoryArchiveStore, "getActive" | "compareAndSwap">;
}

export interface MlsHistoryBackupApi {
  upload(input: UploadMlsHistoryBackupInput): Promise<UploadedMlsHistoryBackup>;
  download(input: DownloadMlsHistoryBackupInput): Promise<DownloadedMlsHistoryBackup | null>;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: JsonRecord, expected: string[]): boolean {
  const keys = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return keys.length === wanted.length && keys.every((key, index) => key === wanted[index]);
}

function decodeManifest(value: unknown): MlsHistoryBackupManifest {
  if (!isRecord(value) || !hasExactKeys(value, [
    "accountPublicId",
    "deviceId",
    "snapshotId",
    "revision",
    "expectedRevision",
    "schemaVersion",
    "chunkCount",
    "totalBytes",
    "ciphertextSha256",
    "salt",
    "nonce",
  ])) {
    throw new Error("mls_history_backup_manifest_malformed");
  }
  const manifest = value as unknown as MlsHistoryBackupManifest;
  try {
    encodeMlsHistoryBackupManifest(manifest);
  } catch {
    throw new Error("mls_history_backup_manifest_invalid");
  }
  return manifest;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = bytes.slice();
  return copy.buffer as ArrayBuffer;
}

async function digestBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(bytes));
  return toBase64Url(new Uint8Array(digest));
}

async function readJson(response: Response): Promise<JsonRecord> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("mls_history_backup_invalid_server_response");
  }
  if (!isRecord(payload)) throw new Error("mls_history_backup_invalid_server_response");
  if (!response.ok) {
    throw new Error(typeof payload.error === "string" ? payload.error : "mls_history_backup_request_failed");
  }
  return payload;
}

function expectedChunkLength(manifest: MlsHistoryBackupManifest, index: number): number {
  return Math.min(CHUNK_BYTES, manifest.totalBytes - index * CHUNK_BYTES);
}

async function readChunk(
  fetcher: typeof fetch,
  snapshotId: string,
  index: number,
  expectedLength: number,
): Promise<Uint8Array> {
  const response = await fetcher(
    BASE_PATH + "/" + encodeURIComponent(snapshotId) + "/chunks/" + index,
    {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "application/octet-stream" },
    },
  );
  if (!response.ok) {
    throw new Error(response.status === 404
      ? "mls_history_backup_chunk_not_found"
      : "mls_history_backup_chunk_download_failed");
  }
  if (response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/octet-stream") {
    throw new Error("mls_history_backup_chunk_content_type_invalid");
  }
  const declared = response.headers.get("Content-Length");
  if (declared !== null && Number(declared) !== expectedLength) {
    throw new Error("mls_history_backup_chunk_size_mismatch");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength !== expectedLength || bytes.byteLength > CHUNK_BYTES) {
    bytes.fill(0);
    throw new Error("mls_history_backup_chunk_size_mismatch");
  }
  return bytes;
}

async function getActiveManifest(
  fetcher: typeof fetch,
  accountPublicId: string,
): Promise<{
  manifest: MlsHistoryBackupManifest;
  signature: string;
  signingPublicKey: string;
  createdAt: number;
} | null> {
  const response = await fetcher(BASE_PATH + "/active", {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (response.status === 404) return null;
  const payload = await readJson(response);
  const manifest = decodeManifest(payload.manifest);
  if (manifest.accountPublicId !== accountPublicId) {
    throw new Error("mls_history_backup_account_mismatch");
  }
  if (typeof payload.signature !== "string" ||
      !/^[A-Za-z0-9_-]{86}$/u.test(payload.signature) ||
      typeof payload.signingPublicKey !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/u.test(payload.signingPublicKey) ||
      typeof payload.createdAt !== "number" ||
      !Number.isSafeInteger(payload.createdAt) ||
      payload.createdAt < 0) {
    throw new Error("mls_history_backup_manifest_malformed");
  }
  if (!await verifyMlsHistoryBackupManifestSignature(
    manifest,
    payload.signingPublicKey,
    payload.signature,
  )) {
    throw new Error("mls_history_backup_manifest_signature_invalid");
  }
  return {
    manifest,
    signature: payload.signature,
    signingPublicKey: payload.signingPublicKey,
    createdAt: payload.createdAt,
  };
}

async function cacheSnapshot(
  archiveStore: Pick<MlsHistoryArchiveStore, "getActive" | "compareAndSwap">,
  snapshot: MlsHistoryArchiveSnapshot,
): Promise<boolean> {
  const current = await archiveStore.getActive(snapshot.accountPublicId);
  if (current) {
    if (current.revision > snapshot.revision) {
      throw new Error("mls_history_backup_rollback_detected");
    }
    if (current.revision === snapshot.revision) {
      const same = current.snapshotId === snapshot.snapshotId &&
        current.envelope.salt === snapshot.envelope.salt &&
        current.envelope.nonce === snapshot.envelope.nonce &&
        current.envelope.ciphertext === snapshot.envelope.ciphertext;
      if (!same) throw new Error("mls_history_backup_revision_conflict");
      return true;
    }
  }
  const expectedRevision = current?.revision ?? null;
  return archiveStore.compareAndSwap(snapshot, expectedRevision);
}

export function createMlsHistoryBackupApi(fetcher: typeof fetch = fetch): MlsHistoryBackupApi {
  return {
    async upload(input) {
      if (!input ||
          !input.session ||
          !ACCOUNT_ID_PATTERN.test(input.session.accountPublicId) ||
          !UUID_PATTERN.test(input.session.deviceId)) {
        throw new Error("mls_history_backup_device_session_invalid");
      }

      const remote = await getActiveManifest(fetcher, input.session.accountPublicId);
      const expectedRevision = remote?.manifest.revision ?? null;
      const revision = (expectedRevision ?? 0) + 1;
      const snapshotId = crypto.randomUUID();
      const createdAt = Date.now();
      const envelope = await createEncryptedMlsHistoryBackupFromVault(
        input.vault,
        input.masterKey,
        { accountPublicId: input.session.accountPublicId, snapshotId, revision },
      );
      const ciphertext = decodeMlsHistoryBackupBase64Url(
        envelope.ciphertext,
        Math.floor(envelope.ciphertext.length * 3 / 4),
      );
      if (!ciphertext || ciphertext.byteLength < 16 || ciphertext.byteLength > MAX_ARCHIVE_BYTES) {
        ciphertext?.fill(0);
        throw new Error("mls_history_backup_ciphertext_size_invalid");
      }

      let manifestBytes: Uint8Array | null = null;
      let signatureBytes: Uint8Array | null = null;
      try {
        const chunkCount = Math.ceil(ciphertext.byteLength / CHUNK_BYTES);
        if (chunkCount < 1 || chunkCount > MAX_CHUNKS) {
          throw new Error("mls_history_backup_chunk_count_invalid");
        }
        const manifest: MlsHistoryBackupManifest = {
          accountPublicId: input.session.accountPublicId,
          deviceId: input.session.deviceId,
          snapshotId,
          revision,
          expectedRevision,
          schemaVersion: 1,
          chunkCount,
          totalBytes: ciphertext.byteLength,
          ciphertextSha256: await digestBytes(ciphertext),
          salt: envelope.salt,
          nonce: envelope.nonce,
        };
        manifestBytes = encodeMlsHistoryBackupManifest(manifest);
        signatureBytes = await input.session.cipherSuite.signature.sign(
          input.session.signatureKeyPair.signKey,
          manifestBytes,
        );
        const signature = encodeMlsHistoryBackupBase64Url(signatureBytes);

        const startResponse = await fetcher(BASE_PATH + "/start", {
          method: "POST",
          cache: "no-store",
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ manifest, signature }),
        });
        if (!startResponse.ok) {
          const error = await readJson(startResponse);
          throw new Error(typeof error.error === "string" ? error.error : "mls_history_backup_start_failed");
        }

        for (let index = 0; index < chunkCount; index += 1) {
          const offset = index * CHUNK_BYTES;
          const chunk = ciphertext.subarray(offset, Math.min(ciphertext.byteLength, offset + CHUNK_BYTES));
          const chunkResponse = await fetcher(
            BASE_PATH + "/" + encodeURIComponent(snapshotId) + "/chunks/" + index,
            {
              method: "PUT",
              cache: "no-store",
              credentials: "same-origin",
              headers: { "Content-Type": "application/octet-stream" },
              body: toArrayBuffer(chunk),
            },
          );
          if (!chunkResponse.ok) {
            const error = await readJson(chunkResponse);
            throw new Error(typeof error.error === "string" ? error.error : "mls_history_backup_chunk_upload_failed");
          }
        }

        const finalizeResponse = await fetcher(
          BASE_PATH + "/" + encodeURIComponent(snapshotId) + "/finalize",
          {
            method: "POST",
            cache: "no-store",
            credentials: "same-origin",
            headers: { Accept: "application/json" },
          },
        );
        const finalized = await readJson(finalizeResponse);
        if (finalized.snapshotId !== snapshotId || finalized.revision !== revision ||
            typeof finalized.createdAt !== "number" || !Number.isSafeInteger(finalized.createdAt)) {
          throw new Error("mls_history_backup_finalize_response_mismatch");
        }

        let cachedLocally = false;
        if (input.archiveStore) {
          try {
            cachedLocally = await cacheSnapshot(input.archiveStore, {
              accountPublicId: input.session.accountPublicId,
              snapshotId,
              revision,
              createdAt: finalized.createdAt,
              envelope,
            });
          } catch {
            // The remote snapshot is already committed. A stale local cache must
            // not turn a successful upload into an apparent remote failure.
            cachedLocally = false;
          }
        }
        return { snapshotId, revision, createdAt: finalized.createdAt, cachedLocally };
      } finally {
        ciphertext.fill(0);
        manifestBytes?.fill(0);
        signatureBytes?.fill(0);
      }
    },

    async download(input) {
      if (!input || !ACCOUNT_ID_PATTERN.test(input.accountPublicId)) {
        throw new Error("mls_history_backup_account_invalid");
      }
      const active = await getActiveManifest(fetcher, input.accountPublicId);
      if (!active) return null;
      const { manifest } = active;

      const chunks: Uint8Array[] = [];
      let ciphertext: Uint8Array | null = null;
      let records: MlsHistoryArchiveRecord[] = [];
      try {
        for (let index = 0; index < manifest.chunkCount; index += 1) {
          chunks.push(await readChunk(
            fetcher,
            manifest.snapshotId,
            index,
            expectedChunkLength(manifest, index),
          ));
        }

        ciphertext = new Uint8Array(manifest.totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          ciphertext.set(chunk, offset);
          offset += chunk.byteLength;
          chunk.fill(0);
        }
        chunks.length = 0;

        if (offset !== manifest.totalBytes ||
            !await digestBytes(ciphertext).then(digest => digest === manifest.ciphertextSha256)) {
          throw new Error("mls_history_backup_digest_mismatch");
        }

        const envelope: EncryptedEnvelope = {
          version: 1,
          salt: manifest.salt,
          nonce: manifest.nonce,
          ciphertext: encodeMlsHistoryBackupBase64Url(ciphertext),
        };
        records = await restoreEncryptedMlsHistoryBackup(
          input.masterKey,
          {
            accountPublicId: manifest.accountPublicId,
            snapshotId: manifest.snapshotId,
            revision: manifest.revision,
          },
          envelope,
        );

        let cachedLocally = false;
        if (input.archiveStore) {
          cachedLocally = await cacheSnapshot(input.archiveStore, {
            accountPublicId: input.accountPublicId,
            snapshotId: manifest.snapshotId,
            revision: manifest.revision,
            createdAt: active.createdAt,
            envelope,
          });
          if (!cachedLocally) throw new Error("mls_history_backup_local_cache_conflict");
        }

        return {
          snapshotId: manifest.snapshotId,
          revision: manifest.revision,
          createdAt: active.createdAt,
          cachedLocally,
          records,
        };
      } catch (error) {
        for (const record of records) record.payload.fill(0);
        throw error;
      } finally {
        ciphertext?.fill(0);
        for (const chunk of chunks) chunk.fill(0);
      }
    },
  };
}

export const mlsHistoryBackupApi = createMlsHistoryBackupApi();
