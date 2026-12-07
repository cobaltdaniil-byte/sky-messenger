/**
 * Versioned opaque handles for native-backed device identity signing keys.
 *
 * The 32-byte handle ID is a random native-keystore reference, never key
 * material or a KeyStore alias. Persist encoded handles only inside the
 * account-bound encrypted device-key envelope.
 *
 * The first Android integration supports only the long-lived Ed25519 device
 * identity key. MLS X25519/HPKE keys intentionally remain in ts-mls's existing
 * provider and encrypted vault: many are deterministically derived from MLS
 * tree/epoch secrets and are not persistent device identity keys.
 */
export type NativeMlsKeyPurpose = "device-signing";
export type NativeMlsKeyAlgorithm = "Ed25519";

export interface NativeMlsKeyHandle {
  readonly version: 1;
  readonly algorithm: NativeMlsKeyAlgorithm;
  readonly purpose: NativeMlsKeyPurpose;
  /** 32 random bytes, base64url encoded. This is an opaque reference, not a private key. */
  readonly handleId: string;
}

export interface NativeMlsKeyScope {
  readonly accountPublicId: string;
  readonly deviceId: string;
}

export type NativeMlsKeySecurityLevel =
  | "software"
  | "trusted-environment"
  | "strongbox"
  | "unknown";

export interface NativeMlsKeyInfo {
  readonly algorithm: NativeMlsKeyAlgorithm;
  readonly purpose: NativeMlsKeyPurpose;
  readonly securityLevel: NativeMlsKeySecurityLevel;
  readonly hardwareBacked: boolean;
}

export interface NativeMlsKeyPairResult {
  readonly handle: NativeMlsKeyHandle;
  readonly publicKey: Uint8Array;
  readonly info: NativeMlsKeyInfo;
}

/**
 * Narrow bridge for the persistent Ed25519 device identity key.
 * The native implementation maps handleId to its internal Android Keystore
 * alias and verifies account/device scope on every operation.
 * Private-key bytes and raw Keystore aliases must never cross this interface.
 */
export interface NativeMlsKeyBridge {
  generateKeyPair(input: {
    scope: NativeMlsKeyScope;
    purpose: "device-signing";
  }): Promise<NativeMlsKeyPairResult>;
  sign(input: {
    scope: NativeMlsKeyScope;
    handle: NativeMlsKeyHandle;
    message: Uint8Array;
  }): Promise<Uint8Array>;
  inspect(input: {
    scope: NativeMlsKeyScope;
    handle: NativeMlsKeyHandle;
  }): Promise<NativeMlsKeyInfo>;
  delete(input: {
    scope: NativeMlsKeyScope;
    handle: NativeMlsKeyHandle;
  }): Promise<void>;
}

const MAGIC = Uint8Array.of(0x53, 0x4b, 0x59, 0x4b, 0x48, 0x01); // "SKYKH" + version 1
const HANDLE_ID_BYTES = 32;
const ENCODED_HANDLE_BYTES = MAGIC.byteLength + 1 + HANDLE_ID_BYTES;
const DEVICE_SIGNING_PURPOSE_CODE = 1;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

function fromBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(value)) {
    throw new Error("Invalid native MLS key handle ID");
  }
  const base64 = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const binary = atob(base64 + "=");
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (bytes.byteLength !== HANDLE_ID_BYTES || toBase64Url(bytes) !== value) {
    bytes.fill(0);
    throw new Error("Non-canonical native MLS key handle ID");
  }
  return bytes;
}

function isAllZero(bytes: Uint8Array): boolean {
  let aggregate = 0;
  for (const byte of bytes) aggregate |= byte;
  return aggregate === 0;
}

function validateHandle(handle: NativeMlsKeyHandle): void {
  if (
    !handle ||
    handle.version !== 1 ||
    handle.algorithm !== "Ed25519" ||
    handle.purpose !== "device-signing"
  ) {
    throw new Error("Invalid native device-signing handle metadata");
  }
  const id = fromBase64Url(handle.handleId);
  const invalid = isAllZero(id);
  id.fill(0);
  if (invalid) throw new Error("Invalid native MLS key handle ID");
}

/** Encodes a native Ed25519 key reference into the byte field used by ts-mls. */
export function encodeNativeMlsKeyHandle(handle: NativeMlsKeyHandle): Uint8Array {
  validateHandle(handle);
  const id = fromBase64Url(handle.handleId);
  const encoded = new Uint8Array(ENCODED_HANDLE_BYTES);
  encoded.set(MAGIC, 0);
  encoded[MAGIC.byteLength] = DEVICE_SIGNING_PURPOSE_CODE;
  encoded.set(id, MAGIC.byteLength + 1);
  id.fill(0);
  return encoded;
}

/**
 * Decodes only the exact Ed25519 device-signing handle format.
 * Raw private-key bytes and all other purpose/version codes fail closed.
 */
export function decodeNativeMlsKeyHandle(encoded: Uint8Array): NativeMlsKeyHandle {
  if (!(encoded instanceof Uint8Array) || encoded.byteLength !== ENCODED_HANDLE_BYTES) {
    throw new Error("Invalid native MLS key handle length");
  }
  for (let index = 0; index < MAGIC.byteLength; index += 1) {
    if (encoded[index] !== MAGIC[index]) throw new Error("Invalid native MLS key handle magic or version");
  }
  if (encoded[MAGIC.byteLength] !== DEVICE_SIGNING_PURPOSE_CODE) {
    throw new Error("Unknown or unsupported native MLS key handle purpose");
  }
  const id = encoded.slice(MAGIC.byteLength + 1);
  if (isAllZero(id)) {
    id.fill(0);
    throw new Error("Invalid native MLS key handle ID");
  }
  const handle: NativeMlsKeyHandle = {
    version: 1,
    algorithm: "Ed25519",
    purpose: "device-signing",
    handleId: toBase64Url(id),
  };
  id.fill(0);
  return handle;
}

export function isNativeMlsKeyHandle(encoded: Uint8Array): boolean {
  try {
    decodeNativeMlsKeyHandle(encoded);
    return true;
  } catch {
    return false;
  }
}
