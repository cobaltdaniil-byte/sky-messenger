import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const main = readFileSync(new URL("../src/client/main.ts", import.meta.url), "utf8");

test("direct chat retries peer KeyPackage discovery after a missed live event", () => {
  const start = main.indexOf("const peerPackage = packages.find");
  assert.ok(start >= 0);
  const retryBranch = main.slice(start, main.indexOf("const invitationKey", start));
  assert.match(retryBranch, /if \(!peerPackage\)/);
  assert.match(retryBranch, /scheduleMlsConversationSyncRetry\(conversation\.conversation_uuid\)/);
});

test("group-device rejoin retries the existing invite to wake its source device", () => {
  const start = main.indexOf("if (roster.isJoinedAccount && !roster.isJoinedDevice)");
  const end = main.indexOf("} else if (roster.pendingInvite?.publicId === activeAccountPublicId", start);
  assert.ok(start >= 0 && end > start);
  const retryBranch = main.slice(start, end);
  assert.match(retryBranch, /roster\.pendingInvite\.publicId === activeAccountPublicId/);
  assert.match(retryBranch, /manager\.requestGroupDeviceJoin\(conversationId\)/);
  assert.match(retryBranch, /scheduleMlsConversationSyncRetry\(conversationId\)/);
});


test("KeyPackage lookup and publication busy state is scoped to the conversation", () => {
  assert.match(main, /const mlsPackageListInFlight = new Set<string>\(\)/);
  assert.match(main, /const mlsKeyPackagePublishInFlight = new Set<string>\(\)/);
  assert.match(main, /mlsPackageListInFlight\.has\(conversationId\)/);
  assert.match(main, /mlsKeyPackagePublishInFlight\.has\(conversationId\)/);
  assert.doesNotMatch(main, /mlsPackageListBusy|mlsKeyPackagePublishBusy/);
});


test("automatic MLS setup survives reopening the same conversation object", () => {
  const start = main.indexOf("async function runAutomaticMlsConversationSetup(conversationId: string): Promise<void> {");
  const end = main.indexOf("\nfunction conversationInitials", start);
  assert.ok(start >= 0 && end > start);
  const setup = main.slice(start, end);
  assert.doesNotMatch(setup, /activeConversation !== conversation/);
  assert.match(setup, /activeConversation\?\.conversation_uuid !== conversationId/);
});


test("foreground sync waits for an already-running background sync of the same group", () => {
  const syncStart = main.indexOf("async function syncActiveMlsConversation(): Promise<void> {");
  const syncEnd = main.indexOf("\nasync function ", syncStart + 40);
  assert.ok(syncStart >= 0 && syncEnd > syncStart);
  const sync = main.slice(syncStart, syncEnd);
  assert.match(sync, /mlsSyncInFlight\.has\(requestedConversationId\) \|\|\s*backgroundMlsSyncInFlight\.has\(requestedConversationId\)/);

  const flushStart = main.indexOf("function flushPendingActiveMlsSync(): void {");
  const flushEnd = main.indexOf("\nfunction resumePendingBackgroundMlsSync", flushStart);
  assert.ok(flushStart >= 0 && flushEnd > flushStart);
  const flush = main.slice(flushStart, flushEnd);
  assert.match(flush, /backgroundMlsSyncInFlight\.has\(pendingConversationId\)/);
  assert.match(flush, /!backgroundMlsSyncInFlight\.has\(pendingConversationId\)/);

  const setupStart = main.indexOf("async function runAutomaticMlsConversationSetup(conversationId: string): Promise<void> {");
  const setupEnd = main.indexOf("\nfunction conversationInitials", setupStart);
  assert.ok(setupStart >= 0 && setupEnd > setupStart);
  const setup = main.slice(setupStart, setupEnd);
  assert.match(setup, /backgroundMlsSyncInFlight\.has\(conversationId\)/);
});


test("automatic setup exits after a foreground sync is deferred behind background inbox work", () => {
  const start = main.indexOf("async function runAutomaticMlsConversationSetup(conversationId: string): Promise<void> {");
  const end = main.indexOf("\nfunction conversationInitials", start);
  assert.ok(start >= 0 && end > start);
  const setup = main.slice(start, end);
  const directStart = setup.indexOf('if (conversation.kind === "direct")');
  const directEnd = setup.indexOf('if (conversation.kind === "direct" && !activeMlsJoined', directStart);
  assert.ok(directStart >= 0 && directEnd > directStart);
  const direct = setup.slice(directStart, directEnd);
  assert.match(direct, /await syncActiveMlsConversation\(\)[\s\S]*backgroundMlsSyncInFlight\.has\(conversationId\)/);

  const syncStart = setup.indexOf("if (!directConversationSynced) await syncActiveMlsConversation();");
  const syncEnd = setup.indexOf("const creatorGroupNeedsInitialState", syncStart);
  assert.ok(syncStart >= 0 && syncEnd > syncStart);
  const afterSync = setup.slice(syncStart, syncEnd);
  assert.match(afterSync, /backgroundMlsSyncInFlight\.has\(conversationId\)/);
});



