import test from "node:test";
import assert from "node:assert/strict";
import worker from "../.test-build/src/index.js";

function makeRequest(path, method = "GET", headers = {}, body = undefined) {
  return new Request("https://sky-messenger.test" + path, {
    method,
    headers,
    body,
  });
}

test("registration stays closed until D1 and OPAQUE secrets are configured", async () => {
  const response = await worker.fetch(
    makeRequest(
      "/api/v1/auth/registration/start",
      "POST",
      { "Content-Type": "application/json", Origin: "https://sky-messenger.test" },
      JSON.stringify({
        login: "owner",
        displayName: "Owner",
        registrationRequest: { placeholder: "test" },
        ownerBootstrapToken: "not-a-real-token",
      }),
    ),
    {},
  );

  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "database_not_configured");
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("cross-origin registration requests are rejected before processing", async () => {
  const response = await worker.fetch(
    makeRequest(
      "/api/v1/auth/registration/start",
      "POST",
      { "Content-Type": "application/json", Origin: "https://attacker.example" },
      "{}",
    ),
    {},
  );

  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "origin_not_allowed");
});

test("authentication status does not claim that registration is ready", async () => {
  const response = await worker.fetch(
    makeRequest("/api/v1/status"),
    {},
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.authenticationConfigured, false);
  assert.equal(body.features.registration, false);
  assert.equal(body.features.endToEndEncryption, false);
});


test("device registration API rejects cross-origin requests before session or database access", async () => {
  const response = await worker.fetch(
    makeRequest(
      "/api/v1/devices/challenge",
      "POST",
      { Origin: "https://attacker.example" },
    ),
    {},
  );

  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "origin_not_allowed");
});

test("device registration API remains closed when D1 is not configured", async () => {
  const response = await worker.fetch(
    makeRequest(
      "/api/v1/devices/challenge",
      "POST",
      { Origin: "https://sky-messenger.test" },
    ),
    {},
  );

  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "database_not_configured");
});
