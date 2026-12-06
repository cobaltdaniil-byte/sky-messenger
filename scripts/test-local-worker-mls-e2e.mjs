import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateSignatureKeyPair, getCiphersuiteImpl } from "ts-mls";
import * as opaque from "@serenity-kit/opaque";
import { createAuthApi } from "../.test-build/src/client/auth-api.js";
import { createAuthFlow } from "../.test-build/src/client/auth-flow.js";
import { assertPinnedOpaqueServerKey } from "../.test-build/src/client/opaque-client.js";
import {
  createAccountKeyMaterial,
  decryptMlsStateBytes,
  encryptMlsStateBytes,
  restoreMasterKeyFromPassword,
} from "../.test-build/src/client/key-envelopes.js";
import { createMlsGroupManager } from "../.test-build/src/client/mls-group-manager.js";
import { createMlsStateVault } from "../.test-build/src/client/mls-vault.js";
import {
  flushMlsConversationOutbox,
  prepareMlsConversationInvitation,
  sendMlsConversationMessage,
  syncMlsConversation,
} from "../.test-build/src/client/mls-conversation-service.js";
import { createMlsTransportApi } from "../.test-build/src/client/mls-transport-api.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const databaseName = "sky-auth-local";
const databaseId = "00000000-0000-4000-8000-000000000001";
const cipherSuiteName = "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519";
const recoveryPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function createOpaqueAdapter(serverPublicKey) {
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
      assertPinnedOpaqueServerKey(input.responseServerStaticPublicKey, serverPublicKey);
      await opaque.ready;
      const result = opaque.client.finishRegistration({
        clientRegistrationState: input.clientRegistrationState,
        registrationResponse: input.registrationResponse,
        password: input.password,
      });
      assertPinnedOpaqueServerKey(result.serverStaticPublicKey, serverPublicKey);
      if (!result.registrationRecord || !result.exportKey) {
        throw new Error("OPAQUE registration produced incomplete client material");
      }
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
      assertPinnedOpaqueServerKey(input.responseServerStaticPublicKey, serverPublicKey);
      await opaque.ready;
      const result = opaque.client.finishLogin({
        clientLoginState: input.clientLoginState,
        loginResponse: input.loginResponse,
        password: input.password,
      });
      if (!result) throw new Error("OPAQUE login proof was rejected by the client");
      assertPinnedOpaqueServerKey(result.serverStaticPublicKey, serverPublicKey);
      if (!result.finishLoginRequest || !result.sessionKey || !result.exportKey) {
        throw new Error("OPAQUE login produced incomplete client material");
      }
      return {
        finishLoginRequest: result.finishLoginRequest,
        sessionKey: result.sessionKey,
        exportKey: result.exportKey,
      };
    },
  };
}

function createCookieFetch(baseUrl) {
  let cookie = null;
  const fetcher = async (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Origin", baseUrl);
    if (cookie) headers.set("Cookie", cookie);
    const response = await fetch(new URL(String(input), baseUrl), {
      ...init,
      headers,
    });
    const setCookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie")].filter(Boolean);
    for (const value of setCookies) {
      const pair = value.split(";", 1)[0].trim();
      if (pair.startsWith("__Host-sky_session=")) cookie = pair;
    }
    return response;
  };
  return {
    fetcher,
    hasSessionCookie: () => cookie !== null,
  };
}

function createOpaqueAuthPort(serverPublicKey) {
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
      assertPinnedOpaqueServerKey(input.responseServerStaticPublicKey, serverPublicKey);
      await opaque.ready;
      const result = opaque.client.finishRegistration({
        clientRegistrationState: input.clientRegistrationState,
        registrationResponse: input.registrationResponse,
        password: input.password,
      });
      assertPinnedOpaqueServerKey(result.serverStaticPublicKey, serverPublicKey);
      if (!result.registrationRecord || !result.exportKey) {
        throw new Error("OPAQUE registration produced incomplete client material");
      }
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
      assertPinnedOpaqueServerKey(input.responseServerStaticPublicKey, serverPublicKey);
      await opaque.ready;
      const result = opaque.client.finishLogin({
        clientLoginState: input.clientLoginState,
        loginResponse: input.loginResponse,
        password: input.password,
      });
      if (!result) throw new Error("OPAQUE login proof was rejected by the client");
      assertPinnedOpaqueServerKey(result.serverStaticPublicKey, serverPublicKey);
      if (!result.finishLoginRequest || !result.sessionKey || !result.exportKey) {
        throw new Error("OPAQUE login produced incomplete client material");
      }
      return {
        finishLoginRequest: result.finishLoginRequest,
        sessionKey: result.sessionKey,
        exportKey: result.exportKey,
      };
    },
  };
}

