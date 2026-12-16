import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  createFcmServiceAccountAssertion,
  decryptPushToken,
  encryptPushToken,
  sendMessagePushToAccounts,
} from "../.test-build/src/push.js";

const encoder = new TextEncoder();
const toBase64Url = (bytes) => Buffer.from(bytes).toString("base64url");
const toPem = (bytes) => {
  const base64 = Buffer.from(bytes).toString("base64").match(/.{1,64}/g)?.join("\n") ?? "";
  return "-----BEGIN PRIVATE KEY-----\n" + base64 + "\n-----END PRIVATE KEY-----";
};
async function makeServiceAccountKey() {
  const pair = await webcrypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, true, ["sign", "verify"]);
  return { pair, pem: toPem(await webcrypto.subtle.exportKey("pkcs8", pair.privateKey)) };
}

test("FCM registration token encrypts with account/device-bound AES-GCM data", async () => {
  const key = toBase64Url(webcrypto.getRandomValues(new Uint8Array(32)));
  const token = "fcm_registration_token_123456789012345678901234567890";
  const encrypted = await encryptPushToken(token, key, "account-a", "device-a");
  assert.notEqual(encrypted.ciphertext, token);
  assert.equal(encrypted.iv.length, 16);
  assert.equal(await decryptPushToken(encrypted.ciphertext, encrypted.iv, key, "account-a", "device-a"), token);
  await assert.rejects(decryptPushToken(encrypted.ciphertext, encrypted.iv, key, "account-b", "device-a"), /push_token_decrypt_failed/);
  await assert.rejects(encryptPushToken(token, toBase64Url(new Uint8Array(16)), "account-a", "device-a"), /push_token_encryption_key_invalid/);
});

test("FCM service-account JWT uses RS256 and the Cloud Messaging scope", async () => {
  const { pair, pem } = await makeServiceAccountKey();
  const assertion = await createFcmServiceAccountAssertion("sky-push@example.iam.gserviceaccount.com", pem, 1_800_000_000);
  const [headerPart, claimsPart, signaturePart] = assertion.split(".");
  const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
  const claims = JSON.parse(Buffer.from(claimsPart, "base64url").toString("utf8"));
  const verified = await webcrypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", pair.publicKey,
    Buffer.from(signaturePart, "base64url"), encoder.encode(headerPart + "." + claimsPart),
  );
  assert.equal(header.alg, "RS256");
  assert.equal(claims.scope, "https://www.googleapis.com/auth/firebase.messaging");
  assert.equal(claims.exp - claims.iat, 3600);
  assert.equal(verified, true);
});

test("FCM sender sends opaque message IDs only, not plaintext or the MLS envelope", async () => {
  const { pem } = await makeServiceAccountKey();
  const key = toBase64Url(webcrypto.getRandomValues(new Uint8Array(32)));
  const accountUuid = "recipient-account";
  const deviceUuid = "123e4567-e89b-42d3-a456-426614174000";
  const token = "fcm_registration_token_abcdefghijklmnopqrstuv0123456789";
  const encrypted = await encryptPushToken(token, key, accountUuid, deviceUuid);
  let selectSql = "";
  let sentPayload = null;
  const db = {
    prepare(sql) {
      selectSql = sql;
      return {
        bind(...values) {
          return {
            async all() {
              assert.deepEqual(values, [accountUuid]);
              return { results: [{
                account_uuid: accountUuid, device_uuid: deviceUuid,
                token_ciphertext: encrypted.ciphertext, token_iv: encrypted.iv,
              }] };
            },
            async run() { return { success: true, meta: { changes: 1 } }; },
          };
        },
      };
    },
  };
  const fetcher = async (input, init = {}) => {
    const url = String(input);
    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "oauth_access_token_for_tests", expires_in: 3600 }), { status: 200 });
    }
    assert.match(url, /^https:\/\/fcm\.googleapis\.com\/v1\/projects\/sky-project\/messages:send$/);
    assert.equal(init.method, "POST");
    sentPayload = JSON.parse(init.body);
    return new Response(JSON.stringify({ name: "projects/sky-project/messages/123" }), { status: 200 });
  };
  const result = await sendMessagePushToAccounts({
    DB: db, PUSH_TOKEN_ENCRYPTION_KEY: key, FCM_PROJECT_ID: "sky-project",
    FCM_SERVICE_ACCOUNT_EMAIL: "sky-push@example.iam.gserviceaccount.com",
    FCM_SERVICE_ACCOUNT_PRIVATE_KEY: pem,
  }, [accountUuid, accountUuid],
  "123e4567-e89b-42d3-a456-426614174001",
  "123e4567-e89b-42d3-a456-426614174002", fetcher);
  assert.match(selectSql, /device\.revoked_at IS NULL/);
  assert.equal(result.attempted, 1);
  assert.equal(result.sent, 1);
  assert.equal(result.expired, 0);
  assert.equal(sentPayload.message.token, token);
  assert.deepEqual(sentPayload.message.data, {
    type: "message",
    conversationId: "123e4567-e89b-42d3-a456-426614174001",
    messageId: "123e4567-e89b-42d3-a456-426614174002",
  });
  assert.equal(sentPayload.message.android.priority, "HIGH");
  assert.equal(sentPayload.message.notification, undefined);
});
