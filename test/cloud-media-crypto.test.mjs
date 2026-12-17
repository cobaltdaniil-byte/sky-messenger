import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, webcrypto } from "node:crypto";
import {
  decryptCloudMedia,
  encryptCloudMedia,
  isCloudMediaEnvelope,
} from "../.test-build/src/cloud-media-crypto.js";
import { getCloudMessageKeyId } from "../.test-build/src/cloud-message-crypto.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const STORY_ID = "11111111-1111-4111-8111-111111111111";
const AUTHOR_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_STORY_ID = "33333333-3333-4333-8333-333333333333";
const CONTEXT = {
  storyId: STORY_ID,
  authorPublicId: "123456789",
  assetKind: "content",
};

function makeKeyPair() {
  const pair = generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });
  return {
    publicKey: Buffer.from(pair.publicKey).toString("base64url"),
    privateKey: Buffer.from(pair.privateKey).toString("base64url"),
  };
}

test("cloud media encrypts and decrypts a binary story payload", async () => {
  const keys = makeKeyPair();
  const keyId = await getCloudMessageKeyId(keys.publicKey);
  const original = Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x10, 0x80, 0x41, 0x42, 0x43]);
  const envelope = await encryptCloudMedia(keys.publicKey, keyId, CONTEXT, original);

  assert.equal(isCloudMediaEnvelope(envelope), true);
  assert.notDeepEqual(Buffer.from(envelope.ciphertext), Buffer.from(original));
  const recovered = await decryptCloudMedia(keys.privateKey, keyId, CONTEXT, envelope);
  assert.deepEqual(recovered, original);
});

test("cloud media AAD prevents moving an envelope to another story or asset slot", async () => {
  const keys = makeKeyPair();
  const keyId = await getCloudMessageKeyId(keys.publicKey);
  const envelope = await encryptCloudMedia(
    keys.publicKey,
    keyId,
    CONTEXT,
    Uint8Array.from([1, 2, 3, 4]),
  );

  await assert.rejects(
    decryptCloudMedia(keys.privateKey, keyId, { ...CONTEXT, storyId: OTHER_STORY_ID }, envelope),
  );
  await assert.rejects(
    decryptCloudMedia(keys.privateKey, keyId, { ...CONTEXT, assetKind: "thumbnail" }, envelope),
  );
});

test("cloud media rejects oversized payloads before encryption", async () => {
  const keys = makeKeyPair();
  const keyId = await getCloudMessageKeyId(keys.publicKey);
  await assert.rejects(
    encryptCloudMedia(
      keys.publicKey,
      keyId,
      { ...CONTEXT, assetKind: "thumbnail" },
      new Uint8Array(256 * 1024 + 1),
    ),
    /too large/,
  );
  await assert.rejects(
    encryptCloudMedia(
      keys.publicKey,
      keyId,
      CONTEXT,
      new Uint8Array(6 * 1024 * 1024 + 1),
    ),
    /too large/,
  );
});

test("cloud media envelope validation rejects unsupported and malformed fields", () => {
  assert.equal(isCloudMediaEnvelope(null), false);
  assert.equal(isCloudMediaEnvelope({
    version: 1,
    algorithm: "RSA-OAEP-256+A256GCM",
    keyId: "short",
    nonce: "short",
    wrappedKey: "short",
    ciphertext: "short",
  }), false);
});
