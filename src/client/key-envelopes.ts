import { mnemonicToSeedWebcrypto } from "@scure/bip39";
import { validateRecoveryPhrase } from "./recovery.js";
import { deriveRecoveryAuthPublicKeyFromSeed } from "./recovery-auth.js";
import type { EncryptedEnvelope } from "../auth/validation.js";
import { decodeNativeMlsKeyHandle } from "./mls-native-key-handles.js";

const MASTER_KEY_BYTES = 32;
const SALT_BYTES = 16;
const NONCE_BYTES = 12;
const MAX_PROFILE_BYTES = 64 * 1024;
const MAX_MLS_STATE_BYTES = 4 * 1024 * 1024;
const MAX_MLS_HISTORY_BACKUP_BYTES = 8 * 1024 * 1024 - 16;
const MAX_MLS_QUEUE_BYTES = 256 * 1024;
const MAX_MLS_PENDING_DRAFT_BYTES = 48 * 1024;
const MAX_MLS_ENVELOPE_CIPHERTEXT_CHARS = 11_200_000;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

type EnvelopePurpose =
  | "password-key"
  | "recovery-key"
  | "private-profile"
  | "device-signing-key"
  | "mls-private-key-package"
  | "mls-public-key-package"
  | "mls-client-state"
  | "mls-transport-queue"
  | "mls-invitation-operation"
  | "mls-history-backup"
  | "mls-pending-message-draft"
  | "account-key-store-verifier";

export type MlsEnvelopePurpose = "mls-private-key-package" | "mls-public-key-package" | "mls-client-state" | "mls-transport-queue" | "mls-invitation-operation" | "mls-history-backup" | "mls-pending-message-draft";

export interface MlsEnvelopeBinding {
  accountPublicId: string;
  recordId: string;
}

export interface AccountKeyMaterial {
  /** Non-extractable HKDF CryptoKey. Keep it in memory until a reviewed secure-storage layer exists. */
  masterKey: CryptoKey;
  passwordKeyEnvelope: EncryptedEnvelope;
  recoveryKeyEnvelope: EncryptedEnvelope;
  privateProfileEnvelope: EncryptedEnvelope;
  /** Public Ed25519 recovery verifier; private signing seed is never returned. */
  recoveryPublicKey: string;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/u.test(value) || value.length % 4 === 1) {
    throw new Error("Invalid base64url key material");
  }

  const base64 = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const decoded = Uint8Array.from(binary, (character) => character.charCodeAt(0));

  if (encodeBase64Url(decoded) !== value) {
    throw new Error("Non-canonical base64url key material");
  }
  return decoded;
}

function getRandomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

function associatedData(purpose: EnvelopePurpose, binding?: MlsEnvelopeBinding): Uint8Array {
  const prefix = `SKY-MESSENGER|ENVELOPE|v1|${purpose}`;
  if (!binding) return textEncoder.encode(prefix);
  return textEncoder.encode(`${prefix}|${binding.accountPublicId}|${binding.recordId}`);
}

function validateMlsBinding(binding: MlsEnvelopeBinding): void {
  if (
    !binding ||
    !/^(?:1|[0-9]{9})$/u.test(binding.accountPublicId) ||
    typeof binding.recordId !== "string" ||
    !/^[A-Za-z0-9._:-]{1,256}$/u.test(binding.recordId)
  ) {
    throw new Error("Invalid MLS envelope binding");
  }
}

async function deriveAesKeyFromBytes(
  secretMaterial: Uint8Array,
  salt: Uint8Array,
  purpose: EnvelopePurpose,
): Promise<CryptoKey> {
  const hkdfKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(secretMaterial),
    "HKDF",
    false,
    ["deriveKey"],
  );

  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(associatedData(purpose)),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function deriveAesKeyFromMaster(
  masterKey: CryptoKey,
  salt: Uint8Array,
  purpose: "private-profile" | "device-signing-key" | "account-key-store-verifier" | MlsEnvelopePurpose,
  binding?: MlsEnvelopeBinding,
): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(associatedData(purpose, binding)),
    },
    masterKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function importMasterKey(rawMasterKey: Uint8Array): Promise<CryptoKey> {
  if (rawMasterKey.byteLength !== MASTER_KEY_BYTES) {
    throw new Error("Invalid account master key length");
  }

  return crypto.subtle.importKey(
    "raw",
    toArrayBuffer(rawMasterKey),
    "HKDF",
    false,
    ["deriveKey"],
  );
}

