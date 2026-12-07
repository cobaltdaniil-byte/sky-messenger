import { verifyAsync } from "@noble/ed25519";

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


export function encodeMlsHistoryBackupBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\\+/gu, "-").replace(/\\//gu, "_").replace(/=+$/gu, "");
}

/** Canonically decodes a fixed-length base64url field or returns null. */
export function decodeMlsHistoryBackupBase64Url(
  value: unknown,
  expectedBytes: number,
): Uint8Array | null {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value) || value.length % 4 === 1) {
    return null;
  }
  const base64 = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  let decoded: Uint8Array;
  try {
    const binary = atob(padded);
    decoded = Uint8Array.from(binary, character => character.charCodeAt(0));
  } catch {
    return null;
  }
  if (decoded.byteLength !== expectedBytes ||
      encodeMlsHistoryBackupBase64Url(decoded) !== value) {
    decoded.fill(0);
    return null;
  }
  return decoded;
}

/** Verifies the canonical manifest with the RFC 8032 strict Ed25519 variant. */
export async function verifyMlsHistoryBackupManifestSignature(
  manifest: MlsHistoryBackupManifest,
  signingPublicKey: string,
  signature: string,
): Promise<boolean> {
  const publicKeyBytes = decodeMlsHistoryBackupBase64Url(signingPublicKey, 32);
  const signatureBytes = decodeMlsHistoryBackupBase64Url(signature, 64);
  if (!publicKeyBytes || !signatureBytes) {
    publicKeyBytes?.fill(0);
    signatureBytes?.fill(0);
    return false;
  }
  let message: Uint8Array | null = null;
  try {
    message = encodeMlsHistoryBackupManifest(manifest);
    return await verifyAsync(signatureBytes, message, publicKeyBytes, { zip215: false });
  } catch {
    return false;
  } finally {
    publicKeyBytes.fill(0);
    signatureBytes.fill(0);
    message?.fill(0);
  }
}
