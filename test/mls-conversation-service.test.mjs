import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  acceptPendingMlsWelcomes,
  canEnableMlsMessageSend,
  getGroupMlsSendBlockCode,
  canInitializeCreatorOnlyMlsGroup,
  canQueuePendingMlsGroupMessage,
  canUseLocalMlsGroupState,
  shouldAttemptMlsOutboxRetry,
  ensureMlsConversationGroup,
  findPendingDirectDeviceKeyPackage,
  flushMlsConversationOutbox,
  prepareMlsConversationInvitation,
  recoverMlsConversationInvitation,
  listMlsConversationInvitationOperations,
  listMlsInvitationOperations,
  queueMlsConversationMessage,
  sendMlsConversationMessage,
  shouldDiscoverMlsKeyPackages,
  shouldReconcileMlsGroupsAfterAccountWideChange,
  shouldWaitForMlsGroupOperationIdle,
  shouldMarkMlsOutboxDeliveryRecovered,
  shouldRetryMlsGroupKeyPackageDiscovery,
  syncMlsConversation,
} from "../.test-build/src/client/mls-conversation-service.js";
import { mlsConversationGroupRecordId, MlsWelcomeKeyPackageNotFoundError } from "../.test-build/src/client/mls-group-manager.js";
import { mlsInvitationOperationRecordId } from "../.test-build/src/client/mls-invitation-ledger.js";

const conversationId = "523e4567-e89b-42d3-a456-426614174104";
const recipientPublicId = "987654321";
const packageId = "723e4567-e89b-42d3-a456-426614174105";
const deviceId = "223e4567-e89b-42d3-a456-426614174106";
const operationId = "423e4567-e89b-42d3-a456-426614174106";

const mainSource = readFileSync(new URL("../src/client/main.ts", import.meta.url), "utf8");

test("background group and direct invitations always use their sync-owned coordinator", () => {
  const functionBody = (name) => {
    const match = mainSource.match(new RegExp(
      "function " + name + "\\(\\): void \\{([\\s\\S]*?)\\n\\}",
    ));
    assert.ok(match, name + " must exist");
    return match[1];
  };

  for (const [name, directInviteCall] of [
    ["queueAllBackgroundGroupInvitations", "queueBackgroundGroupInvitation("],
    ["queueAllBackgroundDirectDeviceInvitations", "queueBackgroundDirectDeviceInvitation("],
  ]) {
    const body = functionBody(name);
    assert.equal(body.includes("syncBackgroundMlsConversation(conversation.conversation_uuid)"), true,
      name + " must use the shared background sync owner");
    assert.equal(body.includes(directInviteCall), false,
      name + " must not bypass the background MLS sync owner");
  }

  assert.equal(mainSource.includes("if (mlsSyncInFlight.has(conversationId) ||"), true,
    "background sync must defer while foreground sync owns the conversation");
  assert.equal(mainSource.includes("function resumePendingBackgroundMlsSync(conversationId: string): void"), true);
  assert.equal(mainSource.includes("resumePendingBackgroundMlsSync(conversation.conversation_uuid)"), true);
  assert.equal(mainSource.includes("resumePendingBackgroundMlsSync(conversationId)"), true);
});


test("only the exact pending group invitee can queue a local Send intent before Welcome", () => {
  const pendingInvitee = {
    conversationKind: "group",
    invitationRole: "recipient",
    joined: false,
    joinedAccount: false,
    pendingInvitePublicId: recipientPublicId,
    activeAccountPublicId: recipientPublicId,
    archiveAllowsDraft: true,
  };
  assert.equal(canQueuePendingMlsGroupMessage(pendingInvitee), true);
  assert.equal(canQueuePendingMlsGroupMessage({ ...pendingInvitee, joined: true }), false);
  assert.equal(canQueuePendingMlsGroupMessage({ ...pendingInvitee, invitationRole: "initiator" }), false);
  assert.equal(canQueuePendingMlsGroupMessage({ ...pendingInvitee, activeAccountPublicId: "111111111" }), false);
  assert.equal(canQueuePendingMlsGroupMessage({ ...pendingInvitee, pendingInvitePublicId: null }), false);
  assert.equal(canQueuePendingMlsGroupMessage({
    ...pendingInvitee,
    archiveAllowsDraft: false,
  }), true, "new local drafts are allowed while restored history remains read-only");
  assert.equal(canQueuePendingMlsGroupMessage({ ...pendingInvitee, conversationKind: "direct" }), false);
  assert.equal(canQueuePendingMlsGroupMessage({
    ...pendingInvitee,
    invitationRole: null,
    pendingInvitePublicId: null,
    joinedAccount: true,
    archiveAllowsDraft: false,
  }), true, "a returning group member may queue a new local draft while old history is read-only");
  assert.equal(canQueuePendingMlsGroupMessage({
    ...pendingInvitee,
    activeAccountPublicId: null,
    joinedAccount: true,
  }), false, "local queuing still requires an authenticated account");
});