function parseEnvelope(envelope: EncryptedEnvelope, maxCiphertextChars = 90_000): {
  salt: Uint8Array;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
} {
  if (!envelope || envelope.version !== 1) {
    throw new Error("Unsupported encrypted envelope version");
  }

  const salt = decodeBase64Url(envelope.salt);
  const nonce = decodeBase64Url(envelope.nonce);
  const ciphertext = decodeBase64Url(envelope.ciphertext);

  if (
    salt.byteLength !== SALT_BYTES ||
    nonce.byteLength !== NONCE_BYTES ||
    ciphertext.byteLength < 16 ||
    envelope.ciphertext.length > maxCiphertextChars
  ) {
    throw new Error("Invalid encrypted envelope");
  }

  return { salt, nonce, ciphertext };
}

async function encryptWithBytes(
  secretMaterial: Uint8Array,
  purpose: Exclude<EnvelopePurpose, "private-profile">,
  plaintext: Uint8Array,
): Promise<EncryptedEnvelope> {
  const salt = getRandomBytes(SALT_BYTES);
  const nonce = getRandomBytes(NONCE_BYTES);
  const key = await deriveAesKeyFromBytes(secretMaterial, salt, purpose);
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(nonce),
      additionalData: toArrayBuffer(associatedData(purpose)),
      tagLength: 128,
    },
    key,
    toArrayBuffer(plaintext),
  );

  return {
    version: 1,
    salt: encodeBase64Url(salt),
    nonce: encodeBase64Url(nonce),
    ciphertext: encodeBase64Url(new Uint8Array(ciphertext)),
  };
}

async function decryptWithBytes(
  secretMaterial: Uint8Array,
  purpose: Exclude<EnvelopePurpose, "private-profile">,
  envelope: EncryptedEnvelope,
): Promise<Uint8Array> {
  const parsed = parseEnvelope(envelope);
  const key = await deriveAesKeyFromBytes(secretMaterial, parsed.salt, purpose);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(parsed.nonce),
      additionalData: toArrayBuffer(associatedData(purpose)),
      tagLength: 128,
    },
    key,
    toArrayBuffer(parsed.ciphertext),
  );
  return new Uint8Array(plaintext);
}

async function encryptWithMasterKey(
  masterKey: CryptoKey,
  plaintext: Uint8Array,
  purpose: "private-profile" | "device-signing-key" | "account-key-store-verifier" | MlsEnvelopePurpose,
  binding?: MlsEnvelopeBinding,
): Promise<EncryptedEnvelope> {
  const salt = getRandomBytes(SALT_BYTES);
  const nonce = getRandomBytes(NONCE_BYTES);
  const key = await deriveAesKeyFromMaster(masterKey, salt, purpose, binding);
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(nonce),
      additionalData: toArrayBuffer(associatedData(purpose, binding)),
      tagLength: 128,
    },
    key,
    toArrayBuffer(plaintext),
  );

  return {
    version: 1,
    salt: encodeBase64Url(salt),
    nonce: encodeBase64Url(nonce),
    ciphertext: encodeBase64Url(new Uint8Array(ciphertext)),
  };
}

async function decryptWithMasterKey(
  masterKey: CryptoKey,
  envelope: EncryptedEnvelope,
  purpose: "private-profile" | "device-signing-key" | "account-key-store-verifier" | MlsEnvelopePurpose,
  binding?: MlsEnvelopeBinding,
): Promise<Uint8Array> {
  const maxCiphertextChars = purpose.startsWith("mls-") ? MAX_MLS_ENVELOPE_CIPHERTEXT_CHARS : 90_000;
  const parsed = parseEnvelope(envelope, maxCiphertextChars);
  const key = await deriveAesKeyFromMaster(masterKey, parsed.salt, purpose, binding);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(parsed.nonce),
      additionalData: toArrayBuffer(associatedData(purpose, binding)),
      tagLength: 128,
    },
    key,
    toArrayBuffer(parsed.ciphertext),
  );
  return new Uint8Array(plaintext);
}

