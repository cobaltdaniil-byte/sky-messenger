import test from "node:test";
import assert from "node:assert/strict";
import {
  createApplicationMessage,
  createCommit,
  createGroup,
  defaultCredentialTypes,
  generateSignatureKeyPair,
  getCiphersuiteImpl,
  joinGroup,
  processKeyPackage,
  processMessage,
  zeroOutUint8Array,
} from "ts-mls";
import { createAccountKeyMaterial } from "../.test-build/src/client/key-envelopes.js";
import { createMlsAuthenticationService } from "../.test-build/src/client/mls-authentication.js";
import { createDeviceKeyPackage } from "../.test-build/src/client/mls-key-package.js";
import { createMlsStateVault } from "../.test-build/src/client/mls-vault.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const recoveryPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const CIPHERSUITE = "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519";

const toBase64Url = (bytes) => Buffer.from(bytes).toString("base64url");

async function createDeviceSession(accountPublicId, deviceId, cipherSuite) {
  const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
  const digest = await crypto.subtle.digest("SHA-256", signatureKeyPair.publicKey);
  const fingerprint = toBase64Url(new Uint8Array(digest));
  return {
    accountPublicId,
    deviceId,
    fingerprint,
    cipherSuite,
    signatureKeyPair,
    dispose() {
      signatureKeyPair.signKey.fill(0);
    },
  };
}

