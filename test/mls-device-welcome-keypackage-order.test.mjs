import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const main = readFileSync(new URL("../src/client/main.ts", import.meta.url), "utf8");

function sourceSection(startMarker, endMarker) {
  const start = main.indexOf(startMarker);
  const end = main.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `missing source section: ${startMarker}`);
  return main.slice(start, end);
}

test("a fresh direct-chat device publishes its KeyPackage before requesting Welcome", () => {
  const publish = sourceSection(
    "async function publishActiveMlsKeyPackage(): Promise<void> {",
    "function updateMlsComposerAvailability(",
  );
  assert.match(publish, /conversation\?\.kind === "direct" && !activeMlsJoined/u);
  assert.match(publish, /activeInvitationRole !== "recipient" && !canPublishDirectDeviceJoin/u);

  const setup = sourceSection(
    "async function runAutomaticMlsConversationSetup(conversationId: string): Promise<void> {",
    "function conversationInitials(",
  );
  const directStart = setup.indexOf('if (conversation.kind === "direct" && !activeMlsJoined');
  const groupStart = setup.indexOf('if (conversation.kind === "group" && activeGroupRosterVerified');
  assert.ok(directStart >= 0 && groupStart > directStart);
  const directJoin = setup.slice(directStart, groupStart);
  const publishIndex = directJoin.indexOf("await publishActiveMlsKeyPackage()");
  const requestIndex = directJoin.indexOf("manager.requestDirectDeviceJoin(conversationId)");
  assert.ok(publishIndex >= 0 && requestIndex > publishIndex,
    "the device KeyPackage must be on the server before the direct rejoin request");
});

test("a fresh group-rejoin device publishes its KeyPackage before waking the joined sibling", () => {
  const setup = sourceSection(
    "async function runAutomaticMlsConversationSetup(conversationId: string): Promise<void> {",
    "function conversationInitials(",
  );
  const groupStart = setup.indexOf('if (conversation.kind === "group" && activeGroupRosterVerified');
  const groupEnd = setup.indexOf("if (!directConversationSynced)", groupStart);
  assert.ok(groupStart >= 0 && groupEnd > groupStart);
  const groupJoin = setup.slice(groupStart, groupEnd);
  const publishIndex = groupJoin.indexOf("await publishActiveMlsKeyPackage()");
  const requestIndex = groupJoin.indexOf("manager.requestGroupDeviceJoin(conversationId)");
  assert.ok(publishIndex >= 0 && requestIndex > publishIndex,
    "publish the target KeyPackage before emitting conversation.changed to the source device");
});
