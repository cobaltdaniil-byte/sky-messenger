import test from "node:test";
import assert from "node:assert/strict";
import {
  handleContactsRequest,
  normalizeContactPhone,
} from "../.test-build/src/contacts.js";

const SESSION = "A".repeat(43);
const ACCOUNT = {
  account_uuid: "account-current",
  public_id: "123456789",
  display_name: "Current User",
  role: "user",
  device_uuid: "device-current",
};

function makeDatabase({ runChanges = 1 } = {}) {
  const calls = [];
  return {
    calls,
    prepare(query) {
      const call = { query, values: [] };
      calls.push(call);
      const statement = {
        bind(...values) {
          call.values = values;
          return statement;
        },
        async first() {
          if (query.includes("FROM sessions s INNER JOIN accounts a")) return ACCOUNT;
          if (query.includes("FROM account_phone_discovery")) return null;
          return null;
        },
        async run() {
          return { success: true, meta: { changes: runChanges } };
        },
        async all() {
          return { results: [] };
        },
      };
      return statement;
    },
  };
}

function request(path, method, body) {
  return new Request("https://sky-messenger.test" + path, {
    method,
    headers: {
      Origin: "https://sky-messenger.test",
      Cookie: "__Host-sky_session=" + SESSION,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test("contact phone normalization accepts canonical E.164 and rejects local/ambiguous numbers", () => {
  assert.equal(normalizeContactPhone("+1 (415) 555-2671"), "+14155552671");
  assert.equal(normalizeContactPhone("+447700900123"), "+447700900123");
  assert.equal(normalizeContactPhone("4155552671"), null);
  assert.equal(normalizeContactPhone("+0123456789"), null);
  assert.equal(normalizeContactPhone("+123"), null);
});

test("contact discovery requires same-origin requests", async () => {
  const db = makeDatabase();
  const response = await handleContactsRequest(
    new Request("https://sky-messenger.test/api/v1/contacts/match", {
      method: "POST",
      headers: {
        Origin: "https://attacker.example",
        Cookie: "__Host-sky_session=" + SESSION,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ phoneNumbers: ["+14155552671"] }),
    }),
    new URL("https://sky-messenger.test/api/v1/contacts/match"),
    { DB: db, AUTH_INDEX_SECRET: "test-secret" },
  );
  assert.equal(response?.status, 403);
  assert.equal(db.calls.length, 0);
});

test("contact discovery requires an authenticated registered device", async () => {
  const response = await handleContactsRequest(
    request("/api/v1/contacts/match", "POST", { phoneNumbers: ["+14155552671"] }),
    new URL("https://sky-messenger.test/api/v1/contacts/match"),
    {},
  );
  assert.equal(response?.status, 401);
});

test("phone index is not enabled until server-side ownership verification exists", async () => {
  const db = makeDatabase();
  const response = await handleContactsRequest(
    request("/api/v1/contacts/phone", "POST", {
      phoneNumber: "+14155552671",
      allowDiscovery: true,
    }),
    new URL("https://sky-messenger.test/api/v1/contacts/phone"),
    { DB: db, AUTH_INDEX_SECRET: "test-secret" },
  );
  assert.equal(response?.status, 428);
  const body = await response?.json();
  assert.equal(body.error, "phone_ownership_verification_required");
  assert.equal(body.phoneDiscoveryEnabled, false);
  assert.equal(
    db.calls.some((call) => call.query.includes("INSERT INTO account_phone_discovery")),
    false,
    "unverified phone numbers must not be persisted",
  );
  assert.equal(
    db.calls.some((call) => call.values.includes("+14155552671")),
    false,
    "raw phone numbers must never be written to database statements",
  );
});

test("contact match query only returns opted-in accounts with verified phone ownership", async () => {
  const db = makeDatabase();
  const response = await handleContactsRequest(
    request("/api/v1/contacts/match", "POST", {
      phoneNumbers: ["+14155552671", "+447700900123"],
    }),
    new URL("https://sky-messenger.test/api/v1/contacts/match"),
    { DB: db, AUTH_INDEX_SECRET: "test-secret" },
  );
  assert.equal(response?.status, 200);
  const body = await response?.json();
  assert.equal(body.checkedCount, 2);
  assert.deepEqual(body.matches, []);
  const matchQuery = db.calls.find((call) => call.query.includes("FROM account_phone_discovery indexed"));
  assert.ok(matchQuery);
  assert.match(matchQuery.query, /indexed\.discoverable = 1/);
  assert.match(matchQuery.query, /phone_ownership_verified_at IS NOT NULL/);
  assert.equal(
    db.calls.some((call) => call.values.includes("+14155552671") || call.values.includes("+447700900123")),
    false,
    "only keyed digests, never phone numbers, may be bound to SQL",
  );
});

test("contact lookup is limited to two batches per UTC day", async () => {
  const db = makeDatabase({ runChanges: 0 });
  const response = await handleContactsRequest(
    request("/api/v1/contacts/match", "POST", {
      phoneNumbers: ["+14155552671"],
    }),
    new URL("https://sky-messenger.test/api/v1/contacts/match"),
    { DB: db, AUTH_INDEX_SECRET: "test-secret" },
  );
  assert.equal(response?.status, 429);
  const body = await response?.json();
  assert.equal(body.error, "rate_limited");
  const limitQuery = db.calls.find((call) => call.query.includes("INSERT INTO auth_rate_limits"));
  assert.ok(limitQuery);
  assert.equal(limitQuery.values[1], "contact-match");
  assert.equal(limitQuery.values[3], 2);
});

test("phone discovery status is false when no verified opt-in exists", async () => {
  const db = makeDatabase();
  const response = await handleContactsRequest(
    request("/api/v1/contacts/phone", "GET"),
    new URL("https://sky-messenger.test/api/v1/contacts/phone"),
    { DB: db, AUTH_INDEX_SECRET: "test-secret" },
  );
  assert.equal(response?.status, 200);
  const body = await response?.json();
  assert.equal(body.phoneDiscoveryEnabled, false);
  assert.equal(body.phoneOwnershipVerified, false);
});
