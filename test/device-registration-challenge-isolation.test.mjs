import test from "node:test";
import assert from "node:assert/strict";
import worker from "../.test-build/src/index.js";

const account = {
  account_uuid: "account-uuid",
  public_id: "123456789",
  display_name: "Test account",
  role: "user",
  device_uuid: null,
};

function makeDatabase() {
  const challenges = new Map();
  const statements = [];
  return {
    challenges,
    statements,
    prepare(sql) {
      return {
        bind(...values) {
          statements.push({ sql, values });
          return {
            async first() {
              if (sql.includes("FROM sessions s INNER JOIN accounts a")) return account;
              throw new Error("Unexpected first() query in challenge test: " + sql);
            },
            async run() {
              if (/DELETE FROM device_registration_challenges WHERE expires_at <= \?/u.test(sql)) {
                let changes = 0;
                for (const [hash, row] of challenges) {
                  if (row.expires_at <= values[0]) {
                    challenges.delete(hash);
                    changes += 1;
                  }
                }
                return { success: true, meta: { changes } };
              }
              if (/INSERT INTO device_registration_challenges/u.test(sql)) {
                const [hash, accountUuid, challenge, createdAt, expiresAt] = values;
                if (challenges.has(hash)) throw new Error("duplicate challenge hash");
                challenges.set(hash, { account_uuid: accountUuid, challenge, created_at: createdAt, expires_at: expiresAt });
                return { success: true, meta: { changes: 1 } };
              }
              throw new Error("Unexpected run() query in challenge test: " + sql);
            },
          };
        },
      };
    },
  };
}

function request(sessionToken) {
  return new Request("https://sky-messenger.test/api/v1/devices/challenge", {
    method: "POST",
    headers: {
      Cookie: "__Host-sky_session=" + sessionToken,
      Origin: "https://sky-messenger.test",
    },
  });
}

test("two installations can obtain registration challenges concurrently without invalidating each other", async () => {
  const DB = makeDatabase();
  const env = { DB };
  const first = await worker.fetch(request("A".repeat(43)), env);
  assert.equal(first.status, 200);
  const firstBody = await first.json();

  const second = await worker.fetch(request("B".repeat(43)), env);
  assert.equal(second.status, 200);
  const secondBody = await second.json();

  assert.notEqual(firstBody.challenge, secondBody.challenge);
  assert.equal(DB.challenges.size, 2);
  assert.ok([...DB.challenges.values()].some((row) => row.challenge === firstBody.challenge));
  assert.ok([...DB.challenges.values()].some((row) => row.challenge === secondBody.challenge));

  const cleanup = DB.statements.find((entry) => /DELETE FROM device_registration_challenges/u.test(entry.sql));
  assert.ok(cleanup);
  assert.doesNotMatch(cleanup.sql, /account_uuid\s*=/u, "challenge cleanup must not delete another installation's active challenge");
});
