import test from "node:test";
import assert from "node:assert/strict";
import worker from "../.test-build/src/index.js";

const ORIGIN = "https://sky-messenger.test";
const SESSION_COOKIE = "__Host-sky_session";
const TOKEN = "p".repeat(43);

function createProfileDatabase(options = {}) {
  const account = {
    account_uuid: "account-a",
    public_id: "111111111",
    display_name: "Requester",
    role: "user",
    device_uuid: null,
  };
  const target = {
    account_uuid: "account-b",
    public_id: options.targetPublicId ?? "222222222",
    display_name: "Target User",
    is_verified: 1,
    // These private fields must never be selected or exposed by the profile route.
    phone_number: "+10000000000",
    login_digest: "private-login-digest",
  };
  const queries = [];
  const db = {
    queries,
    async batch(statements) {
      const results = [];
      for (const statement of statements) {
        queries.push(statement.query);
        results.push({ success: true, meta: { changes: 1 } });
      }
      return results;
    },
    prepare(query) {
      return {
        query,
        values: [],
        bind(...values) {
          this.values = values;
          return this;
        },
        async first() {
          queries.push(query);
          if (query.includes("FROM sessions")) return account;
          if (query.includes("SELECT account_uuid, public_id, display_name, is_verified")) {
            if (options.targetIsAdmin && query.includes("FROM admin_principals")) return null;
            if (this.values[0] === account.public_id) return account;
            if (options.targetMissing || this.values[0] !== target.public_id) return null;
            return target;
          }
          if (query.includes("SELECT account_uuid, public_id, display_name")) {
            if (options.targetIsAdmin && query.includes("FROM admin_principals")) return null;
            return options.targetMissing ? null : target;
          }
          if (query.includes("AS blocked_by_me")) {
            return {
              blocked_by_me: options.blockedByMe ? 1 : 0,
              blocked_by_them: options.blockedByThem ? 1 : 0,
              is_contact: options.isContact ? 1 : 0,
            };
          }
          if (query.includes("SELECT conversation.conversation_uuid")) {
            return options.conversationId ? { conversation_uuid: options.conversationId } : null;
          }
          if (query.includes("SELECT 1 AS blocked")) {
            return options.blocked ? { blocked: 1 } : null;
          }
          if (query.includes("SELECT conversation_uuid FROM conversations WHERE direct_key")) {
            return options.conversationId ? { conversation_uuid: options.conversationId } : { conversation_uuid: "conversation-new" };
          }
          return null;
        },
        async run() {
          queries.push(query);
          if (query.includes("INSERT INTO auth_rate_limits")) return { success: true, meta: { changes: 1 } };
          return { success: true, meta: { changes: 1 } };
        },
        async all() {
          queries.push(query);
          return { results: [] };
        },
      };
    },
  };
  return db;
}

function request(path, method = "GET", body) {
  return new Request(ORIGIN + path, {
    method,
    headers: {
      Origin: ORIGIN,
      Cookie: SESSION_COOKIE + "=" + TOKEN,
      "Content-Type": "application/json",
      "CF-Connecting-IP": "203.0.113.30",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const env = (db) => ({ DB: db });

test("public contact profile exposes only display name, SKY ID and public relationship flags", async () => {
  const db = createProfileDatabase({ isContact: true, conversationId: "conversation-existing" });
  const response = await worker.fetch(request("/api/v1/contacts/profile?publicId=222222222"), env(db));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.profile, {
    publicId: "222222222",
    displayName: "Target User",
    verified: true,
    isContact: true,
    blockedByMe: false,
    blockedByThem: false,
    conversationId: "conversation-existing",
  });
  assert.equal(JSON.stringify(body).includes("+10000000000"), false);
  assert.equal(JSON.stringify(body).includes("private-login-digest"), false);
  assert.equal(db.queries.some((query) => query.includes("phone_number") || query.includes("login_digest")), false);
});


test("public profile lookup accepts the new nine-digit SKY ID assigned by admin", async () => {
  const db = createProfileDatabase({ targetPublicId: "999999999" });
  const response = await worker.fetch(
    request("/api/v1/contacts/profile?publicId=999999999"),
    env(db),
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.profile.publicId, "999999999");
  assert.equal(body.profile.displayName, "Target User");
});

test("administrative identities are not discoverable as messenger contacts or direct chats", async () => {
  const profileDb = createProfileDatabase({ targetIsAdmin: true });
  const profile = await worker.fetch(
    request("/api/v1/contacts/profile?publicId=222222222"),
    env(profileDb),
  );
  assert.equal(profile.status, 404);
  assert.equal((await profile.json()).error, "account_not_found");
  assert.equal(
    profileDb.queries.some((query) => query.includes("FROM admin_principals")),
    true,
  );

  const openDb = createProfileDatabase({ targetIsAdmin: true });
  const opened = await worker.fetch(
    request("/api/v1/contacts/open", "POST", { publicId: "222222222" }),
    env(openDb),
  );
  assert.equal(opened.status, 404);
  assert.equal((await opened.json()).error, "account_not_found");
  assert.equal(openDb.queries.some((query) => query.includes("INSERT INTO conversations")), false);
});

test("profile lookup rejects self, unknown and malformed SKY IDs", async () => {
  const db = createProfileDatabase({ targetMissing: true });
  const unknown = await worker.fetch(request("/api/v1/contacts/profile?publicId=222222222"), env(db));
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error, "account_not_found");

  const malformed = await worker.fetch(request("/api/v1/contacts/profile?publicId=not-an-id"), env(db));
  assert.equal(malformed.status, 400);

  const self = await worker.fetch(request("/api/v1/contacts/profile?publicId=111111111"), env(db));
  assert.equal(self.status, 400);
  assert.equal((await self.json()).error, "self_contact");
});

test("opening a profile creates one direct conversation and admits both accounts", async () => {
  const db = createProfileDatabase({ conversationId: "conversation-new" });
  const response = await worker.fetch(
    request("/api/v1/contacts/open", "POST", { publicId: "222222222" }),
    env(db),
  );
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), {
    ok: true,
    conversationId: "conversation-new",
    profile: { publicId: "222222222", displayName: "Target User" },
  });
  assert.equal(db.queries.some((query) => query.includes("INSERT INTO conversations")), true);
  assert.equal(db.queries.filter((query) => query.includes("INSERT OR IGNORE INTO conversation_members")).length, 2);
});

test("a block on either side prevents creating a direct conversation", async () => {
  const db = createProfileDatabase({ blocked: true });
  const response = await worker.fetch(
    request("/api/v1/contacts/open", "POST", { publicId: "222222222" }),
    env(db),
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "contact_blocked");
  assert.equal(db.queries.some((query) => query.includes("INSERT INTO conversations")), false);
});
