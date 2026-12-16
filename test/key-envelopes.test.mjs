import test from "node:test";
import { randomUUID } from "node:crypto";
import * as opaque from "@serenity-kit/opaque";
import assert from "node:assert/strict";
import {
  createAccountKeyMaterial,
  decryptDeviceSigningKey,
  decryptPrivateProfile,
  encryptDeviceSigningKey,
  encryptMlsInvitationOperationBytes,
  decryptMlsInvitationOperationBytes,
  encryptMlsHistoryBackupBytes,
  decryptMlsHistoryBackupBytes,
  decryptMlsStateBytes,
  encryptPrivateProfile,
  masterKeysMatch,
  restoreMasterKeyFromPassword,
  restoreMasterKeyFromRecovery,
} from "../.test-build/src/client/key-envelopes.js";
import { generateRecoveryPhrase } from "../.test-build/src/client/recovery.js";

const validPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const exportKey = Buffer.alloc(64, 0x42).toString("base64url");

const privateProfile = {
  phoneNumber: "+10000000000",
  note: "Local-only test profile",
};

test("account envelope setup creates independent password, recovery and private-profile ciphertexts", async () => {
  const result = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);

  for (const envelope of [
    result.passwordKeyEnvelope,
    result.recoveryKeyEnvelope,
    result.privateProfileEnvelope,
  ]) {
    assert.equal(envelope.version, 1);
    assert.equal(envelope.salt.length, 22);
    assert.equal(envelope.nonce.length, 16);
    assert.ok(envelope.ciphertext.length >= 22);
  }

  assert.notEqual(result.passwordKeyEnvelope.salt, result.recoveryKeyEnvelope.salt);
  assert.notEqual(result.passwordKeyEnvelope.nonce, result.recoveryKeyEnvelope.nonce);
  assert.notEqual(result.passwordKeyEnvelope.ciphertext, result.recoveryKeyEnvelope.ciphertext);
  assert.equal(result.masterKey.extractable, false);
  assert.deepEqual(result.masterKey.usages, ["deriveKey"]);
  assert.match(result.recoveryPublicKey, /^[A-Za-z0-9_-]{43}$/u);
});

test("the same recovery phrase derives the same public verifier across independent envelope creation", async () => {
  const first = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);
  const second = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);
  assert.equal(first.recoveryPublicKey, second.recoveryPublicKey);
});

test("OPAQUE password and BIP-39 recovery restore the same account master key", async () => {
  const result = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);

  const passwordMasterKey = await restoreMasterKeyFromPassword(exportKey, result.passwordKeyEnvelope);
  const recoveryMasterKey = await restoreMasterKeyFromRecovery(validPhrase, result.recoveryKeyEnvelope);

  assert.deepEqual(await decryptPrivateProfile(passwordMasterKey, result.privateProfileEnvelope), privateProfile);
  assert.deepEqual(await decryptPrivateProfile(recoveryMasterKey, result.privateProfileEnvelope), privateProfile);
});

test("wrong OPAQUE export key and wrong recovery phrase cannot unwrap the master key", async () => {
  const result = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);
  const wrongExportKey = Buffer.alloc(64, 0x24).toString("base64url");
  const wrongRecoveryPhrase = generateRecoveryPhrase();

  await assert.rejects(() => restoreMasterKeyFromPassword(wrongExportKey, result.passwordKeyEnvelope));
  await assert.rejects(() => restoreMasterKeyFromRecovery(wrongRecoveryPhrase, result.recoveryKeyEnvelope));
  await assert.rejects(() => restoreMasterKeyFromRecovery("not a valid phrase", result.recoveryKeyEnvelope));
});

test("envelope purposes cannot be swapped and authenticated metadata cannot be tampered with", async () => {
  const result = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);

  await assert.rejects(() => restoreMasterKeyFromPassword(exportKey, result.recoveryKeyEnvelope));
  await assert.rejects(() => decryptPrivateProfile(result.masterKey, result.recoveryKeyEnvelope));

  const originalCiphertext = result.privateProfileEnvelope.ciphertext;
  const tampered = {
    ...result.privateProfileEnvelope,
    // Change the first encoded byte so the decoded ciphertext definitely changes.
    ciphertext: `${originalCiphertext[0] === "A" ? "B" : "A"}${originalCiphertext.slice(1)}`,
  };
  await assert.rejects(() => decryptPrivateProfile(result.masterKey, tampered));
});

