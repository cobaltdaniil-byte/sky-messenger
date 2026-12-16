import * as ed25519 from "@noble/ed25519";
import { mnemonicToSeedWebcrypto } from "@scure/bip39";
import { buildRecoveryChallengeMessage, encodeRecoveryBase64Url } from "../auth/recovery-proof.js";
import { validateRecoveryPhrase } from "./recovery.js";

const encoder = new TextEncoder();
const RECOVERY_AUTH_SALT = encoder.encode("SKY-MESSENGER|RECOVERY-AUTH|HKDF-SALT|v1");
const RECOVERY_AUTH_INFO = encoder.encode("SKY-MESSENGER|RECOVERY-AUTH|ED25519-SEED|v1");

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function normalizeMnemonic(value: string): string {
  return value.normalize("NFKD").trim().split(/\s+/u).join(" ");
}

/**
 * Derives a separate RFC 8032 Ed25519 seed from the BIP-39 seed.
 * HKDF labels are purpose-separated from the existing recovery-envelope key.
 */
async function deriveRecoverySigningSeedFromBip39Seed(bip39Seed: Uint8Array): Promise<Uint8Array> {
  if (!(bip39Seed instanceof Uint8Array) || bip39Seed.byteLength !== 64) {
    throw new Error("Invalid BIP-39 seed");
  }

  const hkdfKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(bip39Seed),
    "HKDF",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(RECOVERY_AUTH_SALT),
      info: toArrayBuffer(RECOVERY_AUTH_INFO),
    },
    hkdfKey,
    256,
  );
  return new Uint8Array(derived);
}

/** Derives the public key from an already-held BIP-39 seed; caller owns and clears the seed. */
export async function deriveRecoveryAuthPublicKeyFromSeed(bip39Seed: Uint8Array): Promise<string> {
  const signingSeed = await deriveRecoverySigningSeedFromBip39Seed(bip39Seed);
  try {
    const publicKey = await ed25519.getPublicKeyAsync(signingSeed);
    try {
      return encodeRecoveryBase64Url(publicKey);
    } finally {
      publicKey.fill(0);
    }
  } finally {
    signingSeed.fill(0);
  }
}

/** Returns the stable 32-byte Ed25519 public key as canonical base64url. */
export async function deriveRecoveryAuthPublicKey(recoveryPhrase: string): Promise<string> {
  const phrase = normalizeMnemonic(recoveryPhrase);
  if (!validateRecoveryPhrase(phrase)) {
    throw new Error("Recovery phrase is invalid");
  }
  const bip39Seed = await mnemonicToSeedWebcrypto(phrase);
  try {
    return await deriveRecoveryAuthPublicKeyFromSeed(bip39Seed);
  } finally {
    bip39Seed.fill(0);
  }
}

/**
 * Signs one server-issued, one-time recovery challenge.
 * The phrase and every derived secret remain local to the caller.
 */
async function deriveRecoverySigningSeed(recoveryPhrase: string): Promise<Uint8Array> {
  const phrase = normalizeMnemonic(recoveryPhrase);
  if (!validateRecoveryPhrase(phrase)) {
    throw new Error("Recovery phrase is invalid");
  }
  const bip39Seed = await mnemonicToSeedWebcrypto(phrase);
  try {
    return await deriveRecoverySigningSeedFromBip39Seed(bip39Seed);
  } finally {
    bip39Seed.fill(0);
  }
}

export async function signRecoveryChallenge(
  recoveryPhrase: string,
  challengeId: string,
  challengeNonce: string,
): Promise<string> {
  const signingSeed = await deriveRecoverySigningSeed(recoveryPhrase);
  let message: Uint8Array | null = null;
  try {
    message = buildRecoveryChallengeMessage(challengeId, challengeNonce);
    const signature = await ed25519.signAsync(message, signingSeed);
    try {
      return encodeRecoveryBase64Url(signature);
    } finally {
      signature.fill(0);
    }
  } finally {
    signingSeed.fill(0);
    message?.fill(0);
  }
}
