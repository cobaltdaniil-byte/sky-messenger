import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { deriveRecoveryAuthPublicKey, signRecoveryChallenge } from "../.test-build/src/client/recovery-auth.js";
import {
  buildRecoveryChallengeMessage,
  verifyRecoveryChallengeSignature,
} from "../.test-build/src/auth/recovery-proof.js";

const recoveryPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const otherValidPhrase = "letter advice cage absurd amount doctor acoustic avoid letter advice cage above";

test("recovery proof public key is deterministic and phrase-specific", async () => {
  const publicKeyA = await deriveRecoveryAuthPublicKey(recoveryPhrase);
  const publicKeyB = await deriveRecoveryAuthPublicKey(recoveryPhrase);
  const otherPublicKey = await deriveRecoveryAuthPublicKey(otherValidPhrase);

  assert.match(publicKeyA, /^[A-Za-z0-9_-]{43}$/u);
  assert.equal(publicKeyA, publicKeyB);
  assert.notEqual(publicKeyA, otherPublicKey);
});

test("recovery proof signs the canonical challenge and verifies with strict Ed25519", async () => {
  const challengeId = randomBytes(32).toString("base64url");
  const challengeNonce = randomBytes(32).toString("base64url");
  const publicKey = await deriveRecoveryAuthPublicKey(recoveryPhrase);
  const signature = await signRecoveryChallenge(recoveryPhrase, challengeId, challengeNonce);

  assert.match(signature, /^[A-Za-z0-9_-]{86}$/u);
  assert.equal(
    await verifyRecoveryChallengeSignature(publicKey, challengeId, challengeNonce, signature),
    true,
  );
  assert.equal(
    await verifyRecoveryChallengeSignature(
      publicKey,
      challengeId,
      randomBytes(32).toString("base64url"),
      signature,
    ),
    false,
    "A signature must be bound to the exact server nonce",
  );
});

test("a valid but different BIP-39 phrase cannot sign for the registered recovery key", async () => {
  const challengeId = randomBytes(32).toString("base64url");
  const challengeNonce = randomBytes(32).toString("base64url");
  const registeredPublicKey = await deriveRecoveryAuthPublicKey(recoveryPhrase);
  const wrongPhraseSignature = await signRecoveryChallenge(otherValidPhrase, challengeId, challengeNonce);

  assert.equal(
    await verifyRecoveryChallengeSignature(
      registeredPublicKey,
      challengeId,
      challengeNonce,
      wrongPhraseSignature,
    ),
    false,
  );
});

test("recovery proof rejects invalid mnemonics and malformed challenge values", async () => {
  await assert.rejects(
    () => deriveRecoveryAuthPublicKey("abandon abandon abandon"),
    /Recovery phrase is invalid/u,
  );
  await assert.rejects(
    () => signRecoveryChallenge(recoveryPhrase, "not-a-challenge", "also-invalid"),
    /Invalid recovery challenge/u,
  );
  assert.throws(
    () => buildRecoveryChallengeMessage("not-a-challenge", "also-invalid"),
    /Invalid recovery challenge/u,
  );
  assert.equal(
    await verifyRecoveryChallengeSignature("not-a-public-key", "bad", "bad", "bad"),
    false,
  );
});