function decodeOpaqueExportKey(exportKey: string): Uint8Array {
  // OPAQUE encodes keys as URL-safe base64 strings. Reject short or malformed values.
  const key = decodeBase64Url(exportKey);
  if (key.byteLength < 32 || key.byteLength > 128) {
    key.fill(0);
    throw new Error("OPAQUE export key has an unexpected length");
  }
  return key;
}

function normalizeMnemonic(value: string): string {
  return value.normalize("NFKD").trim().split(/\s+/u).join(" ");
}

async function recoverySeed(recoveryPhrase: string): Promise<Uint8Array> {
  const phrase = normalizeMnemonic(recoveryPhrase);
  if (!validateRecoveryPhrase(phrase)) {
    throw new Error("Recovery phrase is invalid");
  }
  return mnemonicToSeedWebcrypto(phrase);
}

function serializePrivateProfile(profile: Record<string, unknown>): Uint8Array {
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
    throw new Error("Private profile must be an object");
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(profile);
  } catch {
    throw new Error("Private profile cannot be serialized");
  }

  const encoded = textEncoder.encode(serialized);
  if (encoded.byteLength === 0 || encoded.byteLength > MAX_PROFILE_BYTES) {
    throw new Error("Private profile exceeds the allowed size");
  }
  return encoded;
}

/**
 * Creates a random 256-bit account master key and three independent AES-GCM envelopes:
 * password/recovery wrap the master key, while private-profile encrypts profile JSON.
 * The recovery phrase and all raw key material remain local to the caller.
 */
export async function createAccountKeyMaterial(
  opaqueExportKey: string,
  recoveryPhrase: string,
  privateProfile: Record<string, unknown>,
): Promise<AccountKeyMaterial> {
  const exportKeyBytes = decodeOpaqueExportKey(opaqueExportKey);
  let seedBytes: Uint8Array | null = null;
  let masterKeyBytes: Uint8Array | null = null;
  let profileBytes: Uint8Array | null = null;

  try {
    seedBytes = await recoverySeed(recoveryPhrase);
    masterKeyBytes = getRandomBytes(MASTER_KEY_BYTES);
    profileBytes = serializePrivateProfile(privateProfile);

    const passwordKeyEnvelope = await encryptWithBytes(
      exportKeyBytes,
      "password-key",
      masterKeyBytes,
    );
    const recoveryKeyEnvelope = await encryptWithBytes(
      seedBytes,
      "recovery-key",
      masterKeyBytes,
    );
    const masterKey = await importMasterKey(masterKeyBytes);
    const privateProfileEnvelope = await encryptWithMasterKey(masterKey, profileBytes, "private-profile");
    const recoveryPublicKey = await deriveRecoveryAuthPublicKeyFromSeed(seedBytes);

    return {
      masterKey,
      passwordKeyEnvelope,
      recoveryKeyEnvelope,
      privateProfileEnvelope,
      recoveryPublicKey,
    };
  } finally {
    exportKeyBytes.fill(0);
    seedBytes?.fill(0);
    masterKeyBytes?.fill(0);
    profileBytes?.fill(0);
  }
}

/** Restores the same account master key after a successful OPAQUE login. */
export async function restoreMasterKeyFromPassword(
  opaqueExportKey: string,
  envelope: EncryptedEnvelope,
): Promise<CryptoKey> {
  const exportKeyBytes = decodeOpaqueExportKey(opaqueExportKey);
  let masterKeyBytes: Uint8Array | null = null;

  try {
    masterKeyBytes = await decryptWithBytes(exportKeyBytes, "password-key", envelope);
    return await importMasterKey(masterKeyBytes);
  } finally {
    exportKeyBytes.fill(0);
    masterKeyBytes?.fill(0);
  }
}

