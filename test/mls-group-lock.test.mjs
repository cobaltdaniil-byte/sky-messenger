import test from "node:test";
import assert from "node:assert/strict";
import { acquireMlsGroupLock, mlsGroupLockName } from "../.test-build/src/client/mls-group-lock.js";

function createLockManager() {
  const tails = new Map();
  return {
    async request(name, options, callback) {
      const previous = tails.get(name) ?? Promise.resolve();
      let releaseTail;
      const turn = new Promise((resolve) => { releaseTail = resolve; });
      const tail = previous.then(() => turn);
      tails.set(name, tail);

      let abortHandler;
      try {
        if (options.signal) {
          const aborted = new Promise((_, reject) => {
            abortHandler = () => reject(new DOMException("Aborted", "AbortError"));
            if (options.signal.aborted) abortHandler();
            else options.signal.addEventListener("abort", abortHandler, { once: true });
          });
          await Promise.race([previous, aborted]);
        } else {
          await previous;
        }
        return await callback({ name, mode: "exclusive" });
      } finally {
        if (abortHandler) options.signal.removeEventListener("abort", abortHandler);
        releaseTail();
        if (tails.get(name) === tail) tails.delete(name);
      }
    },
  };
}

function nextTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("MLS group lock is held until the session lease is released", async () => {
  const locks = createLockManager();
  const first = await acquireMlsGroupLock(locks, "123456789", "group:example");
  let secondAcquired = false;
  const secondPromise = acquireMlsGroupLock(locks, "123456789", "group:example")
    .then((lease) => {
      secondAcquired = true;
      return lease;
    });

  await nextTurn();
  assert.equal(secondAcquired, false,
    "a second tab waits instead of failing or opening a competing ratchet state");

  await first.release();
  const second = await secondPromise;
  assert.equal(secondAcquired, true);
  await second.release();
});

test("MLS locks for different groups remain independent", async () => {
  const locks = createLockManager();
  const first = await acquireMlsGroupLock(locks, "123456789", "group:one");
  const second = await acquireMlsGroupLock(locks, "123456789", "group:two");
  await second.release();
  await first.release();
});

test("MLS group lock waiting is bounded and recovers after the holder releases", async () => {
  const locks = createLockManager();
  const first = await acquireMlsGroupLock(locks, "123456789", "group:example");
  await assert.rejects(
    () => acquireMlsGroupLock(locks, "123456789", "group:example", 20),
    /Timed out waiting 20 ms for MLS group lock/u,
  );
  await first.release();

  const recovered = await acquireMlsGroupLock(locks, "123456789", "group:example");
  await recovered.release();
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
