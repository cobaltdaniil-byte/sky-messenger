import test from "node:test";
import assert from "node:assert/strict";
import { adminAuthApi } from "../.test-build/src/client/admin-auth-api.js";

test("admin invitation client inspects the invite and performs the separate OPAQUE registration requests", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method: init.method, body, credentials: init.credentials, cache: init.cache });
    if (url.endsWith("/registration/check")) {
      return new Response(JSON.stringify({
        ok: true,
        invitation: {
          displayName: "Invited Moderator",
          role: "moderator",
          expiresAt: 1_900_000_000_000,
        },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/registration/start")) {
      return new Response(JSON.stringify({
        registrationResponse: "opaque-registration-response",
        serverStaticPublicKey: "pinned-server-key",
        expiresInSeconds: 120,
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/registration/finish")) {
      return new Response(JSON.stringify({
        ok: true,
        admin: {
          id: "20000000-0000-4000-8000-000000000001",
          displayName: "Invited Moderator",
          role: "moderator",
        },
      }), { status: 201, headers: { "Content-Type": "application/json" } });
    }
    throw new Error("Unexpected admin auth URL: " + url);
  };
  try {
    const invitation = await adminAuthApi.inspectInvitation("invite-token");
    assert.deepEqual(invitation, {
      displayName: "Invited Moderator",
      role: "moderator",
      expiresAt: 1_900_000_000_000,
    });

    const started = await adminAuthApi.startInvitedRegistration({
      token: "invite-token",
      login: "invited-moderator",
      registrationRequest: "opaque-registration-request",
    });
    assert.deepEqual(started, {
      registrationResponse: "opaque-registration-response",
      serverStaticPublicKey: "pinned-server-key",
    });

    const admin = await adminAuthApi.finishInvitedRegistration({
      token: "invite-token",
      login: "invited-moderator",
      registrationRecord: "opaque-registration-record",
    });
    assert.deepEqual(admin, {
      id: "20000000-0000-4000-8000-000000000001",
      displayName: "Invited Moderator",
      role: "moderator",
    });
    assert.equal(calls.length, 3);
    assert.deepEqual(calls.map((item) => item.url.split("/").pop()), [
      "check", "start", "finish",
    ]);
    assert.equal(calls.every((item) => item.credentials === "same-origin" && item.cache === "no-store"), true);
    assert.equal(calls[0]?.body.token, "invite-token");
    assert.deepEqual(calls[1]?.body, {
      token: "invite-token",
      login: "invited-moderator",
      registrationRequest: "opaque-registration-request",
    });
    assert.deepEqual(calls[2]?.body, {
      token: "invite-token",
      login: "invited-moderator",
      registrationRecord: "opaque-registration-record",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("admin invitation client rejects an owner role supplied by an invalid invite", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: true,
    invitation: {
      displayName: "Unexpected Owner",
      role: "owner",
      expiresAt: 1_900_000_000_000,
    },
  }), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    await assert.rejects(
      () => adminAuthApi.inspectInvitation("invite-token"),
      /недопустимую административную роль/u,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
