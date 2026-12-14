import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(
  new URL("../native-android/mls-engine/main.ts", import.meta.url),
  "utf8",
);

test("native direct-chat rejoin replenishes the device KeyPackage pool before requesting Welcome", () => {
  const start = source.indexOf("async function syncDirectConversation(");
  const end = source.indexOf("\nasync function syncConversation(", start);
  assert.ok(start >= 0 && end > start, "native direct-chat sync must exist");

  const sync = source.slice(start, end);
  const prepare = sync.indexOf("await replenishKeyPackagePool()");
  const request = sync.indexOf("groupManager.requestDirectDeviceJoin(conversationId)");

  assert.ok(prepare >= 0, "native direct-chat sync must prepare a device KeyPackage");
  assert.ok(request > prepare, "the Welcome request must follow KeyPackage preparation");
  assert.match(sync, /availableKeyPackages < 1/);
});


test("native direct-chat first device follows the browser initiator flow and delivers peer Welcome", () => {
  const start = source.indexOf("async function syncDirectConversation(");
  const end = source.indexOf("\nasync function syncConversation(", start);
  assert.ok(start >= 0 && end > start, "native direct-chat sync must exist");

  const sync = source.slice(start, end);
  assert.match(sync, /joinStatus === "source_required" && options\.isCreator/);
  assert.match(sync, /groupManager\.listKeyPackages\(conversationId, 20\)/);
  assert.match(sync, /item\.ownerPublicId === options\.peerPublicId/);
  assert.match(sync, /prepareMlsConversationInvitation\(/);
  assert.match(sync, /flushMlsConversationOutbox\(groupManager, conversationId\)/);
  assert.match(sync, /waiting_for_peer_package/);
  assert.match(sync, /joinStatus === "pending"/);
  assert.match(sync, /Новая MLS-группа без подтверждённого источника/);
});

test("native conversation metadata carries the browser's direct-chat creator and peer roles", () => {
  const api = readFileSync(
    new URL("../native-android/app/src/main/java/com/sky/messenger/nativeapp/SkyNativeMessagingApi.kt", import.meta.url),
    "utf8",
  );
  const activity = readFileSync(
    new URL("../native-android/app/src/main/java/com/sky/messenger/nativeapp/MainActivity.kt", import.meta.url),
    "utf8",
  );
  assert.ok(api.includes('createdByPublicId = row.optString("created_by_public_id")'));
  assert.ok(api.includes('otherPublicId = row.optString("other_public_id")'));
  assert.match(activity, /isCreator = conversation\?\.createdByPublicId == session\.account\.id/);
  assert.match(activity, /peerPublicId = conversation\?\.otherPublicId/);
});
