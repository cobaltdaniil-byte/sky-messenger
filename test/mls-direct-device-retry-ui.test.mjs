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
