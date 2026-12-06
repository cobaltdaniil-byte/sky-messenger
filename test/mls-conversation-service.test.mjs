import test from "node:test";
import assert from "node:assert/strict";
import {
  acceptPendingMlsWelcomes,
  flushMlsConversationOutbox,
  prepareMlsConversationInvitation,
  sendMlsConversationMessage,
  syncMlsConversation,
} from "../.test-build/src/client/mls-conversation-service.js";
import { mlsConversationGroupRecordId } from "../.test-build/src/client/mls-group-manager.js";

const conversationId = "523e4567-e89b-42d3-a456-426614174104";
const recipientPublicId = "987654321";
const packageId = "723e4567-e89b-42d3-a456-426614174105";
const deviceId = "223e4567-e89b-42d3-a456-426614174106";

function makeGroup(calls, overrides = {}) {
  return {
    recordId: mlsConversationGroupRecordId(conversationId),
    epoch: 4n,
    async addMember(keyPackage, delivery) {
      calls.push({ operation: "addMember", keyPackage, delivery });
      return { commit: {}, welcome: {}, ratchetTree: {}, epoch: 5n };
    },
    async send(message, authenticatedData, sentConversationId) {
      calls.push({
        operation: "send",
        message: [...message],
        authenticatedData: authenticatedData ? [...authenticatedData] : undefined,
        conversationId: sentConversationId,
      });
      return {};
    },
    async flushOutbox(sentConversationId) {
      calls.push({ operation: "flushOutbox", conversationId: sentConversationId });
      return 2;
    },
    async syncInbox(sentConversationId, after, limit) {
      calls.push({ operation: "syncInbox", conversationId: sentConversationId, after, limit });
      return { processed: 1, acknowledged: 1, nextCursor: "next-cursor" };
    },
    async listStoredMessages(sentConversationId, limit) {
      calls.push({ operation: "listStoredMessages", conversationId: sentConversationId, limit });
      return [{
        deliveryId: "323e4567-e89b-42d3-a456-426614174107",
        direction: "inbound",
        createdAt: 1_800_000_000_000,
        message: new Uint8Array([1, 2]),
        authenticatedData: new Uint8Array([3]),
        senderLeafIndex: 1,
      }];
    },
    async close() {
      calls.push({ operation: "close" });
    },
    ...overrides,
  };
}

test("conversation invitation claims the selected device before opening the group and queues Welcome", async () => {
  const calls = [];
  const group = makeGroup(calls);
  const manager = {
    async claimKeyPackage(id, requestedPackageId) {
      calls.push({ operation: "claimKeyPackage", conversationId: id, packageId: requestedPackageId });
      return {
        packageId,
        ownerPublicId: recipientPublicId,
        deviceId,
        signingKeyFingerprint: "A".repeat(43),
        signingPublicKey: "B".repeat(43),
        digest: "C".repeat(43),
        createdAt: 1_800_000_000_000,
        expiresAt: 1_800_604_800_000,
        publicPackage: { fixture: "public-only" },
      };
    },
    async loadGroup(recordId) {
      calls.push({ operation: "loadGroup", recordId });
      return null;
    },
    async createGroup(groupId, recordId) {
      calls.push({
        operation: "createGroup",
        groupId: new TextDecoder().decode(groupId),
        recordId,
      });
      return group;
    },
  };
  const result = await prepareMlsConversationInvitation(
    manager, conversationId, recipientPublicId, packageId,
  );
  assert.deepEqual(result, {
    conversationId,
    recipientPublicId,
    deviceId,
    keyPackageId: packageId,
    groupRecordId: mlsConversationGroupRecordId(conversationId),
    epoch: 5n,
    queuedPacketCount: 2,
  });
  assert.deepEqual(calls.map((item) => item.operation), [
    "claimKeyPackage",
    "loadGroup",
    "createGroup",
    "addMember",
    "close",
  ]);
  assert.equal(calls.find((item) => item.operation === "claimKeyPackage").packageId, packageId);
  assert.equal(calls.some((item) => item.operation === "flushOutbox"), false);
});
test("conversation invitation stops before group creation if the selected package claim fails", async () => {
  let createCalled = false;
  const manager = {
    async claimKeyPackage(id, selectedPackageId) {
      assert.equal(id, conversationId);
      assert.equal(selectedPackageId, packageId);
      throw new Error("key_package_not_available");
    },
    async loadGroup() { throw new Error("must not load a group"); },
    async createGroup() { createCalled = true; throw new Error("must not create a group"); },
  };
  await assert.rejects(
    () => prepareMlsConversationInvitation(manager, conversationId, recipientPublicId, packageId),
    /key_package_not_available/u,
  );
  assert.equal(createCalled, false);
});

