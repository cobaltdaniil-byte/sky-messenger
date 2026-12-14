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