function createRegistryFetch(registry) {
  return async (url, init) => {
    assert.equal(url, "/api/v1/mls/credentials/validate-batch");
    assert.equal(init.method, "POST");
    assert.equal(init.credentials, "same-origin");
    const body = JSON.parse(init.body);

    const isRegistered = async (item) => {
      if (
        item?.credential?.credentialType !== defaultCredentialTypes.basic ||
        typeof item.credential.identity !== "string" ||
        typeof item.signaturePublicKey !== "string"
      ) {
        return false;
      }

      let identity;
      let publicKey;
      try {
        identity = JSON.parse(Buffer.from(item.credential.identity, "base64url").toString("utf8"));
        publicKey = Buffer.from(item.signaturePublicKey, "base64url");
      } catch {
        return false;
      }

      if (
        !identity ||
        identity.version !== 1 ||
        typeof identity.accountPublicId !== "string" ||
        typeof identity.deviceId !== "string" ||
        typeof identity.signingKeyFingerprint !== "string" ||
        publicKey.byteLength !== 32
      ) {
        return false;
      }

      const digest = await crypto.subtle.digest("SHA-256", publicKey);
      const fingerprint = toBase64Url(new Uint8Array(digest));
      const registryKey = `${identity.accountPublicId}:${identity.deviceId}`;
      const registered = registry.get(registryKey);

      return Boolean(
        registered &&
        registered.fingerprint === fingerprint &&
        registered.fingerprint === identity.signingKeyFingerprint &&
        registered.publicKey === toBase64Url(publicKey),
      );
    };

    let valid = Array.isArray(body.credentials);
    if (valid) {
      for (const item of body.credentials) {
        if (!await isRegistered(item)) {
          valid = false;
          break;
        }
        if (item.oldCredential && !await isRegistered(item.oldCredential)) {
          valid = false;
          break;
        }
      }
    }

    return new Response(JSON.stringify({ valid }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
}

function createMemoryMlsStore() {
  const records = new Map();
  const keyOf = (accountPublicId, recordId) => `${accountPublicId}:${recordId}`;
  return {
    records,
    async get(accountPublicId, recordId) {
      const value = records.get(keyOf(accountPublicId, recordId));
      return value ? structuredClone(value) : null;
    },
    async put(record) {
      records.set(keyOf(record.accountPublicId, record.recordId), structuredClone(record));
    },
    async remove(accountPublicId, recordId) {
      records.delete(keyOf(accountPublicId, recordId));
    },
  };
}

test("two independently registered devices complete MLS create/join, encrypted messaging and vault restore", async () => {
  const cipherSuite = await getCiphersuiteImpl(CIPHERSUITE);
  const accountA = "123456789";
  const accountB = "987654321";
  const sessionA = await createDeviceSession(
    accountA,
    "123e4567-e89b-42d3-a456-426614174000",
    cipherSuite,
  );
  const sessionB = await createDeviceSession(
    accountB,
    "223e4567-e89b-42d3-a456-426614174001",
    cipherSuite,
  );

  const registry = new Map([
    [`${accountA}:${sessionA.deviceId}`, {
      fingerprint: sessionA.fingerprint,
      publicKey: toBase64Url(sessionA.signatureKeyPair.publicKey),
    }],
    [`${accountB}:${sessionB.deviceId}`, {
      fingerprint: sessionB.fingerprint,
      publicKey: toBase64Url(sessionB.signatureKeyPair.publicKey),
    }],
  ]);
  const authService = createMlsAuthenticationService(createRegistryFetch(registry));
  const contextA = { cipherSuite, authService };
  const contextB = { cipherSuite, authService };

  let leaseA;
  let leaseB;
  const consumed = [];
  try {
    const keyPackageA = await createDeviceKeyPackage(sessionA);
    const keyPackageB = await createDeviceKeyPackage(sessionB);
    const groupId = encoder.encode("sky-two-device-handshake");
    let groupA = await createGroup({
      context: contextA,
      groupId,
      keyPackage: keyPackageA.publicPackage,
      privateKeyPackage: keyPackageA.privatePackage,
    });

    // The application AuthenticationService must fail closed if the second
    // device is not present in the authenticated device registry.
    const registryKeyB = `${accountB}:${sessionB.deviceId}`;
    const registeredB = registry.get(registryKeyB);
    registry.delete(registryKeyB);
    await assert.rejects(
      () => processKeyPackage({
        context: contextA,
        state: groupA,
        keyPackage: keyPackageB.publicPackage,
      }),
      /Could not validate credential/u,
    );
    registry.set(registryKeyB, registeredB);

    const addDeviceB = await processKeyPackage({
      context: contextA,
      state: groupA,
      keyPackage: keyPackageB.publicPackage,
    });
    const commit = await createCommit({
      context: contextA,
      state: groupA,
      extraProposals: [addDeviceB],
    });
    groupA = commit.newState;
    consumed.push(...commit.consumed);

    assert.ok(commit.welcome, "an Add commit must create a Welcome for the new member");

    let groupB = await joinGroup({
      context: contextB,
      welcome: commit.welcome.welcome,
      keyPackage: keyPackageB.publicPackage,
      privateKeys: keyPackageB.privatePackage,
      ratchetTree: groupA.ratchetTree,
    });

    assert.deepEqual(groupA.groupContext.groupId, groupB.groupContext.groupId);
    assert.equal(groupA.groupContext.epoch, groupB.groupContext.epoch);
    assert.equal(groupA.ratchetTree.filter((node) => node?.nodeType === "leaf").length, 2);
    assert.equal(groupB.ratchetTree.filter((node) => node?.nodeType === "leaf").length, 2);

    const firstPlaintext = encoder.encode("SKY MLS handshake verified");
    const firstSend = await createApplicationMessage({
      context: contextA,
      state: groupA,
      message: firstPlaintext,
    });
    groupA = firstSend.newState;

    const firstReceive = await processMessage({
      context: contextB,
      state: groupB,
      message: firstSend.message,
    });
    assert.equal(firstReceive.kind, "applicationMessage");
    assert.equal(decoder.decode(firstReceive.message), decoder.decode(firstPlaintext));
    groupB = firstReceive.newState;
    consumed.push(...firstSend.consumed, ...firstReceive.consumed);

    const masterA = await createAccountKeyMaterial(
      Buffer.alloc(64, 0x41).toString("base64url"),
      recoveryPhrase,
      {},
    );
    const masterB = await createAccountKeyMaterial(
      Buffer.alloc(64, 0x52).toString("base64url"),
      recoveryPhrase,
      {},
    );
    const memoryStore = createMemoryMlsStore();
    const vault = createMlsStateVault(memoryStore);
    const groupRecord = toBase64Url(groupId);

    await vault.saveClientState(masterA.masterKey, accountA, groupRecord, groupA);
    await vault.saveClientState(masterB.masterKey, accountB, groupRecord, groupB);

    const restoredA = await vault.loadClientState(masterA.masterKey, accountA, groupRecord);
    const restoredB = await vault.loadClientState(masterB.masterKey, accountB, groupRecord);
    assert.ok(restoredA);
    assert.ok(restoredB);
    leaseA = restoredA;
    leaseB = restoredB;
    assert.equal(restoredA.value.groupContext.epoch, groupA.groupContext.epoch);
    assert.equal(restoredB.value.groupContext.epoch, groupB.groupContext.epoch);

    const secondPlaintext = encoder.encode("SKY restored MLS state can still communicate");
    const secondSend = await createApplicationMessage({
      context: contextA,
      state: restoredA.value,
      message: secondPlaintext,
    });
    const secondReceive = await processMessage({
      context: contextB,
      state: restoredB.value,
      message: secondSend.message,
    });
    assert.equal(secondReceive.kind, "applicationMessage");
    assert.equal(decoder.decode(secondReceive.message), decoder.decode(secondPlaintext));
    assert.equal(secondReceive.newState.groupContext.epoch, restoredA.value.groupContext.epoch);
    consumed.push(...secondSend.consumed, ...secondReceive.consumed);
  } finally {
    for (const bytes of consumed) zeroOutUint8Array(bytes);
    leaseA?.dispose();
    leaseB?.dispose();
    sessionA.dispose();
    sessionB.dispose();
  }
});
