import test from "node:test";
import assert from "node:assert/strict";
import { getAuthAvailability } from "../.test-build/src/client/auth-availability.js";

function status(overrides = {}) {
  return {
    service: "sky-messenger-api",
    apiVersion: "v1",
    stage: "authentication",
    authenticationConfigured: true,
    features: {
      registration: true,
      authentication: true,
      privateMessaging: false,
      endToEndEncryption: false,
      contacts: false,
      stories: false,
      calls: false,
      bots: false,
      ...overrides.features,
    },
    ...overrides,
  };
}

test("missing OPAQUE pin disables both actions even when server says ready", () => {
  assert.deepEqual(getAuthAvailability(status(), false), {
    canRegister: false,
    canLogin: false,
    reason: "opaque_key_unpinned",
  });
});

test("unconfigured or missing server status disables both actions", () => {
  assert.deepEqual(getAuthAvailability(null, true), {
    canRegister: false,
    canLogin: false,
    reason: "server_not_configured",
  });
  assert.deepEqual(getAuthAvailability(status({ authenticationConfigured: false }), true), {
    canRegister: false,
    canLogin: false,
    reason: "server_not_configured",
  });
});

test("server feature flags are applied independently after both trust gates pass", () => {
  assert.deepEqual(
    getAuthAvailability(status({ features: { registration: false, authentication: true } }), true),
    { canRegister: false, canLogin: true, reason: "ready" },
  );
  assert.deepEqual(
    getAuthAvailability(status({ features: { registration: false, authentication: false } }), true),
    { canRegister: false, canLogin: false, reason: "features_disabled" },
  );
});