test("pending Welcomes are accepted one at a time using only delivery IDs", async () => {
  const calls = [];
  const welcomes = [
    { deliveryId: "323e4567-e89b-42d3-a456-426614174108", senderPublicId: "123456789",
      keyPackageId: packageId, createdAt: 10, expiresAt: 20 },
    { deliveryId: "323e4567-e89b-42d3-a456-426614174109", senderPublicId: "123456789",
      keyPackageId: packageId, createdAt: 11, expiresAt: 21 },
  ];
  const accepted = await acceptPendingMlsWelcomes({
    async listPendingWelcomes(id, limit) {
      calls.push({ operation: "list", conversationId: id, limit });
      return welcomes;
    },
    async acceptWelcomeDelivery(id, deliveryId) {
      calls.push({ operation: "accept", conversationId: id, deliveryId });
    },
  }, conversationId);
  assert.deepEqual(accepted, welcomes);
  assert.deepEqual(calls.map((item) => item.operation), ["list", "accept", "accept"]);
});

test("outbox flush opens and closes the conversation group even if delivery fails", async () => {
  const calls = [];
  const group = makeGroup(calls, {
    async flushOutbox() {
      calls.push({ operation: "flushOutbox" });
      throw new Error("simulated network failure");
    },
  });
  await assert.rejects(
    () => flushMlsConversationOutbox({ async loadGroup() { return group; } }, conversationId),
    /simulated network failure/u,
  );
  assert.equal(calls.at(-1).operation, "close");
});

test("conversation send is retained and flushed through the stable conversation session", async () => {
  const calls = [];
  const group = makeGroup(calls);
  const sent = await sendMlsConversationMessage(
    { async loadGroup(recordId) {
      calls.push({ operation: "loadGroup", recordId });
      return group;
    } },
    conversationId,
    new Uint8Array([9, 8]),
    new Uint8Array([7]),
  );
  assert.equal(sent, 2);
  assert.deepEqual(calls.map((item) => item.operation), ["loadGroup", "send", "flushOutbox", "close"]);
  assert.deepEqual(calls.find((item) => item.operation === "send"), {
    operation: "send",
    message: [9, 8],
    authenticatedData: [7],
    conversationId,
  });
});

test("conversation sync accepts pending Welcomes before opening its joined group", async () => {
  const calls = [];
  const group = makeGroup(calls);
  const result = await syncMlsConversation({
    async listPendingWelcomes(id, limit) {
      calls.push({ operation: "listPendingWelcomes", conversationId: id, limit });
      return [{
        deliveryId: "323e4567-e89b-42d3-a456-426614174110",
        senderPublicId: recipientPublicId,
        keyPackageId: packageId,
        createdAt: 10,
        expiresAt: 20,
      }];
    },
    async acceptWelcomeDelivery(id, deliveryId) {
      calls.push({ operation: "acceptWelcomeDelivery", conversationId: id, deliveryId });
    },
    async loadGroup(recordId) {
      calls.push({ operation: "loadGroup", recordId });
      return group;
    },
  }, conversationId, { after: "cursor", deliveryLimit: 12, messageLimit: 30 });
  assert.equal(result.acceptedWelcomes.length, 1);
  assert.equal(result.processed, 1);
  assert.equal(result.acknowledged, 1);
  assert.equal(result.nextCursor, "next-cursor");
  assert.equal(result.messages.length, 1);
  assert.deepEqual(calls.map((item) => item.operation), [
    "listPendingWelcomes",
    "acceptWelcomeDelivery",
    "loadGroup",
    "syncInbox",
    "listStoredMessages",
    "close",
  ]);
});

test("conversation send rejects an unjoined group and validates identifiers", async () => {
  await assert.rejects(
    () => sendMlsConversationMessage({ async loadGroup() { return null; } }, conversationId,
      new Uint8Array([1])),
    /has not joined/u,
  );
  await assert.rejects(
    () => flushMlsConversationOutbox({ async loadGroup() { return null; } }, "bad-id"),
    /Invalid MLS conversation ID/u,
  );
  await assert.rejects(
    () => prepareMlsConversationInvitation({ async claimKeyPackage() { throw new Error("unused"); } },
      conversationId, "not-a-SKY-ID", packageId),
    /Invalid recipient SKY ID/u,
  );
  await assert.rejects(
    () => prepareMlsConversationInvitation({ async claimKeyPackage() { throw new Error("unused"); } },
      conversationId, recipientPublicId, "bad-package-id"),
    /Invalid MLS KeyPackage ID/u,
  );
});
