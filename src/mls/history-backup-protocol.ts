const ACCOUNT_ID_PATTERN = /^(?:1|[0-9]{9})$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const BASE64URL_16_PATTERN = /^[A-Za-z0-9_-]{22}$/u;
const BASE64URL_12_PATTERN = /^[A-Za-z0-9_-]{16}$/u;
const SHA256_BASE64URL_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const MAX_CHUNKS = 32;
const CHUNK_BYTES = 256 * 1024;
const MAX_CIPHERTEXT_BYTES = 8 * 1024 * 1024;

export interface MlsHistoryBackupManifest {
  accountPublicId: string;
  deviceId: string;
  snapshotId: string;
  revision: number;
  expectedRevision: number | null;
  schemaVersion: 1;
  chunkCount: number;
  totalBytes: number;
  ciphertextSha256: string;
  salt: string;
  nonce: string;
}

function isSafeInteger(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) &&
    value >= minimum && value <= maximum;
}

/**
 * Encodes the signed metadata for an opaque MLS history backup.
 * The domain separator and fixed field order prevent cross-protocol and
 * ambiguous-field signature reuse. The signature itself is not part of this
 * canonical payload.
 */
export function encodeMlsHistoryBackupManifest(
  manifest: MlsHistoryBackupManifest,
): Uint8Array {
  if (!manifest ||
      !ACCOUNT_ID_PATTERN.test(manifest.accountPublicId) ||
      !UUID_PATTERN.test(manifest.deviceId) ||
      !UUID_PATTERN.test(manifest.snapshotId) ||
      !isSafeInteger(manifest.revision, 1, Number.MAX_SAFE_INTEGER) ||
      (manifest.expectedRevision !== null &&
        !isSafeInteger(manifest.expectedRevision, 1, Number.MAX_SAFE_INTEGER)) ||
      manifest.revision !== (manifest.expectedRevision ?? 0) + 1 ||
      manifest.schemaVersion !== 1 ||
      !isSafeInteger(manifest.chunkCount, 1, MAX_CHUNKS) ||
      !isSafeInteger(manifest.totalBytes, 16, MAX_CIPHERTEXT_BYTES) ||
      manifest.chunkCount !== Math.ceil(manifest.totalBytes / CHUNK_BYTES) ||
      !SHA256_BASE64URL_PATTERN.test(manifest.ciphertextSha256) ||
      !BASE64URL_16_PATTERN.test(manifest.salt) ||
      !BASE64URL_12_PATTERN.test(manifest.nonce)) {
    throw new Error("Invalid MLS history backup manifest");
  }

  const fields = [
    "SKY-MESSENGER|MLS-HISTORY-BACKUP|v1",
    manifest.accountPublicId,
    manifest.deviceId,
    manifest.snapshotId,
    String(manifest.revision),
    manifest.expectedRevision === null ? "none" : String(manifest.expectedRevision),
    String(manifest.schemaVersion),
    String(manifest.chunkCount),
    String(manifest.totalBytes),
    manifest.ciphertextSha256,
    manifest.salt,
    manifest.nonce,
  ];
  return new TextEncoder().encode(fields.join("\n"));
}
