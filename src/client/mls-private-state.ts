import {
  clientStateDecoder,
  clientStateEncoder,
  encode,
  privateKeyPackageDecoder,
  privateKeyPackageEncoder,
  keyPackageDecoder,
  keyPackageEncoder,
  type ClientState,
  type KeyPackage,
  type Decoder,
  type PrivateKeyPackage,
} from "ts-mls";
import type { EncryptedEnvelope } from "../auth/validation.js";
import {
  decryptMlsStateBytes,
  encryptMlsStateBytes,
  type MlsEnvelopeBinding,
} from "./key-envelopes.js";

export interface DecryptedMlsState<T> {
  value: T;
  /** Clears every decoded byte field, which is backed by the retained decode buffer. */
  dispose(): void;
}

function decodeOwned<T>(
  decoder: Decoder<T>,
  plaintext: Uint8Array,
): DecryptedMlsState<T> {
  let backing: Uint8Array | null = null;
  try {
    // ts-mls TLS byte decoders return subarray views into their input. Keep this
    // private copy alive for the lifetime of the decoded object, then wipe it
    // through dispose(); the decrypted envelope buffer itself is wiped below.
    backing = plaintext.slice();
    const decoded = decoder(backing, 0);
    if (!decoded || decoded[1] !== backing.byteLength) {
      throw new Error("Stored MLS state is malformed or has trailing data");
    }

    const ownedBuffer = backing;
    let disposed = false;
    return {
      value: decoded[0],
      dispose() {
        if (disposed) return;
        disposed = true;
        ownedBuffer.fill(0);
      },
    };
  } catch (error) {
    backing?.fill(0);
    throw error;
  } finally {
    plaintext.fill(0);
  }
}

async function encryptEncodedState<T>(
  masterKey: CryptoKey,
  purpose: "mls-private-key-package" | "mls-public-key-package" | "mls-client-state",
  binding: MlsEnvelopeBinding,
  encoder: (value: T) => Uint8Array,
  value: T,
): Promise<EncryptedEnvelope> {
  const serialized = encoder(value);
  try {
    return await encryptMlsStateBytes(masterKey, purpose, binding, serialized);
  } finally {
    serialized.fill(0);
  }
}

async function decryptDecodedState<T>(
  masterKey: CryptoKey,
  purpose: "mls-private-key-package" | "mls-public-key-package" | "mls-client-state",
  binding: MlsEnvelopeBinding,
  envelope: EncryptedEnvelope,
  decoder: Decoder<T>,
): Promise<DecryptedMlsState<T>> {
  const plaintext = await decryptMlsStateBytes(masterKey, purpose, binding, envelope);
  return decodeOwned(decoder, plaintext);
}

/** Encrypts a ts-mls PrivateKeyPackage using its official TLS codec. */
export function encryptPrivateKeyPackage(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  value: PrivateKeyPackage,
): Promise<EncryptedEnvelope> {
  return encryptEncodedState(
    masterKey,
    "mls-private-key-package",
    binding,
    (item) => encode(privateKeyPackageEncoder, item),
    value,
  );
}

/**
 * Restores a PrivateKeyPackage. Its decoded private-key arrays remain valid
 * until dispose() is called; callers must dispose after createGroup/joinGroup
 * has consumed the package or when abandoning the operation.
 */
export function decryptPrivateKeyPackage(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  envelope: EncryptedEnvelope,
): Promise<DecryptedMlsState<PrivateKeyPackage>> {
  return decryptDecodedState(
    masterKey,
    "mls-private-key-package",
    binding,
    envelope,
    privateKeyPackageDecoder,
  );
}

/** Encrypts the public half of a KeyPackage with its own account-bound purpose. */
export function encryptPublicKeyPackage(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  value: KeyPackage,
): Promise<EncryptedEnvelope> {
  return encryptEncodedState(
    masterKey,
    "mls-public-key-package",
    binding,
    (item) => encode(keyPackageEncoder, item),
    value,
  );
}

/** Restores a public KeyPackage while retaining ownership of its decoded byte arrays. */
export function decryptPublicKeyPackage(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  envelope: EncryptedEnvelope,
): Promise<DecryptedMlsState<KeyPackage>> {
  return decryptDecodedState(
    masterKey,
    "mls-public-key-package",
    binding,
    envelope,
    keyPackageDecoder,
  );
}

/** Encrypts an MLS ClientState, including its epoch secrets and ratchet state. */
export function encryptClientState(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  value: ClientState,
): Promise<EncryptedEnvelope> {
  return encryptEncodedState(
    masterKey,
    "mls-client-state",
    binding,
    (item) => encode(clientStateEncoder, item),
    value,
  );
}

/**
 * Restores a ClientState with an explicit lifetime. Its secret byte fields are
 * backed by a private decode buffer and are cleared together by dispose().
 */
export function decryptClientState(
  masterKey: CryptoKey,
  binding: MlsEnvelopeBinding,
  envelope: EncryptedEnvelope,
): Promise<DecryptedMlsState<ClientState>> {
  return decryptDecodedState(
    masterKey,
    "mls-client-state",
    binding,
    envelope,
    clientStateDecoder,
  );
}
