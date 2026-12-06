import test from "node:test";
import assert from "node:assert/strict";
import worker from "../.test-build/src/index.js";

function makeRequest(path, method = "GET") {
  return new Request("https://sky-messenger.test" + path, { method });
}

test("GET /health returns a minimal technical health check", async () => {
  const response = await worker.fetch(makeRequest("/health"), {});
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body, {
    ok: true,
    service: "sky-messenger-api",
    stage: "authentication-foundation",
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
});

test("status does not claim that authentication or user features are enabled", async () => {
  const response = await worker.fetch(makeRequest("/api/v1/status"), {});
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.stage, "private-messaging-api-foundation");
  assert.equal(body.authenticationConfigured, false);
  assert.equal(body.features.registration, false);
  assert.equal(body.features.contacts, true);
  assert.equal(body.features.privateMessaging, true);
  assert.equal(body.features.endToEndEncryption, false);
});

test("unsupported methods are rejected", async () => {
  const response = await worker.fetch(makeRequest("/health", "POST"), {});
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET");
});

test("unknown API routes remain closed", async () => {
  const response = await worker.fetch(makeRequest("/api/v1/private-messages"), {});
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    error: "not_found",
    message: "Маршрут API не найден.",
  });
});

test("non-API paths fall back to static assets", async () => {
  const assets = {
    async fetch() {
      return new Response("SKY static page", {
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    },
  };
  const response = await worker.fetch(makeRequest("/"), { ASSETS: assets });

  assert.equal(response.status, 200);
  assert.equal(await response.text(), "SKY static page");
});

test("messaging endpoints require an authenticated session", async () => {
  const response = await worker.fetch(makeRequest("/api/v1/contacts"), { DB: {} });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, "not_authenticated");
});

test("cross-origin messaging requests are rejected before database access", async () => {
  const request = new Request("https://sky-messenger.test/api/v1/contacts/request", {
    method: "POST",
    headers: {
      Origin: "https://attacker.example",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ publicId: "123456789" }),
  });
  const response = await worker.fetch(request, {});
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "origin_not_allowed");
});

