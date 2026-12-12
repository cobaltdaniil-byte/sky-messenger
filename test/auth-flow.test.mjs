import test from "node:test";
import assert from "node:assert/strict";
import { createAuthFlow, AuthFlowError } from "../.test-build/src/client/auth-flow.js";

const account = { id: "483920175", name: "SKY Owner", role: "owner", verified: true };
const envelope = { version: 1, salt: "s".repeat(22), nonce: "n".repeat(16), ciphertext: "c".repeat(48) };
const accountKeyMaterial = {
  masterKey: { id: "non-extractable-test-key" },
  passwordKeyEnvelope: envelope,
  recoveryKeyEnvelope: envelope,
  privateProfileEnvelope: envelope,
  recoveryPublicKey: "A".repeat(43),
};

function readyStatus() {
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
    },
  };
}

function fakeOpaque() {
  return {
    isConfigured: () => true,
    startRegistration: async () => ({ clientRegistrationState: "registration-state", registrationRequest: "registration-request" }),
    finishRegistration: async (input) => {
      assert.equal(input.responseServerStaticPublicKey, "pinned-server-key");
      return { registrationRecord: "opaque-registration-record", exportKey: "client-only-export-key" };
    },
    startLogin: async () => ({ clientLoginState: "login-state", startLoginRequest: "start-login-request" }),
    finishLogin: async (input) => {
      assert.equal(input.responseServerStaticPublicKey, "pinned-server-key");
      return { finishLoginRequest: "finish-login-request", sessionKey: "session-key", exportKey: "login-export-key" };
    },
  };
}

test("registration fails closed if server status says registration is disabled", async () => {
  let opaqueStarted = false;
  const status = readyStatus();
  status.features.registration = false;
  const flow = createAuthFlow({
    api: { getStatus: async () => status },
    opaque: {
      ...fakeOpaque(),
      startRegistration: async () => {
        opaqueStarted = true;
        return { clientRegistrationState: {}, registrationRequest: "r" };
      },
    },
  });

  await assert.rejects(
    () => flow.beginRegistration({
      login: "sky-owner",
      displayName: "Owner",
      password: "pass",
      phoneSource: "manual",
      privateProfile: {},
    }),
    (error) => error instanceof AuthFlowError && error.code === "registration_disabled",
  );
  assert.equal(opaqueStarted, false);
});

test("registration fails closed before any request if the OPAQUE server pin is missing", async () => {
  let statusRequested = false;
  const flow = createAuthFlow({
    api: { getStatus: async () => { statusRequested = true; return readyStatus(); } },
    opaque: { ...fakeOpaque(), isConfigured: () => false },
  });

  await assert.rejects(
    () => flow.beginRegistration({
      login: "sky-owner",
      displayName: "Owner",
      password: "pass",
      phoneSource: "manual",
      privateProfile: {},
    }),
    (error) => error instanceof AuthFlowError && error.code === "opaque_server_key_not_pinned",
  );
  assert.equal(statusRequested, false);
});

test("registration prepares envelopes locally and sends only ticket, record and ciphertext", async () => {
  let finishPayload;
  let suppliedPhrase = "";
  const flow = createAuthFlow({
    api: {
      getStatus: async () => readyStatus(),
      startOwnerRegistration: async (input) => {
        assert.equal(input.ownerBootstrapToken, "bootstrap-token");
        assert.equal(input.registrationRequest, "registration-request");
        return {
          registrationTicket: "t".repeat(43),
          registrationResponse: "registration-response",
          serverStaticPublicKey: "pinned-server-key",
          firstAccountSetup: true,
          expiresInSeconds: 600,
        };
      },
      finishOwnerRegistration: async (input) => {
        finishPayload = input;
        return { ok: true, account, message: "created" };
      },
    },
    opaque: fakeOpaque(),
    envelopes: {
      createAccountKeyMaterial: async (exportKey, phrase, profile) => {
        assert.equal(exportKey, "client-only-export-key");
        suppliedPhrase = phrase;
        assert.deepEqual(profile, { phoneNumber: "+10000000000" });
        return accountKeyMaterial;
      },
    },
  });

  const pending = await flow.beginOwnerRegistration({
    login: "sky-owner",
    displayName: "Owner",
    password: "password",
    ownerBootstrapToken: "bootstrap-token",
    phoneSource: "manual",
    privateProfile: { phoneNumber: "+10000000000" },
  });

  assert.equal(pending.firstAccountSetup, true);
  const completed = await pending.complete("twelve secret words");

  assert.equal(completed.account.id, "483920175");
  assert.equal(completed.masterKey, accountKeyMaterial.masterKey);
  assert.equal(suppliedPhrase, "twelve secret words");
  assert.deepEqual(Object.keys(finishPayload).sort(), [
    "passwordKeyEnvelope",
    "phoneSource",
    "privateProfileEnvelope",
    "recoveryKeyEnvelope",
    "recoveryPublicKey",
    "registrationRecord",
    "registrationTicket",
  ]);
  assert.equal(JSON.stringify(finishPayload).includes("twelve secret words"), false);
  await assert.rejects(() => pending.complete("twelve secret words"), /завершён или отменён/u);
});