/** Restores the same account master key locally; the recovery phrase is never sent anywhere. */
export async function restoreMasterKeyFromRecovery(
  recoveryPhrase: string,
  envelope: EncryptedEnvelope,
): Promise<CryptoKey> {
  const seed = await recoverySeed(recoveryPhrase);
  let masterKeyBytes: Uint8Array | null = null;

  try {
    masterKeyBytes = await decryptWithBytes(seed, "recovery-key", envelope);
    return await importMasterKey(masterKeyBytes);
  } finally {
    seed.fill(0);
    masterKeyBytes?.fill(0);
  }
}


const ACCOUNT_KEY_STORE_PROOF_RECORD_ID = "account-master-key-v1";

function accountKeyStoreProofBinding(accountPublicId: string): MlsEnvelopeBinding {
  const binding = {
    accountPublicId,
    recordId: ACCOUNT_KEY_STORE_PROOF_RECORD_ID,
  };
  validateMlsBinding(binding);
  return binding;
}

/** Creates an account-bound self-check for a remembered, non-extractable master key. */
export async function createAccountKeyStoreProof(
  masterKey: CryptoKey,
  accountPublicId: string,
): Promise<EncryptedEnvelope> {
  const binding = accountKeyStoreProofBinding(accountPublicId);
  const marker = textEncoder.encode("SKY-MESSENGER|ACCOUNT-KEY-STORE|v1|" + accountPublicId);
  try {
    return await encryptWithMasterKey(masterKey, marker, "account-key-store-verifier", binding);
  } finally {
    marker.fill(0);
  }
}

/** Returns false for a key or account mismatch; no key bytes are exported. */
export async function verifyAccountKeyStoreProof(
  masterKey: CryptoKey,
  accountPublicId: string,
  proof: EncryptedEnvelope,
): Promise<boolean> {
  let opened: Uint8Array | null = null;
  const expected = textEncoder.encode("SKY-MESSENGER|ACCOUNT-KEY-STORE|v1|" + accountPublicId);
  try {
    opened = await decryptWithMasterKey(
      masterKey,
      proof,
      "account-key-store-verifier",
      accountKeyStoreProofBinding(accountPublicId),
    );
    if (opened.byteLength !== expected.byteLength) return false;
    let difference = 0;
    for (let index = 0; index < expected.byteLength; index += 1) {
      difference |= opened[index]! ^ expected[index]!;
    }
    return difference === 0;
  } catch {
    return false;
  } finally {
    opened?.fill(0);
    expected.fill(0);
  }
}

/**
 * Confirms two non-extractable master keys are equivalent without exporting either
 * key. A fresh random probe is encrypted under the current session key and opened
 * under the locally recovered key; the raw probe buffers are always cleared.
 */
export async function masterKeysMatch(
  referenceMasterKey: CryptoKey,
  candidateMasterKey: CryptoKey,
): Promise<boolean> {
  const probe = getRandomBytes(MASTER_KEY_BYTES);
  let opened: Uint8Array | null = null;
  try {
    const envelope = await encryptWithMasterKey(
      referenceMasterKey,
      probe,
      "private-profile",
    );
    try {
      opened = await decryptWithMasterKey(
        candidateMasterKey,
        envelope,
        "private-profile",
      );
    } catch {
      return false;
    }

    if (opened.byteLength !== probe.byteLength) return false;
    let difference = 0;
    for (let index = 0; index < probe.byteLength; index += 1) {
      difference |= (probe[index] ?? 0) ^ (opened[index] ?? 0);
    }
    return difference === 0;
  } finally {
    probe.fill(0);
    opened?.fill(0);
  }
}

/** Encrypts a private profile JSON object with the non-extractable account master key. */
export async function encryptPrivateProfile(
  masterKey: CryptoKey,
  privateProfile: Record<string, unknown>,
): Promise<EncryptedEnvelope> {
  const plaintext = serializePrivateProfile(privateProfile);
  try {
    return await encryptWithMasterKey(masterKey, plaintext, "private-profile");
  } finally {
    plaintext.fill(0);
  }
}