test("private profile can be re-encrypted with a fresh nonce and opens only under the account master key", async () => {
  const result = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);
  const second = await encryptPrivateProfile(result.masterKey, { phoneNumber: "+19999999999" });

  assert.notEqual(second.nonce, result.privateProfileEnvelope.nonce);
  assert.deepEqual(
    await decryptPrivateProfile(result.masterKey, second),
    { phoneNumber: "+19999999999" },
  );

  const unrelated = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x31).toString("base64url"),
    generateRecoveryPhrase(),
    { phoneNumber: "+18888888888" },
  );
  await assert.rejects(() => decryptPrivateProfile(unrelated.masterKey, second));
});


test("envelope wrapping works with the actual OPAQUE exportKey from registration and login", async () => {
  await opaque.ready;

  const serverSetup = opaque.server.createSetup();
  const serverPublicKey = opaque.server.getPublicKey(serverSetup);
  const userIdentifier = randomUUID();
  const password = "SKY-envelope-OPAQUE-integration-test";
  const registration = opaque.client.startRegistration({
    password,
    keyStretching: "memory-constrained",
  });
  const registrationResponse = opaque.server.createRegistrationResponse({
    serverSetup,
    userIdentifier,
    registrationRequest: registration.registrationRequest,
  });
  const registered = opaque.client.finishRegistration({
    clientRegistrationState: registration.clientRegistrationState,
    registrationResponse: registrationResponse.registrationResponse,
    password,
  });

  assert.equal(registered.serverStaticPublicKey, serverPublicKey);
  assert.ok(registered.exportKey.length > 10);

  const material = await createAccountKeyMaterial(
    registered.exportKey,
    validPhrase,
    privateProfile,
  );

  const login = opaque.client.startLogin({
    password,
    keyStretching: "memory-constrained",
  });
  const loginServer = opaque.server.startLogin({
    serverSetup,
    userIdentifier,
    registrationRecord: registered.registrationRecord,
    startLoginRequest: login.startLoginRequest,
  });
  const loggedIn = opaque.client.finishLogin({
    clientLoginState: login.clientLoginState,
    loginResponse: loginServer.loginResponse,
    password,
  });

  assert.ok(loggedIn);
  assert.equal(loggedIn.exportKey, registered.exportKey);

  const restored = await restoreMasterKeyFromPassword(
    loggedIn.exportKey,
    material.passwordKeyEnvelope,
  );
  assert.deepEqual(
    await decryptPrivateProfile(restored, material.privateProfileEnvelope),
    privateProfile,
  );
});


test("MLS device signing material is encrypted under a separate master-key purpose", async () => {
  const account = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const signingPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const signingPrivateKey = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const deviceId = "123e4567-e89b-42d3-a456-426614174000";

  const envelope = await encryptDeviceSigningKey(account.masterKey, {
    accountPublicId: "123456789",
    deviceId,
    signingPublicKey,
    signingPrivateKey,
  });

  assert.equal(envelope.version, 1);
  assert.notEqual(envelope.ciphertext, Buffer.from(signingPrivateKey).toString("base64url"));
  assert.deepEqual(
    await decryptDeviceSigningKey(account.masterKey, envelope),
    { accountPublicId: "123456789", deviceId, signingPublicKey, signingPrivateKey, keyFormat: "software" },
  );
  await assert.rejects(() => decryptPrivateProfile(account.masterKey, envelope));
});

test("native device signing handle uses encrypted device-record payload version 2", async () => {
  const account = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);
  const { encodeNativeMlsKeyHandle } = await import(
    "../.test-build/src/client/mls-native-key-handles.js"
  );
  const signingPublicKey = new Uint8Array(32).fill(9);
  const handle = encodeNativeMlsKeyHandle({
    version: 1,
    algorithm: "Ed25519",
    purpose: "device-signing",
    handleId: Buffer.alloc(32, 0x66).toString("base64url"),
  });

  const envelope = await encryptDeviceSigningKey(account.masterKey, {
    accountPublicId: "123456789",
    deviceId: "123e4567-e89b-42d3-a456-426614174000",
    signingPublicKey,
    signingPrivateKey: handle,
    keyFormat: "native-handle",
  });
  assert.equal(envelope.version, 1);

  const restored = await decryptDeviceSigningKey(account.masterKey, envelope);
  assert.equal(restored.keyFormat, "native-handle");
  assert.deepEqual(restored.signingPrivateKey, handle);
  assert.deepEqual(restored.signingPublicKey, signingPublicKey);

  await assert.rejects(() => encryptDeviceSigningKey(account.masterKey, {
    accountPublicId: "123456789",
    deviceId: "123e4567-e89b-42d3-a456-426614174000",
    signingPublicKey,
    signingPrivateKey: handle,
    keyFormat: "software",
  }));
  handle.fill(0);
  restored.signingPrivateKey.fill(0);
  signingPublicKey.fill(0);
});


