import test from "node:test";
import assert from "node:assert/strict";
import {
  createCoalescedAsyncRunner,
  createKeyedCoalescedAsyncRunner,
} from "../.test-build/src/client/coalesced-async-runner.js";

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


test("different conversations can sync concurrently", async () => {
  const runner = createKeyedCoalescedAsyncRunner();
  const firstGate = deferred();
  const secondGate = deferred();
  const started = [];

  const first = runner.run("group-a", async () => {
    started.push("group-a");
    await firstGate.promise;
  });
  const second = runner.run("group-b", async () => {
    started.push("group-b");
    await secondGate.promise;
  });

  assert.deepEqual(started, ["group-a", "group-b"],
    "a slow MLS sync in one group must not block a different group");
  firstGate.resolve();
  secondGate.resolve();
  await Promise.all([first, second]);
});

test("only duplicate sync requests for the same conversation coalesce", async () => {
  const runner = createKeyedCoalescedAsyncRunner();
  const firstGate = deferred();
  let firstCalls = 0;
  let secondConversationCalls = 0;

  const first = runner.run("group-a", async () => {
    firstCalls += 1;
    if (firstCalls === 1) await firstGate.promise;
  });
  const duplicate = runner.run("group-a", async () => {
    firstCalls += 100;
  });
  const other = runner.run("group-b", async () => {
    secondConversationCalls += 1;
  });

  await other;
  assert.equal(secondConversationCalls, 1);
  firstGate.resolve();
  await Promise.all([first, duplicate]);
  assert.equal(firstCalls, 2,
    "same-conversation overlap should produce one follow-up sync, not parallel state access");
});
