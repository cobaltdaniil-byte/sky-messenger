import assert from "node:assert/strict";
import test from "node:test";
import {
  encryptCloudMedia,
  encryptCloudMessage,
  getCloudMessageKeyId,
} from "../.test-build/src/cloud-message-crypto.js";
import { handleMessagingRequest } from "../.test-build/src/messaging.js";

const SESSION = "A".repeat(43);
const CONVERSATION_ID = "123e4567-e89b-42d3-a456-426614174000";
const CLIENT_MESSAGE_ID = "0123456789abcdef0123456789abcdef";
const MEDIA_ID = "223e4567-e89b-42d3-a456-426614174001";
const SENDER_PUBLIC_ID = "123456789";
const RECIPIENT_PUBLIC_ID = "987654321";
const WEBM_BYTES = Uint8Array.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x93, 0x42, 0x82, 0x88,
  0x53, 0x4b, 0x59, 0x20, 0x76, 0x6f, 0x69, 0x63,
  0x65, 0x2d, 0x66, 0x69, 0x78, 0x74, 0x75, 0x72,
]);

function base64Url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

async function makeFixture({ member = true } = {}) {
  const keys = await crypto.subtle.generateKey({
    name: "RSA-OAEP",
    modulusLength: 3072,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  }, true, ["encrypt", "decrypt"]);
  const publicKey = base64Url(new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey)));
  const privateKey = base64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey)));
  const keyId = await getCloudMessageKeyId(publicKey);
  const mediaEnvelope = await encryptCloudMedia(
    publicKey,
    keyId,
    { mediaId: MEDIA_ID, senderPublicId: SENDER_PUBLIC_ID },
    WEBM_BYTES,
  );
  const mediaRow = {
    media_id: MEDIA_ID,
    content_type: "audio/webm",
    duration_ms: 2_000,
    size_bytes: WEBM_BYTES.length,
    envelope_json: JSON.stringify(mediaEnvelope),
    sender_public_id: SENDER_PUBLIC_ID,
  };
  const dbCalls = [];
  const db = {
    prepare(query) {
      const call = { query, values: [] };
      dbCalls.push(call);
      const statement = {
        get query() { return call.query; },
        get values() { return call.values; },
        bind(...values) {
          call.values = values;
          return statement;
        },
        async first() {
          if (query.includes("FROM sessions s INNER JOIN accounts a")) {
            return {
              account_uuid: "account-recipient",
              public_id: RECIPIENT_PUBLIC_ID,
              display_name: "Recipient",
              role: "user",
              device_uuid: null,
            };
          }
          if (query.includes("FROM conversation_members")) return member ? { ok: 1 } : null;
          if (query.includes("FROM encrypted_message_media media")) return mediaRow;
          return null;
        },
        async run() {
          return { success: true, meta: { changes: 1 } };
        },
        async all() {
          return { results: [] };
        },
      };
      return statement;
    },
  };
  const env = {
    DB: db,
    MESSAGE_ENCRYPTION_PUBLIC_KEY: publicKey,
    MESSAGE_ENCRYPTION_PRIVATE_KEY: privateKey,
  };
  return { env, dbCalls, mediaEnvelope };
}

function mediaRequest(range) {
  const headers = {
    Origin: "https://sky-messenger.test",
    Cookie: "__Host-sky_session=" + SESSION,
  };
  if (range) headers.Range = range;
  return new Request(
    "https://sky-messenger.test/api/v1/conversations/" + CONVERSATION_ID +
      "/messages/" + CLIENT_MESSAGE_ID + "/media",
    { method: "GET", headers },
  );
}

async function getMedia(env, range) {
  const request = mediaRequest(range);
  return handleMessagingRequest(request, new URL(request.url), env);
}

test("authorised voice-media GET streams the authenticated WebM bytes with correct headers", async () => {
  const fixture = await makeFixture();
  const response = await getMedia(fixture.env);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "audio/webm");
  assert.equal(response.headers.get("Accept-Ranges"), "bytes");
  assert.equal(response.headers.get("Content-Length"), String(WEBM_BYTES.length));
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), WEBM_BYTES);
  assert.deepEqual(
    fixture.dbCalls.find((call) => call.query.includes("FROM conversation_members"))?.values,
    [CONVERSATION_ID, "account-recipient"],
  );
});

test("voice-media Range request returns exactly the requested bytes with HTTP 206", async () => {
  const fixture = await makeFixture();
  const response = await getMedia(fixture.env, "bytes=4-11");

  assert.equal(response.status, 206);
  assert.equal(response.headers.get("Content-Range"), "bytes 4-11/" + WEBM_BYTES.length);
  assert.equal(response.headers.get("Content-Length"), "8");
  assert.equal(response.headers.get("Accept-Ranges"), "bytes");
  assert.deepEqual(
    new Uint8Array(await response.arrayBuffer()),
    WEBM_BYTES.slice(4, 12),
  );
});