test("registration reuses the same generated envelopes after a transient server failure", async () => {
  let prepareCount = 0;
  let finishCount = 0;
  const flow = createAuthFlow({
    api: {
      getStatus: async () => readyStatus(),
      startRegistration: async () => ({
        registrationTicket: "t".repeat(43),
        registrationResponse: "registration-response",
        serverStaticPublicKey: "pinned-server-key",
        firstAccountSetup: false,
        expiresInSeconds: 600,
      }),
      finishRegistration: async () => {
        finishCount += 1;
        if (finishCount === 1) throw new Error("temporary network failure");
        return { ok: true, account, message: "created" };
      },
    },
    opaque: fakeOpaque(),
    envelopes: {
      createAccountKeyMaterial: async () => {
        prepareCount += 1;
        return accountKeyMaterial;
      },
    },
  });

  const pending = await flow.beginRegistration({
    login: "regular-user",
    displayName: "User",
    password: "password",
    phoneSource: "manual",
    privateProfile: {},
  });

  await assert.rejects(() => pending.complete("valid recovery phrase"));
  const completed = await pending.complete("valid recovery phrase");
  assert.equal(completed.account.id, "483920175");
  assert.equal(prepareCount, 1);
  assert.equal(finishCount, 2);
});

test("login is gated by server feature status and unwraps the password envelope after OPAQUE", async () => {
  const order = [];
  const serializedEnvelope = JSON.stringify(envelope);
  const flow = createAuthFlow({
    api: {
      getStatus: async () => readyStatus(),
      startLogin: async (input) => {
        order.push("server-start");
        assert.equal(input.startLoginRequest, "start-login-request");
        return {
          loginId: "l".repeat(43),
          loginResponse: "login-response",
          serverStaticPublicKey: "pinned-server-key",
          expiresInSeconds: 120,
        };
      },
      finishLogin: async (input) => {
        order.push("server-finish");
        assert.equal(input.finishLoginRequest, "finish-login-request");
        return {
          account,
          passwordKeyEnvelope: serializedEnvelope,
          recoveryKeyEnvelope: serializedEnvelope,
          privateProfileEnvelope: serializedEnvelope,
          recoveryConfigured: false,
        };
      },
    },
    opaque: {
      ...fakeOpaque(),
      startLogin: async () => {
        order.push("client-start");
        return { clientLoginState: "login-state", startLoginRequest: "start-login-request" };
      },
      finishLogin: async () => {
        order.push("client-finish");
        return {
          finishLoginRequest: "finish-login-request",
          sessionKey: "session-key",
          exportKey: "login-export-key",
        };
      },
    },
    envelopes: {
      restoreMasterKeyFromPassword: async (exportKey, parsedEnvelope) => {
        order.push("unwrap");
        assert.equal(exportKey, "login-export-key");
        assert.deepEqual(parsedEnvelope, envelope);
        return accountKeyMaterial.masterKey;
      },
      decryptPrivateProfile: async (key, parsedEnvelope) => {
        order.push("decrypt-private-profile");
        assert.equal(key, accountKeyMaterial.masterKey);
        assert.deepEqual(parsedEnvelope, envelope);
        return { phoneNumber: "+10000000000" };
      },
    },
  });

  const result = await flow.login({ login: "sky-owner", password: "password" });
  assert.equal(result.account.id, "483920175");
  assert.equal(result.masterKey, accountKeyMaterial.masterKey);
  assert.equal(result.recoveryKeyEnvelope, serializedEnvelope);
  assert.equal(result.recoveryConfigured, false);
  assert.deepEqual(result.privateProfile, { phoneNumber: "+10000000000" });
  assert.deepEqual(order, ["client-start", "server-start", "client-finish", "server-finish", "unwrap", "decrypt-private-profile"]);
});

