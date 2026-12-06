import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as opaque from "@serenity-kit/opaque";
import { chromium } from "playwright";
import { AuthApiError, createAuthApi } from "../.test-build/src/client/auth-api.js";
import { createAuthFlow } from "../.test-build/src/client/auth-flow.js";
import {
  createAccountKeyMaterial,
  decryptPrivateProfile,
  restoreMasterKeyFromRecovery,
} from "../.test-build/src/client/key-envelopes.js";
import { assertPinnedOpaqueServerKey } from "../.test-build/src/client/opaque-client.js";
import { generateRecoveryPhrase } from "../.test-build/src/client/recovery.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const databaseName = "sky-auth-local";
const databaseId = "00000000-0000-4000-8000-000000000001";
const encoder = new TextEncoder();

async function findFreePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not allocate a local TCP port");
  }
  const port = address.port;
  await new Promise((resolveClose, reject) => {
    server.close((error) => error ? reject(error) : resolveClose());
  });
  return port;
}

async function getWranglerCli() {
  const packagePath = join(root, "node_modules", "wrangler", "package.json");
  const metadata = JSON.parse(await readFile(packagePath, "utf8"));
  const bin = typeof metadata.bin === "string" ? metadata.bin : metadata.bin?.wrangler;
  if (typeof bin !== "string") throw new Error("Installed Wrangler CLI entry point is missing");
  return join(root, "node_modules", "wrangler", bin);
}

async function runWrangler(args, timeoutMs = 120000) {
  const cli = await getWranglerCli();
  const child = spawn(process.execPath, [cli, ...args], {
    cwd: root,
    env: { ...process.env, CI: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const append = (chunk) => { output = (output + chunk).slice(-20000); };
  child.stdout.setEncoding("utf8").on("data", append);
  child.stderr.setEncoding("utf8").on("data", append);

  let timer;
  const result = await Promise.race([
    new Promise((resolveExit, rejectExit) => {
      child.once("error", rejectExit);
      child.once("close", (code, signal) => resolveExit({ code, signal }));
    }),
    new Promise((_, rejectTimeout) => {
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        rejectTimeout(new Error("Wrangler command timed out: " + args.join(" ")));
      }, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));

  if (result.code !== 0) {
    throw new Error("Wrangler command failed (" + result.code + "): " + args.join(" ") + "\n" + output);
  }
  return output;
}

async function stopWorker(state) {
  if (!state || state.closed) return;
  state.child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolveClose) => state.child.once("close", resolveClose)),
    new Promise((resolveDelay) => setTimeout(resolveDelay, 5000)),
  ]);
  if (!state.closed) state.child.kill("SIGKILL");
}

