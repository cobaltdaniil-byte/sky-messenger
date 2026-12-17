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

function envFor(role = "owner", targetAdminRole = "moderator", actorId = ownerUuid) {
  const admin = { adminId: actorId, displayName: "Owner", role };
  const target = {
    account_uuid: targetUuid,
    public_id: "123456789",
    role: "user",
    is_verified: 0,
  };
  const targetAdmin = {
    admin_id: targetUuid,
    display_name: "Separate Admin",
    role: targetAdminRole,
    disabled_at: null,
  };
  const queries = [];
  const writes = [];
  const env = {
    AUTH_INDEX_SECRET: "test-admin-index-secret",
    DB: {
      prepare(query) {
        queries.push(query);
        let values = [];
        const statement = {
          bind(...args) { values = args; return statement; },
          async first() {
            if (query.includes("SELECT opaque_user_identifier") && query.includes("FROM admin_principals")) {
              return { opaque_user_identifier: ownerUuid };
            }
            if (query.includes("FROM admin_sessions session")) return admin;
            if (query.includes("SELECT admin_id, display_name, role, disabled_at")) return targetAdmin;
            if (query.includes("FROM accounts account")) return target;
            if (query.includes("SELECT 1 AS present FROM admin_principals")) return null;
            if (query.includes("SELECT 1 AS present FROM admin_registration_invites")) return null;
            return { count: 0 };
          },
          async all() { return { results: [] }; },
          async run() { writes.push({ query, values }); return { success: true, meta: { changes: 1 } }; },
        };
        return statement;
      },
    },
  };
  env.queries = queries;
  env.writes = writes;
  return env;
}

async function call(req, env) {
  return handleAdminConsoleRequest(req, new URL(req.url), env);
}

test("independent administrator bot creation uses the owner shadow only for the legacy account FK", async () => {
  const env = envFor("admin", "moderator", targetUuid);
  const response = await call(
    request("/api/v1/admin/console/bots", "POST", {
      name: "SKY Helper",
      description: "Test bot",
      commands: ["start", "help"],
      permissions: ["messages:read", "messages:send"],
    }),
    env,
  );
  assert.equal(response?.status, 201);
  const payload = await response.json();
  assert.equal(payload.bot.status, "disabled");
  assert.match(payload.token, /^[A-Za-z0-9_-]{43}$/u);
  const insert = env.writes.find(({ query }) => query.includes("INSERT INTO managed_bots"));
  assert.ok(insert, "managed bot record must be inserted");
  assert.equal(insert.values[8], ownerUuid,
    "legacy created_by_account_uuid must reference the preserved owner account shadow");
  assert.equal(insert.values[9], targetUuid,
    "created_by_admin_id must record the independent admin who actually created the bot");
  assert.ok(env.queries.some((query) =>
    query.includes("SELECT opaque_user_identifier") &&
    query.includes("role = 'owner'") &&
    query.includes("disabled_at IS NULL"),
  ));
});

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

test("admin reports list uses a PostgreSQL-typable empty status filter", async () => {
  const env = envFor("owner");
  const response = await call(request("/api/v1/admin/console/reports"), env);
  assert.equal(response?.status, 200);
  const query = env.queries.find((sql) => sql.includes("FROM abuse_reports report"));
  assert.ok(query, "the reports query must be executed");
  assert.match(query, /COALESCE\(\?, ''\) = '' OR report\.status = \?/u);
  assert.doesNotMatch(query, /\?\s+IS\s+NULL/u,
    "PostgreSQL must be able to infer the first parameter type");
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


test("user reports cannot target a legacy admin shadow by its former SKY ID", async () => {
  let writes = 0;
  let targetLookup = "";
  const reporter = {
    account_uuid: "20000000-0000-4000-8000-000000000001",
    public_id: "223456789",
    display_name: "Reporter",
    role: "user",
    device_uuid: null,
  };
  const env = {
    DB: {
      prepare(query) {
        const statement = {
          bind() { return statement; },
          async first() {
            if (query.includes("FROM sessions s INNER JOIN accounts a")) return reporter;
            if (query.includes("FROM accounts account") && query.includes("public_id")) {
              targetLookup = query;
              return null;
            }
            return null;
          },
          async run() { writes += 1; return { success: true, meta: { changes: 1 } }; },
          async all() { return { results: [] }; },
        };
        return statement;
      },
    },
  };
  const req = new Request("https://sky.example/api/v1/reports", {
    method: "POST",
    headers: {
      Cookie: "__Host-sky_session=" + userToken,
      Origin: "https://sky.example",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      targetSkyId: "123456789",
      category: "spam",
      details: "This account should not be reportable as a messenger user.",
    }),
  });
  const response = await call(req, env);
  assert.equal(response?.status, 404);
  assert.equal((await response.json()).error, "target_not_found");
  assert.match(targetLookup, /FROM admin_principals/u);
  assert.equal(writes, 0);
});


test("only owner can create a separate admin invitation and it does not touch messenger accounts", async () => {
  const env = envFor("owner");
  const response = await call(
    request("/api/v1/admin/console/admin-invitations", "POST", {
      displayName: "New Moderator",
      login: "new-moderator",
      role: "moderator",
    }),
    env,
  );
  assert.equal(response?.status, 201);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.invitation.displayName, "New Moderator");
  assert.equal(payload.invitation.role, "moderator");
  assert.equal(new URL(payload.invitation.registrationUrl).pathname, "/admin/register");
  const fragment = new URLSearchParams(new URL(payload.invitation.registrationUrl).hash.slice(1));
  assert.ok(fragment.get("token"));
  assert.equal(fragment.get("login"), "new-moderator");
  assert.equal(
    env.queries.some((query) => /INSERT INTO (accounts|sessions|account_devices|mls_)/u.test(query)),
    false,
  );
});

