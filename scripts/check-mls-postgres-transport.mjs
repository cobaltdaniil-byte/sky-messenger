import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID, webcrypto } from "node:crypto";
import { Pool, types } from "pg";
import { PostgresD1Database } from "../.test-build/server/postgres-d1-adapter.js";
import { handleMlsTransportRequest } from "../.test-build/src/mls/transport.js";
import { deviceRequestProofPayload } from "../.test-build/src/device-identity.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required for the MLS/PostgreSQL integration check.");

types.setTypeParser(20, (value) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : value;
});

const pool = new Pool({ connectionString, max: 3, application_name: "sky-mls-postgres-check" });
const accountUuid = randomUUID();
const publicId = String(100_000_000 + Math.floor(Math.random() * 900_000_000));
const deviceId = randomUUID();
const peerAccountUuid = randomUUID();
const peerPublicId = String(100_000_000 + Math.floor(Math.random() * 900_000_000));
const peerDeviceId = randomUUID();
const peerToken = randomBytes(32).toString("base64url");
const peerTokenHash = createHash("sha256").update(peerToken).digest("base64url");
const peerSigningPair = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const peerPublicKeyBytes = new Uint8Array(await webcrypto.subtle.exportKey("raw", peerSigningPair.publicKey));
const peerSigningPublicKey = Buffer.from(peerPublicKeyBytes).toString("base64url");
const peerSigningFingerprint = createHash("sha256").update(peerPublicKeyBytes).digest("base64url");
const conversationId = randomUUID();
const deliveryId = randomUUID();
const clientMessageId = randomUUID();
const token = randomBytes(32).toString("base64url");
const tokenHash = createHash("sha256").update(token).digest("base64url");
const signingPair = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const publicKeyBytes = new Uint8Array(await webcrypto.subtle.exportKey("raw", signingPair.publicKey));
const signingPublicKey = Buffer.from(publicKeyBytes).toString("base64url");
const signingFingerprint = createHash("sha256").update(publicKeyBytes).digest("base64url");
const now = Date.now();
const rawPayload = Buffer.from("sky-mls-postgres-delivery-check", "utf8");
const payloadDigest = createHash("sha256").update(rawPayload).digest("base64url");
const secretEnvelope = randomBytes(32).toString("base64url");

