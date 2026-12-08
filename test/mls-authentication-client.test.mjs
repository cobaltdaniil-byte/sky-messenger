import test from "node:test";
import assert from "node:assert/strict";
import { generateSignatureKeyPair, getCiphersuiteImpl } from "ts-mls";
import { createMlsAuthenticationService } from "../.test-build/src/client/mls-authentication.js";
import { deviceRequestProofPayload } from "../.test-build/src/device-identity.js";

const encoder = new TextEncoder();
const digest = async (bytes) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("base64url");
const CIPHERSUITE = "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519";

test("historical MLS credential validation signs the exact delivery-bound request", async () => {
  const cipherSuite = await getCiphersuiteImpl(CIPHERSUITE);
  const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
  const session = {
    accountPublicId: "123456789",
    deviceId: "123e4567-e89b-42d3-a456-426614174001",
    cipherSuite,
    signatureKeyPair,
  };
  const credential = {
    credential: {
      credentialType: 1,
      identity: encoder.encode(JSON.stringify({
        version: 1,
        accountPublicId: "987654321",
        deviceId: "123e4567-e89b-42d3-a456-426614174002",
        signingKeyFingerprint: "A".repeat(43),
      })),
    },
    signaturePublicKey: new Uint8Array(32).fill(7),
  };
  let called = false;
  const service = createMlsAuthenticationService(async (url, init) => {
    called = true;
    assert.equal(url, "/api/v1/mls/credentials/validate-batch");
    assert.equal(init.method, "POST");
    assert.equal(init.credentials, "same-origin");
    const headers = new Headers(init.headers);
    const body = String(init.body);
    const bodyBytes = encoder.encode(body);
    const payload = JSON.parse(body);
    assert.equal(payload.historicalDeliveryId, "223e4567-e89b-42d3-a456-426614174003");
    assert.equal(payload.historicalConversationId, "323e4567-e89b-42d3-a456-426614174004");
    assert.equal(payload.messageDigest, "M".repeat(43));
    assert.equal(payload.credentials.length, 1);
    const timestamp = headers.get("X-SKY-Device-Timestamp");
    const nonce = headers.get("X-SKY-Device-Nonce");
    assert.equal(headers.get("X-SKY-Device-ID"), session.deviceId);
    const proof = deviceRequestProofPayload(
      session.accountPublicId,
      session.deviceId,
      "POST",
      url,
      timestamp,
      nonce,
      await digest(bodyBytes),
    );
    const publicKey = await crypto.subtle.importKey(
      "raw", signatureKeyPair.publicKey, { name: "Ed25519" }, false, ["verify"],
    );
    const signature = Buffer.from(headers.get("X-SKY-Device-Signature"), "base64url");
    assert.equal(await crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, proof), true);
    bodyBytes.fill(0);
    proof.fill(0);
    return new Response(JSON.stringify({ valid: true }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  }, session, {
    conversationId: "323e4567-e89b-42d3-a456-426614174004",
    deliveryId: "223e4567-e89b-42d3-a456-426614174003",
    messageDigest: "M".repeat(43),
  });
  const result = await service.validateCredentialBatch([[credential]]);
  assert.deepEqual(result, { kind: "ok" });
  assert.equal(called, true);
  signatureKeyPair.signKey.fill(0);
});

test("normal MLS credential validation does not include historical bypass metadata", async () => {
  let payload;
  const service = createMlsAuthenticationService(async (_url, init) => {
    payload = JSON.parse(String(init.body));
    return new Response(JSON.stringify({ valid: true }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  });
  const credential = {
    credential: { credentialType: 1, identity: encoder.encode("{}") },
    signaturePublicKey: new Uint8Array(32),
  };
  assert.deepEqual(await service.validateCredentialBatch([[credential]]), { kind: "ok" });
  assert.deepEqual(Object.keys(payload).sort(), ["credentials"]);
});