test("a joined group account may hold a local draft while another member's invitation is pending", () => {
  const activeAccountPublicId = "123456789";
  const pendingInvitePublicId = "987654321";
  assert.equal(canQueuePendingMlsGroupMessage({
    conversationKind: "group",
    invitationRole: null,
    joined: false,
    joinedAccount: true,
    pendingInvitePublicId,
    activeAccountPublicId,
    archiveAllowsDraft: true,
  }), true, "the current member may keep a local draft while its device waits for the group to settle");
  assert.equal(getGroupMlsSendBlockCode({
    rosterVerified: true,
    pendingInvitePublicId,
    activeAccountPublicId,
    pendingRejoin: true,
  }), "GROUP_INVITATION_IN_PROGRESS", "the other member's invitation still blocks MLS encryption until it completes");
});

test("restored read-only history does not block Send after the device has joined MLS", () => {
  assert.equal(canEnableMlsMessageSend({
    joined: true,
    canQueueDraft: false,
    busy: false,
  }), true);
  assert.equal(canEnableMlsMessageSend({
    joined: false,
    canQueueDraft: true,
    busy: false,
  }), true);
  assert.equal(canEnableMlsMessageSend({
    joined: false,
    canQueueDraft: false,
    busy: false,
  }), false);
  assert.equal(canEnableMlsMessageSend({
    joined: true,
    canQueueDraft: false,
    busy: true,
  }), false);
});

test("a different member's pending invite blocks a same-account device rejoin first", () => {
  assert.equal(getGroupMlsSendBlockCode({
    rosterVerified: true,
    pendingInvitePublicId: "987654321",
    activeAccountPublicId: "123456789",
    pendingRejoin: true,
  }), "GROUP_INVITATION_IN_PROGRESS");
});

test("a device waiting for its own targeted Welcome stays in the rejoin state", () => {
  assert.equal(getGroupMlsSendBlockCode({
    rosterVerified: true,
    pendingInvitePublicId: "123456789",
    activeAccountPublicId: "123456789",
    pendingRejoin: true,
  }), "MLS_DEVICE_REJOIN_PENDING");
});

test("an unverified group roster remains the first send blocker", () => {
  assert.equal(getGroupMlsSendBlockCode({
    rosterVerified: false,
    pendingInvitePublicId: "987654321",
    activeAccountPublicId: "123456789",
    pendingRejoin: true,
  }), "GROUP_ROSTER_NOT_VERIFIED");
});

test("outbox retry waits for local MLS state, Welcome acceptance, connectivity and the single-flight lock", () => {
  const ready = {
    online: true,
    localGroupAvailable: true,
    activeConversationBlocked: false,
    alreadyInFlight: false,
  };
  assert.equal(shouldAttemptMlsOutboxRetry(ready), true);
  assert.equal(shouldAttemptMlsOutboxRetry({ ...ready, localGroupAvailable: false }), false);
  assert.equal(shouldAttemptMlsOutboxRetry({ ...ready, activeConversationBlocked: true }), false);
  assert.equal(shouldAttemptMlsOutboxRetry({ ...ready, online: false }), false);
  assert.equal(shouldAttemptMlsOutboxRetry({ ...ready, alreadyInFlight: true }), false);
});

test("a locally joined group device can send when roster metadata is temporarily unavailable", () => {
  assert.equal(canUseLocalMlsGroupState({
    conversationKind: "group",
    localMlsJoined: true,
    groupPendingRejoin: false,
  }), true);
  assert.equal(canUseLocalMlsGroupState({
    conversationKind: "group",
    localMlsJoined: false,
    groupPendingRejoin: false,
  }), false);
  assert.equal(canUseLocalMlsGroupState({
    conversationKind: "group",
    localMlsJoined: true,
    groupPendingRejoin: true,
  }), false, "a known device rejoin must still wait for its targeted Welcome");
  assert.equal(canUseLocalMlsGroupState({
    conversationKind: "direct",
    localMlsJoined: true,
    groupPendingRejoin: true,
  }), true, "group rejoin state must not affect direct conversations");
});

