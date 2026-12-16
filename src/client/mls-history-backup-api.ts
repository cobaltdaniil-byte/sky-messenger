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
  MlsHistoryPendingUpload,
  MlsHistoryPendingUploadStore,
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
  /** Optional cache of the last committed encrypted snapshot. */
  archiveStore?: Pick<MlsHistoryArchiveStore, "getActive" | "compareAndSwap">;
  /** Persists the encrypted manifest/ciphertext so an interrupted upload can resume after reload. */
  pendingUploadStore?: Pick<MlsHistoryPendingUploadStore, "getPendingUpload" | "putPendingUpload" | "removePendingUpload">;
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
  if (response.status === 404) {
    // An empty account archive is a legitimate 404; a missing Worker route is not.
    try {
      await readJson(response);
    } catch (error) {
      if (error instanceof Error && error.message === "backup_not_found") return null;
      throw error;
    }
    throw new Error("mls_history_backup_active_not_found_response_invalid");
  }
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

async function readPendingCiphertext(
  pending: MlsHistoryPendingUpload,
  masterKey: CryptoKey,
): Promise<Uint8Array> {
  const manifestBytes = encodeMlsHistoryBackupManifest(pending.manifest);
  let ciphertext: Uint8Array | null = null;
  let records: MlsHistoryArchiveRecord[] = [];
  try {
    ciphertext = decodeMlsHistoryBackupBase64Url(
      pending.envelope.ciphertext,
      pending.manifest.totalBytes,
    );
    if (!ciphertext || await digestBytes(ciphertext) !== pending.manifest.ciphertextSha256) {
      throw new Error("mls_history_backup_pending_digest_mismatch");
    }
    records = await restoreEncryptedMlsHistoryBackup(
      masterKey,
      {
        accountPublicId: pending.manifest.accountPublicId,
        snapshotId: pending.manifest.snapshotId,
        revision: pending.manifest.revision,
      },
      pending.envelope,
    );
    for (const record of records) record.payload.fill(0);
    records = [];
    return ciphertext;
  } catch (error) {
    ciphertext?.fill(0);
    throw error;
  } finally {
    manifestBytes.fill(0);
    for (const record of records) record.payload.fill(0);
  }
}

