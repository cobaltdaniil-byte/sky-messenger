import test from "node:test";
import assert from "node:assert/strict";
import { AuthApiError, createAuthApi } from "../.test-build/src/client/auth-api.js";

const account = { id: "483920175", name: "SKY Owner", role: "owner", verified: true };

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("status API parses explicit disabled feature flags", async () => {
  const api = createAuthApi(async (url, init) => {
    assert.equal(url, "/api/v1/status");
    assert.equal(init.method, "GET");
    assert.equal(init.cache, "no-store");
    assert.equal(init.credentials, "same-origin");
    return jsonResponse({
      service: "sky-messenger-api",
      apiVersion: "v1",
      stage: "authentication-foundation",
      authenticationConfigured: false,
      features: {
        registration: false,
        authentication: false,
        privateMessaging: false,
        endToEndEncryption: false,
        contacts: false,
        stories: false,
        calls: false,
        bots: false,
      },
    });
  });

  const status = await api.getStatus();
  assert.equal(status.authenticationConfigured, false);
  assert.equal(status.features.registration, false);
  assert.equal(status.features.endToEndEncryption, false);
});

test("registration finish sends ciphertext envelopes only and never sends the recovery phrase", async () => {
  let sentPayload;
  const api = createAuthApi(async (url, init) => {
    assert.equal(url, "/api/v1/auth/registration/finish");
    assert.equal(init.method, "POST");
    assert.equal(init.cache, "no-store");
    assert.equal(init.credentials, "same-origin");
    sentPayload = JSON.parse(init.body);
    return jsonResponse({ ok: true, account, message: "created" }, 201);
  });

  const result = await api.finishRegistration({
    registrationTicket: "t".repeat(43),
    registrationRecord: "opaque-registration-record",
    passwordKeyEnvelope: { version: 1, salt: "s".repeat(22), nonce: "n".repeat(16), ciphertext: "c".repeat(48) },
    recoveryKeyEnvelope: { version: 1, salt: "r".repeat(22), nonce: "m".repeat(16), ciphertext: "d".repeat(48) },
    privateProfileEnvelope: { version: 1, salt: "p".repeat(22), nonce: "q".repeat(16), ciphertext: "e".repeat(48) },
    recoveryPublicKey: "A".repeat(43),
    phoneSource: "manual",
  });

  assert.equal(result.account.id, "483920175");
  assert.deepEqual(Object.keys(sentPayload).sort(), [
    "passwordKeyEnvelope",
    "phoneSource",
    "privateProfileEnvelope",
    "recoveryKeyEnvelope",
    "recoveryPublicKey",
    "registrationRecord",
    "registrationTicket",
  ]);
  assert.equal(JSON.stringify(sentPayload).includes("recoveryPhrase"), false);
  assert.equal(JSON.stringify(sentPayload).includes("twelve secret words"), false);
  assert.equal(JSON.stringify(sentPayload).includes("phoneNumber"), false);
});

test("ordinary registration never sends an owner bootstrap token", async () => {
  let sentPayload;
  const api = createAuthApi(async (url, init) => {
    assert.equal(url, "/api/v1/auth/registration/start");
    sentPayload = JSON.parse(init.body);
    return jsonResponse({
      registrationTicket: "t".repeat(43),
      registrationResponse: "opaque-response",
      serverStaticPublicKey: "server-public-key",
      firstAccountSetup: false,
      expiresInSeconds: 600,
    });
  });

  const result = await api.startRegistration({
    login: "regular-user",
    displayName: "Regular User",
    registrationRequest: "opaque-request",
  });

  assert.equal(result.firstAccountSetup, false);
  assert.equal("ownerBootstrapToken" in sentPayload, false);
});

test("admin bootstrap registration uses a separate one-time route", async () => {
  const calls = [];
  const api = createAuthApi(async (url, init) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
    if (url.endsWith("/status")) return jsonResponse({ available: true });
    return jsonResponse({
      registrationTicket: "o".repeat(43),
      registrationResponse: "owner-response",
      serverStaticPublicKey: "server-public-key",
      firstAccountSetup: true,
      expiresInSeconds: 600,
    });
  });

  assert.deepEqual(await api.getAdminRegistrationStatus(), { available: true });
  const result = await api.startOwnerRegistration({
    login: "sky-owner",
    displayName: "SKY Owner",
    registrationRequest: "opaque-request",
    ownerBootstrapToken: "one-time-owner-token",
  });
  assert.equal(result.firstAccountSetup, true);
  assert.equal(calls[0].url, "/api/v1/auth/admin-registration/status");
  assert.equal(calls[1].url, "/api/v1/auth/admin-registration/start");
  assert.equal(calls[1].body.ownerBootstrapToken, "one-time-owner-token");
});

test("API errors preserve machine-readable code and HTTP status", async () => {
  const api = createAuthApi(async () => jsonResponse({
    error: "database_not_configured",
    message: "registration is closed",
  }, 503));

  await assert.rejects(
    () => api.getStatus(),
    (error) => error instanceof AuthApiError &&
      error.status === 503 &&
      error.code === "database_not_configured",
  );
});

test("login finish returns the serialized password envelope for local unwrap", async () => {
  const serializedEnvelope = JSON.stringify({
    version: 1,
    salt: "s".repeat(22),
    nonce: "n".repeat(16),
    ciphertext: "c".repeat(48),
  });
  const recoveryEnvelope = JSON.stringify({
    version: 1,
    salt: "r".repeat(22),
    nonce: "m".repeat(16),
    ciphertext: "d".repeat(48),
  });
  const api = createAuthApi(async (url, init) => {
    assert.equal(url, "/api/v1/auth/login/finish");
    return jsonResponse({
      account,
      passwordKeyEnvelope: serializedEnvelope,
      recoveryKeyEnvelope: recoveryEnvelope,
      privateProfileEnvelope: serializedEnvelope,
      recoveryConfigured: true,
    });
  });

  const result = await api.finishLogin({
    loginId: "l".repeat(43),
    finishLoginRequest: "opaque-finish-request",
  });
  assert.equal(result.passwordKeyEnvelope, serializedEnvelope);
  assert.equal(result.recoveryKeyEnvelope, recoveryEnvelope);
  assert.equal(result.privateProfileEnvelope, serializedEnvelope);
  assert.equal(result.recoveryConfigured, true);
});

test("remembered session reads only the owner's encrypted private profile envelope", async () => {
  const serializedEnvelope = JSON.stringify({
    version: 1,
    salt: "s".repeat(22),
    nonce: "n".repeat(16),
    ciphertext: "c".repeat(48),
  });
  let requestUrl = "";
  const api = createAuthApi(async (url) => {
    requestUrl = url;
    return jsonResponse({ account, privateProfileEnvelope: serializedEnvelope });
  });

  const result = await api.getCurrentAccount();
  assert.equal(requestUrl, "/api/v1/auth/me");
  assert.equal(result.id, account.id);
  assert.equal(result.privateProfileEnvelope, serializedEnvelope);
});

test("logout uses same-origin cookie credentials and no-store", async () => {
  let request;
  const api = createAuthApi(async (url, init) => {
    request = { url, init };
    return jsonResponse({ ok: true });
  });

  await api.logout();
  assert.equal(request.url, "/api/v1/auth/logout");
  assert.equal(request.init.credentials, "same-origin");
  assert.equal(request.init.cache, "no-store");
});
