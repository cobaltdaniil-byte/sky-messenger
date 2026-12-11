import { verifyAsync } from "@noble/ed25519";

const encoder = new TextEncoder();
const PUBLIC_KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;
const TOKEN_BYTES = 32;

export function encodeRecoveryBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

function decodeRecoveryBase64Url(value: unknown, expectedBytes: number): Uint8Array | null {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]+$/u.test(value) ||
    value.length % 4 === 1
  ) {
    return null;
  }

  const base64 = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  let decoded;
  try {
    const binary = atob(padded);
    decoded = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }

  if (
    decoded.byteLength !== expectedBytes ||
    encodeRecoveryBase64Url(decoded) !== value
  ) {
    decoded.fill(0);
    return null;
  }
  return decoded;
}

export function isRecoveryPublicKey(value: unknown): value is string {
  const decoded = decodeRecoveryBase64Url(value, PUBLIC_KEY_BYTES);
  if (!decoded) return false;
  decoded.fill(0);
  return true;
}

/**
 * Canonical, domain-separated challenge bytes shared by the client signer and
 * the Worker verifier. IDs/nonces are fixed-width canonical base64url values.
 */
export function buildRecoveryChallengeMessage(challengeId: string, challengeNonce: string): Uint8Array {
  const id = decodeRecoveryBase64Url(challengeId, TOKEN_BYTES);
  const nonce = decodeRecoveryBase64Url(challengeNonce, TOKEN_BYTES);
  if (!id || !nonce) {
    id?.fill(0);
    nonce?.fill(0);
    throw new Error("Invalid recovery challenge");
  }
  id.fill(0);
  nonce.fill(0);
  return encoder.encode(
    `SKY-MESSENGER|RECOVERY-AUTH|v1|${challengeId}|${challengeNonce}`,
  );
}

/** Strict RFC 8032 / FIPS 186-5 verification, not the wider ZIP-215 mode. */
export async function verifyRecoveryChallengeSignature(
  publicKey: string,
  challengeId: string,
  challengeNonce: string,
  signature: string,
): Promise<boolean> {
  const keyBytes = decodeRecoveryBase64Url(publicKey, PUBLIC_KEY_BYTES);
  const signatureBytes = decodeRecoveryBase64Url(signature, SIGNATURE_BYTES);
  if (!keyBytes || !signatureBytes) {
    keyBytes?.fill(0);
    signatureBytes?.fill(0);
    return false;
  }

  let message;
  try {
    message = buildRecoveryChallengeMessage(challengeId, challengeNonce);
    return await verifyAsync(signatureBytes, message, keyBytes, { zip215: false });
  } catch {
    return false;
  } finally {
    keyBytes.fill(0);
    signatureBytes.fill(0);
    message?.fill(0);
  }
}
