import test from "node:test";
import assert from "node:assert/strict";
import worker from "../.test-build/src/index.js";

const ORIGIN = "https://sky-messenger.test";
const SESSION_COOKIE = "__Host-sky_session";
const tokenA = "a".repeat(43);
const tokenB = "b".repeat(43);

const accounts = new Map([
  ["111111111", { account_uuid: "account-a", public_id: "111111111", display_name: "Account A" }],
  ["222222222", { account_uuid: "account-b", public_id: "222222222", display_name: "Account B" }],
]);

function createDatabase(activeAccountUuid, initialRequests = []) {
  const requests = new Map(initialRequests.map(request => [
    request.requesterUuid + ":" + request.recipientUuid,
    { ...request },
  ]));
  const activeAccount = [...accounts.values()].find(account => account.account_uuid === activeAccountUuid);
  if (!activeAccount) throw new Error("Test account is missing");

  return {
    requests,
    DB: {
      prepare(query) {
        return {
          bind(...values) {
            return {
              async first() {
                if (query.includes("FROM sessions")) {
                  return {
                    account_uuid: activeAccount.account_uuid,
                    public_id: activeAccount.public_id,
                    display_name: activeAccount.display_name,
                    device_uuid: null,
                  };
                }
                if (query.includes("FROM accounts") && query.includes("WHERE public_id = ?")) {
                  return accounts.get(values[0]) ?? null;
                }
                return null;
              },
              async run() {
                if (query.includes("DELETE FROM contact_requests")) {
                  const key = values[0] + ":" + values[1];
                  const request = requests.get(key);
                  if (!request || request.status !== "pending") return { meta: { changes: 0 } };
                  requests.delete(key);
                  return { meta: { changes: 1 } };
                }
                return { meta: { changes: 0 } };
              },
            };
          },
        };
      },
    },
  };
}

function makeRequest(path, token, body) {
  return new Request(ORIGIN + path, {
    method: "POST",
    headers: {
      Origin: ORIGIN,
      Cookie: SESSION_COOKIE + "=" + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

test("only the requester can cancel their own pending outgoing contact request", async () => {
  const pending = { requesterUuid: "account-a", recipientUuid: "account-b", status: "pending" };
  const db = createDatabase("account-a", [pending]);

  const cancelled = await worker.fetch(
    makeRequest("/api/v1/contacts/cancel", tokenA, { publicId: "222222222" }),
    { DB: db.DB },
  );
  assert.equal(cancelled.status, 200);
  assert.deepEqual(await cancelled.json(), { ok: true, status: "cancelled" });
  assert.equal(db.requests.size, 0);

  const repeated = await worker.fetch(
    makeRequest("/api/v1/contacts/cancel", tokenA, { publicId: "222222222" }),
    { DB: db.DB },
  );
  assert.equal(repeated.status, 404);
  assert.equal((await repeated.json()).error, "contact_request_not_found");
});

test("only the recipient can decline an incoming pending contact request", async () => {
  const pending = { requesterUuid: "account-a", recipientUuid: "account-b", status: "pending" };
  const wrongSideDb = createDatabase("account-a", [pending]);

  const wrongSide = await worker.fetch(
    makeRequest("/api/v1/contacts/decline", tokenA, { publicId: "222222222" }),
    { DB: wrongSideDb.DB },
  );
  assert.equal(wrongSide.status, 404);
  assert.equal((await wrongSide.json()).error, "contact_request_not_found");
  assert.equal(wrongSideDb.requests.size, 1);

  const recipientDb = createDatabase("account-b", [pending]);
  const declined = await worker.fetch(
    makeRequest("/api/v1/contacts/decline", tokenB, { publicId: "111111111" }),
    { DB: recipientDb.DB },
  );
  assert.equal(declined.status, 200);
  assert.deepEqual(await declined.json(), { ok: true, status: "declined" });
  assert.equal(recipientDb.requests.size, 0);
});

test("contact request cancellation and decline reject invalid input, wrong origin and missing sessions", async () => {
  const db = createDatabase("account-a", [
    { requesterUuid: "account-a", recipientUuid: "account-b", status: "pending" },
  ]);
  const invalid = await worker.fetch(
    makeRequest("/api/v1/contacts/cancel", tokenA, { publicId: "not-an-id" }),
    { DB: db.DB },
  );
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, "invalid_public_id");

  const wrongOrigin = new Request(ORIGIN + "/api/v1/contacts/cancel", {
    method: "POST",
    headers: {
      Origin: "https://attacker.example",
      Cookie: SESSION_COOKIE + "=" + tokenA,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ publicId: "222222222" }),
  });
  const deniedOrigin = await worker.fetch(wrongOrigin, { DB: db.DB });
  assert.equal(deniedOrigin.status, 403);
  assert.equal((await deniedOrigin.json()).error, "origin_not_allowed");

  const noSession = await worker.fetch(
    new Request(ORIGIN + "/api/v1/contacts/cancel", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ publicId: "222222222" }),
    }),
    { DB: db.DB },
  );
  assert.equal(noSession.status, 401);
  assert.equal((await noSession.json()).error, "not_authenticated");
  assert.equal(db.requests.size, 1);
});