test("a fresh device uses the shared published KeyPackage pool for a same-account direct-chat Welcome", () => {
  const start = main.indexOf("async function publishActiveMlsKeyPackage(): Promise<boolean> {");
  const end = main.indexOf("\n\n\nfunction updateMlsComposerAvailability", start);
  assert.ok(start >= 0 && end > start, "direct-device KeyPackage pool helper must exist");
  const publish = main.slice(start, end);
  assert.match(publish, /const canPublishDirectDeviceJoin = conversation\.kind === "direct" && !activeMlsJoined/);
  assert.match(publish, /activeInvitationRole !== "recipient" && !canPublishDirectDeviceJoin/);
  assert.match(publish, /await replenishMlsKeyPackagePool\(\)/);
  assert.match(publish, /transport\.getAvailableKeyPackageCount\(session\)/);
  assert.match(publish, /mls\.device_key_package_pool_ready/);
  assert.doesNotMatch(publish, /manager\.publishKeyPackage\(/,
    "opening a direct conversation must not create an extra package outside the shared pool");
});

test("the KeyPackage pool target stays below the server's 20-package device limit", () => {
  const target = main.match(/const MLS_KEY_PACKAGE_POOL_TARGET = (\d+);/);
  assert.ok(target, "the shared KeyPackage pool target must be defined");
  assert.ok(Number(target[1]) > 0 && Number(target[1]) < 20,
    "the pool must leave headroom below the server limit of 20 active packages");
});

test("direct-device join checks the shared KeyPackage pool before requesting Welcome", () => {
  const publishStart = main.indexOf("async function publishActiveMlsKeyPackage(): Promise<boolean> {");
  const publishEnd = main.indexOf("\n\n\nfunction updateMlsComposerAvailability", publishStart);
  assert.ok(publishStart >= 0 && publishEnd > publishStart);
  const publish = main.slice(publishStart, publishEnd);
  assert.match(publish, /const existingTask = mlsKeyPackagePublishTasks\.get\(conversationId\)/);
  assert.match(publish, /if \(existingTask\) return existingTask/);
  assert.match(publish, /await replenishMlsKeyPackagePool\(\)/);
  assert.match(publish, /transport\.getAvailableKeyPackageCount\(session\)/);
  assert.match(publish, /availableCount < 1/);
  assert.doesNotMatch(publish, /manager\.publishKeyPackage\(/);

  const setupStart = main.indexOf("async function runAutomaticMlsConversationSetup(conversationId: string): Promise<void> {");
  const setupEnd = main.indexOf("\nfunction conversationInitials", setupStart);
  const setup = main.slice(setupStart, setupEnd);
  const publishGate = setup.indexOf("if (!await publishActiveMlsKeyPackage()) return;");
  const joinRequest = setup.indexOf("manager.requestDirectDeviceJoin(conversationId)");
  assert.ok(publishGate >= 0 && joinRequest > publishGate,
    "the direct-device join request must wait until the shared pool has a package");
});

test("group-device rejoin checks the shared KeyPackage pool before requesting Welcome", () => {
  const setupStart = main.indexOf("async function runAutomaticMlsConversationSetup(conversationId: string): Promise<void> {");
  const setupEnd = main.indexOf("\nfunction conversationInitials", setupStart);
  const setup = main.slice(setupStart, setupEnd);
  const rejoinStart = setup.indexOf("if (roster.isJoinedAccount && !roster.isJoinedDevice)");
  const rejoinEnd = setup.indexOf("} else if (roster.pendingInvite?.publicId === activeAccountPublicId", rejoinStart);
  assert.ok(rejoinStart >= 0 && rejoinEnd > rejoinStart);
  const rejoin = setup.slice(rejoinStart, rejoinEnd);
  assert.match(rejoin, /if \(!await publishActiveMlsKeyPackage\(\)\) return;/);
  assert.ok(rejoin.indexOf("publishActiveMlsKeyPackage") < rejoin.indexOf("manager.requestGroupDeviceJoin"));
});