test("only the original creator can initialize a group before its first KeyPackage", () => {
  const members = [
    { public_id: "123456789", status: "joined" },
    { public_id: "987654321", status: "pending" },
  ];
  assert.equal(canInitializeCreatorOnlyMlsGroup({
    isCreatorDevice: true,
    activeAccountPublicId: "123456789",
    pendingInviteStage: "waiting_for_key_package",
    members,
  }), true);
});

test("do not create a fresh MLS epoch when another group member has already joined", () => {
  assert.equal(canInitializeCreatorOnlyMlsGroup({
    isCreatorDevice: true,
    activeAccountPublicId: "123456789",
    pendingInviteStage: "waiting_for_key_package",
    members: [
      { public_id: "123456789", status: "joined" },
      { public_id: "987654321", status: "joined" },
      { public_id: "555555555", status: "pending" },
    ],
  }), false);
});

test("allow creator-only epoch initialization after an unadvanced invite is cancelled", () => {
  assert.equal(canInitializeCreatorOnlyMlsGroup({
    isCreatorDevice: true,
    activeAccountPublicId: "123456789",
    pendingInviteStage: null,
    members: [
      { public_id: "123456789", status: "joined" },
      { public_id: "987654321", status: "not_joined" },
    ],
  }), true);
  assert.equal(canInitializeCreatorOnlyMlsGroup({
    isCreatorDevice: true,
    activeAccountPublicId: "123456789",
    pendingInviteStage: null,
    members: [
      { public_id: "123456789", status: "joined" },
      { public_id: "987654321", status: "pending" },
    ],
  }), false);
});

test("do not initialize a fresh MLS epoch after an invite has advanced to Welcome", () => {
  assert.equal(canInitializeCreatorOnlyMlsGroup({
    isCreatorDevice: true,
    activeAccountPublicId: "123456789",
    pendingInviteStage: "waiting_for_welcome_ack",
    members: [
      { public_id: "123456789", status: "joined" },
      { public_id: "987654321", status: "pending" },
    ],
  }), false);
});

test("do not initialize an MLS group on a sibling device or non-creator", () => {
  const members = [
    { public_id: "123456789", status: "joined" },
    { public_id: "987654321", status: "pending" },
  ];
  assert.equal(canInitializeCreatorOnlyMlsGroup({
    isCreatorDevice: false,
    activeAccountPublicId: "123456789",
    pendingInviteStage: "waiting_for_key_package",
    members,
  }), false);
  assert.equal(canInitializeCreatorOnlyMlsGroup({
    isCreatorDevice: true,
    activeAccountPublicId: "987654321",
    pendingInviteStage: "waiting_for_key_package",
    members,
  }), false);
});

test("group creators discover KeyPackages only while an invite waits for a package", () => {
  assert.equal(
    shouldDiscoverMlsKeyPackages("group", "initiator", true, "waiting_for_key_package"),
    true,
  );
  assert.equal(
    shouldDiscoverMlsKeyPackages("group", "initiator", true, "waiting_for_welcome_ack"),
    false,
  );
  assert.equal(shouldDiscoverMlsKeyPackages("group", "initiator", true, null), false);
  assert.equal(shouldDiscoverMlsKeyPackages("group", "initiator", false, null), false);
});

test("joined direct-chat initiators stop discovering packages after the peer joins", () => {
  assert.equal(shouldDiscoverMlsKeyPackages("direct", "initiator", true), false);
  assert.equal(shouldDiscoverMlsKeyPackages("direct", "initiator", false), true);
});

test("group creator retries KeyPackage discovery when the invited member has not published yet", () => {
  assert.equal(
    shouldRetryMlsGroupKeyPackageDiscovery("group", "initiator", "waiting_for_key_package", false),
    true,
  );
  assert.equal(
    shouldRetryMlsGroupKeyPackageDiscovery("group", "initiator", "waiting_for_key_package", true),
    false,
  );
  assert.equal(
    shouldRetryMlsGroupKeyPackageDiscovery("group", "initiator", "waiting_for_welcome_ack", false),
    false,
  );
  assert.equal(
    shouldRetryMlsGroupKeyPackageDiscovery("direct", "initiator", "waiting_for_key_package", false),
    false,
  );
  assert.equal(
    shouldRetryMlsGroupKeyPackageDiscovery("group", "recipient", "waiting_for_key_package", false),
    false,
  );
});

test("recipients and devices without an invitation role do not discover invitations", () => {
  assert.equal(shouldDiscoverMlsKeyPackages("group", "recipient", false), false);
  assert.equal(shouldDiscoverMlsKeyPackages("group", null, true), false);
});