test("voice-media Range supports suffix requests and rejects unsatisfiable ranges", async () => {
  const fixture = await makeFixture();
  const suffix = await getMedia(fixture.env, "bytes=-5");
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get("Content-Range"), "bytes 19-23/24");
  assert.deepEqual(
    new Uint8Array(await suffix.arrayBuffer()),
    WEBM_BYTES.slice(-5),
  );

  const invalid = await getMedia(fixture.env, "bytes=24-30");
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("Content-Range"), "bytes */24");
});

test("voice-media download is denied when the account is not a conversation member", async () => {
  const fixture = await makeFixture({ member: false });
  const response = await getMedia(fixture.env);

  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, "conversation_not_found");
  assert.equal(
    fixture.dbCalls.some((call) => call.query.includes("FROM encrypted_message_media media")),
    false,
  );
});


async function makeSendFixture() {
  const keys = await crypto.subtle.generateKey({
    name: "RSA-OAEP",
    modulusLength: 3072,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  }, true, ["encrypt", "decrypt"]);
  const publicKey = base64Url(new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey)));
  const privateKey = base64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey)));
  const keyId = await getCloudMessageKeyId(publicKey);
  const marker = "SKY_VOICE_V1:" + JSON.stringify({
    version: 1,
    mediaId: MEDIA_ID,
    contentType: "audio/webm",
    durationMs: 2_000,
    sizeBytes: WEBM_BYTES.length,
  });
  const messageEnvelope = await encryptCloudMessage(
    publicKey,
    keyId,
    {
      conversationId: CONVERSATION_ID,
      clientMessageId: CLIENT_MESSAGE_ID,
      senderPublicId: SENDER_PUBLIC_ID,
    },
    marker,
  );
  const mediaEnvelope = await encryptCloudMedia(
    publicKey,
    keyId,
    { mediaId: MEDIA_ID, senderPublicId: SENDER_PUBLIC_ID },
    WEBM_BYTES,
  );
  const statements = [];
  const calls = [];
  const db = {
    prepare(query) {
      const call = { query, values: [] };
      calls.push(call);
      const statement = {
        get query() { return call.query; },
        get values() { return call.values; },
        bind(...values) {
          call.values = values;
          return statement;
        },
        async first() {
          if (query.includes("FROM sessions s INNER JOIN accounts a")) {
            return {
              account_uuid: "account-sender",
              public_id: SENDER_PUBLIC_ID,
              display_name: "Sender",
              role: "user",
              device_uuid: null,
            };
          }
          if (query.includes("FROM conversations conversation")) return null;
          if (query.includes("FROM conversation_members")) return { ok: 1 };
          return null;
        },
        async run() {
          return { success: true, meta: { changes: 1 } };
        },
        async all() {
          return { results: [] };
        },
      };
      return statement;
    },
    async batch(values) {
      statements.push(...values);
      return values.map(() => ({ success: true, meta: { changes: 1 } }));
    },
  };
  return {
    env: { DB: db, MESSAGE_ENCRYPTION_PUBLIC_KEY: publicKey, MESSAGE_ENCRYPTION_PRIVATE_KEY: privateKey },
    calls,
    statements,
    messageEnvelope,
    mediaEnvelope,
  };
}

async function postVoiceMessage(env, messageEnvelope, mediaEnvelope, mediaOverrides = {}) {
  const request = new Request(
    "https://sky-messenger.test/api/v1/conversations/" + CONVERSATION_ID + "/messages",
    {
      method: "POST",
      headers: {
        Origin: "https://sky-messenger.test",
        Cookie: "__Host-sky_session=" + SESSION,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        clientMessageId: CLIENT_MESSAGE_ID,
        envelope: messageEnvelope,
        media: {
          mediaId: MEDIA_ID,
          contentType: "audio/webm",
          durationMs: 2_000,
          sizeBytes: WEBM_BYTES.length,
          envelope: mediaEnvelope,
          ...mediaOverrides,
        },
      }),
    },
  );
  return handleMessagingRequest(request, new URL(request.url), env);
}

