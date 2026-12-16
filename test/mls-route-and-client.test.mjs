import test from "node:test";
import assert from "node:assert/strict";
import { handleMlsRequest } from "../.test-build/src/mls/handlers.js";
import { createMlsAuthenticationService } from "../.test-build/src/client/mls-authentication.js";

const encoder = new TextEncoder();
const base64url = (bytes) => Buffer.from(bytes).toString("base64url");

async function makeDevice() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const signaturePublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const signingKeyFingerprint = base64url(await crypto.subtle.digest("SHA-256", signaturePublicKey));
  const identity = encoder.encode(JSON.stringify({
    version: 1,
    accountPublicId: "123456789",
    deviceId: "123e4567-e89b-42d3-a456-426614174000",
    signingKeyFingerprint,
  }));
  return {
    credential: { credentialType: 1, identity },
    signaturePublicKey,
    wire: {
      credential: { credentialType: 1, identity: base64url(identity) },
      signaturePublicKey: base64url(signaturePublicKey),
    },
    registry: {
      accountPublicId: "123456789",
      deviceId: "123e4567-e89b-42d3-a456-426614174000",
      signingKeyFingerprint,
      signingPublicKey: base64url(signaturePublicKey),
    },
  };
}

function createAuthenticatedDb(registryRecords = [], authenticated = true) {
  return {
    prepare(query) {
      return {
        bind(...values) {
          return {
            async first() {
              if (query.includes("FROM sessions")) {
                return authenticated
                  ? { account_uuid: "account-uuid", public_id: "123456789", display_name: "Test" }
                  : null;
              }
              if (query.includes("FROM account_devices")) {
                const [accountPublicId, deviceId, fingerprint, signingPublicKey] = values;
                const found = registryRecords.some((record) =>
                  record.accountPublicId === accountPublicId &&
                  record.deviceId === deviceId &&
                  record.signingKeyFingerprint === fingerprint &&
                  record.signingPublicKey === signingPublicKey
                );
                return found ? { device_uuid: deviceId, revoked_at: null } : null;
              }
              return null;
            },
          };
        },
      };
    },
  };
}

function makeRequest(body, options = {}) {
  const headers = new Headers({
    Origin: "https://sky.test",
    "Content-Type": "application/json",
  });
  if (options.session !== false) headers.set("Cookie", `__Host-sky_session=${"s".repeat(43)}`);
  if (options.origin) headers.set("Origin", options.origin);
  return new Request("https://sky.test/api/v1/mls/credentials/validate-batch", {
    method: options.method ?? "POST",
    headers,
    body: options.method === "GET" ? undefined : JSON.stringify(body),
  });
}

test("Worker MLS validation route requires same-origin authenticated sessions", async () => {
  const device = await makeDevice();
  const url = new URL("https://sky.test/api/v1/mls/credentials/validate-batch");

  const unauthenticated = await handleMlsRequest(
    makeRequest({ credentials: [device.wire] }, { session: false }), url,
    { DB: createAuthenticatedDb([device.registry], false) },
  );
  assert.equal(unauthenticated.status, 401);

  const wrongOrigin = await handleMlsRequest(
    makeRequest({ credentials: [device.wire] }, { origin: "https://evil.test" }), url,
    { DB: createAuthenticatedDb([device.registry]) },
  );
  assert.equal(wrongOrigin.status, 403);

  const wrongMethod = await handleMlsRequest(
    makeRequest({}, { method: "GET" }), url,
    { DB: createAuthenticatedDb([device.registry]) },
  );
  assert.equal(wrongMethod.status, 405);
});

test("Worker MLS validation route accepts registered keys and hides unknown/revoked distinctions", async () => {
  const device = await makeDevice();
  const url = new URL("https://sky.test/api/v1/mls/credentials/validate-batch");

  const accepted = await handleMlsRequest(
    makeRequest({ credentials: [device.wire] }), url,
    { DB: createAuthenticatedDb([device.registry]) },
  );
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { valid: true });

  const rejected = await handleMlsRequest(
    makeRequest({ credentials: [device.wire] }), url,
    { DB: createAuthenticatedDb([]) },
  );
  assert.equal(rejected.status, 200);
  assert.deepEqual(await rejected.json(), { valid: false, error: "credential_rejected" });
});

test("Worker MLS validation route rejects oversized and malformed batches", async () => {
  const device = await makeDevice();
  const url = new URL("https://sky.test/api/v1/mls/credentials/validate-batch");
  const db = { DB: createAuthenticatedDb([device.registry]) };

  const malformed = await handleMlsRequest(
    makeRequest({ credentials: [{ ...device.wire, unexpected: true }] }), url, db,
  );
  assert.equal(malformed.status, 400);

  const tooMany = await handleMlsRequest(
    makeRequest({ credentials: Array.from({ length: 33 }, () => device.wire) }), url, db,
  );
  assert.equal(tooMany.status, 400);
});

test("browser MLS AuthenticationService sends credentials to the authenticated Worker route", async () => {
  const device = await makeDevice();
  const calls = [];
  const service = createMlsAuthenticationService(async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ valid: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });

  const result = await service.validateCredentialBatch([[
    { ...device, oldCredential: device },
  ]]);

  assert.deepEqual(result, { kind: "ok" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/mls/credentials/validate-batch");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.equal(calls[0].body.credentials[0].credential.identity, device.wire.credential.identity);
  assert.equal(calls[0].body.credentials[0].oldCredential.signaturePublicKey, device.wire.signaturePublicKey);
});

test("browser MLS AuthenticationService fails closed on rejected credentials and malformed responses", async () => {
  const device = await makeDevice();
  const rejected = createMlsAuthenticationService(async () => new Response(
    JSON.stringify({ valid: false, error: "credential_rejected" }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  ));
  assert.deepEqual(
    await rejected.validateCredentialBatch([[device]]),
    { kind: "error", error: "mls_credential_rejected" },
  );

  const unavailable = createMlsAuthenticationService(async () => {
    throw new Error("offline");
  });
  assert.deepEqual(
    await unavailable.validateCredentialBatch([[device]]),
    { kind: "error", error: "mls_authentication_service_unavailable" },
  );
});