async function startWorker(args, baseUrl) {
  const cli = await getWranglerCli();
  const child = spawn(process.execPath, [cli, ...args], {
    cwd: root,
    env: { ...process.env, CI: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = { child, closed: false, output: "" };
  const append = (chunk) => { state.output = (state.output + chunk).slice(-24000); };
  child.stdout.setEncoding("utf8").on("data", append);
  child.stderr.setEncoding("utf8").on("data", append);
  child.once("close", (code, signal) => {
    state.closed = true;
    state.output += "\nWrangler exit: " + code + " (" + signal + ")";
  });

  const deadline = Date.now() + 45000;
  let lastError = "No response";
  try {
    while (Date.now() < deadline) {
      if (state.closed) throw new Error("Local Worker exited before ready:\n" + state.output);
      try {
        const response = await fetch(baseUrl + "/health", { signal: AbortSignal.timeout(1500) });
        if (response.ok) {
          const payload = await response.json();
          if (payload.ok === true && payload.service === "sky-messenger-api") return state;
        }
        lastError = "Unexpected /health response: " + response.status;
      } catch (error) {
        lastError = String(error);
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
    }
    throw new Error("Local Worker readiness failed: " + lastError + "\n" + state.output);
  } catch (error) {
    await stopWorker(state);
    throw error;
  }
}

function createCookieFetch(baseUrl) {
  let cookie = "";
  const requests = [];
  const setCookies = [];

  const fetcher = async (input, init = {}) => {
    const url = new URL(String(input), baseUrl);
    const headers = new Headers(init.headers);
    headers.set("Origin", baseUrl);
    if (cookie) headers.set("Cookie", cookie);

    const body = typeof init.body === "string" ? init.body : "";
    requests.push({ path: url.pathname, body });
    const response = await fetch(url, { ...init, headers });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) {
      setCookies.push(setCookie);
      const pair = setCookie.split(";", 1)[0] ?? "";
      cookie = /;\s*max-age=0(?:;|$)/iu.test(setCookie) || pair.endsWith("=") ? "" : pair;
    }
    return response;
  };

  return {
    fetcher,
    requests,
    setCookies,
    getCookie: () => cookie,
  };
}

function createOpaquePort(serverPublicKey) {
  function assertPinned(key) {
    assertPinnedOpaqueServerKey(key, serverPublicKey);
  }

  return {
    isConfigured: () => true,

    async startRegistration(password) {
      await opaque.ready;
      return opaque.client.startRegistration({
        password,
        keyStretching: "memory-constrained",
      });
    },

    async finishRegistration(input) {
      assertPinned(input.responseServerStaticPublicKey);
      await opaque.ready;
      const result = opaque.client.finishRegistration({
        clientRegistrationState: input.clientRegistrationState,
        registrationResponse: input.registrationResponse,
        password: input.password,
      });
      assertPinned(result.serverStaticPublicKey);
      assert.ok(result.registrationRecord && result.exportKey);
      return {
        registrationRecord: result.registrationRecord,
        exportKey: result.exportKey,
      };
    },

    async startLogin(password) {
      await opaque.ready;
      return opaque.client.startLogin({
        password,
        keyStretching: "memory-constrained",
      });
    },

    async finishLogin(input) {
      assertPinned(input.responseServerStaticPublicKey);
      await opaque.ready;
      const result = opaque.client.finishLogin({
        clientLoginState: input.clientLoginState,
        loginResponse: input.loginResponse,
        password: input.password,
      });
      if (!result) throw new Error("OPAQUE login failed");
      assertPinned(result.serverStaticPublicKey);
      assert.ok(result.finishLoginRequest && result.sessionKey && result.exportKey);
      return {
        finishLoginRequest: result.finishLoginRequest,
        sessionKey: result.sessionKey,
        exportKey: result.exportKey,
      };
    },
  };
}

function createAuthClient(baseUrl, serverPublicKey) {
  const network = createCookieFetch(baseUrl);
  let latestKeyMaterial = null;
  const api = createAuthApi(network.fetcher);
  const flow = createAuthFlow({
    api,
    opaque: createOpaquePort(serverPublicKey),
    envelopes: {
      async createAccountKeyMaterial(exportKey, recoveryPhrase, privateProfile) {
        latestKeyMaterial = await createAccountKeyMaterial(
          exportKey,
          recoveryPhrase,
          privateProfile,
        );
        return latestKeyMaterial;
      },
      restoreMasterKeyFromPassword: async (exportKey, envelope) => {
        const { restoreMasterKeyFromPassword } = await import(
          "../.test-build/src/client/key-envelopes.js"
        );
        return restoreMasterKeyFromPassword(exportKey, envelope);
      },
    },
  });

  return {
    api,
    flow,
    network,
    getLatestKeyMaterial: () => latestKeyMaterial,
  };
}

async function createOpaqueServerMaterial() {
  await opaque.ready;
  const serverSetup = opaque.server.createSetup();
  const serverPublicKey = opaque.server.getPublicKey(serverSetup);
  const dummyPassword = randomBytes(32).toString("base64url");
  const dummyRegistration = opaque.client.startRegistration({
    password: dummyPassword,
    keyStretching: "memory-constrained",
  });
  const dummyResponse = opaque.server.createRegistrationResponse({
    serverSetup,
    userIdentifier: "sky-opaque-dummy-login-v1",
    registrationRequest: dummyRegistration.registrationRequest,
  });
  const dummyRecord = opaque.client.finishRegistration({
    clientRegistrationState: dummyRegistration.clientRegistrationState,
    registrationResponse: dummyResponse.registrationResponse,
    password: dummyPassword,
  }).registrationRecord;

  if (typeof dummyRecord !== "string" || dummyRecord.length < 20) {
    throw new Error("Could not generate a valid OPAQUE dummy registration record");
  }

  return { serverSetup, serverPublicKey, dummyRecord };
}

async function main() {
  const wranglerRoot = join(root, ".wrangler");
  await mkdir(wranglerRoot, { recursive: true });
  const tempRoot = await mkdtemp(join(wranglerRoot, "sky-auth-e2e-"));
  const statePath = join(tempRoot, "state");
  const configPath = join(tempRoot, "wrangler.jsonc");
  const port = await findFreePort();
  const baseUrl = "http://127.0.0.1:" + port;
  let worker = null;
  let ownerClient;
  let secondClient;
  let badLoginClient;
  let loginClient;

  try {
    const { serverSetup, serverPublicKey, dummyRecord } = await createOpaqueServerMaterial();
    const ownerBootstrapToken = randomBytes(32).toString("base64url");
    const config = {
      "$schema": "https://raw.githubusercontent.com/cloudflare/workers-sdk/main/packages/wrangler/config-schema.json",
      name: "sky-messenger-auth-e2e",
      main: "../../src/index.ts",
      compatibility_date: "2026-12-06",
      workers_dev: false,
      vars: { AUTH_ENABLED: "true" },
      assets: {
        directory: "../../dist",
        binding: "ASSETS",
        run_worker_first: ["/health", "/api/*"],
      },
      d1_databases: [{
        binding: "DB",
        database_name: databaseName,
        database_id: databaseId,
        migrations_dir: "../../migrations",
      }],
      secrets: {
        required: [
          "OPAQUE_SERVER_SETUP",
          "OPAQUE_DUMMY_REGISTRATION_RECORD",
          "AUTH_INDEX_SECRET",
          "OWNER_BOOTSTRAP_TOKEN",
        ],
      },
    };
    await writeFile(configPath, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    const tempVars = [
      "OPAQUE_SERVER_SETUP=" + serverSetup,
      "OPAQUE_DUMMY_REGISTRATION_RECORD=" + dummyRecord,
      "AUTH_INDEX_SECRET=" + randomBytes(32).toString("base64url"),
      "OWNER_BOOTSTRAP_TOKEN=" + ownerBootstrapToken,
    ].join("\n") + "\n";
    await writeFile(join(tempRoot, ".dev.vars"), tempVars, { mode: 0o600 });
    await mkdir(statePath, { recursive: true });

    // Build the real PWA with the exact ephemeral OPAQUE server identity used by
    // this isolated Worker. Never reuse dist built with a different or missing pin.
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const build = spawn(npm, ["run", "build"], {
      cwd: root,
      env: { ...process.env, VITE_OPAQUE_SERVER_PUBLIC_KEY: serverPublicKey },
      stdio: "inherit",
    });
    const buildCode = await new Promise((resolveExit, rejectExit) => {
      build.once("error", rejectExit);
      build.once("close", resolveExit);
    });
    if (buildCode !== 0) throw new Error("Vite build failed before local auth E2E");

    const configArgs = ["--config", configPath];
    await runWrangler([
      "d1", "migrations", "apply", databaseName,
      "--local", "--persist-to", statePath, ...configArgs,
    ]);
    worker = await startWorker([
      "dev",
      "--config", configPath,
      "--persist-to", statePath,
      "--ip", "127.0.0.1",
      "--port", String(port),
      "--log-level", "error",
    ], baseUrl);

    ownerClient = createAuthClient(baseUrl, serverPublicKey);
    secondClient = createAuthClient(baseUrl, serverPublicKey);
    const ownerPassword = "SKY-owner-password-for-local-e2e-2026!";
    const secondPassword = "SKY-second-password-for-local-e2e-2026!";
    const ownerLogin = "sky-owner-e2e";
    const secondLogin = "sky-user-e2e";
    const ownerPhone = "+33600000001";
    const ownerProfile = {
      displayName: "SKY Local Owner",
      phone: ownerPhone,
      locale: "ru",
    };
    const ownerRecoveryPhrase = generateRecoveryPhrase();
    const secondRecoveryPhrase = generateRecoveryPhrase();

    const disabledOwner = await createAuthClient(baseUrl, serverPublicKey);
    await assert.rejects(
      disabledOwner.flow.beginRegistration({
        login: ownerLogin,
        displayName: "SKY Local Owner",
        password: ownerPassword,
        ownerBootstrapToken: "wrong-bootstrap-token",
        phoneSource: "manual",
        privateProfile: ownerProfile,
      }),
      (error) => error instanceof AuthApiError &&
        error.status === 403 && error.code === "owner_bootstrap_required",
    );

    const ownerPending = await ownerClient.flow.beginRegistration({
      login: ownerLogin,
      displayName: "SKY Local Owner",
      password: ownerPassword,
      ownerBootstrapToken,
      phoneSource: "manual",
      privateProfile: ownerProfile,
    });
    assert.equal(ownerPending.firstAccountSetup, true);
    let ownerRegistration;
    try {
      ownerRegistration = await ownerPending.complete(ownerRecoveryPhrase);
    } catch (error) {
      const reason = error instanceof Error ? error.name + ": " + error.message : "unknown error";
      const diagnostics = worker?.output?.slice(-10000) || "Worker console output unavailable.";
      const diagnosticSqlPath = join(tempRoot, "registration-diagnostic.sql");
      await writeFile(diagnosticSqlPath, [
        "SELECT owner_claimed FROM system_state WHERE id = 1;",
        "SELECT COUNT(*) AS account_count FROM accounts;",
        "SELECT COUNT(*) AS session_count FROM sessions;",
        "SELECT is_owner, accepted, CASE WHEN expires_at > " + Date.now() + " THEN 1 ELSE 0 END AS challenge_valid FROM registration_challenges;",
      ].join("\n") + "\n", { mode: "0600" });
      let databaseState = "D1 diagnostic query failed.";
      try {
        databaseState = await runWrangler([
          "d1", "execute", databaseName,
          "--local", "--persist-to", statePath,
          "--file", diagnosticSqlPath, "--yes", ...configArgs,
        ]);
      } catch (diagnosticError) {
        databaseState = diagnosticError instanceof Error ? diagnosticError.message : "unknown diagnostic error";
      }
      throw new Error(
        "Local OPAQUE owner registration failed: " + reason +
        "\nSanitized local Worker output:\n" + diagnostics +
        "\nSanitized local D1 state:\n" + databaseState,
      );
    }
    assert.equal(ownerRegistration.account.id, "1");
    assert.equal(ownerRegistration.account.role, "owner");
    assert.equal(ownerRegistration.account.verified, true);
    assert.ok(ownerClient.network.getCookie().startsWith("__Host-sky_session="));
    const ownerCookie = ownerClient.network.setCookies.at(-1) ?? "";
    assert.match(ownerCookie, /;\s*Secure(?:;|$)/iu);
    assert.match(ownerCookie, /;\s*HttpOnly(?:;|$)/iu);
    assert.match(ownerCookie, /;\s*SameSite=Strict(?:;|$)/iu);

    const ownerStoredMaterial = ownerClient.getLatestKeyMaterial();
    assert.ok(ownerStoredMaterial);
    const ownerProfileFromPasswordSession = await decryptPrivateProfile(
      ownerRegistration.masterKey,
      ownerStoredMaterial.privateProfileEnvelope,
    );
    assert.deepEqual(ownerProfileFromPasswordSession, ownerProfile);
    const recoveryMasterKey = await restoreMasterKeyFromRecovery(
      ownerRecoveryPhrase,
      ownerStoredMaterial.recoveryKeyEnvelope,
    );
    const ownerProfileFromRecovery = await decryptPrivateProfile(
      recoveryMasterKey,
      ownerStoredMaterial.privateProfileEnvelope,
    );
    assert.deepEqual(ownerProfileFromRecovery, ownerProfile);
    assert.equal((await ownerClient.api.getCurrentAccount()).id, "1");

    const duplicatePending = await ownerClient.flow.beginRegistration({
      login: ownerLogin,
      displayName: "Duplicate Owner",
      password: ownerPassword,
      phoneSource: "manual",
      privateProfile: { displayName: "Duplicate Owner" },
    });
    assert.equal(duplicatePending.firstAccountSetup, false);
    await assert.rejects(
      duplicatePending.complete(generateRecoveryPhrase()),
      (error) => error instanceof AuthApiError &&
        error.status === 409 && error.code === "registration_not_completed",
    );
    duplicatePending.dispose();

    const secondPending = await secondClient.flow.beginRegistration({
      login: secondLogin,
      displayName: "SKY Local User",
      password: secondPassword,
      phoneSource: "manual",
      privateProfile: { displayName: "SKY Local User" },
    });
    assert.equal(secondPending.firstAccountSetup, false);
    const secondRegistration = await secondPending.complete(secondRecoveryPhrase);
    assert.match(secondRegistration.account.id, /^[0-9]{9}$/u);
    assert.equal(secondRegistration.account.role, "user");
    assert.equal(secondRegistration.account.verified, false);
    assert.equal((await secondClient.api.getCurrentAccount()).id, secondRegistration.account.id);

    await ownerClient.api.logout();
    assert.equal(ownerClient.network.getCookie(), "");
    await assert.rejects(
      ownerClient.api.getCurrentAccount(),
      (error) => error instanceof AuthApiError && error.status === 401,
    );

    badLoginClient = createAuthClient(baseUrl, serverPublicKey);
    await assert.rejects(
      badLoginClient.flow.login({ login: ownerLogin, password: "definitely-the-wrong-password" }),
      /OPAQUE login failed/u,
    );
    assert.equal(badLoginClient.network.getCookie(), "");

    loginClient = createAuthClient(baseUrl, serverPublicKey);
    const loggedIn = await loginClient.flow.login({
      login: ownerLogin,
      password: ownerPassword,
    });
    assert.equal(loggedIn.account.id, "1");
    assert.equal(loggedIn.account.role, "owner");
    const profileAfterPasswordLogin = await decryptPrivateProfile(
      loggedIn.masterKey,
      ownerStoredMaterial.privateProfileEnvelope,
    );
    assert.deepEqual(profileAfterPasswordLogin, ownerProfile);
    assert.equal((await loginClient.api.getCurrentAccount()).id, "1");

    const allRequests = [
      ...disabledOwner.network.requests,
      ...ownerClient.network.requests,
      ...secondClient.network.requests,
      ...badLoginClient.network.requests,
      ...loginClient.network.requests,
    ];
    const requestBodies = allRequests.map((item) => item.body).join("\n");
    assert.equal(requestBodies.includes(ownerRecoveryPhrase), false);
    assert.equal(requestBodies.includes(secondRecoveryPhrase), false);
    assert.equal(requestBodies.includes(ownerPhone), false);
    assert.equal(requestBodies.includes(ownerPassword), false);
    assert.equal(requestBodies.includes(secondPassword), false);

    await loginClient.api.logout();
    await secondClient.api.logout();

    ownerRegistration.masterKey = null;
    loggedIn.masterKey = null;
    console.log(
      "Local Worker + D1 OPAQUE E2E passed: owner bootstrap, encrypted profile/recovery envelopes, duplicate-login rejection, second account, cookie session, wrong-password rejection and successful password login.",
    );
  } finally {
    await stopWorker(worker);
    await rm(tempRoot, { recursive: true, force: true });
  }
}

await main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
