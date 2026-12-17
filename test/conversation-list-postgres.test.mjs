import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("conversation list orders latest-message aliases through a derived table for PostgreSQL", async () => {
  const source = await readFile(new URL("../src/messaging.ts", import.meta.url), "utf8");
  const start = source.indexOf('if (path === "conversations")');
  const end = source.indexOf("const readMatch = path.match", start);
  assert.notEqual(start, -1, "conversation list route should exist");
  assert.notEqual(end, -1, "conversation list route should have a following route");
  const route = source.slice(start, end);

  // PostgreSQL does not resolve a SELECT-list alias inside an ORDER BY expression
  // at the same query level. The outer query makes these aliases ordinary columns.
  assert.equal(route.split("SELECT * FROM (").length - 1, 2);
  assert.equal(
    route.split("ORDER BY COALESCE(latest_message_at, created_at) DESC LIMIT 100").length - 1,
    2,
  );
  assert.equal(route.includes("ORDER BY COALESCE(latest_message_at, c.created_at)"), false);
});

test("group ownership and roster are account-scoped for cloud chats", async () => {
  const source = await readFile(new URL("../src/messaging.ts", import.meta.url), "utf8");
  const start = source.indexOf("const groupMembersMatch = path.match");
  const end = source.indexOf('if (request.method === "DELETE")', start);
  assert.notEqual(start, -1, "group member route should exist");
  assert.notEqual(end, -1, "group member GET route should have a following DELETE route");
  const route = source.slice(start, end);

  assert.match(route, /const creatorDevice = group\.created_by === account\.accountUuid/);
  assert.match(route, /pendingInvite:\s*null/);
  assert.match(route, /canInvite:\s*creatorDevice/);
  assert.match(route, /canEditDetails:\s*creatorDevice/);
  assert.doesNotMatch(route, /creator_device_active|creator_device_joined/);
});

test("group roster returns verified status for members in both schema variants", async () => {
  const source = await readFile(new URL("../src/messaging.ts", import.meta.url), "utf8");
  const start = source.indexOf("const groupMembersMatch = path.match");
  const end = source.indexOf('if (request.method === "DELETE")', start);
  assert.notEqual(start, -1, "group member route should exist");
  assert.notEqual(end, -1, "group member GET route should have a following DELETE route");
  const route = source.slice(start, end);

  assert.equal((route.match(/account[.]is_verified AS is_verified/gu) ?? []).length, 2);
  assert.equal((route.match(/is_verified:[ ]*number[ ]*[|][ ]*string[ ]*[|][ ]*boolean/gu) ?? []).length, 2);
});
