import test from "node:test";
import assert from "node:assert/strict";
import { generateSignatureKeyPair, getCiphersuiteImpl } from "ts-mls";
import { createAccountKeyMaterial } from "../.test-build/src/client/key-envelopes.js";
import {
  createMlsConversationGroup,
  createMlsGroupManager,
  mlsConversationGroupRecordId,
  mlsPrivateKeyPackageRecordId,
} from "../.test-build/src/client/mls-group-manager.js";
import { createMlsStateVault } from "../.test-build/src/client/mls-vault.js";
import { decodeMlsWireMessage, encodeMlsWireMessage } from "../.test-build/src/client/mls-wire.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const recoveryPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const CIPHERSUITE = "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519";
const conversationId = "123e4567-e89b-42d3-a456-426614174090";
const toBase64Url = (bytes) => Buffer.from(bytes).toString("base64url");

async function createSession(accountPublicId, deviceId, cipherSuite) {
  const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
  const digest = await crypto.subtle.digest("SHA-256", signatureKeyPair.publicKey);
  return {
    accountPublicId, deviceId, fingerprint: toBase64Url(new Uint8Array(digest)),
    cipherSuite, signatureKeyPair,
    dispose() { signatureKeyPair.signKey.fill(0); },
  };
}

function createRegistryFetch(registry) {
  return async (url, init) => {
    assert.equal(url, "/api/v1/mls/credentials/validate-batch");
    assert.equal(init.method, "POST");
    assert.equal(init.credentials, "same-origin");
    const body = JSON.parse(init.body);
    const validate = async (item) => {
      if (item?.credential?.credentialType !== 1 ||
          typeof item.credential.identity !== "string" ||
          typeof item.signaturePublicKey !== "string") return false;
      try {
        const identity = JSON.parse(Buffer.from(item.credential.identity, "base64url").toString("utf8"));
        const publicKey = Buffer.from(item.signaturePublicKey, "base64url");
        const digest = await crypto.subtle.digest("SHA-256", publicKey);
        const fingerprint = toBase64Url(new Uint8Array(digest));
        const active = registry.get(identity.accountPublicId + ":" + identity.deviceId);
        return Boolean(active && publicKey.byteLength === 32 &&
          active.fingerprint === fingerprint && active.fingerprint === identity.signingKeyFingerprint &&
          active.publicKey === toBase64Url(publicKey));
      } catch { return false; }
    };
    let valid = Array.isArray(body.credentials);
    if (valid) for (const item of body.credentials) {
      if (!await validate(item) || (item.oldCredential !== undefined && !await validate(item.oldCredential))) {
        valid = false; break;
      }
    }
    return new Response(JSON.stringify({ valid }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  };
}

function createMemoryStore() {
  const records = new Map();
  const keyOf = (account, record) => account + ":" + record;
  return {
    async get(account, record) {
      const value = records.get(keyOf(account, record));
      return value ? structuredClone(value) : null;
    },
    async listByAccount(account) {
      return [...records.values()].filter((item) => item.accountPublicId === account).map((item) => structuredClone(item));
    },
    async put(record) { records.set(keyOf(record.accountPublicId, record.recordId), structuredClone(record)); },
    async putBatch(batch) { for (const record of batch) records.set(keyOf(record.accountPublicId, record.recordId), structuredClone(record)); },
    async remove(account, record) { records.delete(keyOf(account, record)); },
  };
}

function createTestLockManager() {
  const held = new Set();
  return {
    async request(name, _options, callback) {
      if (held.has(name)) return callback(null);
      held.add(name);
      try { return await callback({ name, mode: "exclusive" }); }
      finally { held.delete(name); }
    },
  };
}

function createTransport(deliveries, failFirst = false, claims = []) {
  let shouldFail = failFirst;
  return {
    async claimDeviceRevocation(conversation, targetDeviceId) {
      claims.push({ conversationId: conversation, targetDeviceId });
      return { status: "claimed", claimGeneration: 1 };
    },
    async sendDelivery(conversation, type, bytes, clientMessageId, recipientPublicId, keyPackageId, excludedRecipientPublicId, deviceRevocationTargetId) {
      deliveries.push({ conversationId: conversation, type, bytes: bytes.slice(), clientMessageId,
        recipientPublicId, keyPackageId, excludedRecipientPublicId, deviceRevocationTargetId });
      if (shouldFail) {
        shouldFail = false;
        throw new Error("simulated lost MLS Remove delivery response");
      }
      return { deliveryId: crypto.randomUUID(), digest: toBase64Url(new Uint8Array(32)), createdAt: Date.now(), duplicate: false };
    },
    async pollDeliveries() { return { deliveries: [], nextCursor: null }; },
    async acknowledgeDelivery() {},
  };
}

async function createMasterKey(byte) {
  return createAccountKeyMaterial(Buffer.alloc(64, byte).toString("base64url"), recoveryPhrase, {});
}

test("revoking a same-account MLS device emits a durable standard Remove Commit and blocks the old epoch", async () => {
  const cipherSuite = await getCiphersuiteImpl(CIPHERSUITE);
  const ownerId = "987654321";
  const accountId = "123456789";
  const ownerSession = await createSession(ownerId, "323e4567-e89b-42d3-a456-426614174003", cipherSuite);
  const activeSession = await createSession(accountId, "423e4567-e89b-42d3-a456-426614174004", cipherSuite);
  const revokedSession = await createSession(accountId, "523e4567-e89b-42d3-a456-426614174005", cipherSuite);
  const registry = new Map();
  for (const session of [ownerSession, activeSession, revokedSession]) {
    registry.set(session.accountPublicId + ":" + session.deviceId, {
      fingerprint: session.fingerprint, publicKey: toBase64Url(session.signatureKeyPair.publicKey),
    });
  }
  const fetcher = createRegistryFetch(registry);
  const masterOwner = await createMasterKey(0x31);
  const masterAccount = await createMasterKey(0x41);
  const ownerVault = createMlsStateVault(createMemoryStore());
  const activeVault = createMlsStateVault(createMemoryStore());
  const revokedVault = createMlsStateVault(createMemoryStore());
  const deliveries = [];
  const claims = [];
  const ownerManager = createMlsGroupManager({ session: ownerSession, masterKey: masterOwner.masterKey,
    vault: ownerVault, locks: createTestLockManager(), fetcher, transport: createTransport([]) });
  const activeManager = createMlsGroupManager({ session: activeSession, masterKey: masterAccount.masterKey,
    vault: activeVault, locks: createTestLockManager(), fetcher, transport: createTransport(deliveries, true, claims) });
  const revokedManager = createMlsGroupManager({ session: revokedSession, masterKey: masterAccount.masterKey,
    vault: revokedVault, locks: createTestLockManager(), fetcher, transport: createTransport([]) });

  let ownerGroup;
  let activeGroup;
  let revokedGroup;
  let removalWireBytes = null;
  let futureWireBytes = null;
  try {
    ownerGroup = await createMlsConversationGroup(ownerManager, conversationId);
    const packageAId = crypto.randomUUID();
    const packageA = await activeManager.prepareKeyPackage(mlsPrivateKeyPackageRecordId(packageAId));
    const addedA = await ownerGroup.addMember(packageA.publicPackage, {
      conversationId, recipientPublicId: accountId, keyPackageId: packageAId,
    });
    assert.ok(addedA.welcome);
    activeGroup = await activeManager.joinGroup({
      groupRecordId: mlsConversationGroupRecordId(conversationId),
      privateKeyPackageRecordId: packageA.recordId,
      keyPackage: packageA.publicPackage,
      welcome: addedA.welcome.welcome,
      ratchetTree: addedA.ratchetTree,
    });

    const packageBId = crypto.randomUUID();
    const packageB = await revokedManager.prepareKeyPackage(mlsPrivateKeyPackageRecordId(packageBId));
    const addedB = await ownerGroup.addMember(packageB.publicPackage, {
      conversationId, recipientPublicId: accountId, keyPackageId: packageBId,
    });
    const caughtUp = await activeGroup.processIncoming(addedB.commit);
    assert.equal(caughtUp.kind, "newState");
    revokedGroup = await revokedManager.joinGroup({
      groupRecordId: mlsConversationGroupRecordId(conversationId),
      privateKeyPackageRecordId: packageB.recordId,
      keyPackage: packageB.publicPackage,
      welcome: addedB.welcome.welcome,
      ratchetTree: addedB.ratchetTree,
    });
    assert.equal(activeGroup.epoch, ownerGroup.epoch);
    assert.equal(revokedGroup.epoch, ownerGroup.epoch);
    const previousEpoch = activeGroup.epoch;

    await assert.rejects(() => activeManager.removeDeviceFromConversations(activeSession.deviceId),
      /current device cannot be removed/u);
    // One session per group per active manager: close it before the cleanup manager reloads the same vault state.
    await activeGroup.close();
    activeGroup = null;
    const removal = await activeManager.removeDeviceFromConversations(revokedSession.deviceId);
    assert.equal(removal.scannedConversationGroups, 1);
    assert.equal(removal.groups.length, 1);
    assert.deepEqual(removal.groups[0].removedLeafIndices, [2]);
    assert.equal(BigInt(removal.groups[0].epoch), previousEpoch + 1n);
    assert.equal(removal.groups[0].deliveryStatus, "queued");
    assert.equal(removal.groups[0].deliveredPackets, 0);
    assert.equal(deliveries.length, 1);
    assert.equal(claims.length, 2, "one claim before local Commit creation and one claim before delivery");
    assert.deepEqual(claims.map((claim) => claim.targetDeviceId), [
      revokedSession.deviceId, revokedSession.deviceId,
    ]);
    assert.equal(deliveries[0].type, "commit");
    assert.equal(deliveries[0].recipientPublicId, undefined);
    assert.equal(deliveries[0].keyPackageId, undefined);
    assert.equal(deliveries[0].excludedRecipientPublicId, undefined,
      "A Remove Commit is broadcast to remaining active devices, not sent as an invitation");
    assert.equal(deliveries[0].deviceRevocationTargetId, revokedSession.deviceId);
    const firstClientMessageId = deliveries[0].clientMessageId;
    removalWireBytes = deliveries[0].bytes.slice();

    // The target leaf is now absent, but the exact encrypted Commit must still retry.
    const retry = await activeManager.removeDeviceFromConversations(revokedSession.deviceId);
    assert.equal(retry.groups.length, 1);
    assert.deepEqual(retry.groups[0].removedLeafIndices, []);
    assert.equal(retry.groups[0].deliveryStatus, "submitted");
    assert.equal(retry.groups[0].deliveredPackets, 1);
    assert.equal(deliveries.length, 2);
    assert.equal(deliveries[1].clientMessageId, firstClientMessageId);
    assert.deepEqual(deliveries[1].bytes, removalWireBytes,
      "A retry must reuse exact Commit bytes and its original idempotency key");
    assert.equal(deliveries[1].deviceRevocationTargetId, revokedSession.deviceId,
      "The retry must keep its signed revoked-device target binding");
    const removalCommit = decodeMlsWireMessage(deliveries[1].bytes);
    activeGroup = await activeManager.loadGroup(mlsConversationGroupRecordId(conversationId));
    assert.ok(activeGroup);
    assert.equal(activeGroup.epoch, previousEpoch + 1n);

    const ownerProcessed = await ownerGroup.processIncoming(removalCommit);
    const revokedProcessed = await revokedGroup.processIncoming(removalCommit);
    assert.equal(ownerProcessed.kind, "newState");
    assert.equal(revokedProcessed.kind, "newState");
    assert.equal(ownerGroup.epoch, activeGroup.epoch,
      "Remaining members must advance to the new epoch");
    assert.equal(revokedGroup.epoch, previousEpoch,
      "A removed member is marked removed and does not join the new epoch");

    const revokedLease = await revokedVault.loadClientState(
      masterAccount.masterKey, accountId, mlsConversationGroupRecordId(conversationId),
    );
    assert.ok(revokedLease);
    assert.equal(revokedLease.value.groupActiveState.kind, "removedFromGroup");
    revokedLease.dispose();

    const futureMessage = await activeGroup.send(encoder.encode("message after MLS Remove"), undefined, conversationId);
    futureWireBytes = encodeMlsWireMessage(futureMessage);
    const ownerReceived = await ownerGroup.processIncoming(futureMessage);
    assert.equal(ownerReceived.kind, "applicationMessage");
    assert.equal(decoder.decode(ownerReceived.message), "message after MLS Remove");
    await assert.rejects(() => revokedGroup.processIncoming(futureMessage),
      /removed from group|AEAD decrypt failed/u,
      "The excluded device must not process application messages from the new epoch");

    // Close the live group lease before the manager reloads the same encrypted state for the final no-op retry.
    await activeGroup.close();
    activeGroup = null;
    const repeat = await activeManager.removeDeviceFromConversations(revokedSession.deviceId);
    assert.equal(repeat.groups.length, 0, "Repeating cleanup must not create another Commit or epoch");
    assert.equal(deliveries.length, 2);
    for (const delivery of deliveries) delivery.bytes.fill(0);
  } finally {
    removalWireBytes?.fill(0);
    futureWireBytes?.fill(0);
    for (const delivery of deliveries) delivery.bytes.fill(0);
    await revokedGroup?.close();
    await activeGroup?.close();
    await ownerGroup?.close();
    ownerSession.dispose();
    activeSession.dispose();
    revokedSession.dispose();
  }
});
