import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultCredentialTypes,
  generateKeyPackageWithKey,
  generateSignatureKeyPair,
  getCiphersuiteImpl,
} from "ts-mls";
import {
  deviceRegistrationPayload,
  verifyDeviceRegistration,
} from "../.test-build/src/device-identity.js";
import { createDeviceKeyPackage } from "../.test-build/src/client/mls-key-package.js";

const encoder = new TextEncoder();
const toBase64Url = (bytes) => Buffer.from(bytes).toString("base64url");

test("one Ed25519 device key verifies server registration and signs its MLS KeyPackage", async () => {
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);

  const accountPublicId = "123456789";
  const deviceId = "123e4567-e89b-42d3-a456-426614174000";
  const publicKey = toBase64Url(signatureKeyPair.publicKey);
  const challenge = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const payload = deviceRegistrationPayload(accountPublicId, deviceId, publicKey, challenge);
  const signature = toBase64Url(await cipherSuite.signature.sign(signatureKeyPair.signKey, payload));

  const registered = await verifyDeviceRegistration(
    accountPublicId,
    deviceId,
    publicKey,
    challenge,
    signature,
  );

  assert.ok(registered, "the Worker verifier must accept the ts-mls Ed25519 signature");
  assert.equal(registered.fingerprint.length, 43);

  const credential = {
    credentialType: defaultCredentialTypes.basic,
    identity: encoder.encode(JSON.stringify({
      version: 1,
      accountPublicId,
      deviceId,
      signingKeyFingerprint: registered.fingerprint,
    })),
  };

  const keyPackage = await generateKeyPackageWithKey({
    credential,
    cipherSuite,
    signatureKeyPair,
  });

  assert.deepEqual(
    keyPackage.publicPackage.leafNode.signaturePublicKey,
    signatureKeyPair.publicKey,
    "MLS KeyPackage must use the exact public key registered with the Worker",
  );
});


test("the PWA KeyPackage factory binds the signed identity and registered device key", async () => {
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
  const accountPublicId = "123456789";
  const deviceId = "123e4567-e89b-42d3-a456-426614174000";
  const fingerprint = toBase64Url(await crypto.subtle.digest("SHA-256", signatureKeyPair.publicKey));

  const result = await createDeviceKeyPackage({
    accountPublicId,
    deviceId,
    fingerprint,
    cipherSuite,
    signatureKeyPair,
    dispose() {},
  });

  assert.deepEqual(
    result.publicPackage.leafNode.signaturePublicKey,
    signatureKeyPair.publicKey,
  );
  assert.equal(result.privatePackage.signaturePrivateKey, signatureKeyPair.signKey);
  assert.deepEqual(
    JSON.parse(new TextDecoder().decode(result.credentialIdentity)),
    {
      version: 1,
      accountPublicId,
      deviceId,
      signingKeyFingerprint: fingerprint,
    },
  );
  assert.deepEqual(
    result.publicPackage.leafNode.credential.identity,
    result.credentialIdentity,
  );
});
