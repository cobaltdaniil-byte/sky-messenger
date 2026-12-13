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

test("group invitation completion releases and replays a deferred background MLS sync", () => {
  const group = sourceSection(
    "function queueBackgroundGroupInvitation(",
    "function queueBackgroundDirectDeviceInvitation(",
  );
  const finalizers = group.slice(group.indexOf("void operation.then("));
  assert.equal((finalizers.match(/backgroundGroupInvitationTasks.delete\(conversationId\)/gu) ?? []).length, 2);
  assert.equal((finalizers.match(/resumePendingBackgroundMlsSync\(conversationId\)/gu) ?? []).length, 2);
});

test("direct-device invitation completion releases and replays a deferred background MLS sync", () => {
  const direct = sourceSection(
    "function queueBackgroundDirectDeviceInvitation(",
    "function queueAllBackgroundDirectDeviceInvitations(",
  );
  const finalizers = direct.slice(direct.indexOf("void operation.then("));
  assert.equal((finalizers.match(/backgroundDirectDeviceInvitationTasks.delete\(conversationId\)/gu) ?? []).length, 2);
  assert.equal((finalizers.match(/resumePendingBackgroundMlsSync\(conversationId\)/gu) ?? []).length, 2);
});

test("background inbox sync defers while either invitation task owns the conversation", () => {
  const sync = sourceSection(
    "async function syncBackgroundMlsConversation(",
    "function syncBackgroundMlsConversations(",
  );
  assert.match(sync, /backgroundGroupInvitationTasks\.has\(conversationId\)/u);
  assert.match(sync, /backgroundDirectDeviceInvitationTasks\.has\(conversationId\)/u);
  assert.match(sync, /pendingBackgroundMlsSync\.add\(conversationId\)/u);
});
