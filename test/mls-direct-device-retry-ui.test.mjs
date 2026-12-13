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
