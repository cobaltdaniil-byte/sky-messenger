import test from "node:test";
import assert from "node:assert/strict";
import { acquireMlsGroupLock, mlsGroupLockName } from "../.test-build/src/client/mls-group-lock.js";

function createLockManager() {
  const held = new Set();
  return {
    async request(name, _options, callback) {
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({ name, mode: "exclusive" });
      } finally {
        held.delete(name);
      }
    },
  };
}

test("MLS group lock is held until the session lease is released", async () => {
  const locks = createLockManager();
  const first = await acquireMlsGroupLock(locks, "123456789", "group:example");
  await assert.rejects(
    () => acquireMlsGroupLock(locks, "123456789", "group:example"),
    /already open in another tab/u,
  );

  await first.release();
  const second = await acquireMlsGroupLock(locks, "123456789", "group:example");
  await second.release();
});

test("MLS group lock names are isolated by account and group record", () => {
  assert.notEqual(
    mlsGroupLockName("123456789", "group:one"),
    mlsGroupLockName("987654321", "group:one"),
  );
  assert.notEqual(
    mlsGroupLockName("123456789", "group:one"),
    mlsGroupLockName("123456789", "group:two"),
  );
});

test("MLS group lock fails closed without Web Locks support", async () => {
  await assert.rejects(
    () => acquireMlsGroupLock(undefined, "123456789", "group:one"),
    /Web Locks API is unavailable/u,
  );
});
