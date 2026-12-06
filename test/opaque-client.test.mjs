import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as opaque from "@serenity-kit/opaque";
import {
  assertPinnedOpaqueServerKey,
  finishOpaqueLogin,
  finishOpaqueRegistration,
  startOpaqueLogin,
  startOpaqueRegistration,
} from "../.test-build/src/client/opaque-client.js";

test("OPAQUE client requires a pinned server key before starting registration or login", async () => {
  await assert.rejects(() => startOpaqueRegistration("test-password", null), /identity could not be verified/u);
  await assert.rejects(() => startOpaqueLogin("test-password", null), /identity could not be verified/u);
});

test("OPAQUE server key pin rejects a mismatch", () => {
  assert.throws(
    () => assertPinnedOpaqueServerKey("attacker-key", "trusted-key"),
    /identity could not be verified/u,
  );
  assert.throws(
    () => assertPinnedOpaqueServerKey("trusted-key", null),
    /identity could not be verified/u,
  );
  assert.doesNotThrow(() => assertPinnedOpaqueServerKey("trusted-key", "trusted-key"));
});

test("pinned OPAQUE registration and login preserve the client export key", async () => {
  await opaque.ready;

  const serverSetup = opaque.server.createSetup();
  const pinnedKey = opaque.server.getPublicKey(serverSetup);
  const userIdentifier = randomUUID();
  const password = "SKY-client-test-password!";

  const clientRegistration = await startOpaqueRegistration(password, pinnedKey);
  const serverRegistration = opaque.server.createRegistrationResponse({
    serverSetup,
    userIdentifier,
    registrationRequest: clientRegistration.registrationRequest,
  });

  const registered = await finishOpaqueRegistration({
    password,
    clientRegistrationState: clientRegistration.clientRegistrationState,
    registrationResponse: serverRegistration.registrationResponse,
    responseServerStaticPublicKey: pinnedKey,
    pinnedKey,
  });

  const clientLogin = await startOpaqueLogin(password, pinnedKey);
  const serverLogin = opaque.server.startLogin({
    serverSetup,
    userIdentifier,
    registrationRecord: registered.registrationRecord,
    startLoginRequest: clientLogin.startLoginRequest,
  });

  const loggedIn = await finishOpaqueLogin({
    password,
    clientLoginState: clientLogin.clientLoginState,
    loginResponse: serverLogin.loginResponse,
    responseServerStaticPublicKey: pinnedKey,
    pinnedKey,
  });

  const serverResult = opaque.server.finishLogin({
    finishLoginRequest: loggedIn.finishLoginRequest,
    serverLoginState: serverLogin.serverLoginState,
  });

  assert.equal(loggedIn.sessionKey, serverResult.sessionKey);
  assert.equal(loggedIn.exportKey, registered.exportKey);
  assert.ok(loggedIn.exportKey.length > 10);
});

test("OPAQUE client rejects an unpinned server response before finishing registration", async () => {
  await opaque.ready;

  const serverSetup = opaque.server.createSetup();
  const pinnedKey = opaque.server.getPublicKey(serverSetup);
  const registration = await startOpaqueRegistration("password", pinnedKey);
  const response = opaque.server.createRegistrationResponse({
    serverSetup,
    userIdentifier: randomUUID(),
    registrationRequest: registration.registrationRequest,
  });

  await assert.rejects(
    () => finishOpaqueRegistration({
      password: "password",
      clientRegistrationState: registration.clientRegistrationState,
      registrationResponse: response.registrationResponse,
      responseServerStaticPublicKey: "not-the-pinned-key",
      pinnedKey,
    }),
    /identity could not be verified/u,
  );
});
