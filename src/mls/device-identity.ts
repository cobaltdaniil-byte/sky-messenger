import { constantTimeEqual, toBase64Url } from "../auth/encoding.js";

const decoder = new TextDecoder("utf-8", { fatal: true });

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

export interface MlsDeviceIdentity {
  version: 1;
  accountPublicId: string;
  deviceId: string;
  signingKeyFingerprint: string;
}

const validAccountPublicId = (value: unknown): value is string =>
  typeof value === "string" && /^(?:1|[0-9]{9})$/.test(value);

const validDeviceId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const validFingerprint = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

function hasExactIdentityShape(value: unknown): value is MlsDeviceIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const expected = ["accountPublicId", "deviceId", "signingKeyFingerprint", "version"];
  return keys.length === expected.length &&
    keys.every((key, index) => key === expected[index]) &&
    record.version === 1 &&
    validAccountPublicId(record.accountPublicId) &&
    validDeviceId(record.deviceId) &&
    validFingerprint(record.signingKeyFingerprint);
}

/**
 * Parses the canonical CredentialBasic identity used by SKY MLS devices.
 * The signing public key is checked against the fingerprint embedded in the
 * credential, preventing an identity from being paired with another key.
 */
export async function parseMlsDeviceIdentity(
  identityBytes: Uint8Array,
  signaturePublicKey: Uint8Array,
): Promise<MlsDeviceIdentity | null> {
  if (!(identityBytes instanceof Uint8Array) ||
      !(signaturePublicKey instanceof Uint8Array) ||
      signaturePublicKey.byteLength !== 32) return null;

  try {
    const parsed: unknown = JSON.parse(decoder.decode(identityBytes));
    if (!hasExactIdentityShape(parsed)) return null;

    const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(signaturePublicKey));
    const actualFingerprint = toBase64Url(new Uint8Array(digest));
    if (!constantTimeEqual(actualFingerprint, parsed.signingKeyFingerprint)) return null;

    return parsed;
  } catch {
    return null;
  }
}
