import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeBase64Url,
  deviceRegistrationPayload,
  verifyDeviceRegistration,
} from "../.test-build/src/device-identity.js";

const toBase64Url = (bytes) => Buffer.from(bytes).toString("base64url");

test("device registration verifies an Ed25519 signature bound to account, device and challenge", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const rawPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const publicKey = toBase64Url(rawPublicKey);
  const challenge = "c".repeat(43);
  const accountId = "123456789";
  const deviceId = "123e4567-e89b-42d3-a456-426614174000";
  const payload = deviceRegistrationPayload(accountId, deviceId, publicKey, challenge);
  const signature = toBase64Url(new Uint8Array(await crypto.subtle.sign("Ed25519", pair.privateKey, payload)));

  const result = await verifyDeviceRegistration(accountId, deviceId, publicKey, challenge, signature);
  assert.ok(result);
  assert.equal(result.fingerprint.length, 43);
  assert.equal(decodeBase64Url(publicKey)?.byteLength, 32);
});

test("device registration rejects a signature replayed for another device", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const challenge = "d".repeat(43);
  const signature = toBase64Url(new Uint8Array(await crypto.subtle.sign(
    "Ed25519",
    pair.privateKey,
    deviceRegistrationPayload(
      "123456789",
      "123e4567-e89b-42d3-a456-426614174000",
      publicKey,
      challenge,
    ),
  )));

  const result = await verifyDeviceRegistration(
    "123456789",
    "123e4567-e89b-42d3-a456-426614174001",
    publicKey,
    challenge,
    signature,
  );
  assert.equal(result, null);
});

test("device registration rejects malformed keys, signatures and challenges", async () => {
  assert.equal(decodeBase64Url("not valid!"), null);
  assert.equal(await verifyDeviceRegistration(
    "123456789",
    "123e4567-e89b-42d3-a456-426614174000",
    "x".repeat(43),
    "y".repeat(43),
    "z".repeat(86),
  ), null);
});
