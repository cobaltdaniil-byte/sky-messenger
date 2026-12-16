import test from "node:test";
import assert from "node:assert/strict";
import * as opaque from "@serenity-kit/opaque";
import {
  assertPinnedOpaqueServerKey,
  finishOpaqueLogin,
  finishOpaqueRegistration,
  isOpaqueClientConfigured,
  startOpaqueLogin,
  startOpaqueRegistration,
} from "../.test-build/src/client/opaque-client.js";

test("the browser OPAQUE client remains closed when no build-time server key is pinned", async () => {
  assert.equal(isOpaqueClientConfigured(), false);
  await assert.rejects(() => startOpaqueRegistration("test-password"), /not pinned/u);
  await assert.rejects(() => startOpaqueLogin("test-password"), /not pinned/u);
  await assert.rejects(
    () => finishOpaqueRegistration({
      password: "test-password",
      clientRegistrationState: "state",
      registrationResponse: "response",
      responseServerStaticPublicKey: "untrusted-key",
    }),
    /not pinned/u,
  );
  await assert.rejects(
    () => finishOpaqueLogin({
      password: "test-password",
      clientLoginState: "state",
      loginResponse: "response",
      responseServerStaticPublicKey: "untrusted-key",
    }),
    /not pinned/u,
  );
});

test("OPAQUE server key pin rejects a mismatch", () => {
  assert.throws(
    () => assertPinnedOpaqueServerKey("attacker-key", "trusted-key"),
    /identity could not be verified/u,
  );
  assert.throws(
    () => assertPinnedOpaqueServerKey("trusted-key", ""),
    /identity could not be verified/u,
  );
  assert.doesNotThrow(() => assertPinnedOpaqueServerKey("trusted-key", "trusted-key"));
});

test("the independently obtained OPAQUE server public key passes exact pin verification", async () => {
  await opaque.ready;
  const serverSetup = opaque.server.createSetup();
  const serverPublicKey = opaque.server.getPublicKey(serverSetup);
  assertPinnedOpaqueServerKey(serverPublicKey, serverPublicKey);
});