function createCookieFetch(baseUrl) {
  let cookie = null;
  const fetcher = async (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Origin", baseUrl);
    if (cookie) headers.set("Cookie", cookie);
    const response = await fetch(new URL(String(input), baseUrl), { ...init, headers });
    const setCookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie")].filter(Boolean);
    for (const value of setCookies) {
      const pair = value.split(";", 1)[0].trim();
      if (pair.startsWith("__Host-sky_session=")) cookie = pair;
    }
    return response;
  };
  return {
    fetcher,
    hasSessionCookie: () => cookie !== null,
  };
}

async function runOpaqueAuthE2E(baseUrl, serverPublicKey, ownerBootstrapToken) {
  const opaquePort = createOpaqueAuthPort(serverPublicKey);
  const makeFlow = () => {
    const session = createCookieFetch(baseUrl);
    const api = createAuthApi(session.fetcher);
    const flow = createAuthFlow({
      api,
      opaque: opaquePort,
      envelopes: {
        createAccountKeyMaterial,
        restoreMasterKeyFromPassword,
      },
    });
    return { session, api, flow };
  };

  const ownerPassword = "SKY-Local-Owner-Password-2026!";
  const owner = makeFlow();
  const ownerPending = await owner.flow.beginRegistration({
    login: "sky-local-owner",
    displayName: "SKY Local Owner",
    password: ownerPassword,
    ownerBootstrapToken,
    phoneSource: "manual",
    privateProfile: {},
  });
  if (!ownerPending.firstAccountSetup) {
    throw new Error("The first local OPAQUE registration was not identified as owner setup");
  }
  const ownerCreated = await ownerPending.complete(recoveryPhrase);
  if (ownerCreated.account.id !== "1" || ownerCreated.account.role !== "owner" ||
      !ownerCreated.account.verified || !owner.session.hasSessionCookie()) {
    throw new Error("Local OPAQUE owner registration did not return the owner identity and session cookie");
  }
  const ownerSessionAccount = await owner.api.getCurrentAccount();
  if (ownerSessionAccount.id !== ownerCreated.account.id) {
    throw new Error("The owner registration cookie did not authenticate /auth/me");
  }

  const ownerLogin = makeFlow();
  const ownerLoggedIn = await ownerLogin.flow.login({
    login: "sky-local-owner",
    password: ownerPassword,
  });
  if (ownerLoggedIn.account.id !== "1" || !ownerLogin.session.hasSessionCookie()) {
    throw new Error("Local OPAQUE owner login did not establish a session");
  }
  const ownerLoginAccount = await ownerLogin.api.getCurrentAccount();
  if (ownerLoginAccount.id !== "1") {
    throw new Error("The owner login cookie did not authenticate /auth/me");
  }

  const probe = encoder.encode("SKY OPAQUE export key restores the same account master key");
  const probeBinding = {
    accountPublicId: ownerCreated.account.id,
    recordId: "opaque-auth-master-key-check",
  };
  const passwordEnvelope = await encryptMlsStateBytes(
    ownerCreated.masterKey,
    "mls-client-state",
    probeBinding,
    probe,
  );
  const recoveredProbe = await decryptMlsStateBytes(
    ownerLoggedIn.masterKey,
    "mls-client-state",
    probeBinding,
    passwordEnvelope,
  );
  try {
    if (decoder.decode(recoveredProbe) !== decoder.decode(probe)) {
      throw new Error("OPAQUE login did not restore the registration master key");
    }
  } finally {
    probe.fill(0);
    recoveredProbe.fill(0);
  }

  const userPassword = "SKY-Local-User-Password-2026!";
  const regularUser = makeFlow();
  const userPending = await regularUser.flow.beginRegistration({
    login: "sky-local-user",
    displayName: "SKY Local User",
    password: userPassword,
    phoneSource: "manual",
    privateProfile: {},
  });
  if (userPending.firstAccountSetup) {
    throw new Error("The second OPAQUE registration was incorrectly marked as owner setup");
  }
  const userCreated = await userPending.complete(recoveryPhrase);
  if (!/^[0-9]{9}$/u.test(userCreated.account.id) ||
      userCreated.account.role !== "user" ||
      userCreated.account.verified ||
      !regularUser.session.hasSessionCookie()) {
    throw new Error("Ordinary OPAQUE registration did not produce an unverified nine-digit SKY ID");
  }

  const userLogin = makeFlow();
  const userLoggedIn = await userLogin.flow.login({
    login: "sky-local-user",
    password: userPassword,
  });
  const userLoginAccount = await userLogin.api.getCurrentAccount();
  if (userLoggedIn.account.id !== userCreated.account.id ||
      userLoginAccount.id !== userCreated.account.id ||
      !userLogin.session.hasSessionCookie()) {
    throw new Error("Ordinary OPAQUE login did not restore its account session");
  }

  return {
    ownerId: ownerCreated.account.id,
    userId: userCreated.account.id,
  };
}

