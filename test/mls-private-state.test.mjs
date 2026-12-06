import test from "node:test";
import assert from "node:assert/strict";
import {
  createGroup,
  defaultCredentialTypes,
  generateKeyPackageWithKey,
  generateSignatureKeyPair,
  getCiphersuiteImpl,
  unsafeTestingAuthenticationService,
} from "ts-mls";
import { createAccountKeyMaterial } from "../.test-build/src/client/key-envelopes.js";
import {
  decryptClientState,
  decryptPrivateKeyPackage,
  decryptPublicKeyPackage,
  encryptClientState,
  encryptPrivateKeyPackage,
  encryptPublicKeyPackage,
} from "../.test-build/src/client/mls-private-state.js";

const encoder = new TextEncoder();
const recoveryPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const account = async () => createAccountKeyMaterial(
  Buffer.alloc(64, 0x42).toString("base64url"),
  recoveryPhrase,
  {},
);

async function generatePackage() {
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
  const credential = {
    credentialType: defaultCredentialTypes.basic,
    identity: encoder.encode(JSON.stringify({
      version: 1,
      accountPublicId: "123456789",
      deviceId: "123e4567-e89b-42d3-a456-426614174000",
      signingKeyFingerprint: Buffer.from(
        await crypto.subtle.digest("SHA-256", signatureKeyPair.publicKey),
      ).toString("base64url"),
    })),
  };
  const generated = await generateKeyPackageWithKey({
    credential,
    cipherSuite,
    signatureKeyPair,
  });
  return { cipherSuite, generated };
}

test("PrivateKeyPackage is encrypted, bound to its account/record and wipeable after restore", async () => {
  const keys = await account();
  const { generated } = await generatePackage();
  const binding = { accountPublicId: "123456789", recordId: "key-package:device-1" };

  const envelope = await encryptPrivateKeyPackage(
    keys.masterKey,
    binding,
    generated.privatePackage,
  );
  assert.equal(envelope.version, 1);
  assert.notEqual(
    envelope.ciphertext,
    Buffer.from(generated.privatePackage.initPrivateKey).toString("base64url"),
  );

  const restored = await decryptPrivateKeyPackage(keys.masterKey, binding, envelope);
  assert.deepEqual(restored.value.initPrivateKey, generated.privatePackage.initPrivateKey);
  assert.deepEqual(restored.value.hpkePrivateKey, generated.privatePackage.hpkePrivateKey);
  assert.deepEqual(restored.value.signaturePrivateKey, generated.privatePackage.signaturePrivateKey);

  restored.dispose();
  assert.ok(restored.value.initPrivateKey.every((byte) => byte === 0));
  assert.ok(restored.value.hpkePrivateKey.every((byte) => byte === 0));
  assert.ok(restored.value.signaturePrivateKey.every((byte) => byte === 0));

  await assert.rejects(() => decryptPrivateKeyPackage(
    keys.masterKey,
    { ...binding, accountPublicId: "987654321" },
    envelope,
  ));
  await assert.rejects(() => decryptPrivateKeyPackage(
    keys.masterKey,
    { ...binding, recordId: "key-package:other-device" },
    envelope,
  ));

  const tampered = {
    ...envelope,
    ciphertext: `${envelope.ciphertext[0] === "A" ? "B" : "A"}${envelope.ciphertext.slice(1)}`,
  };
  await assert.rejects(() => decryptPrivateKeyPackage(keys.masterKey, binding, tampered));
});


test("public KeyPackage is account/record-bound and separated from the private package purpose", async () => {
  const keys = await account();
  const { generated } = await generatePackage();
  const binding = { accountPublicId: "123456789", recordId: "public-key-package:package-1" };
  const envelope = await encryptPublicKeyPackage(keys.masterKey, binding, generated.publicPackage);
  assert.equal(envelope.version, 1);
  assert.notEqual(envelope.ciphertext, Buffer.from(generated.publicPackage.initKey).toString("base64url"));

  const restored = await decryptPublicKeyPackage(keys.masterKey, binding, envelope);
  assert.deepEqual(restored.value, generated.publicPackage);
  restored.dispose();

  await assert.rejects(() => decryptPublicKeyPackage(
    keys.masterKey, { ...binding, accountPublicId: "987654321" }, envelope,
  ));
  await assert.rejects(() => decryptPublicKeyPackage(
    keys.masterKey, { ...binding, recordId: "public-key-package:other" }, envelope,
  ));
  await assert.rejects(() => decryptPrivateKeyPackage(keys.masterKey, binding, envelope));
  await assert.rejects(() => decryptPublicKeyPackage(
    keys.masterKey, binding, { ...envelope, ciphertext: "A".repeat(envelope.ciphertext.length) },
  ));
});

test("ClientState epoch and ratchet secrets survive encrypted restore and are wiped by dispose", async () => {
  const keys = await account();
  const { cipherSuite, generated } = await generatePackage();
  const groupId = encoder.encode("mls-private-state-test-group");
  const state = await createGroup({
    context: {
      cipherSuite,
      authService: unsafeTestingAuthenticationService,
    },
    groupId,
    keyPackage: generated.publicPackage,
    privateKeyPackage: generated.privatePackage,
  });
  const binding = { accountPublicId: "123456789", recordId: "group:mls-private-state-test-group" };

  const envelope = await encryptClientState(keys.masterKey, binding, state);
  const restored = await decryptClientState(keys.masterKey, binding, envelope);

  assert.deepEqual(restored.value.groupContext.groupId, groupId);
  assert.deepEqual(restored.value.signaturePrivateKey, state.signaturePrivateKey);
  assert.deepEqual(restored.value.ratchetTree, state.ratchetTree);
  assert.deepEqual(restored.value.keySchedule, state.keySchedule);

  restored.dispose();
  assert.ok(restored.value.signaturePrivateKey.every((byte) => byte === 0));

  await assert.rejects(() => decryptClientState(
    keys.masterKey,
    { ...binding, accountPublicId: "987654321" },
    envelope,
  ));
});
