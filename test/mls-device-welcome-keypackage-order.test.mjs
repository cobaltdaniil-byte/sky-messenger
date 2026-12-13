import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const main = readFileSync(new URL("../src/client/main.ts", import.meta.url), "utf8");
const transport = readFileSync(new URL("../src/mls/transport.ts", import.meta.url), "utf8");
const messaging = readFileSync(new URL("../src/messaging.ts", import.meta.url), "utf8");
const rejoinMigration = readFileSync(new URL("../migrations/0033_mls_peer_device_rejoin.sql", import.meta.url), "utf8");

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


test("group device rejoin can be welcomed by an existing member without opening first-time invites", () => {
  const groupJoin = transport.slice(
    transport.indexOf("async function requestGroupDeviceJoin("),
    transport.indexOf("async function requestDirectDeviceJoin("),
  );
  assert.match(groupJoin, /priorGroupMembership/u);
  assert.match(groupJoin, /conversation\.created_by = \?/u);
  assert.match(groupJoin, /SELECT joined\.account_uuid, joined\.device_uuid/u);
  assert.match(groupJoin, /conversation_group_devices joined[\s\S]*?joined\.device_uuid <> \?/u);

  assert.match(messaging, /AS device_rejoin/u);
  assert.match(messaging, /deviceRejoin: Boolean\(pendingInvite\.device_rejoin\)/u);
  assert.match(main, /roster\.pendingInvite\?\.deviceRejoin && roster\.isJoinedDevice/u);
  assert.match(rejoinMigration, /conversation_group_pending_invites_require_matching_commit_and_welcome/u);
  assert.match(rejoinMigration, /NEW\.account_uuid = c\.created_by/u);
  assert.match(rejoinMigration, /conversation_group_devices prior/u);
});

test("either existing direct-chat participant can issue the new device's MLS Welcome", () => {
  const directJoin = transport.slice(
    transport.indexOf("async function requestDirectDeviceJoin("),
    transport.indexOf("async function listKeyPackages("),
  );
  assert.match(directJoin, /SELECT membership\.account_uuid, membership\.device_uuid/u);
  assert.match(directJoin, /membership\.device_uuid <> \?/u);
  assert.doesNotMatch(directJoin, /AND membership\.account_uuid = \?/u);
  assert.match(main, /if \(activeMlsJoined\)[\s\S]*?:peer-device:/u);
  assert.match(rejoinMigration, /mls_direct_device_pending_invites_require_sibling_source/u);
  assert.match(rejoinMigration, /source_membership\.device_uuid <> NEW\.device_uuid/u);
  assert.match(rejoinMigration, /mls_direct_device_pending_invites_finish_peer_welcome/u);
});