function sql(value) {
  return "'" + String(value).replace(/'/gu, "''") + "'";
}

function sha256Base64Url(value) {
  return createHash("sha256").update(value).digest("base64url");
}

function createMemoryStore() {
  const records = new Map();
  const keyOf = (accountId, recordId) => accountId + ":" + recordId;
  return {
    async get(accountId, recordId) {
      const record = records.get(keyOf(accountId, recordId));
      return record ? structuredClone(record) : null;
    },
    async listByAccount(accountId) {
      return [...records.values()].filter((item) => item.accountPublicId === accountId)
        .map((item) => structuredClone(item));
    },
    async put(record) {
      records.set(keyOf(record.accountPublicId, record.recordId), structuredClone(record));
    },
    async putBatch(batch) {
      if (!Array.isArray(batch) || batch.length < 1 || batch.length > 8) {
        throw new Error("Invalid local MLS state-store batch");
      }
      const keys = batch.map((item) => keyOf(item.accountPublicId, item.recordId));
      if (new Set(keys).size !== keys.length) throw new Error("Duplicate local MLS batch key");
      for (const item of batch) {
        records.set(keyOf(item.accountPublicId, item.recordId), structuredClone(item));
      }
    },
    async remove(accountId, recordId) {
      records.delete(keyOf(accountId, recordId));
    },
  };
}

function createTestLockManager() {
  const held = new Set();
  return {
    async request(name, _options, callback) {
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({ name, mode: "exclusive" });
      } finally {
        held.delete(name);
      }
    },
  };
}

async function findFreePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate a local TCP port");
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

function authenticatedFetch(baseUrl, token) {
  return async (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Origin", baseUrl);
    headers.set("Cookie", "__Host-sky_session=" + token);
    return fetch(new URL(String(input), baseUrl), { ...init, headers });
  };
}

async function createDeviceSession(accountPublicId, deviceId, cipherSuite) {
  const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
  const fingerprint = createHash("sha256").update(signatureKeyPair.publicKey).digest("base64url");
  return {
    accountPublicId,
    deviceId,
    fingerprint,
    cipherSuite,
    signatureKeyPair,
    dispose() {
      signatureKeyPair.signKey.fill(0);
    },
  };
}