function sameManifest(left: MlsHistoryBackupManifest, right: MlsHistoryBackupManifest): boolean {
  const leftBytes = encodeMlsHistoryBackupManifest(left);
  const rightBytes = encodeMlsHistoryBackupManifest(right);
  try {
    return leftBytes.byteLength === rightBytes.byteLength &&
      leftBytes.every((byte, index) => byte === rightBytes[index]);
  } finally {
    leftBytes.fill(0);
    rightBytes.fill(0);
  }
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

      const accountPublicId = input.session.accountPublicId;
      const remote = await getActiveManifest(fetcher, accountPublicId);
      const remoteRevision = remote?.manifest.revision ?? null;
      let pending = await input.pendingUploadStore?.getPendingUpload(accountPublicId);

      // Finalize may have committed on the server while its response was lost.
      // Recognize the identical active snapshot and clean up its local pending entry.
      if (pending && remote?.manifest.snapshotId === pending.manifest.snapshotId) {
        if (remote.signature !== pending.signature ||
            !sameManifest(remote.manifest, pending.manifest)) {
          throw new Error("mls_history_backup_pending_active_mismatch");
        }
        const recoveredCiphertext = await readPendingCiphertext(pending, input.masterKey);
        recoveredCiphertext.fill(0);
        let cachedLocally = false;
        if (input.archiveStore) {
          try {
            cachedLocally = await cacheSnapshot(input.archiveStore, {
              accountPublicId,
              snapshotId: pending.manifest.snapshotId,
              revision: pending.manifest.revision,
              createdAt: remote.createdAt,
              envelope: pending.envelope,
            });
          } catch {
            cachedLocally = false;
          }
        }
        try {
          await input.pendingUploadStore?.removePendingUpload(accountPublicId, pending.manifest.snapshotId);
        } catch {
          // A subsequent retry will recognize the already-active snapshot again.
        }
        return {
          snapshotId: pending.manifest.snapshotId,
          revision: pending.manifest.revision,
          createdAt: remote.createdAt,
          cachedLocally,
        };
      }

      if (pending && Date.now() - pending.createdAt > 7 * 24 * 60 * 60 * 1000) {
        await input.pendingUploadStore?.removePendingUpload(accountPublicId, pending.manifest.snapshotId);
        pending = null;
      }

      if (pending && pending.manifest.deviceId !== input.session.deviceId) {
        throw new Error("mls_history_backup_pending_device_mismatch");
      }
      if (pending && pending.manifest.expectedRevision !== remoteRevision) {
        await input.pendingUploadStore?.removePendingUpload(accountPublicId, pending.manifest.snapshotId);
        throw new Error("mls_history_backup_revision_conflict_pending_removed");
      }

      let manifest: MlsHistoryBackupManifest;
      let envelope: EncryptedEnvelope;
      let signature: string;
      let ciphertext: Uint8Array | null = null;
      let manifestBytes: Uint8Array | null = null;
      let signatureBytes: Uint8Array | null = null;
      let createdAt: number;

      try {
        if (pending) {
          manifest = pending.manifest;
          envelope = pending.envelope;
          signature = pending.signature;
          createdAt = pending.createdAt;
          const publicKey = encodeMlsHistoryBackupBase64Url(input.session.signatureKeyPair.publicKey);
          if (!await verifyMlsHistoryBackupManifestSignature(manifest, publicKey, signature)) {
            throw new Error("mls_history_backup_pending_signature_invalid");
          }
          manifestBytes = encodeMlsHistoryBackupManifest(manifest);
          ciphertext = await readPendingCiphertext(pending, input.masterKey);
        } else {
          const expectedRevision = remoteRevision;
          const revision = (expectedRevision ?? 0) + 1;
          const snapshotId = crypto.randomUUID();
          createdAt = Date.now();
          envelope = await createEncryptedMlsHistoryBackupFromVault(
            input.vault,
            input.masterKey,
            { accountPublicId, snapshotId, revision },
          );
          ciphertext = decodeMlsHistoryBackupBase64Url(
            envelope.ciphertext,
            Math.floor(envelope.ciphertext.length * 3 / 4),
          );
          if (!ciphertext || ciphertext.byteLength < 16 || ciphertext.byteLength > MAX_ARCHIVE_BYTES) {
            throw new Error("mls_history_backup_ciphertext_size_invalid");
          }

          const chunkCount = Math.ceil(ciphertext.byteLength / CHUNK_BYTES);
          if (chunkCount < 1 || chunkCount > MAX_CHUNKS) {
            throw new Error("mls_history_backup_chunk_count_invalid");
          }
          manifest = {
            accountPublicId,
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
          signature = encodeMlsHistoryBackupBase64Url(signatureBytes);

          if (input.pendingUploadStore) {
            const saved = await input.pendingUploadStore.putPendingUpload({
              accountPublicId,
              createdAt,
              manifest,
              signature,
              envelope,
            });
            if (!saved) throw new Error("mls_history_backup_pending_upload_conflict");
          }
        }

        if (!ciphertext || ciphertext.byteLength !== manifest.totalBytes ||
            await digestBytes(ciphertext) !== manifest.ciphertextSha256) {
          throw new Error("mls_history_backup_pending_digest_mismatch");
        }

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

        for (let index = 0; index < manifest.chunkCount; index += 1) {
          const offset = index * CHUNK_BYTES;
          const chunk = ciphertext.subarray(offset, Math.min(ciphertext.byteLength, offset + CHUNK_BYTES));
          const chunkResponse = await fetcher(
            BASE_PATH + "/" + encodeURIComponent(manifest.snapshotId) + "/chunks/" + index,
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
          BASE_PATH + "/" + encodeURIComponent(manifest.snapshotId) + "/finalize",
          {
            method: "POST",
            cache: "no-store",
            credentials: "same-origin",
            headers: { Accept: "application/json" },
          },
        );
        const finalized = await readJson(finalizeResponse);
        if (finalized.snapshotId !== manifest.snapshotId ||
            finalized.revision !== manifest.revision ||
            typeof finalized.createdAt !== "number" ||
            !Number.isSafeInteger(finalized.createdAt)) {
          throw new Error("mls_history_backup_finalize_response_mismatch");
        }

        try {
          await input.pendingUploadStore?.removePendingUpload(accountPublicId, manifest.snapshotId);
        } catch {
          // If cleanup fails, the next upload will recognize the matching active snapshot.
        }

        let cachedLocally = false;
        if (input.archiveStore) {
          try {
            cachedLocally = await cacheSnapshot(input.archiveStore, {
              accountPublicId,
              snapshotId: manifest.snapshotId,
              revision: manifest.revision,
              createdAt: finalized.createdAt,
              envelope,
            });
          } catch {
            // The remote snapshot is already committed. A stale local cache must
            // not turn a successful upload into an apparent remote failure.
            cachedLocally = false;
          }
        }
        return {
          snapshotId: manifest.snapshotId,
          revision: manifest.revision,
          createdAt: finalized.createdAt,
          cachedLocally,
        };
      } finally {
        ciphertext?.fill(0);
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
