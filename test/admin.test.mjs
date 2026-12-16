import test from "node:test";
import assert from "node:assert/strict";
import { handleAdminRequest } from "../.test-build/src/admin.js";

const adminToken = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function fakeRequest(cookie = "__Host-sky_admin_session=" + adminToken) {
  return new Request("https://sky.example/api/v1/admin/limits", {
    method: "GET",
    headers: {
      Cookie: cookie,
      Origin: "https://sky.example",
    },
  });
}

function fakeEnv(role) {
  const admin = {
    adminId: "admin-uuid",
    displayName: "Owner",
    role,
  };
  return {
    DB: {
      prepare(query) {
        return {
          bind() {
            return {
              async first() {
                if (query.includes("FROM admin_sessions session")) return admin;
                return null;
              },
              async run() { return { success: true, meta: { changes: 1 } }; },
            };
          },
        };
      },
    },
  };
}

test("admin limits endpoint rejects unauthenticated sessions", async () => {
  const request = new Request("https://sky.example/api/v1/admin/limits", {
    headers: { Origin: "https://sky.example" },
  });
  const env = {
    DB: { prepare() { return { bind() { return { async first() { return null; }, async run() { return { success: true, meta: { changes: 0 } }; } }; } }; } },
  };
  const response = await handleAdminRequest(request, new URL(request.url), env);
  assert.equal(response?.status, 401);
});

test("messenger session cannot authorize admin limits", async () => {
  const request = fakeRequest("__Host-sky_session=BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB");
  const response = await handleAdminRequest(request, new URL(request.url), fakeEnv("owner"));
  assert.equal(response?.status, 401);
});

test("admin limits endpoint rejects non-owner administrators", async () => {
  const request = fakeRequest();
  const response = await handleAdminRequest(request, new URL(request.url), fakeEnv("admin"));
  assert.equal(response?.status, 403);
});

test("admin limits endpoint returns configured limits without inventing usage", async () => {
  const request = fakeRequest();
  const env = {
    ...fakeEnv("owner"),
    CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    CLOUDFLARE_PLAN: "free",
  };
  const response = await handleAdminRequest(request, new URL(request.url), env);
  assert.equal(response?.status, 200);
  const body = await response.json();
  assert.equal(body.analyticsConnected, false);
  assert.equal(body.plan, "free");
  const reads = body.metrics.find((item) => item.key === "d1_rows_read");
  assert.equal(reads.limit, 5_000_000);
  assert.equal(reads.used, null);
  assert.equal(reads.remaining, null);
  const databaseCount = body.metrics.find((item) => item.key === "d1_databases");
  assert.equal(databaseCount.limit, 10);
  assert.equal(databaseCount.limitKind, "hard");
  const d1Queries = body.metrics.find((item) => item.key === "d1_queries_per_invocation");
  assert.equal(d1Queries.limit, 50);
  assert.equal(d1Queries.status, "ready");
});

test("admin limits endpoint blocks a foreign Origin", async () => {
  const request = new Request("https://sky.example/api/v1/admin/limits", {
    headers: {
      Cookie: "__Host-sky_admin_session=" + adminToken,
      Origin: "https://evil.example",
    },
  });
  const response = await handleAdminRequest(request, new URL(request.url), fakeEnv("owner"));
  assert.equal(response?.status, 403);
});