async function createAccount(publicId, displayName, cipherSuite) {
  const accountUuid = randomUUID();
  const deviceId = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const session = await createDeviceSession(publicId, deviceId, cipherSuite);
  return {
    accountUuid,
    publicId,
    displayName,
    deviceId,
    token,
    sessionHash: sha256Base64Url(token),
    loginDigest: sha256Base64Url("local-e2e:" + randomUUID()),
    signingPublicKey: Buffer.from(session.signatureKeyPair.publicKey).toString("base64url"),
    fingerprint: session.fingerprint,
    session,
  };
}

function buildSeedSql(accounts, conversationId) {
  const now = Date.now();
  const statements = [];
  for (const account of accounts) {
    statements.push(
      "INSERT INTO accounts (account_uuid, public_id, login_digest, display_name, opaque_registration_record, password_key_envelope, recovery_key_envelope, private_profile_envelope, phone_source, is_owner, is_verified, role, created_at) VALUES (" +
      [
        account.accountUuid, account.publicId, account.loginDigest, account.displayName,
        "local-e2e-record-" + account.accountUuid, "{}", "{}", "{}", "manual", 0, 0, "user", now,
      ].map(sql).join(", ") + ");",
    );
    statements.push(
      "INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at) VALUES (" +
      [account.sessionHash, account.accountUuid, now, now + 86400000].map(sql).join(", ") + ");",
    );
    statements.push(
      "INSERT INTO account_devices (device_uuid, account_uuid, signing_public_key, signing_key_fingerprint, created_at, last_seen_at) VALUES (" +
      [account.deviceId, account.accountUuid, account.signingPublicKey, account.fingerprint, now, now]
        .map(sql).join(", ") + ");",
    );
  }
  const directKey = accounts.map((item) => item.accountUuid).sort().join(":");
  statements.push(
    "INSERT INTO conversations (conversation_uuid, kind, direct_key, created_by, created_at) VALUES (" +
    [conversationId, "direct", directKey, accounts[0].accountUuid, now].map(sql).join(", ") + ");",
  );
  for (const account of accounts) {
    statements.push(
      "INSERT INTO conversation_members (conversation_uuid, account_uuid, joined_at) VALUES (" +
      [conversationId, account.accountUuid, now].map(sql).join(", ") + ");",
    );
  }
  return statements.join("\n");
}

