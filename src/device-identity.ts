import { toBase64Url } from "./auth/encoding.js";

const encoder = new TextEncoder();

function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

export function decodeBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return null;
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return toBase64Url(bytes) === value ? bytes : null;
  } catch {
    return null;
  }
}

export function deviceRequestProofPayload(
  accountPublicId: string,
  deviceId: string,
  method: string,
  path: string,
  timestamp: string,
  nonce: string,
  bodyDigest: string,
  requestBinding = "",
): Uint8Array {
  return encoder.encode([
    "SKY-DEVICE-REQUEST-v1",
    accountPublicId,
    deviceId,
    method.toUpperCase(),
    path,
    timestamp,
    nonce,
    bodyDigest,
    requestBinding,
  ].join("\n"));
}

export function deviceRegistrationPayload(
  accountPublicId: string,
  deviceId: string,
  publicKey: string,
  challenge: string,
): Uint8Array {
  return encoder.encode([
    "SKY-DEVICE-REGISTRATION-v1",
    accountPublicId,
    deviceId,
    publicKey,
    challenge,
  ].join("\n"));
}

export async function verifyDeviceRegistration(
  accountPublicId: string,
  deviceId: string,
  publicKey: string,
  challenge: string,
  signature: string,
): Promise<{ fingerprint: string } | null> {
  if (!/^(?:1|[0-9]{9})$/.test(accountPublicId)) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId)) return null;
  if (!/^[A-Za-z0-9_-]{43}$/.test(publicKey) || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return null;
  if (!/^[A-Za-z0-9_-]{86}$/.test(signature)) return null;

  const rawPublicKey = decodeBase64Url(publicKey);
  const rawSignature = decodeBase64Url(signature);
  if (!rawPublicKey || rawPublicKey.byteLength !== 32 ||
      !rawSignature || rawSignature.byteLength !== 64) return null;

  try {
    const key = await crypto.subtle.importKey("raw", asArrayBuffer(rawPublicKey), { name: "Ed25519" }, false, ["verify"]);
    const valid = await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      asArrayBuffer(rawSignature),
      asArrayBuffer(deviceRegistrationPayload(accountPublicId, deviceId, publicKey, challenge)),
    );
    if (!valid) return null;

    const digest = await crypto.subtle.digest("SHA-256", asArrayBuffer(rawPublicKey));
    return { fingerprint: toBase64Url(new Uint8Array(digest)) };
  } catch {
    return null;
  }
}