/** Decrypts and parses a private profile locally. Authentication failures throw. */
export async function decryptPrivateProfile(
  masterKey: CryptoKey,
  envelope: EncryptedEnvelope,
): Promise<Record<string, unknown>> {
  const plaintext = await decryptWithMasterKey(masterKey, envelope, "private-profile");
  try {
    const parsed: unknown = JSON.parse(textDecoder.decode(plaintext));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Private profile payload is not an object");
    }
    return parsed as Record<string, unknown>;
  } finally {
    plaintext.fill(0);
  }
}


export type DeviceSigningKeyFormat = "software" | "native-handle";

export interface DeviceSigningKeyMaterial {
  accountPublicId: string;
  deviceId: string;
  signingPublicKey: Uint8Array;
  signingPrivateKey: Uint8Array;
  keyFormat?: DeviceSigningKeyFormat;
}

const DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export async function encryptDeviceSigningKey(
  masterKey: CryptoKey,
  material: DeviceSigningKeyMaterial,
): Promise<EncryptedEnvelope> {
  if (
    !/^(?:1|[0-9]{9})$/u.test(material.accountPublicId) ||
    !DEVICE_ID_PATTERN.test(material.deviceId) ||
    !(material.signingPublicKey instanceof Uint8Array) ||
    material.signingPublicKey.byteLength !== 32 ||
    !(material.signingPrivateKey instanceof Uint8Array)
  ) {
    throw new Error("Invalid MLS device signing key material");
  }

  let isNativeHandle = false;
  try {
    decodeNativeMlsKeyHandle(material.signingPrivateKey);
    isNativeHandle = true;
  } catch {
    // The existing software-key representation is checked below.
  }

  const keyFormat = material.keyFormat ?? (isNativeHandle ? "native-handle" : "software");
  if (keyFormat === "native-handle") {
    if (!isNativeHandle) throw new Error("Invalid native device signing key handle");
  } else if (
    keyFormat !== "software" ||
    isNativeHandle ||
    (material.signingPrivateKey.byteLength !== 32 && material.signingPrivateKey.byteLength !== 48)
  ) {
    throw new Error("Invalid software MLS device signing key material");
  }

  const record = keyFormat === "native-handle"
    ? {
        version: 2,
        keyFormat,
        accountPublicId: material.accountPublicId,
        deviceId: material.deviceId,
        signingPublicKey: encodeBase64Url(material.signingPublicKey),
        signingPrivateKey: encodeBase64Url(material.signingPrivateKey),
      }
    : {
        version: 1,
        accountPublicId: material.accountPublicId,
        deviceId: material.deviceId,
        signingPublicKey: encodeBase64Url(material.signingPublicKey),
        signingPrivateKey: encodeBase64Url(material.signingPrivateKey),
      };
  const serialized = textEncoder.encode(JSON.stringify(record));

  try {
    return await encryptWithMasterKey(masterKey, serialized, "device-signing-key");
  } finally {
    serialized.fill(0);
  }
}

