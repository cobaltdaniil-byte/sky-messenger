import test from "node:test";
import assert from "node:assert/strict";
import { createCoalescedAsyncRunner } from "../.test-build/src/client/coalesced-async-runner.js";

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

test("overlapping MLS sync requests coalesce into one follow-up after the active poll", async () => {
  const runner = createCoalescedAsyncRunner();
  const firstPoll = deferred();
  let calls = 0;
  const poll = async () => {
    calls += 1;
    if (calls === 1) await firstPoll.promise;
  };

  const first = runner.run(poll);
  assert.equal(calls, 1, "the first poll starts immediately");

  const second = runner.run(poll);
  const third = runner.run(poll);
  assert.strictEqual(second, first, "overlapping callers join the active run");
  assert.strictEqual(third, first, "additional overlapping callers do not start parallel polls");
  assert.equal(calls, 1, "only one network poll may be active");

  firstPoll.resolve();
  await Promise.all([first, second, third]);
  assert.equal(calls, 2, "one fresh poll runs after the in-flight poll completes");
});

test("a failed poll releases the runner so a later sync can retry", async () => {
  const runner = createCoalescedAsyncRunner();
  await assert.rejects(
    () => runner.run(async () => { throw new Error("temporary poll failure"); }),
    /temporary poll failure/u,
  );

  let retried = false;
  await runner.run(async () => { retried = true; });
  assert.equal(retried, true);
});