async function main() {
  const wranglerRoot = join(root, ".wrangler");
  await mkdir(wranglerRoot, { recursive: true });
  const tempRoot = await mkdtemp(join(wranglerRoot, "sky-local-e2e-"));
  const statePath = join(tempRoot, "state");
  const configPath = join(tempRoot, "wrangler.jsonc");
  const seedPath = join(tempRoot, "seed.sql");
  const port = await findFreePort();
  const baseUrl = "http://127.0.0.1:" + port;
  let worker = null;
  let accountA;
  let accountB;
  let firstMessage;
  let replyMessage;
  let restartMessage;
  const attempts = [];

  try {
    const config = {
      "$schema": "https://raw.githubusercontent.com/cloudflare/workers-sdk/main/packages/wrangler/config-schema.json",
      name: "sky-messenger-local-e2e",
      main: "../../src/index.ts",
      compatibility_date: "2026-12-06",
      workers_dev: false,
      vars: {
        AUTH_ENABLED: "true",
      },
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
    await opaque.ready;
    const opaqueServerSetup = opaque.server.createSetup();
    const opaqueServerPublicKey = opaque.server.getPublicKey(opaqueServerSetup);
    const dummyPassword = randomBytes(32).toString("base64url");
    const dummyStart = opaque.client.startRegistration({
      password: dummyPassword,
      keyStretching: "memory-constrained",
    });
    const dummyResponse = opaque.server.createRegistrationResponse({
      serverSetup: opaqueServerSetup,
      userIdentifier: "sky-opaque-dummy-login-v1",
      registrationRequest: dummyStart.registrationRequest,
    });
    const dummyFinish = opaque.client.finishRegistration({
      clientRegistrationState: dummyStart.clientRegistrationState,
      registrationResponse: dummyResponse.registrationResponse,
      password: dummyPassword,
    });
    if (!dummyFinish.registrationRecord) {
      throw new Error("Local OPAQUE dummy registration record could not be created");
    }
    const ownerBootstrapToken = randomBytes(32).toString("base64url");
    const tempVars = [
      "OPAQUE_SERVER_SETUP=" + opaqueServerSetup,
      "OPAQUE_DUMMY_REGISTRATION_RECORD=" + dummyFinish.registrationRecord,
      "AUTH_INDEX_SECRET=" + randomBytes(32).toString("base64url"),
      "OWNER_BOOTSTRAP_TOKEN=" + ownerBootstrapToken,
    ].join("\n") + "\n";
    await writeFile(join(tempRoot, ".dev.vars"), tempVars, { mode: 0o600 });
    await mkdir(statePath, { recursive: true });

    try {
      await readFile(join(root, "dist", "index.html"));
    } catch {
      const npm = process.platform === "win32" ? "npm.cmd" : "npm";
      const build = spawn(npm, ["run", "build"], { cwd: root, env: process.env, stdio: "inherit" });
      const code = await new Promise((resolveExit, rejectExit) => {
        build.once("error", rejectExit);
        build.once("close", resolveExit);
      });
      if (code !== 0) throw new Error("Vite build failed before local Worker E2E");
    }

    const configArgs = ["--config", configPath];
    await runWrangler([
      "d1", "migrations", "apply", databaseName,
      "--local", "--persist-to", statePath, ...configArgs,
    ]);

    const cipherSuite = await getCiphersuiteImpl(cipherSuiteName);
    accountA = await createAccount("111111111", "SKY Local A", cipherSuite);
    accountB = await createAccount("222222222", "SKY Local B", cipherSuite);
    const conversationId = randomUUID();
    await writeFile(seedPath, buildSeedSql([accountA, accountB], conversationId) + "\n", { mode: 0o600 });
    await runWrangler([
      "d1", "execute", databaseName,
      "--local", "--persist-to", statePath,
      "--file", seedPath, "--yes", ...configArgs,
    ]);

    worker = await startWorker([
      "dev",
      "--config", configPath,
      "--persist-to", statePath,
      "--ip", "127.0.0.1",
      "--port", String(port),
      "--log-level", "error",
    ], baseUrl);

    const authenticatedAccounts = await runOpaqueAuthE2E(
      baseUrl,
      opaqueServerPublicKey,
      ownerBootstrapToken,
    );

    const makeHttpFetch = (account) => {
      const baseFetch = authenticatedFetch(baseUrl, account.token);
      return async (input, init = {}) => {
        const headers = new Headers(init.headers);
        const packetType = headers.get("X-SKY-MLS-Type");
        const isApplication = init.method === "POST" &&
          String(input).includes("/mls/deliveries") && packetType === "application";
        const bytes = isApplication && init.body instanceof ArrayBuffer
          ? new Uint8Array(init.body.slice(0))
          : null;
        attempts.push({
          accountUuid: account.accountUuid,
          packetType,
          idempotencyId: isApplication ? headers.get("Idempotency-Key") : null,
          bytes,
        });
        return baseFetch(input, init);
      };
    };
    const transportA = createMlsTransportApi(makeHttpFetch(accountA));
    const transportB = createMlsTransportApi(makeHttpFetch(accountB));
    const vault = createMlsStateVault(createMemoryStore());
    const locks = createTestLockManager();
    const masterA = await createAccountKeyMaterial(randomBytes(64).toString("base64url"), recoveryPhrase, {});
    const masterB = await createAccountKeyMaterial(randomBytes(64).toString("base64url"), recoveryPhrase, {});
    const makeManager = (account, masterKey, transport) => createMlsGroupManager({
      session: account.session,
      masterKey,
      vault,
      locks,
      fetcher: authenticatedFetch(baseUrl, account.token),
      transport,
    });
    const managerA = makeManager(accountA, masterA.masterKey, transportA);
    const managerB = makeManager(accountB, masterB.masterKey, transportB);
    const packageId = randomUUID();

    const published = await managerB.publishKeyPackage(packageId);
    if (published.packageId !== packageId) throw new Error("Local Worker returned a different KeyPackage ID");
    const available = await managerA.listKeyPackages(conversationId, 20);
    if (available.length !== 1 || available[0].packageId !== packageId) {
      throw new Error("Local D1 did not expose the recipient KeyPackage to the conversation sender");
    }
    await prepareMlsConversationInvitation(managerA, conversationId, accountB.publicId, packageId);
    const queued = await flushMlsConversationOutbox(managerA, conversationId);
    if (queued !== 2) throw new Error("Local Worker did not accept both Commit and targeted Welcome");

    const joined = await syncMlsConversation(managerB, conversationId);
    if (!joined.joined || joined.acceptedWelcomes.length !== 1) {
      throw new Error("Recipient device failed to join the MLS group through local Worker+D1");
    }

    firstMessage = encoder.encode("Local Worker + D1 MLS message A to B");
    await sendMlsConversationMessage(managerA, conversationId, firstMessage);
    firstMessage.fill(0);
    firstMessage = null;
    const receivedB = await syncMlsConversation(managerB, conversationId);
    if (!receivedB.messages.some((item) =>
      item.direction === "inbound" && decoder.decode(item.message) === "Local Worker + D1 MLS message A to B")) {
      throw new Error("Recipient did not decrypt the local D1-delivered MLS message");
    }
    for (const item of receivedB.messages) {
      item.message.fill(0);
      item.authenticatedData.fill(0);
    }

    replyMessage = encoder.encode("Local Worker + D1 MLS message B to A");
    await sendMlsConversationMessage(managerB, conversationId, replyMessage);
    replyMessage.fill(0);
    replyMessage = null;
    const receivedA = await syncMlsConversation(managerA, conversationId);
    if (!receivedA.messages.some((item) =>
      item.direction === "inbound" && decoder.decode(item.message) === "Local Worker + D1 MLS message B to A")) {
      throw new Error("Sender did not decrypt the local D1-delivered MLS reply");
    }
    for (const item of receivedA.messages) {
      item.message.fill(0);
      item.authenticatedData.fill(0);
    }

    const restartedA = makeManager(accountA, masterA.masterKey, transportA);
    const restartedB = makeManager(accountB, masterB.masterKey, transportB);
    const restoredA = await syncMlsConversation(restartedA, conversationId);
    const restoredB = await syncMlsConversation(restartedB, conversationId);
    if (restoredA.messages.length !== 2 || restoredB.messages.length !== 2) {
      throw new Error("Encrypted MLS history did not survive manager recreation");
    }
    for (const item of [...restoredA.messages, ...restoredB.messages]) {
      item.message.fill(0);
      item.authenticatedData.fill(0);
    }

    restartMessage = encoder.encode("MLS survives manager restart on local D1");
    await sendMlsConversationMessage(restartedA, conversationId, restartMessage);
    restartMessage.fill(0);
    restartMessage = null;
    const afterRestart = await syncMlsConversation(restartedB, conversationId);
    if (!afterRestart.messages.some((item) =>
      item.direction === "inbound" && decoder.decode(item.message) === "MLS survives manager restart on local D1")) {
      throw new Error("MLS exchange failed after manager restart");
    }
    for (const item of afterRestart.messages) {
      item.message.fill(0);
      item.authenticatedData.fill(0);
    }

    process.stdout.write(
      "Local Worker + persistent D1 E2E passed: OPAQUE owner/user registration and login " +
      "(SKY IDs " + authenticatedAccounts.ownerId + " and " + authenticatedAccounts.userId + "), " +
      "KeyPackage publish/claim, Commit/Welcome, two-way MLS ciphertext, history restore and post-restart send.\n",
    );
  } finally {
    firstMessage?.fill(0);
    replyMessage?.fill(0);
    restartMessage?.fill(0);
    for (const item of attempts) item.bytes?.fill(0);
    accountA?.session.dispose();
    accountB?.session.dispose();
    await stopWorker(worker);
    await rm(tempRoot, { recursive: true, force: true });
  }
}

await main();
