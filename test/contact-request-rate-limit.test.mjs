import test from "node:test";
import assert from "node:assert/strict";
import worker from "../.test-build/src/index.js";

const ORIGIN = "https://sky-messenger.test";
const SESSION_COOKIE = "__Host-sky_session";
const TOKEN = "r".repeat(43);

function createRateLimitDatabase() {
  const buckets = new Map();
  let accountLookups = 0;
  let insertedRequests = 0;
  const account = {
    account_uuid: "requester-account",
    public_id: "111111111",
    display_name: "Requester",
    device_uuid: null,
  };

  return {
    get accountLookups() { return accountLookups; },
    get insertedRequests() { return insertedRequests; },
    DB: {
      prepare(query) {
        return {
          bind(...values) {
            return {
              async first() {
                if (query.includes("FROM sessions")) return account;
                if (query.includes("SELECT account_uuid FROM accounts WHERE public_id = ?")) {
                  accountLookups += 1;
                  return { account_uuid: "target-account" };
                }
                return null;
              },
              async run() {
                if (query.includes("INSERT INTO auth_rate_limits")) {
                  const [subjectHash, windowStart, maximum] = values;
                  const key = [subjectHash, "contact-request", windowStart].join(":");
                  const hits = buckets.get(key) ?? 0;
                  if (hits >= maximum) return { meta: { changes: 0 } };
                  buckets.set(key, hits + 1);
                  return { meta: { changes: 1 } };
                }
                if (query.includes("INSERT INTO contact_requests")) {
                  insertedRequests += 1;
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

function requestFrom(ip) {
  return new Request(ORIGIN + "/api/v1/contacts/request", {
    method: "POST",
    headers: {
      Origin: ORIGIN,
      Cookie: SESSION_COOKIE + "=" + TOKEN,
      "Content-Type": "application/json",
      "CF-Connecting-IP": ip,
    },
    body: JSON.stringify({ publicId: "222222222" }),
  });
}

test("contact requests are rate limited per client IP before looking up another Sky ID", async () => {
  const db = createRateLimitDatabase();
  const env = { DB: db.DB, AUTH_INDEX_SECRET: "contact-rate-limit-test-secret" };

  for (let attempt = 0; attempt < 20; attempt += 1) {
    const response = await worker.fetch(requestFrom("203.0.113.10"), env);
    assert.equal(response.status, 201, "request " + (attempt + 1));
  }

  const limited = await worker.fetch(requestFrom("203.0.113.10"), env);
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, "rate_limited");

  // The rejected request is stopped before account lookup and DB insert.
  assert.equal(db.accountLookups, 20);
  assert.equal(db.insertedRequests, 20);

  // A different source IP has a separate keyed bucket.
  const otherIp = await worker.fetch(requestFrom("203.0.113.11"), env);
  assert.equal(otherIp.status, 201);
  assert.equal(db.accountLookups, 21);
  assert.equal(db.insertedRequests, 21);
});

test("contact requests fail closed when the keyed rate-limit secret is unavailable", async () => {
  const db = createRateLimitDatabase();
  const response = await worker.fetch(requestFrom("203.0.113.12"), { DB: db.DB });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "rate_limit_unavailable");
  assert.equal(db.accountLookups, 0);
  assert.equal(db.insertedRequests, 0);
});
