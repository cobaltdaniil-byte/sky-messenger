import test from "node:test";
import assert from "node:assert/strict";
import { handleMessagingRequest } from "../.test-build/src/messaging.js";

const SESSION = "A".repeat(43);
const CONVERSATION_ID = "123e4567-e89b-42d3-a456-426614174000";
const MESSAGE_ID = "123e4567-e89b-42d3-a456-426614174001";
const SENDER_ACCOUNT = "account-sender";
const RECIPIENT_ACCOUNT = "account-recipient";

function makeDb({ deviceId = "123e4567-e89b-42d3-a456-426614174002", receipt = {
  sender_uuid: SENDER_ACCOUNT,
  message_uuid: MESSAGE_ID,
  delivered_at: null,
}, updateChanges = 1 } = {}) {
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
          if (query.includes("FROM sessions s INNER JOIN accounts a")) {
            return {
              account_uuid: RECIPIENT_ACCOUNT,
              public_id: "123456789",
              display_name: "Recipient",
              role: "user",
              device_uuid: deviceId,
            };
          }
          if (query.includes("FROM conversation_members")) return { ok: 1 };
          if (query.includes("FROM encrypted_messages message")) return receipt;
          return null;
        },
        async run() {
          return { success: true, meta: { changes: updateChanges } };
        },
        async all() {
          return { results: [] };
        },
      };
      return statement;
    },
  };
}

function makeRequest(method = "POST") {
  const url = "https://sky-messenger.test/api/v1/conversations/" +
    CONVERSATION_ID + "/messages/" + MESSAGE_ID + "/delivered";
  return new Request(url, {
    method,
    headers: {
      Origin: "https://sky-messenger.test",
      Cookie: "__Host-sky_session=" + SESSION,
      "Content-Type": "application/json",
    },
    body: method === "POST" ? "{}" : undefined,
  });
}

async function callReceipt(db, method = "POST") {
  const request = makeRequest(method);
  return handleMessagingRequest(request, new URL(request.url), { DB: db });
}

test("registered recipient device acknowledges one message and emits an idempotent receipt write", async () => {
  const db = makeDb();
  const response = await callReceipt(db);
  assert.equal(response?.status, 200);
  assert.ok(response);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(typeof body.deliveredAt, "number");
  assert.equal(body.duplicate, false);
  const update = db.calls.find((call) => call.query.includes("UPDATE message_receipts"));
  assert.ok(update);
  assert.match(update.query, /AND delivered_at IS NULL/);
  assert.deepEqual(update.values.slice(1), [MESSAGE_ID, RECIPIENT_ACCOUNT]);
});

test("duplicate device delivery acknowledgement does not create another receipt change", async () => {
  const db = makeDb({
    receipt: { sender_uuid: SENDER_ACCOUNT, message_uuid: MESSAGE_ID, delivered_at: 1_800_000_000_000 },
    updateChanges: 0,
  });
  const response = await callReceipt(db);
  assert.equal(response?.status, 200);
  const body = await response?.json();
  assert.equal(body.duplicate, true);
  assert.equal(body.deliveredAt, 1_800_000_000_000);
});

test("unregistered device cannot acknowledge message delivery", async () => {
  const db = makeDb({ deviceId: null });
  const response = await callReceipt(db);
  assert.equal(response?.status, 409);
  assert.equal((await response?.json()).error, "registered_device_required");
  assert.equal(db.calls.some((call) => call.query.includes("UPDATE message_receipts")), false);
});

test("account without a recipient receipt cannot acknowledge someone else's message", async () => {
  const db = makeDb({ receipt: null });
  const response = await callReceipt(db);
  assert.equal(response?.status, 404);
  assert.equal((await response?.json()).error, "message_not_for_recipient");
});

test("delivery acknowledgement rejects unsupported methods", async () => {
  const db = makeDb();
  const response = await callReceipt(db, "GET");
  assert.equal(response?.status, 405);
});