test("group creator initializes a sendable MLS group before the invitee publishes a KeyPackage", async () => {
  const calls = [];
  const group = makeGroup(calls);
  let groupCreated = false;
  const manager = {
    async loadGroup(recordId) {
      calls.push({ operation: "loadGroup", recordId });
      return groupCreated ? group : null;
    },
    async createGroup(groupId, recordId) {
      calls.push({
        operation: "createGroup",
        groupId: new TextDecoder().decode(groupId),
        recordId,
      });
      groupCreated = true;
      return group;
    },
  };

  const initialized = await ensureMlsConversationGroup(manager, conversationId);
  assert.equal(initialized, true);
  assert.equal(groupCreated, true);

  // The creator can queue an encrypted application message without claiming
  // any invitee KeyPackage or waiting for the invitee to open SKY.
  await queueMlsConversationMessage(
    manager,
    conversationId,
    new Uint8Array([9, 8]),
  );
  const delivered = await flushMlsConversationOutbox(manager, conversationId);
  assert.equal(delivered, 2);
  assert.deepEqual(calls.map((item) => item.operation), [
    "loadGroup", "createGroup", "close",
    "loadGroup", "send", "close",
    "loadGroup", "flushOutbox", "close",
  ]);
  assert.deepEqual(calls.find((item) => item.operation === "send"), {
    operation: "send",
    message: [9, 8],
    authenticatedData: undefined,
    conversationId,
  });
});

test("group initialization reuses an existing MLS state instead of creating a competing epoch", async () => {
  const calls = [];
  const group = makeGroup(calls);
  const manager = {
    async loadGroup(recordId) {
      calls.push({ operation: "loadGroup", recordId });
      return group;
    },
    async createGroup() {
      throw new Error("must not create a second MLS group");
    },
  };

  const initialized = await ensureMlsConversationGroup(manager, conversationId);
  assert.equal(initialized, false);
  assert.deepEqual(calls.map((item) => item.operation), ["loadGroup", "close"]);
});

