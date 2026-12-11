import test from "node:test";
import assert from "node:assert/strict";
import { handleAdminConsoleRequest } from "../.test-build/src/admin-console.js";

const ownerUuid = "10000000-0000-4000-8000-000000000001";
const targetUuid = "10000000-0000-4000-8000-000000000002";
const adminToken = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const userToken = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

function request(path, method = "GET", body, origin = "https://sky.example") {
  return new Request("https://sky.example" + path, {
    method,
    headers: {
      Cookie: "__Host-sky_admin_session=" + adminToken,
      Origin: origin,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function envFor(role = "owner") {
  const admin = { adminId: ownerUuid, displayName: "Owner", role };
  const target = {
    account_uuid: targetUuid,
    public_id: "123456789",
    role: "user",
    is_verified: 0,
  };
  return {
    DB: {
      prepare(query) {
        const statement = {
          bind() { return statement; },
          async first() {
            if (query.includes("FROM admin_sessions session")) return admin;
            if (query.includes("FROM accounts account")) return target;
            return { count: 0 };
          },
          async all() { return { results: [] }; },
          async run() { return { success: true, meta: { changes: 1 } }; },
        };
        return statement;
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

test("ordinary messenger session cannot access administrator APIs", async () => {
  const req = new Request("https://sky.example/api/v1/admin/console/overview", {
    headers: {
      Cookie: "__Host-sky_session=" + userToken,
      Origin: "https://sky.example",
    },
  });
  const response = await call(req, envFor("owner"));
  assert.equal(response?.status, 401);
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

test("user-facing report endpoint still requires an ordinary user session", async () => {
  const req = new Request("https://sky.example/api/v1/reports", {
    method: "POST",
    headers: {
      Cookie: "__Host-sky_admin_session=" + adminToken,
      Origin: "https://sky.example",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      targetSkyId: "123456789",
      category: "spam",
      details: "Repeated unsolicited messages",
    }),
  });
  const response = await call(req, envFor());
  assert.equal(response?.status, 401);
});

test("owner cannot promote a messenger profile into an administrator identity", async () => {
  const response = await call(
    request("/api/v1/admin/console/users/" + targetUuid, "PATCH", { adminRole: "admin" }),
    envFor("owner"),
  );
  assert.equal(response?.status, 409);
  assert.equal((await response.json()).error, "independent_admin_identity_required");
});
