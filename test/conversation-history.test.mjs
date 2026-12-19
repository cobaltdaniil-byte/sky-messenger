import test from "node:test";
import assert from "node:assert/strict";
import {
  CONVERSATION_HISTORY_PAGE_SIZE,
  mergeConversationMessagePages,
  restoreMessageScrollTopAfterPrepend,
  shouldLoadOlderConversationMessages,
} from "../.test-build/src/client/conversation-history.js";

test("older conversation pages are requested only at the top and never concurrently", () => {
  assert.equal(CONVERSATION_HISTORY_PAGE_SIZE, 100);
  assert.equal(shouldLoadOlderConversationMessages(0, true, false), true);
  assert.equal(shouldLoadOlderConversationMessages(72, true, false), true);
  assert.equal(shouldLoadOlderConversationMessages(73, true, false), false);
  assert.equal(shouldLoadOlderConversationMessages(0, false, false), false);
  assert.equal(shouldLoadOlderConversationMessages(0, true, true), false);
  assert.equal(shouldLoadOlderConversationMessages(Number.NaN, true, false), false);
});

test("prepending older messages preserves the current visible position", () => {
  assert.equal(restoreMessageScrollTopAfterPrepend(120, 900, 1_420), 640);
  assert.equal(restoreMessageScrollTopAfterPrepend(120, 900, 900), 120);
  assert.equal(restoreMessageScrollTopAfterPrepend(-10, 900, 1_000), 100);
  assert.equal(restoreMessageScrollTopAfterPrepend(120, 900, 700), 120);
});

test("message pages merge chronologically, avoid duplicate rows and refresh existing receipt data", () => {
  const current = [
    { message_uuid: "message-b", created_at: 200, read_count: 0 },
    { message_uuid: "message-c", created_at: 300, read_count: 1 },
  ];
  const older = [
    { message_uuid: "message-a", created_at: 100, read_count: 0 },
    { message_uuid: "message-b", created_at: 200, read_count: 2 },
  ];
  const merged = mergeConversationMessagePages(current, older);

  assert.deepEqual(merged.map(item => item.message_uuid), [
    "message-a", "message-b", "message-c",
  ]);
  assert.equal(merged[1]?.read_count, 2);
  assert.equal(merged.length, 3);
});
