import test from "node:test";
import assert from "node:assert/strict";
import { countUnreadConversations } from "../.test-build/src/client/unread-chat-count.js";

test("counts conversations with unread messages, not the unread message total", () => {
  assert.equal(countUnreadConversations([{ unreadCount: 10 }]), 1);
});

test("counts two conversations with unread messages as two chats", () => {
  assert.equal(countUnreadConversations([{ unreadCount: 2 }, { unreadCount: 7 }]), 2);
});

test("does not count conversations without unread messages", () => {
  assert.equal(countUnreadConversations([{ unreadCount: 0 }, { unreadCount: 0 }]), 0);
});

test("returns zero for an empty list and ignores non-positive or non-finite counts", () => {
  assert.equal(countUnreadConversations([]), 0);
  assert.equal(
    countUnreadConversations([{ unreadCount: -1 }, { unreadCount: Number.NaN }, { unreadCount: 3 }]),
    1,
  );
});

import { countUnreadMessages } from "../.test-build/src/client/unread-chat-count.js";

test("the global badge shows total unread messages, not the number of chats", () => {
  assert.equal(countUnreadMessages([{ unreadCount: 1 }, { unreadCount: 2 }, { unreadCount: 3 }]), 6);
});

test("global unread count ignores invalid values and rounds partial numbers down", () => {
  assert.equal(countUnreadMessages([
    { unreadCount: 2.8 },
    { unreadCount: -1 },
    { unreadCount: Number.NaN },
    { unreadCount: Number.POSITIVE_INFINITY },
  ]), 2);
});
