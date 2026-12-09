import test from "node:test";
import assert from "node:assert/strict";
import { LiveEventsDurableObject, publishLiveEvent, publishLiveEventToDevices } from "../.test-build/src/live-events.js";

class FakeSocket {
  constructor(readyState = 1) {
    this.readyState = readyState;
    this.sent = [];
    this.closed = null;
  }
  send(value) {
    this.sent.push(value);
  }
  close(code, reason) {
    this.closed = { code, reason };
    this.readyState = 3;
  }
}

test("device Durable Object fans out only validated invalidation events to open sockets", async () => {
  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = { OPEN: 1 };

  try {
    const first = new FakeSocket(1);
    const second = new FakeSocket(1);
    const closed = new FakeSocket(3);
    const state = {
      accepted: [],
      acceptWebSocket(socket, tags) {
        this.accepted.push({ socket, tags });
      },
      getWebSockets(tag) {
        assert.equal(tag, "sky-live");
        return [first, second, closed];
      },
    };
    const durableObject = new LiveEventsDurableObject(state, {});
    const response = await durableObject.fetch(new Request("https://sky-live.internal/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "message.created",
        conversationId: "123e4567-e89b-42d3-a456-426614174000",
        createdAt: 123,
      }),
    }));

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, delivered: 2 });
    assert.equal(first.sent.length, 1);
    assert.equal(second.sent.length, 1);
    assert.equal(closed.sent.length, 0);
    assert.deepEqual(JSON.parse(first.sent[0]), {
      type: "message.created",
      conversationId: "123e4567-e89b-42d3-a456-426614174000",
      createdAt: 123,
    });
  } finally {
    if (originalWebSocket === undefined) delete globalThis.WebSocket;
    else globalThis.WebSocket = originalWebSocket;
  }
});

test("account-wide invalidation events do not need a conversation ID", async () => {
  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = { OPEN: 1 };

  try {
    const socket = new FakeSocket(1);
    const durableObject = new LiveEventsDurableObject({
      acceptWebSocket() {},
      getWebSockets: () => [socket],
    }, {});
    const response = await durableObject.fetch(new Request("https://sky-live.internal/publish", {
      method: "POST",
      body: JSON.stringify({
        type: "conversation.changed",
        conversationId: null,
        createdAt: 456,
      }),
    }));

    assert.equal(response.status, 200);
    assert.equal(JSON.parse(socket.sent[0]).conversationId, null);
  } finally {
    if (originalWebSocket === undefined) delete globalThis.WebSocket;
    else globalThis.WebSocket = originalWebSocket;
  }
});

test("Durable Object rejects malformed live events", async () => {
  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = { OPEN: 1 };

  try {
    const durableObject = new LiveEventsDurableObject({
      acceptWebSocket() {},
      getWebSockets: () => [],
    }, {});
    const response = await durableObject.fetch(new Request("https://sky-live.internal/publish", {
      method: "POST",
      body: JSON.stringify({ type: "message.created", conversationId: "bad", createdAt: 1 }),
    }));
    assert.equal(response.status, 400);
  } finally {
    if (originalWebSocket === undefined) delete globalThis.WebSocket;
    else globalThis.WebSocket = originalWebSocket;
  }
});

test("publishLiveEvent deduplicates accounts and routes events to active device rooms", async () => {
  const calls = [];
  const env = {
    DB: {
      prepare(query) {
        assert.match(query, /FROM account_devices/);
        assert.match(query, /INNER JOIN sessions/);
        assert.match(query, /session\.expires_at > \?/);
        return {
          bind(accountUuid) {
            return {
              async all() {
                return { results: [{ device_uuid: "device-" + accountUuid }] };
              },
            };
          },
        };
      },
    },
    LIVE_EVENTS: {
      idFromName(name) {
        return name;
      },
      get(id) {
        return {
          async fetch(request) {
            calls.push({ id, event: await request.json() });
            return new Response(JSON.stringify({ ok: true, delivered: 1 }));
          },
        };
      },
    },
  };
  const event = {
    type: "conversation.changed",
    conversationId: "123e4567-e89b-42d3-a456-426614174000",
    createdAt: 789,
  };

  await publishLiveEvent(env, ["account-a", "account-a", "account-b"], event);
  assert.deepEqual(
    calls.map((call) => call.id).sort(),
    ["account-a:device-account-a", "account-b:device-account-b"],
  );
  assert.deepEqual(calls[0].event, event);
});

test("publishLiveEventToDevices targets only the explicitly selected account devices", async () => {
  const calls = [];
  const env = {
    DB: {
      prepare(query) {
        assert.match(query, /INNER JOIN sessions/);
        assert.match(query, /device\.device_uuid = \?/);
        return {
          bind() {
            return {
              async first() {
                return { active: 1 };
              },
            };
          },
        };
      },
    },
    LIVE_EVENTS: {
      idFromName(name) {
        return name;
      },
      get(id) {
        return {
          async fetch(request) {
            calls.push({ id, event: await request.json() });
            return new Response("ok");
          },
        };
      },
    },
  };
  const event = {
    type: "message.created",
    conversationId: "123e4567-e89b-42d3-a456-426614174000",
    createdAt: 900,
  };

  await publishLiveEventToDevices(env, [
    { accountUuid: "account-a", deviceId: "joined-device" },
    { accountUuid: "account-a", deviceId: "joined-device" },
  ], event);

  assert.deepEqual(calls.map((call) => call.id), ["account-a:joined-device"]);
  assert.deepEqual(calls[0].event, event);
});

test("publishLiveEventToDevices suppresses events for revoked or expired sessions", async () => {
  let published = 0;
  const env = {
    DB: {
      prepare() {
        return {
          bind() {
            return {
              async first() {
                return null;
              },
            };
          },
        };
      },
    },
    LIVE_EVENTS: {
      idFromName(name) {
        return name;
      },
      get() {
        return {
          async fetch() {
            published += 1;
            return new Response("ok");
          },
        };
      },
    },
  };

  await publishLiveEventToDevices(env, [
    { accountUuid: "account-a", deviceId: "revoked-device" },
  ], {
    type: "conversation.changed",
    conversationId: null,
    createdAt: 901,
  });
  assert.equal(published, 0);
});
