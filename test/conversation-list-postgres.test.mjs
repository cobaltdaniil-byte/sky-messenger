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
  assert.equal((route.match(/SELECT \\* FROM \\(/g) ?? []).length, 2);
  assert.equal(
    (route.match(/ORDER BY COALESCE\\(latest_message_at, created_at\\) DESC LIMIT 100/g) ?? []).length,
    2,
  );
  assert.doesNotMatch(route, /ORDER BY COALESCE\\(latest_message_at,\\s*c\\.created_at\\)/);
});