test("login cannot contact the server while authentication is disabled", async () => {
  let serverTouched = false;
  const status = readyStatus();
  status.features.authentication = false;
  const flow = createAuthFlow({
    api: {
      getStatus: async () => status,
      startLogin: async () => { serverTouched = true; throw new Error("unexpected"); },
    },
    opaque: fakeOpaque(),
  });

  await assert.rejects(
    () => flow.login({ login: "user", password: "password" }),
    (error) => error instanceof AuthFlowError && error.code === "authentication_disabled",
  );
  assert.equal(serverTouched, false);
});


test("registration completion rejects concurrent finish attempts", async () => {
  let releasePreparation;
  let finishCount = 0;
  const preparation = new Promise((resolve) => { releasePreparation = resolve; });
  const flow = createAuthFlow({
    api: {
      getStatus: async () => readyStatus(),
      startRegistration: async () => ({
        registrationTicket: "t".repeat(43),
        registrationResponse: "registration-response",
        serverStaticPublicKey: "pinned-server-key",
        firstAccountSetup: false,
        expiresInSeconds: 600,
      }),
      finishRegistration: async () => {
        finishCount += 1;
        return { ok: true, account, message: "created" };
      },
    },
    opaque: fakeOpaque(),
    envelopes: {
      createAccountKeyMaterial: async () => preparation,
    },
  });

  const pending = await flow.beginRegistration({
    login: "regular-user",
    displayName: "User",
    password: "password",
    phoneSource: "manual",
    privateProfile: {},
  });

  const first = pending.complete("valid recovery phrase");
  await assert.rejects(
    () => pending.complete("valid recovery phrase"),
    (error) => error instanceof AuthFlowError && error.code === "registration_in_progress",
  );
  releasePreparation(accountKeyMaterial);
  await first;
  assert.equal(finishCount, 1);
});

test("cancelling while local envelope preparation is pending prevents server registration", async () => {
  let releasePreparation;
  let finishCount = 0;
  const preparation = new Promise((resolve) => { releasePreparation = resolve; });
  const flow = createAuthFlow({
    api: {
      getStatus: async () => readyStatus(),
      startRegistration: async () => ({
        registrationTicket: "t".repeat(43),
        registrationResponse: "registration-response",
        serverStaticPublicKey: "pinned-server-key",
        firstAccountSetup: false,
        expiresInSeconds: 600,
      }),
      finishRegistration: async () => {
        finishCount += 1;
        return { ok: true, account, message: "created" };
      },
    },
    opaque: fakeOpaque(),
    envelopes: {
      createAccountKeyMaterial: async () => preparation,
    },
  });

  const pending = await flow.beginRegistration({
    login: "regular-user",
    displayName: "User",
    password: "password",
    phoneSource: "manual",
    privateProfile: {},
  });

  const completion = pending.complete("valid recovery phrase");
  pending.dispose();
  releasePreparation(accountKeyMaterial);

  await assert.rejects(
    completion,
    (error) => error instanceof AuthFlowError && error.code === "registration_session_closed",
  );
  assert.equal(finishCount, 0);
});


test("expired registration ticket is cleared before the finish request", async () => {
  const originalNow = Date.now;
  let finishCount = 0;
  const flow = createAuthFlow({
    api: {
      getStatus: async () => readyStatus(),
      startRegistration: async () => ({
        registrationTicket: "t".repeat(43),
        registrationResponse: "registration-response",
        serverStaticPublicKey: "pinned-server-key",
        firstAccountSetup: false,
        expiresInSeconds: 1,
      }),
      finishRegistration: async () => {
        finishCount += 1;
        return { ok: true, account, message: "created" };
      },
    },
    opaque: fakeOpaque(),
    envelopes: {
      createAccountKeyMaterial: async () => accountKeyMaterial,
    },
  });

  try {
    Date.now = () => 1_000_000;
    const pending = await flow.beginRegistration({
      login: "regular-user",
      displayName: "User",
      password: "password",
      phoneSource: "manual",
      privateProfile: {},
    });
    Date.now = () => 1_002_000;

    await assert.rejects(
      () => pending.complete("valid recovery phrase"),
      (error) => error instanceof AuthFlowError && error.code === "registration_ticket_expired",
    );
    assert.equal(finishCount, 0);
    await assert.rejects(
      () => pending.complete("valid recovery phrase"),
      (error) => error instanceof AuthFlowError && error.code === "registration_session_closed",
    );
  } finally {
    Date.now = originalNow;
  }
});

