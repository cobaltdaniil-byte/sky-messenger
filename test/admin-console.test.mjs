import test from "node:test";
import assert from "node:assert/strict";
import { handleAdminConsoleRequest } from "../.test-build/src/admin-console.js";

const ownerUuid = "10000000-0000-4000-8000-000000000001";
const targetUuid = "10000000-0000-4000-8000-000000000002";

function request(path, method = "GET", body, origin = "https://sky.example") {
  return new Request("https://sky.example" + path, {
    method,
    headers: {
      Cookie: " __Host-sky_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      Origin: origin,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function envFor(role = "owner") {
  const account = {
    account_uuid: ownerUuid,
    public_id: "1",
    display_name: "Owner",
    role,
    device_uuid: "20000000-0000-4000-8000-000000000001",
  };
  return {
    DB: {
      prepare(query) {
        return {
          bind() {
            return {
              async first() {
                if (query.includes("FROM sessions")) return account;
                return { count: 0 };
              },
              async all() { return { results: [] }; },
              async run() { return { success: true, meta: { changes: 1 } }; },
            };
          },
        };
      },
    },
  };
}

async function call(req, env) {
  return handleAdminConsoleRequest(req, new URL(req.url), env);
}

test("admin console rejects missing authentication", async () => {
  const req = new Request("https://sky.example/api/v1/admin/console/overview");
  const response = await call(req, envFor());
  assert.equal(response?.status, 401);
});

test("admin console rejects a foreign Origin", async () => {
  const response = await call(
    request("/api/v1/admin/console/overview", "GET", undefined, "https://evil.example"),
    envFor(),
  );
  assert.equal(response?.status, 403);
});

test("ordinary users cannot access admin console data", async () => {
  const response = await call(request("/api/v1/admin/console/overview"), envFor("user"));
  assert.equal(response?.status, 403);
});

test("support can read users but cannot change account restrictions", async () => {
  const list = await call(request("/api/v1/admin/console/users"), envFor("support"));
  assert.equal(list?.status, 200);
  const patch = await call(
    request("/api/v1/admin/console/users/" + targetUuid, "PATCH", {
      status: "banned",
      reason: "abuse",
    }),
    envFor("support"),
  );
  assert.equal(patch?.status, 403);
});

test("moderators can review reports but cannot change SKY IDs", async () => {
  const patch = await call(
    request("/api/v1/admin/console/users/" + targetUuid, "PATCH", { skyId: "987654321" }),
    envFor("moderator"),
  );
  assert.equal(patch?.status, 403);
});

test("owner overview returns administrative counts without message content", async () => {
  const response = await call(request("/api/v1/admin/console/overview"), envFor("owner"));
  assert.equal(response?.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.stats.accounts, 0);
  assert.equal(payload.stats.openReports, 0);
  assert.equal("messages" in payload, false);
});

test("user-facing report endpoint requires an authenticated account", async () => {
  const req = new Request("https://sky.example/api/v1/reports", {
    method: "POST",
    headers: { Origin: "https://sky.example", "Content-Type": "application/json" },
    body: JSON.stringify({
      targetSkyId: "123456789",
      category: "spam",
      details: "Repeated unsolicited messages",
    }),
  });
  const response = await call(req, envFor());
  assert.equal(response?.status, 401);
});
