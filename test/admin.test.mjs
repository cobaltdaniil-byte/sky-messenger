import test from "node:test";
import assert from "node:assert/strict";
import { handleAdminRequest } from "../.test-build/src/admin.js";

function fakeRequest() {
  return new Request("https://sky.example/api/v1/admin/limits", {
    method: "GET",
    headers: {
      Cookie: "__Host-sky_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      Origin: "https://sky.example",
    },
  });
}

function fakeEnv(role) {
  const account = {
    account_uuid: "account-uuid",
    public_id: "1",
    display_name: "Owner",
    role,
    device_uuid: "device-uuid",
  };
  return {
    DB: {
      prepare(query) {
        assert.match(query, /FROM sessions/);
        return {
          bind() {
            return { async first() { return account; } };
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
    DB: { prepare() { return { bind() { return { async first() { return null; } }; } }; } },
  };
  const response = await handleAdminRequest(request, new URL(request.url), env);
  assert.equal(response?.status, 401);
});

test("admin limits endpoint rejects non-owner accounts", async () => {
  const request = fakeRequest();
  const response = await handleAdminRequest(request, new URL(request.url), fakeEnv("user"));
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
      Cookie: "__Host-sky_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      Origin: "https://evil.example",
    },
  });
  const response = await handleAdminRequest(request, new URL(request.url), fakeEnv("owner"));
  assert.equal(response?.status, 403);
});