test("non-owner administrators cannot create role invitations", async () => {
  const response = await call(
    request("/api/v1/admin/console/admin-invitations", "POST", {
      displayName: "Support",
      login: "support-user",
      role: "support",
    }),
    envFor("support"),
  );
  assert.equal(response?.status, 403);
  assert.equal((await response.json()).error, "permission_denied");
});

test("admin invitations cannot create another owner", async () => {
  const response = await call(
    request("/api/v1/admin/console/admin-invitations", "POST", {
      displayName: "Second Owner",
      login: "second-owner",
      role: "owner",
    }),
    envFor("owner"),
  );
  assert.equal(response?.status, 400);
  assert.equal((await response.json()).error, "invalid_invitation");
});

test("owner can list and revoke a pending independent admin invitation", async () => {
  const list = await call(request("/api/v1/admin/console/admin-invitations"), envFor("owner"));
  assert.equal(list?.status, 200);
  const payload = await list.json();
  assert.deepEqual(payload.administrators, []);
  assert.deepEqual(payload.invitations, []);

  const revoke = await call(
    request("/api/v1/admin/console/admin-invitations/" + targetUuid, "DELETE"),
    envFor("owner"),
  );
  assert.equal(revoke?.status, 200);
  assert.equal((await revoke.json()).revoked, true);
});

test("owner can change the role of an independent admin principal", async () => {
  const response = await call(
    request("/api/v1/admin/console/admin-principals/" + targetUuid, "PATCH", {
      role: "support",
    }),
    envFor("owner", "moderator"),
  );
  assert.equal(response?.status, 200);
  const payload = await response.json();
  assert.equal(payload.admin.id, targetUuid);
  assert.equal(payload.admin.role, "support");
});

test("disabling a separate administrator revokes its active admin sessions", async () => {
  const queries = [];
  const env = envFor("owner", "admin");
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (query) => {
    queries.push(query);
    return originalPrepare(query);
  };
  const response = await call(
    request("/api/v1/admin/console/admin-principals/" + targetUuid, "PATCH", {
      disabled: true,
    }),
    env,
  );
  assert.equal(response?.status, 200);
  assert.equal((await response.json()).admin.disabledAt !== null, true);
  assert.ok(queries.some((query) => query.includes("DELETE FROM admin_sessions WHERE admin_id = ?")));
});

test("owner cannot disable its own administrative identity", async () => {
  const response = await call(
    request("/api/v1/admin/console/admin-principals/" + ownerUuid, "PATCH", {
      disabled: true,
    }),
    envFor("owner"),
  );
  assert.equal(response?.status, 409);
  assert.equal((await response.json()).error, "cannot_manage_self");
});

test("owner cannot change the owner's unique role", async () => {
  const response = await call(
    request("/api/v1/admin/console/admin-principals/" + targetUuid, "PATCH", {
      role: "support",
    }),
    envFor("owner", "owner"),
  );
  assert.equal(response?.status, 403);
  assert.equal((await response.json()).error, "owner_protected");
});