test("phrase recovery sends only a one-time signature and restores master key/profile locally", async () => {
  const recoveryPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  const recoveredProfile = { displayName: "Recovered SKY User", locale: "ru" };
  const recoveredAccount = { id: "483920175", name: "Recovered SKY User", role: "user", verified: false };
  const serializedEnvelope = JSON.stringify(envelope);
  const apiCalls = [];
  const masterKey = { id: "recovered-non-extractable-master-key" };
  const challengeId = "A".repeat(43);
  const challengeNonce = "B".repeat(43);

  const flow = createAuthFlow({
    api: {
      getStatus: async () => readyStatus(),
      startRecovery: async (input) => {
        apiCalls.push({ method: "startRecovery", input });
        return { challengeId, challengeNonce, expiresInSeconds: 300 };
      },
      finishRecovery: async (input) => {
        apiCalls.push({ method: "finishRecovery", input });
        return {
          account: recoveredAccount,
          recoveryKeyEnvelope: serializedEnvelope,
          privateProfileEnvelope: serializedEnvelope,
        };
      },
    },
    opaque: fakeOpaque(),
    recovery: {
      validatePhrase: (phrase) => phrase === recoveryPhrase,
      signChallenge: async (phrase, id, nonce) => {
        assert.equal(phrase, recoveryPhrase);
        assert.equal(id, challengeId);
        assert.equal(nonce, challengeNonce);
        return "C".repeat(86);
      },
    },
    envelopes: {
      restoreMasterKeyFromRecovery: async (phrase, recoveryEnvelope) => {
        assert.equal(phrase, recoveryPhrase);
        assert.deepEqual(recoveryEnvelope, envelope);
        return masterKey;
      },
      decryptPrivateProfile: async (key, profileEnvelope) => {
        assert.equal(key, masterKey);
        assert.deepEqual(profileEnvelope, envelope);
        return recoveredProfile;
      },
    },
  });

  const result = await flow.recover({ login: "regular-user", recoveryPhrase });

  assert.deepEqual(result.account, recoveredAccount);
  assert.equal(result.masterKey, masterKey);
  assert.deepEqual(result.privateProfile, recoveredProfile);
  assert.deepEqual(apiCalls, [
    { method: "startRecovery", input: { login: "regular-user" } },
    { method: "finishRecovery", input: { challengeId, signature: "C".repeat(86) } },
  ]);
  assert.equal(JSON.stringify(apiCalls).includes(recoveryPhrase), false);
  assert.equal(JSON.stringify(apiCalls).includes("recoveryPhrase"), false);
});

test("invalid recovery phrase is rejected locally before any API request", async () => {
  let requestCount = 0;
  const flow = createAuthFlow({
    api: {
      getStatus: async () => readyStatus(),
      startRecovery: async () => {
        requestCount += 1;
        throw new Error("Must not send an invalid phrase to the server");
      },
    },
    opaque: fakeOpaque(),
    recovery: {
      validatePhrase: () => false,
      signChallenge: async () => {
        throw new Error("Must not derive a recovery signature for an invalid phrase");
      },
    },
  });

  await assert.rejects(
    () => flow.recover({ login: "regular-user", recoveryPhrase: "invalid recovery phrase" }),
    (error) => error instanceof AuthFlowError && error.code === "invalid_recovery_phrase",
  );
  assert.equal(requestCount, 0);
});