export async function decryptDeviceSigningKey(
  masterKey: CryptoKey,
  envelope: EncryptedEnvelope,
): Promise<DeviceSigningKeyMaterial & { keyFormat: DeviceSigningKeyFormat }> {
  const plaintext = await decryptWithMasterKey(masterKey, envelope, "device-signing-key");

  try {
    const parsed: unknown = JSON.parse(textDecoder.decode(plaintext));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Invalid encrypted MLS device record");
    }

    const record = parsed as Record<string, unknown>;
    const keys = Object.keys(record).sort().join(",");
    const isSoftwareV1 =
      record.version === 1 &&
      keys === "accountPublicId,deviceId,signingPrivateKey,signingPublicKey,version";
    const isNativeV2 =
      record.version === 2 &&
      record.keyFormat === "native-handle" &&
      keys === "accountPublicId,deviceId,keyFormat,signingPrivateKey,signingPublicKey,version";
    if (
      (!isSoftwareV1 && !isNativeV2) ||
      typeof record.accountPublicId !== "string" ||
      !/^(?:1|[0-9]{9})$/u.test(record.accountPublicId) ||
      typeof record.deviceId !== "string" ||
      !DEVICE_ID_PATTERN.test(record.deviceId) ||
      typeof record.signingPublicKey !== "string" ||
      typeof record.signingPrivateKey !== "string"
    ) {
      throw new Error("Invalid encrypted MLS device record");
    }

    const signingPublicKey = decodeBase64Url(record.signingPublicKey);
    const signingPrivateKey = decodeBase64Url(record.signingPrivateKey);
    const keyFormat: DeviceSigningKeyFormat = isNativeV2 ? "native-handle" : "software";
    let privateKeyValid = false;
    if (keyFormat === "native-handle") {
      try {
        decodeNativeMlsKeyHandle(signingPrivateKey);
        privateKeyValid = true;
      } catch {
        privateKeyValid = false;
      }
    } else {
      privateKeyValid = signingPrivateKey.byteLength === 32 || signingPrivateKey.byteLength === 48;
    }

    if (signingPublicKey.byteLength !== 32 || !privateKeyValid) {
      signingPublicKey.fill(0);
      signingPrivateKey.fill(0);
      throw new Error("Invalid encrypted MLS device key lengths");
    }

    return {
      accountPublicId: record.accountPublicId,
      deviceId: record.deviceId,
      signingPublicKey,
      signingPrivateKey,
      keyFormat,
    };
  } finally {
    plaintext.fill(0);
  }
}


/**
 * Encrypts an already TLS-encoded MLS private object. The purpose and the
 * account/record binding are included in both HKDF info and AES-GCM AAD.
 * Public MLS values should not be stored through this private-state path.
 */
export async function encryptMlsStateBytes(
  masterKey: CryptoKey,
  purpose: MlsEnvelopePurpose,
  binding: MlsEnvelopeBinding,
  serialized: Uint8Array,
): Promise<EncryptedEnvelope> {
  validateMlsBinding(binding);
  if (
    !(serialized instanceof Uint8Array) ||
    serialized.byteLength === 0 ||
    serialized.byteLength > (purpose === "mls-history-backup" ? MAX_MLS_HISTORY_BACKUP_BYTES : MAX_MLS_STATE_BYTES)
  ) {
    throw new Error("MLS encrypted state exceeds the allowed size");
  }

  return encryptWithMasterKey(masterKey, serialized, purpose, binding);
}

/**
 * Decrypts one account/record-bound MLS state envelope. The caller owns the
 * returned plaintext buffer and must clear it after decoding or on failure.
 */
export async function decryptMlsStateBytes(
  masterKey: CryptoKey,
  purpose: MlsEnvelopePurpose,
  binding: MlsEnvelopeBinding,
  envelope: EncryptedEnvelope,
): Promise<Uint8Array> {
  validateMlsBinding(binding);
  const plaintext = await decryptWithMasterKey(masterKey, envelope, purpose, binding);
  if (plaintext.byteLength === 0 ||
      plaintext.byteLength > (purpose === "mls-history-backup" ? MAX_MLS_HISTORY_BACKUP_BYTES : MAX_MLS_STATE_BYTES)) {
    plaintext.fill(0);
    throw new Error("Decrypted MLS state exceeds the allowed size");
  }
  return plaintext;
}


/** Encrypts an opaque transport queue record with a purpose-separated, account/record-bound key. */
export async function encryptMlsQueueBytes(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  serialized: Uint8Array,
): Promise<EncryptedEnvelope> {
  validateMlsBinding(binding);
  if (
    !(serialized instanceof Uint8Array) ||
    serialized.byteLength === 0 ||
    serialized.byteLength > MAX_MLS_QUEUE_BYTES
  ) {
    throw new Error("MLS transport queue record exceeds the allowed size");
  }
  return encryptWithMasterKey(masterKey, serialized, "mls-transport-queue", binding);
}

/** Decrypts a queue record; callers must wipe the returned plaintext buffer. */
export async function decryptMlsQueueBytes(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  envelope: EncryptedEnvelope,
): Promise<Uint8Array> {
  validateMlsBinding(binding);
  const plaintext = await decryptWithMasterKey(masterKey, envelope, "mls-transport-queue", binding);
  if (plaintext.byteLength === 0 || plaintext.byteLength > MAX_MLS_QUEUE_BYTES) {
    plaintext.fill(0);
    throw new Error("Decrypted MLS transport queue record exceeds the allowed size");
  }
  return plaintext;
}


