import test from "node:test";
import assert from "node:assert/strict";
import {
  generateSignatureKeyPair,
  getCiphersuiteImpl,
  protocolVersions,
  wireformats,
} from "ts-mls";
import { createAccountKeyMaterial, decryptMlsQueueBytes } from "../.test-build/src/client/key-envelopes.js";
import {
  createMlsConversationGroup,
  createMlsGroupManager,
  MlsWelcomeKeyPackageNotFoundError,
  loadMlsConversationGroup,
  mlsConversationGroupId,
  mlsConversationGroupRecordId,
} from "../.test-build/src/client/mls-group-manager.js";
import { decodeMlsInboxRecord } from "../.test-build/src/client/mls-inbox-record.js";
import { createMlsAuthenticationService } from "../.test-build/src/client/mls-authentication.js";
import { createMlsStateVault } from "../.test-build/src/client/mls-vault.js";
import { flushMlsConversationOutbox, prepareMlsConversationInvitation } from "../.test-build/src/client/mls-conversation-service.js";
import { encodeMlsInvitationOperation, mlsInvitationOperationRecordId, decodeMlsInvitationOperation } from "../.test-build/src/client/mls-invitation-ledger.js";
import {
  decodeMlsWireMessage,
  encodeMlsWireMessage,
} from "../.test-build/src/client/mls-wire.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const recoveryPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const CIPHERSUITE = "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519";
const toBase64Url = (bytes) => Buffer.from(bytes).toString("base64url");

