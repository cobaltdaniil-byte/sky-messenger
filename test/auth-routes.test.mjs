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
    { AUTH_ENABLED: "true" },
  );

  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "database_not_configured");
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("registration and login endpoints stay disabled without AUTH_ENABLED even when secrets exist", async () => {
  for (const endpoint of [
    "/api/v1/auth/registration/start",
    "/api/v1/auth/login/start",
  ]) {
    const response = await worker.fetch(
      makeRequest(
        endpoint,
        "POST",
        { "Content-Type": "application/json", Origin: "https://sky-messenger.test" },
        JSON.stringify({}),
      ),
      {
        DB: {},
        OPAQUE_SERVER_SETUP: "local-server-setup",
        OPAQUE_DUMMY_REGISTRATION_RECORD: "local-dummy-record",
        AUTH_INDEX_SECRET: "local-index-secret",
      },
    );
    assert.equal(response.status, 503, endpoint);
    assert.equal((await response.json()).error, "authentication_disabled", endpoint);
  }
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
    { AUTH_ENABLED: "true" },
  );

  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "database_not_configured");
});

test("device management rejects cross-origin list and revoke requests before database access", async () => {
  const list = await worker.fetch(
    makeRequest("/api/v1/devices", "GET", { Origin: "https://attacker.example" }),
    {},
  );
  assert.equal(list.status, 403);
  assert.equal((await list.json()).error, "origin_not_allowed");

  const revoke = await worker.fetch(
    makeRequest(
      "/api/v1/devices/123e4567-e89b-42d3-a456-426614174000/revoke",
      "POST",
      { Origin: "https://attacker.example" },
    ),
    {},
  );
  assert.equal(revoke.status, 403);
  assert.equal((await revoke.json()).error, "origin_not_allowed");
});

test("legacy admin registration routes cannot create messenger accounts", async () => {
  for (const endpoint of [
    "/api/v1/auth/admin-registration/status",
    "/api/v1/auth/admin-registration/start",
    "/api/v1/auth/admin-registration/finish",
  ]) {
    const response = await worker.fetch(
      makeRequest(
        endpoint,
        endpoint.endsWith("/status") ? "GET" : "POST",
        {
          Origin: "https://sky-messenger.test",
          "Content-Type": "application/json",
        },
        endpoint.endsWith("/status") ? undefined : JSON.stringify({
          login: "old-admin",
          displayName: "Old Admin",
          ownerBootstrapToken: "not-a-real-token",
          registrationTicket: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        }),
      ),
      {},
    );
    assert.equal(response.status, 410, endpoint);
    assert.equal((await response.json()).error, "admin_registration_moved", endpoint);
  }
});