/** Stores only AES-GCM ciphertext for a composer message waiting for MLS Welcome. */
export async function encryptMlsPendingMessageDraftBytes(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  serialized: Uint8Array,
): Promise<EncryptedEnvelope> {
  validateMlsBinding(binding);
  if (!(serialized instanceof Uint8Array) || serialized.byteLength === 0 ||
      serialized.byteLength > MAX_MLS_PENDING_DRAFT_BYTES) {
    throw new Error("MLS pending message draft exceeds the allowed size");
  }
  return encryptWithMasterKey(masterKey, serialized, "mls-pending-message-draft", binding);
}

/** Decrypts one local draft; the caller must wipe the returned plaintext bytes. */
export async function decryptMlsPendingMessageDraftBytes(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  envelope: EncryptedEnvelope,
): Promise<Uint8Array> {
  validateMlsBinding(binding);
  const plaintext = await decryptWithMasterKey(
    masterKey, envelope, "mls-pending-message-draft", binding,
  );
  if (plaintext.byteLength === 0 || plaintext.byteLength > MAX_MLS_PENDING_DRAFT_BYTES) {
    plaintext.fill(0);
    throw new Error("Decrypted MLS pending message draft exceeds the allowed size");
  }
  return plaintext;
}

const MAX_MLS_INVITATION_OPERATION_BYTES = 16 * 1024;

/** Encrypts one durable invitation-operation ledger entry using its own HKDF/AES-GCM purpose. */
export async function encryptMlsInvitationOperationBytes(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  serialized: Uint8Array,
): Promise<EncryptedEnvelope> {
  validateMlsBinding(binding);
  if (!(serialized instanceof Uint8Array) || serialized.byteLength === 0 ||
      serialized.byteLength > MAX_MLS_INVITATION_OPERATION_BYTES) {
    throw new Error("MLS invitation operation exceeds the allowed size");
  }
  return encryptWithMasterKey(masterKey, serialized, "mls-invitation-operation", binding);
}

/** Decrypts one invitation ledger entry; callers must wipe the returned bytes. */
export async function decryptMlsInvitationOperationBytes(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  envelope: EncryptedEnvelope,
): Promise<Uint8Array> {
  validateMlsBinding(binding);
  const plaintext = await decryptWithMasterKey(masterKey, envelope, "mls-invitation-operation", binding);
  if (plaintext.byteLength === 0 || plaintext.byteLength > MAX_MLS_INVITATION_OPERATION_BYTES) {
    plaintext.fill(0);
    throw new Error("Decrypted MLS invitation operation exceeds the allowed size");
  }
  return plaintext;
}


/** Encrypts a bounded history-only snapshot with a dedicated purpose and account/snapshot binding. */
export async function encryptMlsHistoryBackupBytes(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  serialized: Uint8Array,
): Promise<EncryptedEnvelope> {
  validateMlsBinding(binding);
  if (!(serialized instanceof Uint8Array) || serialized.byteLength === 0 ||
      serialized.byteLength > MAX_MLS_HISTORY_BACKUP_BYTES) {
    throw new Error("MLS history backup exceeds the allowed size");
  }
  return encryptWithMasterKey(masterKey, serialized, "mls-history-backup", binding);
}

/** Decrypts a history-only snapshot; callers must clear the returned buffer. */
export async function decryptMlsHistoryBackupBytes(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  envelope: EncryptedEnvelope,
): Promise<Uint8Array> {
  validateMlsBinding(binding);
  const plaintext = await decryptWithMasterKey(masterKey, envelope, "mls-history-backup", binding);
  if (plaintext.byteLength === 0 || plaintext.byteLength > MAX_MLS_HISTORY_BACKUP_BYTES) {
    plaintext.fill(0);
    throw new Error("Decrypted MLS history backup exceeds the allowed size");
  }
  return plaintext;
}
