/**
 * Versioned opaque handles for native-backed MLS private keys.
 *
 * The 32-byte handle ID is a random native-keystore reference, never key
 * material or a KeyStore alias. Persist encoded handles only inside the
 * existing account/device-bound encrypted MLS vault.
 *
 * This module is deliberately not wired into the browser crypto provider.
 * Browser clients must continue to reject native handles until a platform
 * bridge has been implemented and reviewed.
 */
export type NativeMlsKeyPurpose = "device-signing" | "mls-init" | "mls-hpke";
export type NativeMlsKeyAlgorithm = "Ed25519" | "X25519";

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
 * Contract for a future Android Keystore bridge. The native implementation
 * must map handleId to a Keystore alias internally and bind that mapping to
 * the supplied account/device scope. It must never return private-key bytes.
 *
 * deriveSharedSecret returns only the transient X25519 DH result needed by
 * HPKE; callers must feed it directly into the reviewed HPKE KDF and wipe it.
 * A platform implementation may keep the full HPKE operation native instead.
 */
export interface NativeMlsKeyBridge {
  generateKeyPair(input: {
    scope: NativeMlsKeyScope;
    purpose: NativeMlsKeyPurpose;
  }): Promise<NativeMlsKeyPairResult>;
  sign(input: {
    scope: NativeMlsKeyScope;
    handle: NativeMlsKeyHandle;
    message: Uint8Array;
  }): Promise<Uint8Array>;
  deriveSharedSecret(input: {
    scope: NativeMlsKeyScope;
    handle: NativeMlsKeyHandle;
    peerPublicKey: Uint8Array;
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
const PURPOSE_TO_CODE: Record<NativeMlsKeyPurpose, number> = {
  "device-signing": 1,
  "mls-init": 2,
  "mls-hpke": 3,
};
const CODE_TO_PURPOSE: Record<number, NativeMlsKeyPurpose | undefined> = {
  1: "device-signing",
  2: "mls-init",
  3: "mls-hpke",
};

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

function expectedAlgorithm(purpose: NativeMlsKeyPurpose): NativeMlsKeyAlgorithm {
  return purpose === "device-signing" ? "Ed25519" : "X25519";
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
    !Object.hasOwn(PURPOSE_TO_CODE, handle.purpose) ||
    handle.algorithm !== expectedAlgorithm(handle.purpose)
  ) {
    throw new Error("Invalid native MLS key handle metadata");
  }
  const id = fromBase64Url(handle.handleId);
  const invalid = isAllZero(id);
  id.fill(0);
  if (invalid) throw new Error("Invalid native MLS key handle ID");
}

/**
 * Encodes a native key reference into the byte field used by ts-mls
 * PrivateKeyPackage and ClientState. The result contains no private key bytes.
 */
export function encodeNativeMlsKeyHandle(handle: NativeMlsKeyHandle): Uint8Array {
  validateHandle(handle);
  const id = fromBase64Url(handle.handleId);
  const encoded = new Uint8Array(ENCODED_HANDLE_BYTES);
  encoded.set(MAGIC, 0);
  encoded[MAGIC.byteLength] = PURPOSE_TO_CODE[handle.purpose];
  encoded.set(id, MAGIC.byteLength + 1);
  id.fill(0);
  return encoded;
}

/**
 * Decodes only this exact versioned handle format. Raw Ed25519/X25519 private
 * key bytes and unknown/future formats are rejected rather than guessed.
 */
export function decodeNativeMlsKeyHandle(encoded: Uint8Array): NativeMlsKeyHandle {
  if (!(encoded instanceof Uint8Array) || encoded.byteLength !== ENCODED_HANDLE_BYTES) {
    throw new Error("Invalid native MLS key handle length");
  }
  for (let index = 0; index < MAGIC.byteLength; index += 1) {
    if (encoded[index] !== MAGIC[index]) throw new Error("Invalid native MLS key handle magic or version");
  }
  const purpose = CODE_TO_PURPOSE[encoded[MAGIC.byteLength]!];
  if (!purpose) throw new Error("Unknown native MLS key handle purpose");
  const id = encoded.slice(MAGIC.byteLength + 1);
  if (isAllZero(id)) {
    id.fill(0);
    throw new Error("Invalid native MLS key handle ID");
  }
  const handle: NativeMlsKeyHandle = {
    version: 1,
    algorithm: expectedAlgorithm(purpose),
    purpose,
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
