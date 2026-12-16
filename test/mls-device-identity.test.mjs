import test from "node:test";
import assert from "node:assert/strict";
import { defaultCredentialTypes, generateKeyPackage, getCiphersuiteImpl } from "ts-mls";
import { parseMlsDeviceIdentity } from "../.test-build/src/mls/device-identity.js";

const encoder = new TextEncoder();

test("MLS device identity accepts the exact registered signing-key fingerprint", async () => {
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const keyPackage = await generateKeyPackage({
    credential: {
      credentialType: defaultCredentialTypes.basic,
      identity: encoder.encode(JSON.stringify({
        version: 1,
        accountPublicId: "123456789",
        deviceId: "123e4567-e89b-42d3-a456-426614174000",
        signingKeyFingerprint: "placeholder",
      })),
    },
    cipherSuite,
  });

  const publicKey = keyPackage.publicPackage.leafNode.signaturePublicKey;
  const digest = await crypto.subtle.digest("SHA-256", publicKey);
  const fingerprint = Buffer.from(digest).toString("base64url");
  const identity = encoder.encode(JSON.stringify({
    version: 1,
    accountPublicId: "123456789",
    deviceId: "123e4567-e89b-42d3-a456-426614174000",
    signingKeyFingerprint: fingerprint,
  }));

  const parsed = await parseMlsDeviceIdentity(identity, publicKey);
  assert.deepEqual(parsed, {
    version: 1,
    accountPublicId: "123456789",
    deviceId: "123e4567-e89b-42d3-a456-426614174000",
    signingKeyFingerprint: fingerprint,
  });
});

test("MLS device identity rejects key substitution, malformed JSON and extra fields", async () => {
  const first = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const second = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const firstPublic = new Uint8Array(await crypto.subtle.exportKey("raw", first.publicKey));
  const secondPublic = new Uint8Array(await crypto.subtle.exportKey("raw", second.publicKey));
  const digest = await crypto.subtle.digest("SHA-256", firstPublic);
  const fingerprint = Buffer.from(digest).toString("base64url");
  const identity = encoder.encode(JSON.stringify({
    version: 1,
    accountPublicId: "123456789",
    deviceId: "123e4567-e89b-42d3-a456-426614174000",
    signingKeyFingerprint: fingerprint,
  }));

  assert.equal(await parseMlsDeviceIdentity(identity, secondPublic), null);
  assert.equal(await parseMlsDeviceIdentity(encoder.encode("{"), firstPublic), null);
  assert.equal(await parseMlsDeviceIdentity(encoder.encode(JSON.stringify({
    version: 1,
    accountPublicId: "123456789",
    deviceId: "123e4567-e89b-42d3-a456-426614174000",
    signingKeyFingerprint: fingerprint,
    isOwner: true,
  })), firstPublic), null);
});

test("MLS device identity rejects invalid identifiers and non-canonical encodings", async () => {
  const key = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", key.publicKey));
  const fingerprint = Buffer.from(await crypto.subtle.digest("SHA-256", publicKey)).toString("base64url");
  const base = {
    version: 1,
    accountPublicId: "123456789",
    deviceId: "123e4567-e89b-42d3-a456-426614174000",
    signingKeyFingerprint: fingerprint,
  };

  for (const patch of [
    { accountPublicId: "not-an-id" },
    { deviceId: "device-1" },
    { version: 2 },
    { signingKeyFingerprint: "A".repeat(42) },
  ]) {
    assert.equal(await parseMlsDeviceIdentity(encoder.encode(JSON.stringify({ ...base, ...patch })), publicKey), null);
  }

  assert.equal(await parseMlsDeviceIdentity(encoder.encode(JSON.stringify(base)), new Uint8Array(31)), null);
});
