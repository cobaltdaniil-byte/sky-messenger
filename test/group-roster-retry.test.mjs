import assert from "node:assert/strict";
import test from "node:test";
import { retryGroupRosterLookup } from "../.test-build/src/client/messaging-api.js";

function groupNotFound(): Error & { status: number; code: string } {
  return Object.assign(new Error("Группа не найдена."), {
    status: 404,
    code: "conversation_not_found",
  });
}

test("group roster lookup retries a transient 404 while a re-invite is being committed", async () => {
  let attempts = 0;
  const waits: number[] = [];
  const result = await retryGroupRosterLookup(
    async () => {
      attempts += 1;
      if (attempts < 3) throw groupNotFound();
      return { conversationId: "group-id", isJoinedDevice: true };
    },
    async (milliseconds) => { waits.push(milliseconds); },
    [150, 300, 600],
  );

  assert.deepEqual(result, { conversationId: "group-id", isJoinedDevice: true });
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [150, 300]);
});

test("group roster lookup does not retry unrelated authorization or server errors", async () => {
  let attempts = 0;
  const forbidden = Object.assign(new Error("Нет доступа."), {
    status: 403,
    code: "group_creator_device_required",
  });

  await assert.rejects(
    retryGroupRosterLookup(async () => {
      attempts += 1;
      throw forbidden;
    }, async () => {
      assert.fail("Unrelated errors must not be retried");
    }),
    forbidden,
  );
  assert.equal(attempts, 1);
});

test("group roster lookup stops after its bounded transient-404 retry window", async () => {
  let attempts = 0;
  const waits: number[] = [];

  await assert.rejects(
    retryGroupRosterLookup(
      async () => {
        attempts += 1;
        throw groupNotFound();
      },
      async (milliseconds) => { waits.push(milliseconds); },
      [100, 200],
    ),
    (error: unknown) =>
      error instanceof Error &&
      (error as Error & { code?: string }).code === "conversation_not_found",
  );

  assert.equal(attempts, 3);
  assert.deepEqual(waits, [100, 200]);
});
