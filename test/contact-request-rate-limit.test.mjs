import test from "node:test";
import assert from "node:assert/strict";
import worker from "../.test-build/src/index.js";

const ORIGIN = "https://sky-messenger.test";
const SESSION_COOKIE = "__Host-sky_session";
const TOKEN = "r".repeat(43);

function createRateLimitDatabase(options = {}) {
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
                if (query.includes("FROM accounts") && query.includes("WHERE public_id = ?")) {
                  accountLookups += 1;
                  return { account_uuid: "target-account" };
                }
                return null;
              },
              async run() {
                if (query.includes("DELETE FROM auth_rate_limits")) {
                  if (options.failCleanup) throw new Error("cleanup temporarily unavailable");
                  return { meta: { changes: 0 } };
                }
                if (query.includes("INSERT INTO auth_rate_limits")) {
                  const [subjectHash, action, windowStart, maximum] = values;
                  const key = [subjectHash, action, windowStart].join(":");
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

test("contact requests are rate limited per authenticated account, regardless of proxy IP", async () => {
  const db = createRateLimitDatabase();
  const env = { DB: db.DB };

  for (let attempt = 0; attempt < 20; attempt += 1) {
    const ip = attempt % 2 === 0 ? "203.0.113.10" : "203.0.113.11";
    const response = await worker.fetch(requestFrom(ip), env);
    assert.equal(response.status, 201, "request " + (attempt + 1));
  }

  const limited = await worker.fetch(requestFrom("203.0.113.12"), env);
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, "rate_limited");

  // The rejected request is stopped before account lookup and DB insert.
  assert.equal(db.accountLookups, 20);
  assert.equal(db.insertedRequests, 20);
});

test("authenticated contact requests do not depend on the IP hashing secret", async () => {
  const db = createRateLimitDatabase();
  const response = await worker.fetch(requestFrom("203.0.113.12"), { DB: db.DB });
  assert.equal(response.status, 201);
  assert.equal(db.accountLookups, 1);
  assert.equal(db.insertedRequests, 1);
});

test("hourly rate-limit cleanup failure does not block contact requests", async () => {
  const db = createRateLimitDatabase({ failCleanup: true });
  const originalNow = Date.now;
  Date.now = () => 1_800_000_000_000; // exact UTC hour boundary
  try {
    const response = await worker.fetch(requestFrom("203.0.113.44"), { DB: db.DB });
    assert.equal(response.status, 201);
    assert.equal(db.accountLookups, 1);
    assert.equal(db.insertedRequests, 1);
  } finally {
    Date.now = originalNow;
  }
});