async function createSession(accountPublicId, deviceId, cipherSuite) {
  const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
  const digest = await crypto.subtle.digest("SHA-256", signatureKeyPair.publicKey);
  return {
    accountPublicId,
    deviceId,
    fingerprint: toBase64Url(new Uint8Array(digest)),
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
    const body = JSON.parse(init.body);
    const validate = async (item) => {
      if (
        item?.credential?.credentialType !== 1 ||
        typeof item.credential.identity !== "string" ||
        typeof item.signaturePublicKey !== "string"
      ) return false;

      let identity;
      let publicKey;
      try {
        identity = JSON.parse(Buffer.from(item.credential.identity, "base64url").toString("utf8"));
        publicKey = Buffer.from(item.signaturePublicKey, "base64url");
      } catch {
        return false;
      }
      if (
        identity?.version !== 1 ||
        typeof identity.accountPublicId !== "string" ||
        typeof identity.deviceId !== "string" ||
        typeof identity.signingKeyFingerprint !== "string" ||
        publicKey.length !== 32
      ) return false;

      const digest = await crypto.subtle.digest("SHA-256", publicKey);
      const fingerprint = toBase64Url(new Uint8Array(digest));
      const registered = registry.get(`${identity.accountPublicId}:${identity.deviceId}`);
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
        if (!await validate(item) || (item.oldCredential && !await validate(item.oldCredential))) {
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

function createTestLockManager() {
  const held = new Set();
  return {
    async request(name, _options, callback) {
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({ name, mode: "exclusive" });
      } finally {
        held.delete(name);
      }
    },
  };
}

function createMemoryStore() {
  const records = new Map();
  const batchWrites = [];
  const keyOf = (account, record) => `${account}:${record}`;
  return {
    records,
    batchWrites,
    async get(account, record) {
      const value = records.get(keyOf(account, record));
      return value ? structuredClone(value) : null;
    },
    async listByAccount(accountPublicId) {
      return [...records.values()].filter((value) => value.accountPublicId === accountPublicId).map((value) => structuredClone(value));
    },
    async put(value) {
      records.set(keyOf(value.accountPublicId, value.recordId), structuredClone(value));
    },
    async putBatch(values) {
      if (!Array.isArray(values) || values.length < 1 || values.length > 8) throw new Error("Invalid batch");
      const keys = values.map((value) => keyOf(value.accountPublicId, value.recordId));
      if (new Set(keys).size !== keys.length) throw new Error("Duplicate batch key");
      const copies = values.map((value) => structuredClone(value));
      batchWrites.push(copies.map((value) => keyOf(value.accountPublicId, value.recordId)));
      for (const value of copies) records.set(keyOf(value.accountPublicId, value.recordId), value);
    },
    async remove(account, record) {
      records.delete(keyOf(account, record));
    },
  };
}

async function makeMasterKey(byte) {
  return createAccountKeyMaterial(
    Buffer.alloc(64, byte).toString("base64url"),
    recoveryPhrase,
    {},
  );
}

test("application MLS group manager prepares one-time packages, joins, persists and reloads group sessions", async () => {
  const cipherSuite = await getCiphersuiteImpl(CIPHERSUITE);
  const accountA = "123456789";
  const accountB = "987654321";
  const sessionA = await createSession(
    accountA,
    "123e4567-e89b-42d3-a456-426614174000",
    cipherSuite,
  );
  const sessionB = await createSession(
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

  const store = createMemoryStore();
  const vault = createMlsStateVault(store);
  const locks = createTestLockManager();
  const masterA = await makeMasterKey(0x41);
  const masterB = await makeMasterKey(0x52);
  const transportAttempts = [];
  let transportAttempt = 0;
  const finalizationAttempts = [];
  let finalizationAttempt = 0;
  const keyPackagePublishAttempts = [];
  let keyPackagePublishAttempt = 0;
  const publishedKeyPackages = new Map();
  const claimedKeyPackages = new Set();
  const deliveryPollCursors = [];
  let polledDelivery = null;
  let deliveryAcknowledged = false;
  let memberRemovalStatus = "claimed";
  let memberRemovalDeliveryId = "923e4567-e89b-42d3-a456-426614174099";
  let ackAttempt = 0;
  const testTransport = {
    async pollDeliveries(_conversationId, after) {
      deliveryPollCursors.push(after ?? null);
      return {
        deliveries: deliveryAcknowledged || !polledDelivery ? [] : [{ ...polledDelivery, bytes: polledDelivery.bytes.slice() }],
        nextCursor: null,
      };
    },
    async acknowledgeDelivery() {
      ackAttempt += 1;
      // A failed first request leaves the receipt uncommitted, so the same delivery is retried.
      if (ackAttempt === 1) throw new Error("simulated ACK failure before server commit");
      deliveryAcknowledged = true;
    },
    async publishKeyPackage(packageId, activeSession, publicPackage) {
      const bytes = encodeMlsWireMessage({
        version: protocolVersions.mls10,
        wireformat: wireformats.mls_key_package,
        keyPackage: publicPackage,
      });
      keyPackagePublishAttempts.push({
        packageId, deviceId: activeSession.deviceId, bytes: bytes.slice(),
      });
      keyPackagePublishAttempt += 1;
      try {
        if (keyPackagePublishAttempt === 1) {
          throw new Error("simulated lost KeyPackage publication response");
        }
        const metadata = {
          packageId,
          ownerPublicId: activeSession.accountPublicId,
          deviceId: activeSession.deviceId,
          signingKeyFingerprint: activeSession.fingerprint,
          signingPublicKey: toBase64Url(activeSession.signatureKeyPair.publicKey),
          digest: toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))),
          createdAt: 1_800_000_000_000,
          expiresAt: 1_800_604_800_000,
        };
        publishedKeyPackages.set(packageId, {
          metadata,
          publicPackage: structuredClone(publicPackage),
        });
        return metadata;
      } finally {
        bytes.fill(0);
      }
    },
    async listKeyPackages(_conversationId, limit = 20) {
      return [...publishedKeyPackages.entries()]
        .filter(([packageId]) => !claimedKeyPackages.has(packageId))
        .map(([, item]) => structuredClone(item.metadata))
        .slice(0, limit);
    },
    async claimKeyPackage(_conversationId, requestedPackageId) {
      const item = publishedKeyPackages.get(requestedPackageId);
      if (!item) throw new Error("key_package_not_available");
      // The manager instance models one authenticated recipient; repeating its claim is idempotent.
      claimedKeyPackages.add(requestedPackageId);
      return {
        ...structuredClone(item.metadata),
        publicPackage: structuredClone(item.publicPackage),
      };
    },
    async claimGroupMemberRemoval(requestedConversationId, memberPublicId) {
      assert.equal(requestedConversationId, "523e4567-e89b-42d3-a456-426614174004");
      assert.equal(memberPublicId, accountB);
      return {
        status: memberRemovalStatus,
        conversationId: requestedConversationId,
        memberPublicId,
        targetDeviceId: sessionB.deviceId,
        claimGeneration: 1,
        ...(memberRemovalStatus === "committed" ? { deliveryId: memberRemovalDeliveryId } : {}),
      };
    },
    async sendDelivery(
      conversationId, type, bytes, clientMessageId,
      recipientPublicId, keyPackageId, excludedRecipientPublicId,
      deviceRevocationTargetId, groupMemberRemovalTargetPublicId,
    ) {
      transportAttempts.push({
        conversationId, type, bytes: bytes.slice(), clientMessageId,
        recipientPublicId, keyPackageId, excludedRecipientPublicId,
        deviceRevocationTargetId, groupMemberRemovalTargetPublicId,
      });
      transportAttempt += 1;
      if (groupMemberRemovalTargetPublicId !== undefined) {
        assert.equal(type, "commit");
        assert.equal(groupMemberRemovalTargetPublicId, accountB);
        memberRemovalStatus = "committed";
        throw new Error("simulated lost group member removal response after server commit");
      }
      if (transportAttempt === 1) throw new Error("simulated lost transport response");
      return {
        deliveryId: "423e4567-e89b-42d3-a456-426614174003",
        digest: "A".repeat(43),
        createdAt: Date.now(),
        duplicate: true,
      };
    },
    async finalizeGroupInvitation(requestedConversationId, input) {
      finalizationAttempts.push({
        conversationId: requestedConversationId,
        ...input,
      });
      finalizationAttempt += 1;
      if (finalizationAttempt === 1) {
        throw new Error("simulated lost group invitation finalization response");
      }
      return {
        group: true,
        finalized: true,
        duplicate: true,
        targetDeviceId: publishedKeyPackages.get(input.keyPackageId)?.metadata.deviceId ?? sessionB.deviceId,
      };
    },
  };
  const managerA = createMlsGroupManager({
    session: sessionA,
    masterKey: masterA.masterKey,
    vault,
    locks,
    fetcher: createRegistryFetch(registry),
    transport: testTransport,
  });
  const managerB = createMlsGroupManager({
    session: sessionB,
    masterKey: masterB.masterKey,
    vault,
    locks,
    fetcher: createRegistryFetch(registry),
    transport: testTransport,
  });
  const managerBWithWrongMasterKey = createMlsGroupManager({
    session: sessionB,
    masterKey: masterA.masterKey,
    vault,
    locks,
    fetcher: createRegistryFetch(registry),
  });

  let groupA;
  let groupB;
  let reloadedA;
  let reloadedB;
  try {
    const publishedPackageId = "823e4567-e89b-42d3-a456-426614174007";
    await assert.rejects(
      () => managerA.publishKeyPackage(publishedPackageId),
      /simulated lost KeyPackage publication response/u,
      "a lost publication response must retain the exact locally encrypted key pair",
    );
    const privatePackageRecordId = `key-package:${publishedPackageId}`;
    const publicPackageRecordId = `public-key-package:${publishedPackageId}`;
    const persistedPrivate = store.records.get(`${accountA}:${privatePackageRecordId}`);
    const persistedPublic = store.records.get(`${accountA}:${publicPackageRecordId}`);
    assert.equal(persistedPrivate.kind, "private-key-package");
    assert.equal(persistedPublic.kind, "public-key-package");
    const restoredPublic = await vault.loadPublicKeyPackage(masterA.masterKey, accountA, publicPackageRecordId);
    assert.ok(restoredPublic);
    assert.deepEqual(
      encodeMlsWireMessage({
        version: protocolVersions.mls10,
        wireformat: wireformats.mls_key_package,
        keyPackage: restoredPublic.value,
      }),
      keyPackagePublishAttempts[0].bytes,
      "the encrypted public KeyPackage must be the same exact package offered before the lost response",
    );
    restoredPublic.dispose();

    const managerAAfterRestart = createMlsGroupManager({
      session: sessionA,
      masterKey: masterA.masterKey,
      vault,
      locks,
      fetcher: createRegistryFetch(registry),
      transport: testTransport,
    });
    const publication = await managerAAfterRestart.publishKeyPackage(publishedPackageId);
    assert.equal(publication.packageId, publishedPackageId);
    assert.equal(keyPackagePublishAttempts.length, 2);
    assert.equal(keyPackagePublishAttempts[0].deviceId, keyPackagePublishAttempts[1].deviceId);
    assert.deepEqual(keyPackagePublishAttempts[0].bytes, keyPackagePublishAttempts[1].bytes,
      "publishing after a manager restart must reuse the exact same public KeyPackage bytes");
    for (const attempt of keyPackagePublishAttempts) attempt.bytes.fill(0);

    const conversationId = "523e4567-e89b-42d3-a456-426614174004";
    const groupId = mlsConversationGroupId(conversationId);
    const groupRecordId = mlsConversationGroupRecordId(conversationId);
    const keyPackageId = "723e4567-e89b-42d3-a456-426614174006";
    const invitationOperationId = "823e4567-e89b-42d3-a456-426614174006";
    const invitationRecordId = mlsInvitationOperationRecordId(invitationOperationId);
    const invitationCreatedAt = Date.now();
    const preparedInvitation = {
      version: 1, operationId: invitationOperationId, status: "prepared", conversationId,
      recipientPublicId: accountB, keyPackageId, deviceId: sessionB.deviceId, groupRecordId,
      createdAt: invitationCreatedAt, updatedAt: invitationCreatedAt, committedAt: null, epoch: null,
      commitQueueRecordId: null, welcomeQueueRecordId: null,
    };
    const invitationPayload = encodeMlsInvitationOperation(preparedInvitation);
    await managerA.saveInvitationOperation(invitationRecordId, invitationPayload);
    const memberDelivery = { conversationId, recipientPublicId: accountB, keyPackageId, invitationOperation: { recordId: invitationRecordId, payload: invitationPayload } };
    groupA = await createMlsConversationGroup(managerA, conversationId);
    assert.equal(groupA.recordId, groupRecordId);
    assert.deepEqual(groupId, mlsConversationGroupId(conversationId));
    assert.equal(groupA.epoch, 0n);

    const otherConversationId = "623e4567-e89b-42d3-a456-426614174006";
    const pollCountBeforeMismatchedGroup = deliveryPollCursors.length;
    await assert.rejects(
      () => groupA.syncInbox(otherConversationId),
      /MLS inbox conversation does not match the stored group/u,
    );
    assert.equal(deliveryPollCursors.length, pollCountBeforeMismatchedGroup,
      "a session must reject a different conversation before polling its inbox");

    const sendCountBeforeMismatchedGroup = transportAttempts.length;
    await assert.rejects(
      () => groupA.flushOutbox(otherConversationId),
      /MLS outbox conversation does not match the stored group/u,
    );
    assert.equal(transportAttempts.length, sendCountBeforeMismatchedGroup,
      "a session must reject a different conversation before sending its outbox");

    const epochBeforeMismatchedSend = groupA.epoch;
    await assert.rejects(
      () => groupA.send(encoder.encode("wrong conversation"), undefined, otherConversationId),
      /MLS send conversation does not match the stored group/u,
    );
    assert.equal(groupA.epoch, epochBeforeMismatchedSend,
      "a mismatched conversation must be rejected before advancing the MLS epoch");

    const parallelManagerA = createMlsGroupManager({
      session: sessionA,
      masterKey: masterA.masterKey,
      vault,
      locks,
      fetcher: createRegistryFetch(registry),
      transport: testTransport,
    });
    await assert.rejects(
      () => parallelManagerA.loadGroup(groupA.recordId),
      /already open in another tab/u,
      "a second tab must not load a group while its MLS state lease is active",
    );

    const queuePayload = encoder.encode(JSON.stringify({
      version: 1,
      direction: "outbound",
      clientMessageId: "message-id-00000001",
      wire: "AQIDBA",
    }));
    const groupStateLease = await vault.loadClientState(masterA.masterKey, accountA, groupA.recordId);
    assert.ok(groupStateLease);
    await vault.saveClientStateWithQueueRecord(
      masterA.masterKey,
      accountA,
      groupA.recordId,
      groupStateLease.value,
      "outbox:group-one:message-one",
      "transport-outbox",
      queuePayload,
    );
    groupStateLease.dispose();
    const rawQueueRecord = store.records.get(`${accountA}:outbox:group-one:message-one`);
    assert.equal(rawQueueRecord.kind, "transport-outbox");
    assert.equal(rawQueueRecord.envelope.version, 1);
    assert.equal(rawQueueRecord.envelope.ciphertext.includes("message-id-00000001"), false);
    const recoveredQueuePayload = await decryptMlsQueueBytes(
      masterA.masterKey,
      { accountPublicId: accountA, recordId: "outbox:group-one:message-one" },
      rawQueueRecord.envelope,
    );
    assert.deepEqual(recoveredQueuePayload, queuePayload);
    recoveredQueuePayload.fill(0);
    queuePayload.fill(0);

    const packageRecordId = `key-package:${keyPackageId}`;
    const memberPublicPackageRecordId = `public-key-package:${keyPackageId}`;
    await managerB.publishKeyPackage(keyPackageId);

    const availablePackages = await managerA.listKeyPackages(conversationId, 20);
    const availableB = availablePackages.find((item) => item.packageId === keyPackageId);
    assert.ok(availableB, "the inviter must discover the invitee's published public KeyPackage");
    assert.equal(availableB.ownerPublicId, accountB);
    assert.equal(availableB.deviceId, sessionB.deviceId);

    const claimedB = await managerA.claimKeyPackage(conversationId, availableB.packageId);
    assert.equal(claimedB.packageId, keyPackageId);
    assert.equal(claimedB.ownerPublicId, accountB);
    assert.deepEqual(claimedB.publicPackage, publishedKeyPackages.get(keyPackageId).publicPackage);
    assert.equal(
      (await managerA.listKeyPackages(conversationId)).some((item) => item.packageId === keyPackageId),
      false,
      "a claimed KeyPackage must disappear from the available list",
    );
    assert.deepEqual(
      await managerA.claimKeyPackage(conversationId, keyPackageId),
      claimedB,
      "a retry by the same recipient must recover the same claimed package",
    );

    const keyPackageFrame = encodeMlsWireMessage({
      version: protocolVersions.mls10,
      wireformat: wireformats.mls_key_package,
      keyPackage: claimedB.publicPackage,
    });
    const decodedKeyPackage = decodeMlsWireMessage(keyPackageFrame);
    assert.equal(decodedKeyPackage.wireformat, wireformats.mls_key_package);

    const epochBeforeMismatchedInvitation = groupA.epoch;
    await assert.rejects(
      () => groupA.addMember(decodedKeyPackage.keyPackage, {
        ...memberDelivery,
        conversationId: "623e4567-e89b-42d3-a456-426614174006",
        invitationOperation: undefined,
      }),
      /MLS invitation conversation does not match the stored group/u,
    );
    assert.equal(groupA.epoch, epochBeforeMismatchedInvitation,
      "a mismatched invitation must be rejected before advancing the MLS epoch");

    const registryKeyB = `${accountB}:${sessionB.deviceId}`;
    const registeredB = registry.get(registryKeyB);
    registry.delete(registryKeyB);
    await assert.rejects(
      () => groupA.addMember(decodedKeyPackage.keyPackage, memberDelivery),
      /Could not validate credential/u,
    );
    registry.set(registryKeyB, registeredB);

    const added = await groupA.addMember(decodedKeyPackage.keyPackage, memberDelivery);
    assert.ok(added.welcome);
    assert.equal(added.epoch, 1n);
    const committedInvitationBytes = await managerA.loadInvitationOperation(invitationRecordId);
    assert.ok(committedInvitationBytes);
    const committedInvitation = decodeMlsInvitationOperation(committedInvitationBytes);
    committedInvitationBytes.fill(0);
    assert.equal(committedInvitation.status, "committed");
    assert.equal(committedInvitation.epoch, "1");
    assert.ok(committedInvitation.committedAt >= invitationCreatedAt);
    assert.ok(committedInvitation.commitQueueRecordId);
    assert.ok(committedInvitation.welcomeQueueRecordId);
    assert.equal(store.records.get(`${accountA}:${committedInvitation.commitQueueRecordId}`).kind, "transport-outbox");
    assert.equal(store.records.get(`${accountA}:${committedInvitation.welcomeQueueRecordId}`).kind, "transport-outbox");
    assert.equal(store.records.get(`${accountA}:${invitationRecordId}`).kind, "invitation-operation");
    const committedRaw = JSON.stringify(store.records.get(`${accountA}:${invitationRecordId}`));
    assert.equal(committedRaw.includes(accountB), false, "IndexedDB must not expose invitation recipient metadata");
    invitationPayload.fill(0);

    const welcomeFrame = encodeMlsWireMessage(added.welcome);
    const decodedWelcome = decodeMlsWireMessage(welcomeFrame);
    assert.equal(decodedWelcome.wireformat, wireformats.mls_welcome);

    const welcomeDeliveryId = "923e4567-e89b-42d3-a456-426614174008";
    const welcomeCreatedAt = Date.now();
    const welcomeBytes = welcomeFrame.slice();
    const welcomeDigest = toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", welcomeBytes)));
    polledDelivery = {
      deliveryId: welcomeDeliveryId,
      clientMessageId: "welcome-client-message-0001",
      type: "welcome",
      senderPublicId: accountA,
      keyPackageId,
      digest: welcomeDigest,
      bytes: welcomeBytes.slice(),
      message: decodedWelcome,
      createdAt: welcomeCreatedAt,
      expiresAt: welcomeCreatedAt + 60_000,
    };
    const welcomeCursor = `${String(welcomeCreatedAt - 1)}:323e4567-e89b-42d3-a456-426614174007`;
    const pendingWelcomes = await managerB.listPendingWelcomes(conversationId, 50, welcomeCursor);
    assert.equal(deliveryPollCursors.at(-1), undefined,
      "targeted Welcome metadata must use its own cursor, independent of ordinary inbox history");
    assert.deepEqual(pendingWelcomes, [{
      deliveryId: welcomeDeliveryId,
      senderPublicId: accountA,
      keyPackageId,
      createdAt: welcomeCreatedAt,
      expiresAt: welcomeCreatedAt + 60_000,
    }]);
    assert.equal("bytes" in pendingWelcomes[0], false,
      "the UI-facing invitation list must not expose opaque Welcome bytes");
    assert.equal("message" in pendingWelcomes[0], false,
      "the UI-facing invitation list must not expose decoded MLS messages");
    await assert.rejects(
      () => managerB.listPendingWelcomes("invalid-conversation-id"),
      /Invalid MLS conversation ID/u,
    );
    await assert.rejects(
      () => managerB.listPendingWelcomes(conversationId, 51),
      /Invalid MLS Welcome page size/u,
    );

    deliveryAcknowledged = false;
    ackAttempt = 0;
    await assert.rejects(
      () => managerB.acceptWelcomeDelivery(conversationId, welcomeDeliveryId, welcomeCursor),
      /simulated ACK failure before server commit/u,
      "a lost Welcome ACK must not undo the locally committed group state",
    );
    assert.equal(deliveryPollCursors.at(-1), undefined,
      "targeted Welcome payload lookup must restart its own filtered inbox");
    const pollsAfterCommittedAckResponseLoss = deliveryPollCursors.length;
    const joinedRecordId = await managerB.acceptWelcomeDelivery(conversationId, welcomeDeliveryId, welcomeCursor);
    assert.equal(deliveryPollCursors.length, pollsAfterCommittedAckResponseLoss,
      "recovery after a committed but lost ACK response must use the local commit marker without polling the now-empty server inbox");
    groupB = await loadMlsConversationGroup(managerB, conversationId);
    assert.ok(groupB);
    assert.equal(joinedRecordId, groupRecordId);
    assert.equal(groupB.recordId, groupRecordId);
    assert.equal(groupB.epoch, groupA.epoch);
    assert.equal(joinedRecordId, groupA.recordId);
    assert.equal(deliveryAcknowledged, true);
    assert.equal(await vault.loadPrivateKeyPackage(masterB.masterKey, accountB, packageRecordId), null);
    assert.equal(await vault.loadPublicKeyPackage(masterB.masterKey, accountB, memberPublicPackageRecordId), null);
    ackAttempt = 0;

    const handshakeOutbox = [...store.records.values()].filter(
      (record) => record.accountPublicId === accountA &&
        record.kind === "transport-outbox" &&
        record.recordId.startsWith(`outbox:${groupA.recordId}:`),
    );
    assert.equal(handshakeOutbox.length, 2, "adding a member must atomically queue both Commit and Welcome");
    const handshakeQueueIds = handshakeOutbox.map((record) => record.recordId);
    const handshakeBatch = store.batchWrites.find((keys) =>
      keys.includes(`${accountA}:${groupA.recordId}`) &&
      handshakeQueueIds.every((id) => keys.includes(`${accountA}:${id}`)),
    );
    assert.ok(handshakeBatch, "the new group epoch, Commit and Welcome must share one IndexedDB batch transaction");

    const queuedHandshakePayloads = [];
    for (const record of handshakeOutbox) {
      const payloadBytes = await decryptMlsQueueBytes(
        masterA.masterKey, { accountPublicId: accountA, recordId: record.recordId }, record.envelope,
      );
      try {
        queuedHandshakePayloads.push(JSON.parse(decoder.decode(payloadBytes)));
      } finally {
        payloadBytes.fill(0);
      }
    }
    const queuedCommit = queuedHandshakePayloads.find((payload) => payload.packetType === "commit");
    const queuedWelcome = queuedHandshakePayloads.find((payload) => payload.packetType === "welcome");
    assert.ok(queuedCommit && queuedWelcome, "both handshake packet types must be queued");
    assert.equal(queuedCommit.conversationId, conversationId);
    assert.equal(queuedCommit.excludedRecipientPublicId, accountB);
    assert.equal(queuedCommit.keyPackageId, keyPackageId);
    assert.equal(queuedWelcome.conversationId, conversationId);
    assert.equal(queuedWelcome.recipientPublicId, accountB);
    assert.equal(queuedWelcome.keyPackageId, keyPackageId);
    assert.equal(queuedCommit.invitationOperationRecordId, invitationRecordId);
    assert.equal(queuedWelcome.invitationOperationRecordId, invitationRecordId);
    assert.equal(queuedCommit.invitationOperationId, invitationOperationId);
    assert.equal(queuedWelcome.invitationOperationId, invitationOperationId);
    assert.equal(queuedCommit.invitationDeviceId, sessionB.deviceId);
    assert.equal(queuedWelcome.invitationDeviceId, sessionB.deviceId);
    assert.ok(
      [wireformats.mls_public_message, wireformats.mls_private_message].includes(
        decodeMlsWireMessage(Buffer.from(queuedCommit.wireBytes, "base64url")).wireformat,
      ),
      "the Commit queue retains the exact supported public or private handshake packet",
    );
    assert.equal(
      decodeMlsWireMessage(Buffer.from(queuedWelcome.wireBytes, "base64url")).wireformat,
      wireformats.mls_welcome,
      "the Welcome queue retains the exact targeted Welcome packet",
    );

    await assert.rejects(
      () => groupA.flushOutbox(conversationId),
      /simulated lost transport response/u,
      "an uncertain Commit response must leave both handshake packets queued",
    );
    assert.equal(
      (await vault.listQueueRecords(masterA.masterKey, accountA, "transport-outbox"))
        .filter((record) => handshakeQueueIds.includes(record.recordId)).length,
      2,
    );
    const groupRecordIdForHandshakeRecovery = groupA.recordId;
    await groupA.close();
    groupA = await managerA.loadGroup(groupRecordIdForHandshakeRecovery);
    assert.ok(groupA, "group state and pending handshake packets must recover after restart");
    await assert.rejects(
      () => groupA.flushOutbox(conversationId),
      /simulated lost group invitation finalization response/u,
      "a lost finalization response must keep both already-sent handshake packets queued",
    );
    assert.equal(
      (await vault.listQueueRecords(masterA.masterKey, accountA, "transport-outbox"))
        .filter((record) => handshakeQueueIds.includes(record.recordId)).length,
      2,
      "Commit and Welcome remain durable until the server confirms the exact pair",
    );
    assert.equal(finalizationAttempts.length, 1);
    assert.equal(finalizationAttempts[0].conversationId, conversationId);
    assert.equal(finalizationAttempts[0].keyPackageId, keyPackageId);
    assert.equal(finalizationAttempts[0].commitClientMessageId, transportAttempts[1].clientMessageId);
    assert.equal(finalizationAttempts[0].welcomeClientMessageId, transportAttempts[2].clientMessageId);

    assert.equal(await groupA.flushOutbox(conversationId), 2,
      "retry must resend the same Commit and targeted Welcome before idempotent finalization");
    assert.deepEqual(transportAttempts.map((attempt) => attempt.type),
      ["commit", "commit", "welcome", "commit", "welcome"]);
    assert.equal(transportAttempts[0].clientMessageId, transportAttempts[1].clientMessageId);
    assert.equal(transportAttempts[1].clientMessageId, transportAttempts[3].clientMessageId);
    assert.deepEqual(transportAttempts[0].bytes, transportAttempts[1].bytes);
    assert.deepEqual(transportAttempts[1].bytes, transportAttempts[3].bytes);
    assert.equal(transportAttempts[0].excludedRecipientPublicId, accountB);
    assert.equal(transportAttempts[1].excludedRecipientPublicId, accountB,
      "a Commit retry after restart must preserve its new-member exclusion");
    assert.equal(transportAttempts[3].excludedRecipientPublicId, accountB,
      "a retry after lost finalization must preserve the same new-member exclusion");
    assert.equal(transportAttempts[0].keyPackageId, keyPackageId);
    assert.equal(transportAttempts[2].recipientPublicId, accountB);
    assert.equal(transportAttempts[4].recipientPublicId, accountB);
    assert.equal(transportAttempts[2].keyPackageId, keyPackageId);
    assert.equal(transportAttempts[4].keyPackageId, keyPackageId);
    assert.equal(transportAttempts[2].excludedRecipientPublicId, undefined,
      "the Welcome remains explicitly targeted rather than using Commit exclusion metadata");
    assert.deepEqual(finalizationAttempts[0], finalizationAttempts[1],
      "finalization retry must refer to the exact same Commit/Welcome pair");
    assert.equal(await vault.loadQueueRecord(masterA.masterKey, accountA, handshakeQueueIds[0]), null);
    assert.equal(await vault.loadQueueRecord(masterA.masterKey, accountA, handshakeQueueIds[1]), null);
    for (const attempt of transportAttempts) attempt.bytes.fill(0);
    transportAttempts.length = 0;
    transportAttempt = 0;

    const stateAForComparison = await vault.loadClientState(
      masterA.masterKey, accountA, groupA.recordId,
    );
    const stateBForComparison = await vault.loadClientState(
      masterB.masterKey, accountB, groupA.recordId,
    );
    assert.ok(stateAForComparison);
    assert.ok(stateBForComparison);
    assert.deepEqual(
      stateAForComparison.value.keySchedule.senderDataSecret,
      stateBForComparison.value.keySchedule.senderDataSecret,
      "both persisted group members must derive the same sender-data secret",
    );
    assert.deepEqual(
      stateAForComparison.value.groupContext.treeHash,
      stateBForComparison.value.groupContext.treeHash,
    );
    stateAForComparison.dispose();
    stateBForComparison.dispose();

    assert.equal(
      await vault.loadPrivateKeyPackage(masterB.masterKey, accountB, packageRecordId),
      null,
      "a successful Welcome join must consume and delete its one-time private KeyPackage",
    );

    assert.equal(
      await vault.loadPrivateKeyPackage(masterB.masterKey, accountB, packageRecordId),
      null,
      "a successful Welcome join must consume and delete its one-time private KeyPackage",
    );
    assert.equal(
      await vault.loadPublicKeyPackage(masterB.masterKey, accountB, memberPublicPackageRecordId),
      null,
      "a successful Welcome join must consume the matching public KeyPackage record",
    );

    const outgoing = await groupA.send(
      encoder.encode("manager sends securely"),
      undefined,
      conversationId,
    );
    const senderHistory = await groupA.listStoredMessages(conversationId);
    assert.equal(senderHistory.length, 1);
    assert.equal(senderHistory[0].direction, "outbound");
    assert.equal(decoder.decode(senderHistory[0].message), "manager sends securely");
    const senderHistoryMessageId = senderHistory[0].deliveryId;
    const senderHistoryRecord = store.records.get(
      `${accountA}:inbox:${groupA.recordId}:${senderHistoryMessageId}`,
    );
    assert.ok(senderHistoryRecord);
    assert.equal(senderHistoryRecord.kind, "transport-inbox");
    assert.equal(
      JSON.stringify(senderHistoryRecord).includes("manager sends securely"),
      false,
      "outgoing plaintext must exist only inside the encrypted local vault envelope",
    );
    for (const item of senderHistory) {
      item.message.fill(0);
      item.authenticatedData.fill(0);
    }
    const outgoingFrame = encodeMlsWireMessage(outgoing);
    const decodedOutgoing = decodeMlsWireMessage(outgoingFrame);
    const deliveryId = "323e4567-e89b-42d3-a456-426614174002";
    polledDelivery = {
      deliveryId,
      clientMessageId: "incoming-client-message-0001",
      type: "application",
      senderPublicId: accountA,
      digest: toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", outgoingFrame))),
      bytes: outgoingFrame.slice(),
      message: decodedOutgoing,
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };
    const outboundRecords = [...store.records.values()].filter(
      (record) => record.kind === "transport-outbox" &&
        record.accountPublicId === accountA &&
        record.recordId.startsWith(`outbox:${groupA.recordId}:`),
    );
    assert.equal(outboundRecords.length, 1, "send must durably queue exactly one outbound packet");
    const outboundRecord = outboundRecords[0];
    const outboundPayloadBytes = await decryptMlsQueueBytes(
      masterA.masterKey,
      { accountPublicId: accountA, recordId: outboundRecord.recordId },
      outboundRecord.envelope,
    );
    try {
      const outboundPayload = JSON.parse(decoder.decode(outboundPayloadBytes));
      assert.equal(outboundPayload.version, 1);
      assert.equal(outboundPayload.direction, "outbound");
      assert.equal(outboundPayload.status, "prepared");
      assert.equal(outboundPayload.packetType, "application");
      assert.match(outboundPayload.clientMessageId, /^[0-9a-f-]{36}$/i);
      assert.equal(
        JSON.stringify(outboundPayload).includes("manager sends securely"),
        false,
        "the server outbox may contain only opaque MLS ciphertext, never plaintext",
      );
      assert.deepEqual(
        decodeMlsWireMessage(Buffer.from(outboundPayload.wireBytes, "base64url")),
        decodedOutgoing,
        "durable outbox must retain the exact serialized MLS packet",
      );
    } finally {
      outboundPayloadBytes.fill(0);
    }
    await assert.rejects(() => groupA.flushOutbox(conversationId), /simulated lost transport response/u);
    assert.ok(await vault.loadQueueRecord(masterA.masterKey, accountA, outboundRecord.recordId),
      "failed delivery attempt must leave its outbox item available");
    const groupRecordIdForOutboxRecovery = groupA.recordId;
    await groupA.close();
    groupA = await managerA.loadGroup(groupRecordIdForOutboxRecovery);
    assert.ok(groupA, "group state and pending outbox must be recoverable after a session restart");
    assert.equal(await groupA.flushOutbox(conversationId), 1,
      "retry after an uncertain response must reuse the durable packet");
    assert.equal(transportAttempts.length, 2);
    assert.equal(transportAttempts[0].conversationId, conversationId);
    assert.equal(transportAttempts[0].type, "application");
    assert.equal(transportAttempts[0].clientMessageId, transportAttempts[1].clientMessageId);
    assert.deepEqual(transportAttempts[0].bytes, transportAttempts[1].bytes);
    assert.equal(await vault.loadQueueRecord(masterA.masterKey, accountA, outboundRecord.recordId), null,
      "confirmed idempotent retry removes the outbox item");
    const restoredSenderHistory = await groupA.listStoredMessages(conversationId);
    assert.equal(restoredSenderHistory.length, 1,
      "confirmed delivery must not remove the encrypted local outgoing message history");
    assert.equal(restoredSenderHistory[0].direction, "outbound");
    assert.equal(restoredSenderHistory[0].deliveryId, senderHistoryMessageId);
    assert.equal(decoder.decode(restoredSenderHistory[0].message), "manager sends securely");
    for (const item of restoredSenderHistory) {
      item.message.fill(0);
      item.authenticatedData.fill(0);
    }
    assert.equal(decodedOutgoing.wireformat, wireformats.mls_private_message);
    let incoming;
    try {
      incoming = await groupB.processIncomingDelivery(
        decodedOutgoing,
        "323e4567-e89b-42d3-a456-426614174002",
      );
    } catch (error) {
      throw new Error("first manager receive after Welcome failed", { cause: error });
    }
    assert.equal(incoming.kind, "applicationMessage");
    if (incoming.kind === "applicationMessage") {
      assert.equal(decoder.decode(incoming.message), "manager sends securely");
    }
    const inboxRecords = [...store.records.values()].filter(
      (record) => record.kind === "transport-inbox" &&
        record.accountPublicId === accountB &&
        record.recordId === "inbox:" + groupA.recordId + ":" + deliveryId,
    );
    assert.equal(inboxRecords.length, 1, "incoming delivery must persist one durable inbox marker");
    const inboxPayload = await decryptMlsQueueBytes(
      masterB.masterKey,
      { accountPublicId: accountB, recordId: inboxRecords[0].recordId },
      inboxRecords[0].envelope,
    );
    try {
      const marker = decodeMlsInboxRecord(inboxPayload);
      assert.equal(marker.header.direction, "inbound");
      assert.equal(marker.header.status, "processed");
      assert.equal(marker.header.deliveryId, deliveryId);
      assert.equal(marker.header.groupRecordId, groupA.recordId);
      assert.equal(marker.header.version, 2);
      assert.equal(marker.header.messageKind, "applicationMessage");
      marker.applicationMessage?.fill(0);
      marker.authenticatedData.fill(0);
    } finally {
      inboxPayload.fill(0);
    }
    assert.equal(await groupB.processIncomingDelivery(decodedOutgoing, deliveryId), null,
      "duplicate delivery must be skipped before MLS ratchet processing");
    // A previous Welcome ACK completed successfully; this is a distinct application delivery.
    deliveryAcknowledged = false;
    ackAttempt = 0;
    await assert.rejects(() => groupB.syncInbox(conversationId), /simulated ACK failure before server commit/u);
    const ackRetry = await groupB.syncInbox(conversationId);
    assert.deepEqual(ackRetry, {
      processed: 0,
      acknowledged: 1,
      nextCursor: `${String(polledDelivery.createdAt)}:${deliveryId}`,
    });
    assert.equal(deliveryAcknowledged, true,
      "redelivery after a failed ACK must be deduplicated then acknowledged");
    const conflictingMessage = await groupA.send(encoder.encode("different bytes with reused delivery ID"));
    await assert.rejects(
      () => groupB.processIncomingDelivery(conflictingMessage, deliveryId),
      /delivery ID collision/u,
      "a delivery ID must never be rebound to different MLS wire bytes",
    );

    await groupB.close();
    groupB = null;
    reloadedB = await managerB.loadGroup(groupA.recordId);
    assert.ok(reloadedB);
    assert.equal(await reloadedB.processIncomingDelivery(decodedOutgoing, deliveryId), null,
      "inbox marker must survive a fresh group-session restore");
    const secondDeliveryId = "623e4567-e89b-42d3-a456-426614174005";
    deliveryAcknowledged = false;
    const conflictingFrame = encodeMlsWireMessage(conflictingMessage);
    polledDelivery = {
      deliveryId: secondDeliveryId,
      clientMessageId: "incoming-client-message-0002",
      type: "application",
      senderPublicId: accountA,
      digest: toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", conflictingFrame))),
      bytes: conflictingFrame,
      message: conflictingMessage,
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };
    const freshSync = await reloadedB.syncInbox(conversationId);
    assert.deepEqual(freshSync, {
      processed: 1,
      acknowledged: 1,
      nextCursor: `${String(polledDelivery.createdAt)}:${secondDeliveryId}`,
    }, "syncInbox must persist a fresh delivery before acknowledging it");
    assert.ok(store.records.has(`${accountB}:inbox:${groupA.recordId}:${secondDeliveryId}`),
      "fresh syncInbox processing must leave a durable inbox marker");
    const encryptedInboxRecord = store.records.get(
      `${accountB}:inbox:${groupA.recordId}:${secondDeliveryId}`,
    );
    assert.ok(
      !JSON.stringify(encryptedInboxRecord).includes("different bytes with reused delivery ID"),
      "the decrypted body must never appear in plaintext in the local IndexedDB record",
    );
    const joinedRecordIdForMessageRecovery = reloadedB.recordId;
    await reloadedB.close();
    reloadedB = await managerB.loadGroup(joinedRecordIdForMessageRecovery);
    assert.ok(reloadedB, "the MLS group must restore after the receiving session restarts");
    const restoredMessages = await reloadedB.listStoredMessages(conversationId);
    assert.equal(restoredMessages.length, 1);
    assert.equal(restoredMessages[0].direction, "inbound");
    assert.equal(restoredMessages[0].deliveryId, secondDeliveryId);
    assert.equal(restoredMessages[0].createdAt, polledDelivery.createdAt);
    assert.equal(decoder.decode(restoredMessages[0].message), "different bytes with reused delivery ID");
    for (const item of restoredMessages) {
      item.message.fill(0);
      item.authenticatedData.fill(0);
    }
    const reply = await reloadedB.send(
      encoder.encode("reply after reload"),
      undefined,
      conversationId,
    );
    const replyFrame = encodeMlsWireMessage(reply);
    const decodedReply = decodeMlsWireMessage(replyFrame);
    assert.equal(decodedReply.wireformat, wireformats.mls_private_message);
    let received;
    try {
      received = await groupA.processIncoming(decodedReply);
    } catch (error) {
      throw new Error("manager receive after reloading the joiner failed", { cause: error });
    }
    assert.equal(received.kind, "applicationMessage");
    if (received.kind === "applicationMessage") {
      assert.equal(decoder.decode(received.message), "reply after reload");
    }

    await groupA.close();
    groupA = null;
    reloadedA = await managerA.loadGroup(mlsRecordId(groupId));
    assert.ok(reloadedA);
    assert.equal(reloadedA.epoch, 1n);

    // Remove the joined member locally. The Remove Commit advances the
    // creator's epoch and is durably queued before transport is attempted.
    const memberRemoval = await reloadedA.removeMember(accountB, conversationId);
    assert.deepEqual(memberRemoval.removedLeafIndices.length, 1);
    assert.equal(memberRemoval.epoch, 2n);
    const queuedOutboxRecords = await vault.listQueueRecords(
      masterA.masterKey, accountA, "transport-outbox",
    );
    let removalQueueRecordId = null;
    try {
      for (const record of queuedOutboxRecords) {
        if (!record.recordId.startsWith("outbox:" + reloadedA.recordId + ":")) continue;
        const queuedPayload = JSON.parse(decoder.decode(record.payload));
        if (queuedPayload.groupMemberRemovalTargetPublicId === accountB) {
          if (removalQueueRecordId !== null) {
            throw new Error("More than one group-member Remove Commit is queued");
          }
          removalQueueRecordId = record.recordId;
        }
      }
    } finally {
      for (const record of queuedOutboxRecords) record.payload.fill(0);
    }
    assert.ok(removalQueueRecordId,
      "the advanced MLS state and exact group-member Remove Commit must be persisted in the encrypted outbox");
    const rawRemovalRecord = store.records.get(`${accountA}:${removalQueueRecordId}`);
    assert.equal(rawRemovalRecord.kind, "transport-outbox");
    const removalPayloadBytes = await decryptMlsQueueBytes(
      masterA.masterKey,
      { accountPublicId: accountA, recordId: removalQueueRecordId },
      rawRemovalRecord.envelope,
    );
    let removalPayload;
    try {
      removalPayload = JSON.parse(decoder.decode(removalPayloadBytes));
      assert.equal(removalPayload.packetType, "commit");
      assert.equal(removalPayload.groupMemberRemovalTargetPublicId, accountB);
      assert.equal(removalPayload.groupMemberRemovalTargetDeviceId, sessionB.deviceId);
      assert.equal(removalPayload.conversationId, conversationId);
      assert.ok(decodeMlsWireMessage(Buffer.from(removalPayload.wireBytes, "base64url")));
    } finally {
      removalPayloadBytes.fill(0);
    }

    const firstRemovalClientMessageId = removalPayload.clientMessageId;
    const firstRemovalWireBytes = Buffer.from(removalPayload.wireBytes, "base64url");
    await assert.rejects(
      () => reloadedA.flushOutbox(conversationId, undefined, accountB),
      /simulated lost group member removal response after server commit/u,
    );
    assert.equal(memberRemovalStatus, "committed",
      "the fake server commits the first Remove Commit before its HTTP response is lost");
    assert.ok(await vault.loadQueueRecord(masterA.masterKey, accountA, removalQueueRecordId),
      "a lost response leaves the exact Remove Commit encrypted and retryable");

    // Recovery must observe the server's committed marker and remove the saved
    // packet without constructing or sending a second Remove Commit.
    const recoveredRemoval = await reloadedA.removeMember(accountB, conversationId);
    assert.equal(recoveredRemoval.coordinatorStatus, "committed");
    assert.equal(recoveredRemoval.epoch, 2n,
      "recovery must not advance the MLS epoch a second time");
    assert.equal(await reloadedA.flushOutbox(conversationId, undefined, accountB), 1);
    assert.equal(await vault.loadQueueRecord(masterA.masterKey, accountA, removalQueueRecordId), null);
    const removalAttempts = transportAttempts.filter((attempt) =>
      attempt.groupMemberRemovalTargetPublicId === accountB
    );
    assert.equal(removalAttempts.length, 1,
      "a committed removal retry must not send a second Commit");
    assert.equal(removalAttempts[0].clientMessageId, firstRemovalClientMessageId);
    assert.deepEqual([...removalAttempts[0].bytes], [...firstRemovalWireBytes],
      "retry must preserve every byte of the original Remove Commit across Buffer/Uint8Array types");
    firstRemovalWireBytes.fill(0);

    // The removed member still has its old local epoch, so it cannot decrypt
    // application messages created after the creator committed the removal.
    const afterRemoval = await reloadedA.send(
      encoder.encode("message after member removal"),
      undefined,
      conversationId,
    );
    await assert.rejects(
      () => reloadedB.processIncoming(afterRemoval),
      (error) => {
        assert.ok(error instanceof Error, "the stale MLS epoch must be rejected with an Error");
        return true;
      },
      "a removed member's stale MLS epoch must not accept post-removal messages",
    );

    // The creator may invite the same account/device back after removal.
    // The removed device still has its old local ClientState and encrypted
    // history, but its old-epoch outbox must not cross the new Welcome.
    await reloadedA.flushOutbox(conversationId);
    const rejoinGroupRecordId = reloadedA.recordId;
    await reloadedA.close();
    reloadedA = null;
    await reloadedB.close();
    reloadedB = null;

    const rejoinPackageId = "823e4567-e89b-42d3-a456-426614174103";
    const publishedAgain = await managerB.publishKeyPackage(rejoinPackageId);
    assert.equal(publishedAgain.packageId, rejoinPackageId);
    const availableAgain = await managerA.listKeyPackages(conversationId, 20);
    assert.ok(availableAgain.some((item) =>
      item.packageId === rejoinPackageId && item.ownerPublicId === accountB
    ), "The previously removed device must publish a fresh KeyPackage for re-invitation");

    const rejoinInvitation = await prepareMlsConversationInvitation(
      managerA, conversationId, accountB, rejoinPackageId,
    );
    assert.equal(rejoinInvitation.deviceId, sessionB.deviceId);
    assert.ok(rejoinInvitation.epoch > 2n,
      "The new Welcome must use a later group epoch than the old membership");

    const creatorOutbox = await vault.listQueueRecords(
      masterA.masterKey, accountA, "transport-outbox",
    );
    let rejoinWelcomePayload = null;
    try {
      for (const record of creatorOutbox) {
        if (!record.recordId.startsWith("outbox:" + rejoinGroupRecordId + ":")) continue;
        const queued = JSON.parse(decoder.decode(record.payload));
        if (queued.packetType === "welcome" && queued.keyPackageId === rejoinPackageId) {
          rejoinWelcomePayload = queued;
          break;
        }
      }
    } finally {
      for (const record of creatorOutbox) record.payload.fill(0);
    }
    assert.ok(rejoinWelcomePayload,
      "The creator must durably queue a fresh Welcome addressed to the re-invited device");
    const rejoinWelcomeFrame = Buffer.from(rejoinWelcomePayload.wireBytes, "base64url");
    const rejoinWelcomeMessage = decodeMlsWireMessage(rejoinWelcomeFrame);
    assert.equal(rejoinWelcomeMessage.wireformat, wireformats.mls_welcome);
    const rejoinWelcomeDeliveryId = "923e4567-e89b-42d3-a456-426614174104";
    polledDelivery = {
      deliveryId: rejoinWelcomeDeliveryId,
      clientMessageId: rejoinWelcomePayload.clientMessageId,
      type: "welcome",
      senderPublicId: accountA,
      keyPackageId: rejoinPackageId,
      digest: toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", rejoinWelcomeFrame))),
      bytes: new Uint8Array(rejoinWelcomeFrame),
      message: rejoinWelcomeMessage,
      createdAt: rejoinWelcomePayload.createdAt,
      expiresAt: Date.now() + 60_000,
    };
    deliveryAcknowledged = false;
    ackAttempt = 1;
    const queuedAgain = await flushMlsConversationOutbox(managerA, conversationId);
    assert.ok(queuedAgain >= 2,
      "The fresh Commit and targeted Welcome must be accepted before the recipient rejoins");

    // The exact same registered device accepts the new Welcome. The old
    // ClientState is replaced, its obsolete outbox is discarded, and the old
    // encrypted inbox/history remains readable.
    const rejoinedRecordId = await managerB.acceptWelcomeDelivery(
      conversationId, rejoinWelcomeDeliveryId,
    );
    assert.equal(rejoinedRecordId, rejoinGroupRecordId);
    reloadedB = await managerB.loadGroup(rejoinedRecordId);
    assert.ok(reloadedB);
    reloadedA = await managerA.loadGroup(rejoinGroupRecordId);
    assert.ok(reloadedA);
    assert.equal(reloadedB.epoch, reloadedA.epoch);
    assert.equal(reloadedB.epoch, rejoinInvitation.epoch);

    const restoredAfterRejoin = await reloadedB.listStoredMessages(conversationId);
    assert.ok(restoredAfterRejoin.some((item) =>
      item.direction === "inbound" &&
      decoder.decode(item.message) === "different bytes with reused delivery ID"
    ), "A fresh membership Welcome must preserve old encrypted inbound history");
    assert.ok(restoredAfterRejoin.some((item) =>
      item.direction === "outbound" &&
      decoder.decode(item.message) === "reply after reload"
    ), "A fresh membership Welcome must preserve old encrypted outbound history");
    for (const item of restoredAfterRejoin) {
      item.message.fill(0);
      item.authenticatedData.fill(0);
    }

    const remainingRejoinOutbox = await vault.listQueueRecords(
      masterB.masterKey, accountB, "transport-outbox",
    );
    try {
      assert.equal(
        remainingRejoinOutbox.some((record) =>
          record.recordId.startsWith("outbox:" + rejoinGroupRecordId + ":")
        ),
        false,
        "Old-epoch queued packets must be removed when the device rejoins with a fresh Welcome",
      );
    } finally {
      for (const record of remainingRejoinOutbox) record.payload.fill(0);
    }

    const rejoinMessage = encoder.encode("message after same-device group rejoin");
    const rejoinOutgoing = await reloadedB.send(rejoinMessage, undefined, conversationId);
    rejoinMessage.fill(0);
    const rejoinIncoming = await reloadedA.processIncoming(
      decodeMlsWireMessage(encodeMlsWireMessage(rejoinOutgoing)),
    );
    assert.equal(rejoinIncoming.kind, "applicationMessage");
    if (rejoinIncoming.kind === "applicationMessage") {
      assert.equal(decoder.decode(rejoinIncoming.message), "message after same-device group rejoin");
      rejoinIncoming.message.fill(0);
      rejoinIncoming.authenticatedData.fill(0);
    }
    rejoinWelcomeFrame.fill(0);

    // A second registered device of the same SKY account must get its own
    // KeyPackage, targeted Welcome and independently accepted MLS leaf.
    const sessionB2 = await createSession(
      accountB,
      "323e4567-e89b-42d3-a456-426614174108",
      cipherSuite,
    );
    registry.set(`${accountB}:${sessionB2.deviceId}`, {
      fingerprint: sessionB2.fingerprint,
      publicKey: toBase64Url(sessionB2.signatureKeyPair.publicKey),
    });
    const storeB2 = createMemoryStore();
    const vaultB2 = createMlsStateVault(storeB2);
    const managerB2 = createMlsGroupManager({
      session: sessionB2,
      masterKey: masterB.masterKey,
      vault: vaultB2,
      locks: createTestLockManager(),
      fetcher: createRegistryFetch(registry),
      transport: testTransport,
    });
    let groupB2;
    try {
      const siblingPackageId = "723e4567-e89b-42d3-a456-426614174107";
      const siblingPublication = await managerB2.publishKeyPackage(siblingPackageId);
      assert.equal(siblingPublication.packageId, siblingPackageId);
      assert.equal(siblingPublication.deviceId, sessionB2.deviceId);

      // Releasing device B's local group lease lets it create the same-account
      // Commit/Welcome pair from its already-joined MLS epoch.
      await reloadedB.close();
      reloadedB = null;
      const siblingTransportStart = transportAttempts.length;
      const siblingInvitation = await prepareMlsConversationInvitation(
        managerB, conversationId, accountB, siblingPackageId,
      );
      assert.equal(siblingInvitation.recipientPublicId, accountB);
      assert.equal(siblingInvitation.deviceId, sessionB2.deviceId);
      assert.ok(siblingInvitation.epoch > rejoinInvitation.epoch);
      // The original device still has one queued application packet from the
      // same-device rejoin handshake, in addition to this device's Commit and
      // targeted Welcome. All three are flushed in their original FIFO order.
      assert.equal(await flushMlsConversationOutbox(managerB, conversationId), 3);

      const siblingPackets = transportAttempts.slice(siblingTransportStart);
      assert.deepEqual(
        siblingPackets.map((item) => item.type).sort(),
        ["application", "commit", "welcome"],
        "the sibling join must preserve the queued application packet and send exactly one Commit + Welcome",
      );
      const siblingCommit = siblingPackets.find((item) =>
        item.type === "commit" && item.keyPackageId === siblingPackageId
      );
      const siblingWelcome = siblingPackets.find((item) =>
        item.type === "welcome" && item.keyPackageId === siblingPackageId
      );
      assert.ok(siblingCommit, "the joined sibling device must send a Commit to the existing group");
      assert.ok(siblingWelcome, "the Welcome must be addressed to the exact second device");
      assert.equal(
        publishedKeyPackages.get(siblingPackageId).metadata.deviceId,
        sessionB2.deviceId,
      );

      const siblingCommitCreatedAt = Date.now();
      const siblingCommitBytes = siblingCommit.bytes.slice();
      const siblingCommitMessage = decodeMlsWireMessage(siblingCommitBytes);
      const siblingCommitDeliveryId = "923e4567-e89b-42d3-a456-426614174105";
      polledDelivery = {
        deliveryId: siblingCommitDeliveryId,
        clientMessageId: siblingCommit.clientMessageId,
        type: "commit",
        senderPublicId: accountB,
        keyPackageId: null,
        digest: toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", siblingCommitBytes))),
        bytes: siblingCommitBytes.slice(),
        message: siblingCommitMessage,
        createdAt: siblingCommitCreatedAt,
        expiresAt: siblingCommitCreatedAt + 60_000,
      };
      deliveryAcknowledged = false;
      ackAttempt = 1;
      const commitSync = await reloadedA.syncInbox(conversationId);
      assert.equal(commitSync.processed, 1,
        "an existing group member must process the second device's Commit before that device joins");
      assert.equal(deliveryAcknowledged, true);
      siblingCommitBytes.fill(0);

      const siblingWelcomeBytes = siblingWelcome.bytes.slice();
      const siblingWelcomeMessage = decodeMlsWireMessage(siblingWelcomeBytes);
      assert.equal(siblingWelcomeMessage.wireformat, wireformats.mls_welcome);
      const siblingWelcomeCreatedAt = Date.now();
      const siblingWelcomeDeliveryId = "923e4567-e89b-42d3-a456-426614174106";
      polledDelivery = {
        deliveryId: siblingWelcomeDeliveryId,
        clientMessageId: siblingWelcome.clientMessageId,
        type: "welcome",
        senderPublicId: accountB,
        keyPackageId: siblingPackageId,
        digest: toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", siblingWelcomeBytes))),
        bytes: siblingWelcomeBytes.slice(),
        message: siblingWelcomeMessage,
        createdAt: siblingWelcomeCreatedAt,
        expiresAt: siblingWelcomeCreatedAt + 60_000,
      };
      deliveryAcknowledged = false;
      ackAttempt = 1;
      const siblingWelcomeCursor =
        `${String(siblingWelcomeCreatedAt - 1)}:323e4567-e89b-42d3-a456-426614174107`;
      const siblingPendingWelcomes = await managerB2.listPendingWelcomes(
        conversationId, 50, siblingWelcomeCursor,
      );
      assert.deepEqual(siblingPendingWelcomes, [{
        deliveryId: siblingWelcomeDeliveryId,
        senderPublicId: accountB,
        keyPackageId: siblingPackageId,
        createdAt: siblingWelcomeCreatedAt,
        expiresAt: siblingWelcomeCreatedAt + 60_000,
      }]);
      const siblingJoinedRecordId = await managerB2.acceptWelcomeDelivery(
        conversationId, siblingWelcomeDeliveryId, siblingWelcomeCursor,
      );
      groupB2 = await loadMlsConversationGroup(managerB2, conversationId);
      assert.ok(groupB2, "the second device must persist its own accepted MLS group state");
      assert.equal(siblingJoinedRecordId, groupB2.recordId);
      assert.equal(groupB2.epoch, reloadedA.epoch);
      assert.equal(groupB2.epoch, siblingInvitation.epoch);
      assert.equal(deliveryAcknowledged, true,
        "the exact target device's Welcome ACK must complete before its leaf is usable");

      reloadedB = await managerB.loadGroup(groupRecordId);
      assert.ok(reloadedB);
      assert.equal(reloadedB.epoch, groupB2.epoch,
        "the original account device and its sibling must hold the same committed group epoch");

      const secondDeviceMessage = await groupB2.send(
        encoder.encode("message from the second device of one account"),
        undefined,
        conversationId,
      );
      const secondDeviceWire = encodeMlsWireMessage(secondDeviceMessage);
      const receivedByCreator = await reloadedA.processIncoming(decodeMlsWireMessage(secondDeviceWire));
      const receivedByFirstDevice = await reloadedB.processIncoming(decodeMlsWireMessage(secondDeviceWire));
      assert.equal(receivedByCreator.kind, "applicationMessage");
      assert.equal(receivedByFirstDevice.kind, "applicationMessage");
      if (receivedByCreator.kind === "applicationMessage") {
        assert.equal(decoder.decode(receivedByCreator.message), "message from the second device of one account");
        receivedByCreator.message.fill(0);
        receivedByCreator.authenticatedData.fill(0);
      }
      if (receivedByFirstDevice.kind === "applicationMessage") {
        assert.equal(decoder.decode(receivedByFirstDevice.message), "message from the second device of one account");
        receivedByFirstDevice.message.fill(0);
        receivedByFirstDevice.authenticatedData.fill(0);
      }
      siblingWelcomeBytes.fill(0);

      // Account-level removal must remove every device leaf in one MLS Commit.
      memberRemovalStatus = "claimed";
      memberRemovalDeliveryId = "923e4567-e89b-42d3-a456-426614174110";
      const multiDeviceRemoval = await reloadedA.removeMember(accountB, conversationId);
      assert.equal(multiDeviceRemoval.removedLeafIndices.length, 2,
        "removing one account must remove both independently joined device leaves");
      assert.equal(multiDeviceRemoval.epoch, siblingInvitation.epoch + 1n);
      const multiDeviceRemovalRecords = await vault.listQueueRecords(
        masterA.masterKey, accountA, "transport-outbox",
      );
      let multiDeviceRemovalPayload = null;
      try {
        for (const record of multiDeviceRemovalRecords) {
          if (!record.recordId.startsWith("outbox:" + reloadedA.recordId + ":")) continue;
          const queued = JSON.parse(decoder.decode(record.payload));
          if (queued.groupMemberRemovalTargetPublicId === accountB) {
            multiDeviceRemovalPayload = queued;
            break;
          }
        }
      } finally {
        for (const record of multiDeviceRemovalRecords) record.payload.fill(0);
      }
      assert.ok(multiDeviceRemovalPayload);
      assert.equal(multiDeviceRemovalPayload.groupMemberRemovalTargetDeviceId, sessionB.deviceId,
        "the client and server must use the same deterministic device-removal anchor");
      const secondDeviceRemovalMessage = await reloadedA.send(
        encoder.encode("message after removing both devices"),
        undefined,
        conversationId,
      );
      await assert.rejects(() => reloadedB.processIncoming(secondDeviceRemovalMessage));
      await assert.rejects(() => groupB2.processIncoming(secondDeviceRemovalMessage));
    } finally {
      await groupB2?.close();
      sessionB2.dispose();
    }

    await assert.rejects(
      () => managerBWithWrongMasterKey.loadGroup(mlsRecordId(groupId)),
    );
  } finally {
    await reloadedA?.close();
    await reloadedB?.close();
    await groupA?.close();
    await groupB?.close();
    for (const attempt of transportAttempts) attempt.bytes.fill(0);
    sessionA.dispose();
    sessionB.dispose();
  }
});

function mlsRecordId(groupId) {
  return `group:${toBase64Url(groupId)}`;
}


test("application MLS group manager exposes KeyPackage discovery and claim through its transport", async () => {
  const cipherSuite = await getCiphersuiteImpl(CIPHERSUITE);
  const session = await createSession(
    "123456789",
    "323e4567-e89b-42d3-a456-426614174009",
    cipherSuite,
  );
  const master = await makeMasterKey(0x63);
  const conversationId = "523e4567-e89b-42d3-a456-426614174009";
  const packageId = "723e4567-e89b-42d3-a456-426614174009";
  const available = {
    packageId,
    ownerPublicId: "987654321",
    deviceId: "223e4567-e89b-42d3-a456-426614174009",
    signingKeyFingerprint: "A".repeat(43),
    signingPublicKey: Buffer.alloc(32, 7).toString("base64url"),
    digest: "B".repeat(43),
    createdAt: 1_800_000_000_000,
    expiresAt: 1_800_604_800_000,
  };
  const claimed = { ...available, publicPackage: { fixture: "public-only" } };
  const calls = [];
  const transport = {
    async sendDelivery() {
      throw new Error("sendDelivery is not used by this test");
    },
    async pollDeliveries() {
      return { deliveries: [], nextCursor: null };
    },
    async acknowledgeDelivery() {},
    async listKeyPackages(requestedConversationId, limit) {
      calls.push({ operation: "list", conversationId: requestedConversationId, limit });
      return [available];
    },
    async claimKeyPackage(requestedConversationId, requestedPackageId) {
      calls.push({ operation: "claim", conversationId: requestedConversationId, packageId: requestedPackageId });
      return claimed;
    },
  };
  const manager = createMlsGroupManager({
    session,
    masterKey: master.masterKey,
    vault: createMlsStateVault(createMemoryStore()),
    locks: createTestLockManager(),
    fetcher: createRegistryFetch(new Map()),
    transport,
  });

  try {
    assert.deepEqual(await manager.listKeyPackages(conversationId, 7), [available]);
    assert.deepEqual(await manager.claimKeyPackage(conversationId, packageId), claimed);
    assert.deepEqual(calls, [
      { operation: "list", conversationId, limit: 7 },
      { operation: "claim", conversationId, packageId },
    ]);
  } finally {
    session.dispose();
  }
});


test("conversation-derived MLS Group IDs are stable, domain-separated and validated", async () => {
  const conversationId = "523e4567-e89b-42d3-a456-426614174004";
  const uppercaseId = conversationId.toUpperCase();
  const groupId = mlsConversationGroupId(conversationId);
  assert.deepEqual(groupId, mlsConversationGroupId(uppercaseId));
  assert.equal(mlsConversationGroupRecordId(conversationId), mlsConversationGroupRecordId(uppercaseId));
  assert.equal(Buffer.from(groupId).toString("utf8"),
    `SKY-MESSENGER|MLS-CONVERSATION|v1|${conversationId}`);
  assert.throws(() => mlsConversationGroupId("not-a-conversation-uuid"), /Invalid MLS conversation ID/u);
  assert.throws(() => mlsConversationGroupRecordId("not-a-conversation-uuid"), /Invalid MLS conversation ID/u);
});

 
test("a same-account device without the targeted KeyPackage leaves Welcome unacknowledged and pins the inbox cursor", async () => {
  const cipherSuite = await getCiphersuiteImpl(CIPHERSUITE);
  const accountPublicId = "987654321";
  const session = await createSession(
    accountPublicId,
    "923e4567-e89b-42d3-a456-426614174109",
    cipherSuite,
  );
  const master = await makeMasterKey(0x63);
  const conversationId = "523e4567-e89b-42d3-a456-426614174104";
  const deliveryId = "323e4567-e89b-42d3-a456-426614174109";
  const keyPackageId = "823e4567-e89b-42d3-a456-426614174109";
  let acknowledgements = 0;
  let requestedAfter: string | undefined;
  let requestedPacketType: string | undefined;
  const transport = {
    async pollDeliveries(_conversationId, after, _limit, packetType) {
      requestedAfter = after;
      requestedPacketType = packetType;
      if (packetType === "welcome" && after !== undefined) {
        return { deliveries: [], nextCursor: null };
      }
      return {
        deliveries: packetType === "welcome" ? [{
          deliveryId,
          clientMessageId: "WELCOME-DEVICE-0001",
          type: "welcome",
          senderPublicId: "123456789",
          keyPackageId,
          digest: toBase64Url(new Uint8Array(32)),
          bytes: new Uint8Array([1, 2, 3]),
          message: { wireformat: wireformats.mls_welcome, welcome: {} },
          createdAt: 1_800_000_000_000,
          expiresAt: 1_800_060_000_000,
        }] : [],
        nextCursor: packetType === "welcome"
          ? "1800060000000:323e4567-e89b-42d3-a456-426614174109"
          : null,
      };
    },
    async acknowledgeDelivery() {
      acknowledgements += 1;
    },
    async sendDelivery() {
      throw new Error("not used");
    },
  };
  const manager = createMlsGroupManager({
    session,
    masterKey: master.masterKey,
    vault: createMlsStateVault(createMemoryStore()),
    locks: createTestLockManager(),
    fetcher: createRegistryFetch(new Map()),
    transport,
  });

  let group;
  try {
    const pending = await manager.listPendingWelcomes(conversationId, 10, "cursor-before-welcome");
    assert.equal(pending.length, 1);
    assert.equal(requestedAfter, undefined,
      "Welcome lookup must not inherit the ordinary inbox cursor");
    assert.equal(requestedPacketType, "welcome",
      "pending Welcome lookup must use the dedicated filtered inbox");

    group = await createMlsConversationGroup(manager, conversationId);
    const inbox = await group.syncInbox(conversationId, "cursor-before-welcome", 10);
    assert.deepEqual(inbox, {
      processed: 0,
      acknowledged: 0,
      nextCursor: "cursor-before-welcome",
    }, "an unacknowledged Welcome must pin the cursor so the target can discover it on the next sync");
    await group.close();
    group = null;

    await assert.rejects(
      () => manager.acceptWelcomeDelivery(conversationId, deliveryId),
      MlsWelcomeKeyPackageNotFoundError,
    );
    assert.equal(acknowledgements, 0,
      "a device without the matching one-time KeyPackage must not ACK the account-scoped Welcome");
  } finally {
    await group?.close();
    session.dispose();
  }
});