function makeGroup(calls, overrides = {}) {
  return {
    recordId: mlsConversationGroupRecordId(conversationId),
    epoch: 4n,
    async addMember(keyPackage, delivery) {
      calls.push({
        operation: "addMember",
        keyPackage,
        delivery: {
          ...delivery,
          invitationOperation: delivery.invitationOperation ? {
            ...delivery.invitationOperation,
            payload: delivery.invitationOperation.payload.slice(),
          } : undefined,
        },
      });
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
  const ledger = new Map();
  const manager = {
    async loadInvitationOperation(recordId) { calls.push({ operation: "loadInvitationOperation", recordId }); return ledger.has(recordId) ? ledger.get(recordId).slice() : null; },
    async saveInvitationOperation(recordId, payload) { calls.push({ operation: "saveInvitationOperation", recordId }); ledger.set(recordId, payload.slice()); },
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
    manager, conversationId, recipientPublicId, packageId, operationId,
  );
  assert.deepEqual(result, {
    operationId,
    conversationId,
    recipientPublicId,
    deviceId,
    keyPackageId: packageId,
    groupRecordId: mlsConversationGroupRecordId(conversationId),
    epoch: 5n,
    queuedPacketCount: 2,
  });
  assert.deepEqual(calls.map((item) => item.operation), [
    "loadInvitationOperation", "saveInvitationOperation", "claimKeyPackage",
    "loadGroup", "createGroup", "addMember", "close",
  ]);
  const invitation = calls.find((item) => item.operation === "addMember").delivery.invitationOperation;
  assert.equal(invitation.recordId, mlsInvitationOperationRecordId(operationId));
  assert.equal(JSON.parse(new TextDecoder().decode(invitation.payload)).status, "prepared");
  assert.equal(calls.find((item) => item.operation === "claimKeyPackage").packageId, packageId);
  assert.equal(calls.some((item) => item.operation === "flushOutbox"), false);
});
test("conversation invitation stops before group creation if the selected package claim fails", async () => {
  let createCalled = false;
  const ledger = new Map();
  const manager = {
    async loadInvitationOperation(recordId) { return ledger.has(recordId) ? ledger.get(recordId).slice() : null; },
    async saveInvitationOperation(recordId, payload) { ledger.set(recordId, payload.slice()); },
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
  assert.deepEqual(accepted, { acceptedWelcomes: welcomes, skippedWelcomes: [] });
  assert.deepEqual(calls.map((item) => item.operation), ["list", "accept", "accept"]);
});


test("Welcome acceptance reuses the inbox cursor used to find the pending delivery", async () => {
  const cursor = "1800000000000:323e4567-e89b-42d3-a456-426614174108";
  const welcome = {
    deliveryId: "323e4567-e89b-42d3-a456-426614174109",
    senderPublicId: "123456789",
    keyPackageId: packageId,
    createdAt: 1_800_000_000_001,
    expiresAt: 1_800_000_060_001,
  };
  const calls = [];
  const result = await acceptPendingMlsWelcomes({
    async listPendingWelcomes(id, limit, after) {
      calls.push({ operation: "list", conversationId: id, limit, after });
      return [welcome];
    },
    async acceptWelcomeDelivery(id, deliveryId, after) {
      calls.push({ operation: "accept", conversationId: id, deliveryId, after });
    },
  }, conversationId, 50, cursor);

  assert.deepEqual(result, { acceptedWelcomes: [welcome], skippedWelcomes: [] });
  assert.deepEqual(calls, [
    { operation: "list", conversationId, limit: 50, after: cursor },
    { operation: "accept", conversationId, deliveryId: welcome.deliveryId, after: cursor },
  ]);
});

test("Welcome for another device in the same account is left unacknowledged", async () => {
  const calls = [];
  const owned = {
    deliveryId: "323e4567-e89b-42d3-a456-426614174108",
    senderPublicId: "123456789", keyPackageId: packageId, createdAt: 10, expiresAt: 20,
  };
  const otherDevice = {
    deliveryId: "323e4567-e89b-42d3-a456-426614174109",
    senderPublicId: "123456789", keyPackageId: "823e4567-e89b-42d3-a456-426614174109",
    createdAt: 11, expiresAt: 21,
  };
  const result = await acceptPendingMlsWelcomes({
    async listPendingWelcomes() { return [owned, otherDevice]; },
    async acceptWelcomeDelivery(id, deliveryId) {
      calls.push(deliveryId);
      if (deliveryId === otherDevice.deliveryId) throw new MlsWelcomeKeyPackageNotFoundError();
    },
  }, conversationId);
  assert.deepEqual(result.acceptedWelcomes, [owned]);
  assert.deepEqual(result.skippedWelcomes, [otherDevice]);
  assert.deepEqual(calls, [owned.deliveryId, otherDevice.deliveryId]);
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

test("queueing a conversation message persists it locally without attempting network delivery", async () => {
  const calls = [];
  const group = makeGroup(calls);
  await queueMlsConversationMessage({
    async loadGroup(recordId) {
      calls.push({ operation: "loadGroup", recordId });
      return group;
    },
  }, conversationId, new Uint8Array([9, 8]), new Uint8Array([7]));
  assert.deepEqual(calls.map((item) => item.operation), ["loadGroup", "send", "close"]);
  assert.deepEqual(calls.find((item) => item.operation === "send"), {
    operation: "send",
    message: [9, 8],
    authenticatedData: [7],
    conversationId,
  });
  assert.equal(calls.some((item) => item.operation === "flushOutbox"), false);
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
  assert.deepEqual(calls.map((item) => item.operation), [
    "loadGroup", "send", "close", "loadGroup", "flushOutbox", "close",
  ]);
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
    async listPendingWelcomes(id, limit, after) {
      calls.push({ operation: "listPendingWelcomes", conversationId: id, limit, after });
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
  assert.equal(result.joined, true);
  assert.deepEqual(calls[0], {
    operation: "listPendingWelcomes", conversationId, limit: 50, after: "cursor",
  });
  assert.equal(result.acceptedWelcomes.length, 1);
  assert.deepEqual(result.skippedWelcomes, []);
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

test("an old local group state does not grant membership while this device awaits a fresh targeted Welcome", async () => {
  const calls = [];
  const group = makeGroup(calls);
  const pendingWelcome = {
    deliveryId: "323e4567-e89b-42d3-a456-426614174111",
    senderPublicId: "123456789",
    keyPackageId: "823e4567-e89b-42d3-a456-426614174112",
    createdAt: 20,
    expiresAt: 30,
  };
  const result = await syncMlsConversation({
    async listPendingWelcomes(id, limit, after) {
      calls.push({ operation: "listPendingWelcomes", id, limit, after });
      return [pendingWelcome];
    },
    async acceptWelcomeDelivery(id, deliveryId) {
      calls.push({ operation: "acceptWelcomeDelivery", id, deliveryId });
      throw new MlsWelcomeKeyPackageNotFoundError();
    },
    async loadGroup(recordId) {
      calls.push({ operation: "loadGroup", recordId });
      return group;
    },
  }, conversationId);

  assert.equal(result.joined, false,
    "A previous local ClientState must not unlock sending while a fresh Welcome is waiting for this device's KeyPackage");
  assert.deepEqual(result.skippedWelcomes, [pendingWelcome]);
  assert.equal(result.messages.length, 1,
    "The old encrypted history remains readable while current membership is pending");
  assert.deepEqual(calls.map((item) => item.operation), [
    "listPendingWelcomes",
    "acceptWelcomeDelivery",
    "loadGroup",
    "syncInbox",
    "listStoredMessages",
    "close",
  ]);
});

test("an existing member stays joined while a sibling device's Welcome remains pending", async () => {
  const calls = [];
  const pendingSiblingWelcome = {
    deliveryId: "323e4567-e89b-42d3-a456-426614174113",
    senderPublicId: "123456789",
    keyPackageId: "823e4567-e89b-42d3-a456-426614174114",
    createdAt: 21,
    expiresAt: 31,
  };
  const group = makeGroup(calls);
  const result = await syncMlsConversation({
    async listPendingWelcomes() { return [pendingSiblingWelcome]; },
    async acceptWelcomeDelivery() { throw new MlsWelcomeKeyPackageNotFoundError(); },
    async loadGroup() { return group; },
  }, conversationId, { requireFreshWelcome: false });

  assert.equal(result.joined, true,
    "A Welcome for a sibling device must not disable the current member's composer");
  assert.deepEqual(result.skippedWelcomes, [pendingSiblingWelcome]);
  assert.equal(result.messages.length, 1);
});

test("a confirmed rejoin stays locked until this device accepts its fresh Welcome", async () => {
  const calls = [];
  const group = makeGroup(calls);
  const result = await syncMlsConversation({
    async listPendingWelcomes() { return []; },
    async acceptWelcomeDelivery() { throw new Error("not used"); },
    async loadGroup() { return group; },
  }, conversationId, { requireFreshWelcome: true });

  assert.equal(result.joined, false,
    "A stale local ClientState must not unlock sending before this device's fresh Welcome is accepted");
});

test("conversation sync reports that this device has not joined when no local group exists", async () => {
  const result = await syncMlsConversation({
    async listPendingWelcomes() { return []; },
    async acceptWelcomeDelivery() { throw new Error("not used"); },
    async loadGroup() { return null; },
  }, conversationId);
  assert.equal(result.joined, false);
  assert.deepEqual(result.messages, []);
  assert.equal(result.processed, 0);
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



test("committed invitation operations recover without claiming a KeyPackage or advancing the epoch again", async () => {
  const recordId = mlsInvitationOperationRecordId(operationId);
  const committed = { version: 1, operationId, status: "committed", conversationId, recipientPublicId, keyPackageId: packageId, deviceId, groupRecordId: mlsConversationGroupRecordId(conversationId), createdAt: 10, updatedAt: 20, committedAt: 20, epoch: "9", commitQueueRecordId: "outbox:group:commit", welcomeQueueRecordId: "outbox:group:welcome" };
  const payload = new TextEncoder().encode(JSON.stringify(committed));
  const calls = [];
  const manager = {
    async loadInvitationOperation(id) { calls.push("load"); assert.equal(id, recordId); return payload.slice(); },
    async claimKeyPackage() { calls.push("claim"); throw new Error("must not claim again"); },
    async loadGroup() { calls.push("loadGroup"); throw new Error("must not reopen group"); },
    async createGroup() { calls.push("createGroup"); throw new Error("must not create group"); },
  };
  const result = await prepareMlsConversationInvitation(manager, conversationId, recipientPublicId, packageId, operationId);
  assert.equal(result.epoch, 9n);
  assert.equal(result.operationId, operationId);
  assert.deepEqual(calls, ["load"]);
  payload.fill(0);
});

test("invitation ledger listing validates record IDs and filters by conversation", async () => {
  const first = { version: 1, operationId, status: "prepared", conversationId, recipientPublicId, keyPackageId: packageId, deviceId: null, groupRecordId: mlsConversationGroupRecordId(conversationId), createdAt: 10, updatedAt: 10, committedAt: null, epoch: null, commitQueueRecordId: null, welcomeQueueRecordId: null };
  const other = { ...first, operationId: "523e4567-e89b-42d3-a456-426614174104", conversationId: "623e4567-e89b-42d3-a456-426614174104" };
  const records = [first, other].map((item) => ({ recordId: mlsInvitationOperationRecordId(item.operationId), payload: new TextEncoder().encode(JSON.stringify(item)) }));
  const listed = await listMlsConversationInvitationOperations({ async listInvitationOperations() { return records; } }, conversationId);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].operationId, operationId);
  assert.equal(records.every((item) => item.payload.every((byte) => byte === 0)), true);
});

test("invitation recovery listing reads the local encrypted ledger without a conversation API", async () => {
  const otherId = "623e4567-e89b-42d3-a456-426614174104";
  const entries = [
    { version: 1, operationId, status: "prepared", conversationId, recipientPublicId, keyPackageId: packageId, deviceId: null, groupRecordId: mlsConversationGroupRecordId(conversationId), createdAt: 10, updatedAt: 10, committedAt: null, epoch: null, commitQueueRecordId: null, welcomeQueueRecordId: null },
    { version: 1, operationId: "723e4567-e89b-42d3-a456-426614174104", status: "prepared", conversationId: otherId, recipientPublicId, keyPackageId: packageId, deviceId: null, groupRecordId: mlsConversationGroupRecordId(otherId), createdAt: 11, updatedAt: 11, committedAt: null, epoch: null, commitQueueRecordId: null, welcomeQueueRecordId: null },
  ];
  const records = entries.map((item) => ({ recordId: mlsInvitationOperationRecordId(item.operationId), payload: new TextEncoder().encode(JSON.stringify(item)) }));
  const listed = await listMlsInvitationOperations({ async listInvitationOperations() { return records; } });
  assert.deepEqual(listed.map((item) => item.operationId), entries.map((item) => item.operationId));
  assert.equal(records.every((item) => item.payload.every((byte) => byte === 0)), true);
});

test("committed invitation recovery only flushes saved outbox and never claims or adds a member", async () => {
  const calls = [];
  const committed = { version: 1, operationId, status: "committed", conversationId, recipientPublicId, keyPackageId: packageId, deviceId, groupRecordId: mlsConversationGroupRecordId(conversationId), createdAt: 10, updatedAt: 20, committedAt: 20, epoch: "9", commitQueueRecordId: "outbox:commit", welcomeQueueRecordId: "outbox:welcome" };
  const group = makeGroup(calls, { async addMember() { throw new Error("committed recovery must not add member"); } });
  const manager = {
    async loadGroup(recordId) { calls.push({ operation: "loadGroup", recordId }); return group; },
    async claimKeyPackage() { throw new Error("committed recovery must not claim"); },
    async createGroup() { throw new Error("committed recovery must not create group"); },
    async saveInvitationOperation() { throw new Error("committed recovery must not rewrite ledger"); },
    async loadInvitationOperation() { throw new Error("committed recovery must not reload operation"); },
  };
  const delivered = await recoverMlsConversationInvitation(manager, committed);
  assert.equal(delivered, 2);
  assert.deepEqual(calls.map((item) => item.operation), ["loadGroup", "flushOutbox", "close"]);
});

test("prepared invitation recovery resumes the same operation and then flushes its outbox", async () => {
  const calls = [];
  const prepared = { version: 1, operationId, status: "prepared", conversationId, recipientPublicId, keyPackageId: packageId, deviceId: null, groupRecordId: mlsConversationGroupRecordId(conversationId), createdAt: 10, updatedAt: 10, committedAt: null, epoch: null, commitQueueRecordId: null, welcomeQueueRecordId: null };
  const payload = new TextEncoder().encode(JSON.stringify(prepared));
  const group = makeGroup(calls);
  let loadCount = 0;
  const manager = {
    async loadInvitationOperation(recordId) { calls.push({ operation: "loadInvitationOperation", recordId }); return payload.slice(); },
    async claimKeyPackage(id, selectedPackageId) { calls.push({ operation: "claimKeyPackage", id, selectedPackageId }); return { packageId, ownerPublicId: recipientPublicId, deviceId, signingKeyFingerprint: "A".repeat(43), signingPublicKey: "B".repeat(43), digest: "C".repeat(43), createdAt: 1_800_000_000_000, expiresAt: 1_800_604_800_000, publicPackage: { fixture: "public-only" } }; },
    async loadGroup(recordId) { calls.push({ operation: "loadGroup", recordId }); loadCount += 1; return loadCount === 1 ? null : group; },
    async createGroup(groupId, recordId) { calls.push({ operation: "createGroup", recordId }); return group; },
  };
  const delivered = await recoverMlsConversationInvitation(manager, prepared);
  assert.equal(delivered, 2);
  assert.deepEqual(calls.filter((item) => item.operation === "claimKeyPackage").map((item) => item.selectedPackageId), [packageId]);
  assert.equal(calls.filter((item) => item.operation === "addMember").length, 1);
  assert.equal(calls.filter((item) => item.operation === "flushOutbox").length, 1);
  assert.equal(calls.filter((item) => item.operation === "close").length, 2);
  payload.fill(0);
});


test("account-wide KeyPackage invalidations reconcile pending MLS group invitations", () => {
  assert.equal(shouldReconcileMlsGroupsAfterAccountWideChange("conversation.changed", null), true);
  assert.equal(shouldReconcileMlsGroupsAfterAccountWideChange("conversation.changed", conversationId), false);
  assert.equal(shouldReconcileMlsGroupsAfterAccountWideChange("message.created", null), false);
  assert.equal(shouldReconcileMlsGroupsAfterAccountWideChange("receipt.updated", null), false);
});


test("background group invitation does not wait on its own background MLS sync", () => {
  assert.equal(shouldWaitForMlsGroupOperationIdle({
    syncInFlight: false,
    backgroundSyncInFlight: true,
    sendInFlight: false,
    backgroundSyncOwnsIdleSlot: true,
  }), false, "the current background task must not wait for itself");
  assert.equal(shouldWaitForMlsGroupOperationIdle({
    syncInFlight: true,
    backgroundSyncInFlight: true,
    sendInFlight: false,
    backgroundSyncOwnsIdleSlot: true,
  }), true, "foreground synchronization must still block invitation work");
  assert.equal(shouldWaitForMlsGroupOperationIdle({
    syncInFlight: false,
    backgroundSyncInFlight: true,
    sendInFlight: true,
    backgroundSyncOwnsIdleSlot: true,
  }), true, "an active send must still block invitation work");
  assert.equal(shouldWaitForMlsGroupOperationIdle({
    syncInFlight: false,
    backgroundSyncInFlight: true,
    sendInFlight: false,
  }), true, "unrelated background sync must continue to block invitation work");
});


test("background direct-device rejoin selects only another device package after closing the local MLS state", async () => {
  const calls = [];
  const siblingPackage = {
    packageId: "823e4567-e89b-42d3-a456-426614174107",
    ownerPublicId: recipientPublicId,
    deviceId: "923e4567-e89b-42d3-a456-426614174108",
  };
  const manager = {
    async loadGroup(recordId) {
      calls.push("loadGroup");
      assert.equal(recordId, mlsConversationGroupRecordId(conversationId));
      return { async close() { calls.push("close"); } };
    },
    async listKeyPackages(id, limit) {
      calls.push("listKeyPackages");
      assert.equal(id, conversationId);
      assert.equal(limit, 20);
      return [
        { ...siblingPackage, deviceId },
        { ...siblingPackage, ownerPublicId: "123456789", packageId: "a23e4567-e89b-42d3-a456-426614174109" },
        siblingPackage,
      ];
    },
  };

  const result = await findPendingDirectDeviceKeyPackage(
    manager,
    conversationId,
    recipientPublicId,
    deviceId,
  );
  assert.equal(result, siblingPackage);
  assert.deepEqual(calls, ["loadGroup", "close", "listKeyPackages"]);
});

test("background direct-device rejoin fails closed when this device has no local MLS state", async () => {
  let listCalled = false;
  const manager = {
    async loadGroup(recordId) {
      assert.equal(recordId, mlsConversationGroupRecordId(conversationId));
      return null;
    },
    async listKeyPackages() {
      listCalled = true;
      throw new Error("must not query or invite without local MLS state");
    },
  };

  const result = await findPendingDirectDeviceKeyPackage(
    manager,
    conversationId,
    recipientPublicId,
    deviceId,
  );
  assert.equal(result, null);
  assert.equal(listCalled, false);
});


test("successful automatic retry clears the transient delivery error status", () => {
  assert.equal(shouldMarkMlsOutboxDeliveryRecovered(
    "ОШИБКА MLS_DELIVERY_RETRY: сервер пока не подтвердил доставку. SKY повторит отправку.",
    1,
  ), true);
  assert.equal(shouldMarkMlsOutboxDeliveryRecovered(
    "Сообщение сохранено на устройстве в зашифрованном виде.",
    1,
  ), true);
  assert.equal(shouldMarkMlsOutboxDeliveryRecovered(
    "ОШИБКА MLS_DELIVERY_REJECTED: сервер отклонил пакет.",
    1,
  ), false, "permanent server rejection must not be reported as a successful retry");
  assert.equal(shouldMarkMlsOutboxDeliveryRecovered(
    "ОШИБКА MLS_DELIVERY_RETRY: waiting",
    0,
  ), false, "an empty flush must not clear the retry status");
  assert.equal(shouldMarkMlsOutboxDeliveryRecovered(null, 1), false);
});
