import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, webcrypto } from "node:crypto";
import {
  decryptCloudMedia,
  decryptCloudMessage,
  encryptCloudMedia,
  encryptCloudMessage,
  getCloudMessageKeyId,
  isCloudMediaEnvelope,
  isCloudMessageEnvelope,
} from "../.test-build/src/cloud-message-crypto.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const conversationId = "523e4567-e89b-42d3-a456-426614174104";
const clientMessageId = "cloud-message-client-id-0001";
const senderPublicId = "123456789";

function createServerKeyPair() {
  const pair = generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });
  const toBase64Url = (value) => Buffer.from(value).toString("base64url");
  return {
    publicKey: toBase64Url(pair.publicKey),
    privateKey: toBase64Url(pair.privateKey),
  };
}

test("cloud messages use a server-readable RSA-OAEP + AES-256-GCM envelope", async () => {
  const keys = createServerKeyPair();
  const keyId = await getCloudMessageKeyId(keys.publicKey);
  const envelope = await encryptCloudMessage(
    keys.publicKey,
    keyId,
    { conversationId, clientMessageId, senderPublicId },
    "Привет! Проверка облачной переписки.",
  );
  assert.equal(isCloudMessageEnvelope(envelope), true);
  assert.equal(
    await decryptCloudMessage(
      keys.privateKey,
      keyId,
      { conversationId, clientMessageId, senderPublicId },
      envelope,
    ),
    "Привет! Проверка облачной переписки.",
  );
});

test("cloud message ciphertext is bound to the conversation, sender and idempotency ID", async () => {
  const keys = createServerKeyPair();
  const keyId = await getCloudMessageKeyId(keys.publicKey);
  const envelope = await encryptCloudMessage(
    keys.publicKey,
    keyId,
    { conversationId, clientMessageId, senderPublicId },
    "Bound message",
  );
  await assert.rejects(
    () => decryptCloudMessage(
      keys.privateKey,
      keyId,
      { conversationId: "623e4567-e89b-42d3-a456-426614174006", clientMessageId, senderPublicId },
      envelope,
    ),
  );
  await assert.rejects(
    () => decryptCloudMessage(
      keys.privateKey,
      keyId,
      { conversationId, clientMessageId: "cloud-message-client-id-0002", senderPublicId },
      envelope,
    ),
  );
});

test("cloud message envelopes reject malformed fields and unsupported keys", async () => {
  const keys = createServerKeyPair();
  const keyId = await getCloudMessageKeyId(keys.publicKey);
  const envelope = await encryptCloudMessage(
    keys.publicKey,
    keyId,
    { conversationId, clientMessageId, senderPublicId },
    "Message",
  );
  assert.equal(isCloudMessageEnvelope({ ...envelope, version: 2 }), false);
  assert.equal(isCloudMessageEnvelope({ ...envelope, wrappedKey: "bad" }), false);
  await assert.rejects(
    () => encryptCloudMessage(keys.publicKey, "AAAAAAAAAAAAAAAA", {
      conversationId, clientMessageId, senderPublicId,
    }, "Message"),
    /public key ID mismatch/u,
  );
  await assert.rejects(
    () => encryptCloudMessage(keys.publicKey, keyId, {
      conversationId, clientMessageId, senderPublicId,
    }, "   "),
    /empty or too long/u,
  );
});

test("cloud messages accept the full supported length after UTF-8 and JSON expansion", async () => {
  const keys = createServerKeyPair();
  const keyId = await getCloudMessageKeyId(keys.publicKey);
  const text = "あ".repeat(12_000);
  const envelope = await encryptCloudMessage(
    keys.publicKey,
    keyId,
    { conversationId, clientMessageId, senderPublicId },
    text,
  );
  assert.ok(envelope.ciphertext.length > 24_000);
  assert.equal(isCloudMessageEnvelope(envelope), true);
  assert.equal(
    await decryptCloudMessage(
      keys.privateKey,
      keyId,
      { conversationId, clientMessageId, senderPublicId },
      envelope,
    ),
    text,
  );
});


test("cloud voice attachments use an authenticated RSA-OAEP + AES-256-GCM envelope", async () => {
  const keys = createServerKeyPair();
  const keyId = await getCloudMessageKeyId(keys.publicKey);
  const mediaId = "623e4567-e89b-42d3-a456-426614174104";
  const mediaBytes = Uint8Array.from([
    0x1a, 0x45, 0xdf, 0xa3, 0x93, 0x42, 0x82, 0x88,
    0x53, 0x4b, 0x59, 0x20, 0x76, 0x6f, 0x69, 0x63,
  ]);
  const context = { mediaId, senderPublicId };
  const envelope = await encryptCloudMedia(keys.publicKey, keyId, context, mediaBytes);
  assert.equal(isCloudMediaEnvelope(envelope), true);
  assert.deepEqual(
    await decryptCloudMedia(keys.privateKey, keyId, context, envelope, mediaBytes.length),
    mediaBytes,
  );
});

test("cloud voice attachment ciphertext is bound to the media ID and sender and enforces size", async () => {
  const keys = createServerKeyPair();
  const keyId = await getCloudMessageKeyId(keys.publicKey);
  const context = {
    mediaId: "723e4567-e89b-42d3-a456-426614174105",
    senderPublicId,
  };
  const bytes = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
  const envelope = await encryptCloudMedia(keys.publicKey, keyId, context, bytes);
  await assert.rejects(
    () => decryptCloudMedia(keys.privateKey, keyId, {
      mediaId: "823e4567-e89b-42d3-a456-426614174106",
      senderPublicId,
    }, envelope, bytes.length),
  );
  await assert.rejects(
    () => decryptCloudMedia(keys.privateKey, keyId, {
      ...context,
      senderPublicId: "987654321",
    }, envelope, bytes.length),
  );
  await assert.rejects(
    () => decryptCloudMedia(keys.privateKey, keyId, context, envelope, bytes.length + 1),
    /size does not match/u,
  );
  assert.equal(isCloudMediaEnvelope({ ...envelope, ciphertext: "bad" }), false);
  assert.equal(isCloudMediaEnvelope({ ...envelope, extra: true }), false);
});

test("cloud voice attachment encryption rejects empty and oversized media", async () => {
  const keys = createServerKeyPair();
  const keyId = await getCloudMessageKeyId(keys.publicKey);
  const context = {
    mediaId: "923e4567-e89b-42d3-a456-426614174107",
    senderPublicId,
  };
  await assert.rejects(
    () => encryptCloudMedia(keys.publicKey, keyId, context, new Uint8Array(0)),
    /empty or too large/u,
  );
  await assert.rejects(
    () => encryptCloudMedia(keys.publicKey, keyId, context, new Uint8Array(6 * 1024 * 1024 + 1)),
    /empty or too large/u,
  );
});