test("POST accepts a native-compatible voice note and atomically stores only encrypted media", async () => {
  const fixture = await makeSendFixture();
  const response = await postVoiceMessage(
    fixture.env,
    fixture.messageEnvelope,
    fixture.mediaEnvelope,
  );

  assert.equal(response.status, 201);
  assert.equal((await response.json()).ok, true);
  assert.equal(fixture.statements.length, 3);
  assert.ok(fixture.statements.some((statement) =>
    statement.query.includes("INSERT INTO encrypted_message_media")));
  const mediaStatement = fixture.statements.find((statement) =>
    statement.query.includes("INSERT INTO encrypted_message_media"));
  assert.ok(mediaStatement);
  assert.equal(mediaStatement.values[1], MEDIA_ID);
  assert.equal(mediaStatement.values[2], "audio/webm");
  assert.equal(mediaStatement.values[3], 2_000);
  assert.equal(mediaStatement.values[4], WEBM_BYTES.length);
  assert.equal(mediaStatement.values[5].includes(Buffer.from(WEBM_BYTES).toString("base64")), false);
});

test("POST rejects voice metadata that does not match the encrypted attachment", async () => {
  const fixture = await makeSendFixture();
  const response = await postVoiceMessage(
    fixture.env,
    fixture.messageEnvelope,
    fixture.mediaEnvelope,
    { sizeBytes: WEBM_BYTES.length + 1 },
  );

  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_voice_message_media");
  assert.equal(fixture.statements.length, 0);
});


test("GET messages keeps regular text readable after joining encrypted voice media metadata", async () => {
  const keys = await crypto.subtle.generateKey({
    name: "RSA-OAEP",
    modulusLength: 3072,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  }, true, ["encrypt", "decrypt"]);
  const publicKey = base64Url(new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey)));
  const privateKey = base64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey)));
  const keyId = await getCloudMessageKeyId(publicKey);
  const envelope = await encryptCloudMessage(
    publicKey,
    keyId,
    {
      conversationId: CONVERSATION_ID,
      clientMessageId: CLIENT_MESSAGE_ID,
      senderPublicId: SENDER_PUBLIC_ID,
    },
    "ordinary text still renders beside voice attachments",
  );
  const sqlCalls = [];
  const db = {
    prepare(query) {
      const call = { query, values: [] };
      sqlCalls.push(call);
      const statement = {
        get query() { return call.query; },
        get values() { return call.values; },
        bind(...values) {
          call.values = values;
          return statement;
        },
        async first() {
          if (query.includes("FROM sessions s INNER JOIN accounts a")) {
            return {
              account_uuid: "account-recipient",
              public_id: RECIPIENT_PUBLIC_ID,
              display_name: "Recipient",
              role: "user",
              device_uuid: null,
            };
          }
          if (query.includes("FROM conversation_members")) return { ok: 1 };
          return null;
        },
        async run() {
          return { success: true, meta: { changes: 0 } };
        },
        async all() {
          if (query.includes("LEFT JOIN encrypted_message_media")) {
            return { results: [{
              message_uuid: "message-row-1",
              client_message_id: CLIENT_MESSAGE_ID,
              envelope_json: JSON.stringify(envelope),
              created_at: 1_800_000_000_000,
              sender_public_id: SENDER_PUBLIC_ID,
              sender_is_self: 0,
              delivered_count: 1,
              read_count: 0,
              media_id: MEDIA_ID,
              media_content_type: "audio/webm",
              media_duration_ms: 2_000,
              media_size_bytes: WEBM_BYTES.length,
            }] };
          }
          return { results: [] };
        },
      };
      return statement;
    },
  };
  const env = {
    DB: db,
    MESSAGE_ENCRYPTION_PUBLIC_KEY: publicKey,
    MESSAGE_ENCRYPTION_PRIVATE_KEY: privateKey,
  };
  const request = new Request(
    "https://sky-messenger.test/api/v1/conversations/" + CONVERSATION_ID + "/messages?limit=100",
    {
      method: "GET",
      headers: {
        Origin: "https://sky-messenger.test",
        Cookie: "__Host-sky_session=" + SESSION,
      },
    },
  );
  const response = await handleMessagingRequest(request, new URL(request.url), env);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.messages.length, 1);
  assert.equal(payload.messages[0].text, "ordinary text still renders beside voice attachments");
  assert.equal(payload.messages[0].media_id, MEDIA_ID);
  assert.equal(payload.messages[0].media_content_type, "audio/webm");
  const historySql = sqlCalls.find((call) => call.query.includes("LEFT JOIN encrypted_message_media"));
  assert.ok(historySql);
  assert.ok(historySql.query.includes(
    "SELECT encrypted_messages.message_uuid, encrypted_messages.client_message_id",
  ));
  assert.ok(historySql.query.includes(
    "encrypted_messages.envelope_json, encrypted_messages.created_at",
  ));
  assert.ok(historySql.query.includes("WHERE encrypted_messages.conversation_uuid = ?"));
  assert.ok(historySql.query.includes("ORDER BY encrypted_messages.created_at DESC"));
});
