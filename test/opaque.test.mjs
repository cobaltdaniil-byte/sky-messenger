import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as opaque from "@serenity-kit/opaque";

test("OPAQUE registration and login derive the same client/server session key", async () => {
  await opaque.ready;

  const serverSetup = opaque.server.createSetup();
  const serverPublicKey = opaque.server.getPublicKey(serverSetup);
  assert.equal(typeof serverPublicKey, "string");
  assert.ok(serverPublicKey.length > 10);

  const userIdentifier = randomUUID();
  const password = "SKY-test-password-2026!";

  const { clientRegistrationState, registrationRequest } =
    opaque.client.startRegistration({ password, keyStretching: "memory-constrained" });

  assert.equal(typeof registrationRequest, "string");
  assert.equal(registrationRequest.includes(password), false);

  const { registrationResponse } = opaque.server.createRegistrationResponse({
    serverSetup,
    userIdentifier,
    registrationRequest,
  });

  const { registrationRecord, exportKey: registrationExportKey } =
    opaque.client.finishRegistration({
      clientRegistrationState,
      registrationResponse,
      password,
    });

  assert.equal(typeof registrationRecord, "string");

  const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password, keyStretching: "memory-constrained" });
  assert.equal(typeof startLoginRequest, "string");
  assert.equal(startLoginRequest.includes(password), false);

  const { loginResponse, serverLoginState } = opaque.server.startLogin({
    serverSetup,
    userIdentifier,
    registrationRecord,
    startLoginRequest,
  });

  assert.equal(typeof serverLoginState, "string");

  const clientResult = opaque.client.finishLogin({
    clientLoginState,
    loginResponse,
    password,
  });

  assert.ok(clientResult);

  const serverResult = opaque.server.finishLogin({
    finishLoginRequest: clientResult.finishLoginRequest,
    serverLoginState,
  });

  assert.equal(clientResult.sessionKey, serverResult.sessionKey);
  assert.equal(clientResult.exportKey, registrationExportKey);
});

test("OPAQUE rejects an incorrect password on the client", async () => {
  await opaque.ready;

  const serverSetup = opaque.server.createSetup();
  const userIdentifier = randomUUID();
  const password = "correct-SKY-password";

  const registration = opaque.client.startRegistration({ password });
  const response = opaque.server.createRegistrationResponse({
    serverSetup,
    userIdentifier,
    registrationRequest: registration.registrationRequest,
  });
  const record = opaque.client.finishRegistration({
    clientRegistrationState: registration.clientRegistrationState,
    registrationResponse: response.registrationResponse,
    password,
  });

  const login = opaque.client.startLogin({ password: "incorrect-password", keyStretching: "memory-constrained" });
  const serverLogin = opaque.server.startLogin({
    serverSetup,
    userIdentifier,
    registrationRecord: record.registrationRecord,
    startLoginRequest: login.startLoginRequest,
  });

  const result = opaque.client.finishLogin({
    clientLoginState: login.clientLoginState,
    loginResponse: serverLogin.loginResponse,
    password: "incorrect-password",
  });

  assert.ok(!result, "Incorrect password must not produce an OPAQUE login result");
});