try {
  await pool.query(
    `INSERT INTO accounts (
      account_uuid, public_id, login_digest, display_name,
      opaque_registration_record, password_key_envelope, recovery_key_envelope,
      private_profile_envelope, phone_source, is_owner, is_verified, role, created_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'manual',0,0,'user',$9)`,
    [accountUuid, publicId, createHash("sha256").update(randomUUID()).digest("base64url"),
      "MLS PostgreSQL integration", secretEnvelope, secretEnvelope, secretEnvelope,
      secretEnvelope, now],
  );
  await pool.query(
    `INSERT INTO account_devices (
      device_uuid, account_uuid, signing_public_key, signing_key_fingerprint,
      created_at, last_seen_at
    ) VALUES ($1,$2,$3,$4,$5,$5)`,
    [deviceId, accountUuid, signingPublicKey, signingFingerprint, now],
  );
  await pool.query(
    `INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at, device_uuid)
     VALUES ($1,$2,$3,$4,$5)`,
    [tokenHash, accountUuid, now, now + 60 * 60 * 1000, deviceId],
  );

  await pool.query(
    `INSERT INTO accounts (
      account_uuid, public_id, login_digest, display_name,
      opaque_registration_record, password_key_envelope, recovery_key_envelope,
      private_profile_envelope, phone_source, is_owner, is_verified, role, created_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'manual',0,0,'user',$9)`,
    [peerAccountUuid, peerPublicId, createHash("sha256").update(randomUUID()).digest("base64url"),
      "MLS PostgreSQL peer", secretEnvelope, secretEnvelope, secretEnvelope, secretEnvelope, now],
  );
  await pool.query(
    `INSERT INTO account_devices (
      device_uuid, account_uuid, signing_public_key, signing_key_fingerprint,
      created_at, last_seen_at
    ) VALUES ($1,$2,$3,$4,$5,$5)`,
    [peerDeviceId, peerAccountUuid, peerSigningPublicKey, peerSigningFingerprint, now],
  );
  await pool.query(
    `INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at, device_uuid)
     VALUES ($1,$2,$3,$4,$5)`,
    [peerTokenHash, peerAccountUuid, now, now + 60 * 60 * 1000, peerDeviceId],
  );

  // PostgreSQL cannot infer a type for a bind parameter used only by IS NULL.
  // This is the same optional device-routing predicate used by MLS delivery.
  const optionalRouting = await new PostgresD1Database(pool).prepare(`
    SELECT device.device_uuid
    FROM account_devices device
    WHERE device.device_uuid <> ?
      AND (CAST(? AS TEXT) IS NULL OR device.device_uuid = ?)
      AND (CAST(? AS TEXT) IS NULL OR device.device_uuid <> ?)
  `).bind(
    "00000000-0000-4000-8000-000000000000",
    null, null, null, null,
  ).all();
  assert.equal(optionalRouting.results.length, 2,
    "optional MLS recipient/exclusion routing must accept null values on PostgreSQL");
  console.log("MLS PostgreSQL optional routing predicates verified: nullable TEXT parameters are explicitly typed.");
  await pool.query(
    `INSERT INTO conversations (conversation_uuid, kind, direct_key, created_by, created_at)
     VALUES ($1,'direct',$2,$3,$4)`,
    [conversationId, "sky-mls-postgres-check:" + conversationId, accountUuid, now],
  );
  await pool.query(
    `INSERT INTO conversation_members (conversation_uuid, account_uuid, joined_at)
     VALUES ($1,$2,$3)`,
    [conversationId, accountUuid, now],
  );

  await pool.query(
    `INSERT INTO conversation_members (conversation_uuid, account_uuid, joined_at)
     VALUES ($1,$2,$3)`,
    [conversationId, peerAccountUuid, now],
  );

  // This is an established direct MLS session. Conversation membership alone
  // is deliberately insufficient: only device leaves already admitted to the
  // current MLS epoch receive subsequent Commit/Application deliveries.
  await pool.query(
    `INSERT INTO mls_direct_device_memberships
       (conversation_uuid, account_uuid, device_uuid, joined_at)
     VALUES ($1,$2,$3,$4), ($1,$5,$6,$4)`,
    [conversationId, accountUuid, deviceId, now, peerAccountUuid, peerDeviceId],
  );

  await pool.query(
    `INSERT INTO mls_deliveries (
      delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
      client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES ($1,$2,$3,NULL,NULL,$4,'application',$5,$6,$7,$8)`,
    [deliveryId, conversationId, accountUuid, clientMessageId, rawPayload, payloadDigest, now, now + 60_000],
  );
  await pool.query(
    `INSERT INTO mls_device_delivery_receipts (
      delivery_uuid, account_uuid, device_uuid, delivered_at, read_at
    ) VALUES ($1,$2,$3,NULL,NULL)`,
    [deliveryId, accountUuid, deviceId],
  );

  const path = `/api/v1/conversations/${conversationId}/mls/deliveries?limit=25`;
  const timestamp = String(Date.now());
  const nonce = randomUUID();
  const bodyDigest = createHash("sha256").update(Buffer.alloc(0)).digest("base64url");
  const proofPayload = deviceRequestProofPayload(
    publicId, deviceId, "GET", path, timestamp, nonce, bodyDigest, "",
  );
  const signature = new Uint8Array(await webcrypto.subtle.sign("Ed25519", signingPair.privateKey, proofPayload));
  proofPayload.fill(0);

  const request = new Request("https://msg.cobaltinc.ru" + path, {
    method: "GET",
    headers: {
      Origin: "https://msg.cobaltinc.ru",
      Cookie: "__Host-sky_session=" + token,
      Accept: "application/json",
      "X-SKY-Device-ID": deviceId,
      "X-SKY-Device-Timestamp": timestamp,
      "X-SKY-Device-Nonce": nonce,
      "X-SKY-Device-Signature": Buffer.from(signature).toString("base64url"),
    },
  });
  const response = await handleMlsTransportRequest(
    request,
    new URL(request.url),
    { DB: new PostgresD1Database(pool) },
  );
  const responseText = await response?.text();
  assert.ok(response, "MLS delivery endpoint should handle the route");
  assert.equal(response.status, 200, "MLS history poll should succeed on PostgreSQL: " + responseText);
  const result = JSON.parse(responseText);
  assert.equal(result.deliveries.length, 1);
  assert.equal(result.deliveries[0].deliveryId, deliveryId);
  assert.equal(result.deliveries[0].senderPublicId, publicId);
  assert.equal(result.deliveries[0].payload, rawPayload.toString("base64url"));
  assert.equal(typeof result.deliveries[0].createdAt, "number");
  assert.equal(typeof result.nextCursor, "string");

  // Exercise the real authenticated MLS POST route on PostgreSQL. In a direct
  // conversation, both optional routing targets are NULL. Before CAST(? AS TEXT),
  // PostgreSQL failed to infer one of those parameter types and returned
  // delivery_store_unavailable, leaving the encrypted packet queued on-device.
  const sendClientMessageId = randomUUID();
  const sendBody = Buffer.from("opaque MLS application payload for PostgreSQL route test", "utf8");
  const sendDigest = createHash("sha256").update(sendBody).digest("base64url");
  const sendPath = `/api/v1/conversations/${conversationId}/mls/deliveries`;
  const sendTimestamp = String(Date.now());
  const sendNonce = randomUUID();
  const requestBinding = ["application", sendClientMessageId, "", "", "", "", ""].join("\n");
  const sendProof = deviceRequestProofPayload(
    publicId, deviceId, "POST", sendPath, sendTimestamp, sendNonce, sendDigest, requestBinding,
  );
  const sendSignature = new Uint8Array(await webcrypto.subtle.sign(
    "Ed25519", signingPair.privateKey, sendProof,
  ));
  sendProof.fill(0);
  const sendRequest = new Request("https://msg.cobaltinc.ru" + sendPath, {
    method: "POST",
    headers: {
      Origin: "https://msg.cobaltinc.ru",
      Cookie: "__Host-sky_session=" + token,
      Accept: "application/json",
      "Content-Type": "application/octet-stream",
      "X-SKY-Device-ID": deviceId,
      "X-SKY-Device-Timestamp": sendTimestamp,
      "X-SKY-Device-Nonce": sendNonce,
      "X-SKY-Device-Signature": Buffer.from(sendSignature).toString("base64url"),
      "X-SKY-MLS-Type": "application",
      "Idempotency-Key": sendClientMessageId,
    },
    body: sendBody,
  });
  const sendResponse = await handleMlsTransportRequest(
    sendRequest, new URL(sendRequest.url), { DB: new PostgresD1Database(pool) },
  );
  const sendText = await sendResponse?.text();
  assert.ok(sendResponse, "MLS delivery POST endpoint should handle the route");
  assert.equal(sendResponse.status, 201,
    "authenticated MLS POST should persist on PostgreSQL: " + sendText);
  const sent = JSON.parse(sendText);
  const receipt = await pool.query(
    "SELECT 1 FROM mls_device_delivery_receipts WHERE delivery_uuid = $1 AND account_uuid = $2 AND device_uuid = $3",
    [sent.deliveryId, peerAccountUuid, peerDeviceId],
  );
  assert.equal(receipt.rowCount, 1, "the peer device should receive a durable MLS delivery receipt");
  console.log("MLS PostgreSQL authenticated POST verified: durable delivery row and recipient-device receipt created.");
  sendBody.fill(0);

  const rate = await pool.query(
    "SELECT hits FROM mls_rate_limits WHERE account_uuid = $1 AND action = 'delivery-poll'",
    [accountUuid],
  );
  assert.equal(Number(rate.rows[0]?.hits), 1, "the MLS rate-limit upsert should run on PostgreSQL");
  console.log("MLS PostgreSQL integration verified: authenticated device proof, rate limit, delivery query and BYTEA payload.");
} finally {
  await pool.query("DELETE FROM conversations WHERE conversation_uuid = $1", [conversationId]);
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [peerTokenHash]);
  await pool.query("DELETE FROM account_devices WHERE device_uuid = $1", [deviceId]);
  await pool.query("DELETE FROM account_devices WHERE device_uuid = $1", [peerDeviceId]);
  await pool.query("DELETE FROM accounts WHERE account_uuid = $1", [accountUuid]);
  await pool.query("DELETE FROM accounts WHERE account_uuid = $1", [peerAccountUuid]);
  await pool.end();
}