test("recovery enrollment signs a one-time challenge locally and sends no recovery phrase", async () => {
  const recoveryPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  const enrollmentId = "D".repeat(43);
  const challengeNonce = "E".repeat(43);
  const recoveryPublicKey = "F".repeat(43);
  const signature = "G".repeat(86);
  const serializedEnvelope = JSON.stringify(envelope);
  const currentMasterKey = { id: "password-session-master-key" };
  const phraseMasterKey = { id: "legacy-recovery-master-key" };
  const apiCalls = [];
  const operationOrder = [];

  const flow = createAuthFlow({
    api: {
      startRecoveryEnrollment: async () => {
        operationOrder.push("start-challenge");
        apiCalls.push({ method: "startRecoveryEnrollment" });
        return { enrollmentId, challengeNonce, expiresInSeconds: 300 };
      },
      finishRecoveryEnrollment: async (input) => {
        apiCalls.push({ method: "finishRecoveryEnrollment", input });
        return { ok: true, alreadyEnrolled: false };
      },
    },
    recovery: {
      validatePhrase: (phrase) => phrase === recoveryPhrase,
      derivePublicKey: async (phrase) => {
        assert.equal(phrase, recoveryPhrase);
        return recoveryPublicKey;
      },
      signChallenge: async (phrase, id, nonce) => {
        operationOrder.push("sign-challenge");
        assert.equal(phrase, recoveryPhrase);
        assert.equal(id, enrollmentId);
        assert.equal(nonce, challengeNonce);
        return signature;
      },
    },
    envelopes: {
      restoreMasterKeyFromRecovery: async (phrase, parsedEnvelope) => {
        operationOrder.push("unwrap-existing-envelope");
        assert.equal(phrase, recoveryPhrase);
        assert.deepEqual(parsedEnvelope, envelope);
        return phraseMasterKey;
      },
      masterKeysMatch: async (reference, candidate) => {
        operationOrder.push("compare-master-keys");
        assert.equal(reference, currentMasterKey);
        assert.equal(candidate, phraseMasterKey);
        return true;
      },
    },
  });

  const result = await flow.enrollRecoveryPhrase(
    recoveryPhrase,
    currentMasterKey,
    serializedEnvelope,
  );

  assert.deepEqual(operationOrder, [
    "unwrap-existing-envelope",
    "compare-master-keys",
    "start-challenge",
    "sign-challenge",
  ]);
  assert.deepEqual(result, { ok: true, alreadyEnrolled: false });
  assert.deepEqual(apiCalls, [
    { method: "startRecoveryEnrollment" },
    {
      method: "finishRecoveryEnrollment",
      input: { enrollmentId, recoveryPublicKey, signature },
    },
  ]);
  assert.equal(JSON.stringify(apiCalls).includes(recoveryPhrase), false);
  assert.equal(JSON.stringify(apiCalls).includes("recoveryPhrase"), false);
});

test("recovery enrollment rejects a phrase that cannot open the existing envelope before a challenge", async () => {
  let requestCount = 0;
  let signatureCount = 0;
  const flow = createAuthFlow({
    api: {
      startRecoveryEnrollment: async () => {
        requestCount += 1;
        throw new Error("A mismatched phrase must not request an enrollment challenge");
      },
    },
    recovery: {
      validatePhrase: () => true,
      derivePublicKey: async () => "F".repeat(43),
      signChallenge: async () => {
        signatureCount += 1;
        throw new Error("A mismatched phrase must not sign a challenge");
      },
    },
    envelopes: {
      restoreMasterKeyFromRecovery: async () => {
        throw new Error("AES-GCM authentication failed");
      },
    },
  });

  await assert.rejects(
    () => flow.enrollRecoveryPhrase("valid-but-wrong-phrase", { id: "session-key" }, JSON.stringify(envelope)),
    (error) => error instanceof AuthFlowError && error.code === "recovery_phrase_mismatch",
  );
  assert.equal(requestCount, 0);
  assert.equal(signatureCount, 0);
});

test("recovery enrollment rejects a phrase-derived key that does not match the password session", async () => {
  let requestCount = 0;
  const flow = createAuthFlow({
    api: {
      startRecoveryEnrollment: async () => {
        requestCount += 1;
        throw new Error("A different master key must not request an enrollment challenge");
      },
    },
    recovery: {
      validatePhrase: () => true,
      derivePublicKey: async () => "F".repeat(43),
      signChallenge: async () => { throw new Error("Must not sign a mismatched key"); },
    },
    envelopes: {
      restoreMasterKeyFromRecovery: async () => ({ id: "different-master-key" }),
      masterKeysMatch: async () => false,
    },
  });

  await assert.rejects(
    () => flow.enrollRecoveryPhrase("valid-but-unrelated-phrase", { id: "session-key" }, JSON.stringify(envelope)),
    (error) => error instanceof AuthFlowError && error.code === "recovery_phrase_mismatch",
  );
  assert.equal(requestCount, 0);
});

test("recovery enrollment rejects an invalid phrase before requesting a challenge", async () => {
  let requestCount = 0;
  const flow = createAuthFlow({
    api: {
      startRecoveryEnrollment: async () => {
        requestCount += 1;
        throw new Error("An invalid phrase must not request an enrollment challenge");
      },
    },
    recovery: {
      validatePhrase: () => false,
      derivePublicKey: async () => {
        throw new Error("An invalid phrase must not derive a public key");
      },
      signChallenge: async () => {
        throw new Error("An invalid phrase must not sign a challenge");
      },
    },
  });

  await assert.rejects(
    () => flow.enrollRecoveryPhrase("invalid recovery phrase"),
    (error) => error instanceof AuthFlowError && error.code === "invalid_recovery_phrase",
  );
  assert.equal(requestCount, 0);
});