test("MLS device signing material rejects tampering, malformed metadata and another account key", async () => {
  const account = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);
  const otherAccount = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x55).toString("base64url"),
    generateRecoveryPhrase(),
    privateProfile,
  );
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const signingPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const signingPrivateKey = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const envelope = await encryptDeviceSigningKey(account.masterKey, {
    accountPublicId: "123456789",
    deviceId: "123e4567-e89b-42d3-a456-426614174000",
    signingPublicKey,
    signingPrivateKey,
  });

  await assert.rejects(() => decryptDeviceSigningKey(otherAccount.masterKey, envelope));
  const lastCiphertextChar = envelope.ciphertext.at(-1);
  const corruptedCiphertext = `${envelope.ciphertext.slice(0, -1)}${lastCiphertextChar === "A" ? "B" : "A"}`;
  await assert.rejects(() => decryptDeviceSigningKey(account.masterKey, {
    ...envelope,
    ciphertext: corruptedCiphertext,
  }));
  await assert.rejects(() => encryptDeviceSigningKey(account.masterKey, {
    accountPublicId: "123456789",
    deviceId: "not-a-device-id",
    signingPublicKey,
    signingPrivateKey,
  }));
});


test("MLS invitation operation records use a dedicated encrypted purpose and account/record binding", async () => {
  const account = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);
  const binding = { accountPublicId: "123456789", recordId: "invitation:123e4567-e89b-42d3-a456-426614174000" };
  const payload = new TextEncoder().encode(JSON.stringify({
    version: 1,
    operationId: "123e4567-e89b-42d3-a456-426614174000",
    status: "prepared",
    conversationId: "523e4567-e89b-42d3-a456-426614174104",
    recipientPublicId: "987654321",
    keyPackageId: "723e4567-e89b-42d3-a456-426614174105",
    createdAt: 1_800_000_000_000,
  }));
  const envelope = await encryptMlsInvitationOperationBytes(account.masterKey, binding, payload);
  assert.notEqual(envelope.ciphertext, Buffer.from(payload).toString("base64url"));
  const restored = await decryptMlsInvitationOperationBytes(account.masterKey, binding, envelope);
  assert.deepEqual(restored, payload);
  restored.fill(0);
  await assert.rejects(() => decryptMlsInvitationOperationBytes(account.masterKey,
    { ...binding, recordId: "invitation:other" }, envelope));
  const wrongPurpose = await encryptPrivateProfile(account.masterKey, privateProfile);
  await assert.rejects(() => decryptMlsInvitationOperationBytes(account.masterKey, binding, wrongPurpose));
  payload.fill(0);
});

test("master key equality is checked without exporting either CryptoKey", async () => {
  const first = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);
  const same = await restoreMasterKeyFromRecovery(validPhrase, first.recoveryKeyEnvelope);
  const other = await createAccountKeyMaterial(exportKey, validPhrase, { displayName: "Different account probe" });
  assert.equal(first.masterKey.extractable, false);
  assert.equal(same.extractable, false);
  assert.equal(await masterKeysMatch(first.masterKey, same), true);
  assert.equal(await masterKeysMatch(first.masterKey, other.masterKey), false);
});



test("MLS history backup uses a dedicated account/snapshot-bound encryption purpose", async () => {
  const result = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);
  const binding = { accountPublicId: "123456789", recordId: "backup:123e4567-e89b-42d3-a456-426614174002:1" };
  const plaintext = new TextEncoder().encode("SKY encrypted history archive fixture");
  const envelope = await encryptMlsHistoryBackupBytes(result.masterKey, binding, plaintext);
  const restored = await decryptMlsHistoryBackupBytes(result.masterKey, binding, envelope);

  assert.deepEqual(restored, plaintext);
  await assert.rejects(() => decryptMlsHistoryBackupBytes(
    result.masterKey,
    { ...binding, accountPublicId: "987654321" },
    envelope,
  ));
  await assert.rejects(() => decryptMlsHistoryBackupBytes(
    result.masterKey,
    { ...binding, recordId: "backup:123e4567-e89b-42d3-a456-426614174003:1" },
    envelope,
  ));
  await assert.rejects(() => decryptMlsStateBytes(
    result.masterKey,
    "mls-client-state",
    binding,
    envelope,
  ));
  plaintext.fill(0);
  restored.fill(0);
});

test("MLS history backup encryption enforces its eight MiB bound", async () => {
  const result = await createAccountKeyMaterial(exportKey, validPhrase, privateProfile);
  const binding = { accountPublicId: "123456789", recordId: "backup:123e4567-e89b-42d3-a456-426614174002:1" };
  await assert.rejects(
    () => encryptMlsHistoryBackupBytes(result.masterKey, binding, new Uint8Array(8 * 1024 * 1024 - 15)),
    /allowed size/u,
  );
});
