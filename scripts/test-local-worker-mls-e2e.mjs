import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateSignatureKeyPair, getCiphersuiteImpl } from "ts-mls";
import { chromium } from "playwright";
import { createServer as createViteServer } from "vite";
import { createAccountKeyMaterial } from "../.test-build/src/client/key-envelopes.js";
import { createMlsGroupManager, loadMlsConversationGroup } from "../.test-build/src/client/mls-group-manager.js";
import { createDeviceRegistrationManager } from "../.test-build/src/client/device-registration.js";
import { createMlsStateVault } from "../.test-build/src/client/mls-vault.js";
import {
  decodeMlsHistoryArchiveMessages,
  mergeMlsConversationMessages,
  wipeMlsHistoryArchiveMap,
} from "../.test-build/src/client/mls-history-view.js";
import {
  flushMlsConversationOutbox,
  prepareMlsConversationInvitation,
  sendMlsConversationMessage,
  syncMlsConversation,
} from "../.test-build/src/client/mls-conversation-service.js";
import { createMlsTransportApi } from "../.test-build/src/client/mls-transport-api.js";
import { createMlsHistoryBackupApi } from "../.test-build/src/client/mls-history-backup-api.js";
import {
  encodeMlsHistoryBackupManifest,
  verifyMlsHistoryBackupManifestSignature,
} from "../.test-build/src/mls/history-backup-protocol.js";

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

async function startHistoryBackupBrowserServer(workerUrl, sessionToken) {
  const port = await findFreePort();
  const proxy = {
    target: workerUrl,
    changeOrigin: true,
    configure(proxyServer) {
      proxyServer.on("proxyReq", (proxyRequest) => {
        // The fresh browser context has no stored cookies. This test-only proxy
        // supplies its ephemeral session only to requests forwarded to local Worker.
        proxyRequest.setHeader("Origin", workerUrl);
        proxyRequest.setHeader("Cookie", "__Host-sky_session=" + sessionToken);
      });
    },
  };
  const server = await createViteServer({
    configFile: false,
    root,
    appType: "mpa",
    logLevel: "error",
    server: {
      host: "127.0.0.1",
      port,
      strictPort: true,
      proxy: {
        "/api": proxy,
        "/health": proxy,
      },
    },
  });
  await server.listen();
  return {
    server,
    url: "http://127.0.0.1:" + port,
  };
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
      "INSERT INTO account_devices (device_uuid, account_uuid, signing_public_key, signing_key_fingerprint, created_at, last_seen_at) VALUES (" +
      [account.deviceId, account.accountUuid, account.signingPublicKey, account.fingerprint, now, now]
        .map(sql).join(", ") + ");",
    );
    statements.push(
      "INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at, device_uuid) VALUES (" +
      [account.sessionHash, account.accountUuid, now, now + 86400000, account.deviceId].map(sql).join(", ") + ");",
    );
    if (account.freshDeviceSessionHash) {
      statements.push(
        "INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at) VALUES (" +
        [account.freshDeviceSessionHash, account.accountUuid, now, now + 86400000].map(sql).join(", ") + ");",
      );
    }
    // Additional sibling devices are inserted only immediately before each
    // individual MLS invitation. Seeding them earlier would give them receipts
    // for commits created before their own Welcome and simulate an invalid join order.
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
  let backupBrowserServer = null;
  let backupBrowser = null;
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
    const tempVars = [
      "OPAQUE_SERVER_SETUP=" + randomBytes(48).toString("base64url"),
      "OPAQUE_DUMMY_REGISTRATION_RECORD=" + randomBytes(48).toString("base64url"),
      "AUTH_INDEX_SECRET=" + randomBytes(32).toString("base64url"),
      "OWNER_BOOTSTRAP_TOKEN=" + randomBytes(32).toString("base64url"),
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
    accountA.freshDeviceToken = randomBytes(32).toString("base64url");
    accountA.freshDeviceSessionHash = sha256Base64Url(accountA.freshDeviceToken);
    accountA.siblingDevices = [];
    for (let index = 0; index < 2; index += 1) {
      const deviceId = randomUUID();
      const token = randomBytes(32).toString("base64url");
      const session = await createDeviceSession(accountA.publicId, deviceId, cipherSuite);
      accountA.siblingDevices.push({
        deviceId,
        token,
        session,
        sessionHash: sha256Base64Url(token),
        signingPublicKey: Buffer.from(session.signatureKeyPair.publicKey).toString("base64url"),
        fingerprint: session.fingerprint,
      });
    }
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

    const makeHttpFetch = (account) => {
      const baseFetch = authenticatedFetch(baseUrl, account.token);
      return async (input, init = {}) => {
        const headers = new Headers(init.headers);
        const packetType = headers.get("X-SKY-MLS-Type");
        const isDelivery = init.method === "POST" && String(input).includes("/mls/deliveries");
        const isApplication = isDelivery && packetType === "application";
        const revocationTargetDeviceId = isDelivery && packetType === "commit"
          ? headers.get("X-SKY-MLS-Revocation-Target-ID")
          : null;
        const isRevocationCommit = typeof revocationTargetDeviceId === "string";
        const bytes = (isApplication || isRevocationCommit) && init.body instanceof ArrayBuffer
          ? new Uint8Array(init.body.slice(0))
          : null;
        attempts.push({
          accountUuid: account.accountUuid,
          deviceId: account.deviceId,
          packetType,
          idempotencyId: isApplication || isRevocationCommit ? headers.get("Idempotency-Key") : null,
          revocationTargetDeviceId,
          bytes,
        });
        return baseFetch(input, init);
      };
    };
    const transportA = createMlsTransportApi(makeHttpFetch(accountA), accountA.session);
    const transportB = createMlsTransportApi(makeHttpFetch(accountB), accountB.session);
    const vault = createMlsStateVault(createMemoryStore());
    const locks = createTestLockManager();
    const opaqueExportKeyA = randomBytes(64).toString("base64url");
    const masterA = await createAccountKeyMaterial(opaqueExportKeyA, recoveryPhrase, {});
    const masterB = await createAccountKeyMaterial(randomBytes(64).toString("base64url"), recoveryPhrase, {});
    const makeManager = (
      account,
      masterKey,
      transport,
      localVault = vault,
      localLocks = locks,
      session = account.session,
      fetcher = authenticatedFetch(baseUrl, account.token),
    ) => createMlsGroupManager({
      session,
      masterKey,
      vault: localVault,
      locks: localLocks,
      fetcher,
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
    const unreadBeforeRead = await transportB.getUnreadConversationCounts();
    if (unreadBeforeRead.length !== 1 ||
        unreadBeforeRead[0].conversationId !== conversationId ||
        unreadBeforeRead[0].unreadCount !== 1) {
      throw new Error("Local Worker + D1 unread conversation count was not correct before reading");
    }
    const readReceipt = await transportB.markConversationRead(conversationId);
    if (readReceipt.marked !== 1) {
      throw new Error("Local D1 failed to mark the delivered application message as read on device B");
    }
    const unreadAfterRead = await transportB.getUnreadConversationCounts();
    if (unreadAfterRead.length !== 0) {
      throw new Error("Local Worker + D1 did not clear the account-level unread count after a device read receipt");
    }
    const senderStateAfterRead = await syncMlsConversation(managerA, conversationId);
    const sentA = senderStateAfterRead.messages.find((item) =>
      item.direction === "outbound" &&
      decoder.decode(item.message) === "Local Worker + D1 MLS message A to B"
    );
    if (!sentA) throw new Error("Sender local history lost the message receipt identity");
    const senderReceipts = await transportA.getMessageReceiptSummaries(conversationId, [sentA.deliveryId]);
    if (senderReceipts.length !== 1 ||
        senderReceipts[0].recipientCount !== 1 ||
        senderReceipts[0].deliveredCount !== 1 ||
        senderReceipts[0].readCount !== 1) {
      throw new Error("Local Worker + D1 failed to return the recipient delivered/read receipt");
    }
    const repeatedReadReceipt = await transportB.markConversationRead(conversationId);
    if (repeatedReadReceipt.marked !== 0) {
      throw new Error("Local D1 read receipt update was not idempotent");
    }
    for (const item of [...receivedB.messages, ...senderStateAfterRead.messages]) {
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

    // Exercise cross-device Remove coordination against the real local Worker
    // and persistent D1. Two active sibling devices share the same SKY account;
    // a third account member adds each device's own KeyPackage to the group.
    const makeSiblingAccount = (device) => ({
      ...accountA,
      deviceId: device.deviceId,
      token: device.token,
      sessionHash: device.sessionHash,
      signingPublicKey: device.signingPublicKey,
      fingerprint: device.fingerprint,
      session: device.session,
      siblingDevice: device,
    });
    const makeSiblingManager = (device) => {
      const siblingAccount = makeSiblingAccount(device);
      const siblingFetch = authenticatedFetch(baseUrl, siblingAccount.token);
      const siblingTransport = createMlsTransportApi(makeHttpFetch(siblingAccount), device.session);
      const siblingVault = createMlsStateVault(createMemoryStore());
      const siblingManager = makeManager(
        siblingAccount, masterA.masterKey, siblingTransport,
        siblingVault, createTestLockManager(), device.session, siblingFetch,
      );
      return { account: siblingAccount, fetcher: siblingFetch, transport: siblingTransport, manager: siblingManager };
    };
    const coordinatorDevice = accountA.siblingDevices[0];
    const targetDevice = accountA.siblingDevices[1];
    if (!coordinatorDevice || !targetDevice) throw new Error("Local MLS E2E did not prepare both sibling devices");
    const coordinator = makeSiblingManager(coordinatorDevice);
    const target = makeSiblingManager(targetDevice);
    // Registration happens inside addSameAccountDeviceToGroup, just before
    // each separate Welcome, so the second device never receives earlier epochs.

    const addSameAccountDeviceToGroup = async (siblingManager, label) => {
      const device = siblingManager.account.siblingDevice;
      const now = Date.now();
      const siblingSeedPath = join(tempRoot, "seed-" + device.deviceId + ".sql");
      const siblingSeedSql = [
        "INSERT INTO account_devices (device_uuid, account_uuid, signing_public_key, signing_key_fingerprint, created_at, last_seen_at) VALUES (" +
          [device.deviceId, accountA.accountUuid, device.signingPublicKey, device.fingerprint, now, now]
            .map(sql).join(", ") + ");",
        "INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at, device_uuid) VALUES (" +
          [device.sessionHash, accountA.accountUuid, now, now + 86400000, device.deviceId]
            .map(sql).join(", ") + ");",
      ].join("\n") + "\n";
      await writeFile(siblingSeedPath, siblingSeedSql, { mode: 0o600 });
      await runWrangler([
        "d1", "execute", databaseName,
        "--local", "--persist-to", statePath,
        "--file", siblingSeedPath, "--yes", ...configArgs,
      ]);
      const keyPackageId = randomUUID();
      const publishedSibling = await siblingManager.manager.publishKeyPackage(keyPackageId);
      if (publishedSibling.packageId !== keyPackageId) {
        throw new Error(label + " sibling did not publish its own MLS KeyPackage");
      }
      await prepareMlsConversationInvitation(
        restartedB, conversationId, accountA.publicId, keyPackageId,
      );
      const sentPackets = await flushMlsConversationOutbox(restartedB, conversationId);
      if (sentPackets !== 2) {
        throw new Error(label + " sibling invitation did not deliver Commit and targeted Welcome");
      }
      await syncMlsConversation(restartedA, conversationId);
      const joinedSibling = await syncMlsConversation(siblingManager.manager, conversationId);
      if (!joinedSibling.joined || joinedSibling.acceptedWelcomes.length !== 1) {
        throw new Error(label + " sibling did not join the shared MLS group");
      }
      return joinedSibling;
    };

    await addSameAccountDeviceToGroup(coordinator, "Coordinator");
    process.stdout.write("Cross-device MLS E2E: coordinator sibling joined.\n");
    await addSameAccountDeviceToGroup(target, "Target");
    process.stdout.write("Cross-device MLS E2E: target sibling joined.\n");
    // Deliberately leave the coordinator one epoch behind. The removal manager
    // must synchronize its inbox before building the Remove Commit.
    process.stdout.write("Cross-device MLS E2E: coordinator intentionally left one epoch behind.\n");

    process.stdout.write("Cross-device MLS E2E: revoking target sibling.\n");
    const revokeTarget = await authenticatedFetch(baseUrl, accountA.token)(
      "/api/v1/devices/" + targetDevice.deviceId + "/revoke",
      { method: "POST", headers: { Accept: "application/json" } },
    );
    if (!revokeTarget.ok) {
      throw new Error("Local Worker could not revoke the target sibling device: " +
        revokeTarget.status + " " + await revokeTarget.text());
    }

    process.stdout.write("Cross-device MLS E2E: elected coordinator preparing Remove Commit.\n");
    const coordinatedRemoval = await coordinator.manager.removeDeviceFromConversations(targetDevice.deviceId);
    process.stdout.write("Cross-device MLS E2E: coordinator Remove Commit submitted.\n");
    if (coordinatedRemoval.groups.length !== 1 ||
        coordinatedRemoval.groups[0].deliveryStatus !== "submitted" ||
        coordinatedRemoval.groups[0].removedLeafIndices.length !== 1) {
      throw new Error("The elected sibling device did not create and submit one standard MLS Remove Commit: " +
        JSON.stringify(coordinatedRemoval.groups));
    }
    const revocationDeliveries = attempts.filter((item) =>
      item.revocationTargetDeviceId === targetDevice.deviceId
    );
    if (revocationDeliveries.length !== 1 ||
        revocationDeliveries[0].deviceId !== coordinatorDevice.deviceId ||
        revocationDeliveries[0].packetType !== "commit" ||
        !revocationDeliveries[0].bytes) {
      throw new Error("Local D1 did not accept exactly one target-bound Remove Commit from the elected coordinator");
    }

    // A competing active account device sees the durable committed marker,
    // consumes the canonical Commit from its inbox, and cannot author a fork.
    process.stdout.write("Cross-device MLS E2E: second device attempting cleanup.\n");
    const competingCleanup = await restartedA.removeDeviceFromConversations(targetDevice.deviceId);
    process.stdout.write("Cross-device MLS E2E: second device observed coordinator.\n");
    if (competingCleanup.scannedConversationGroups !== 1 || competingCleanup.groups.length !== 0) {
      throw new Error("The second active device did not apply the canonical Remove Commit before attempting a local removal");
    }
    const competingAttempts = attempts.filter((item) =>
      item.revocationTargetDeviceId === targetDevice.deviceId
    );
    if (competingAttempts.length !== 1) {
      throw new Error("The second active device created a competing MLS Remove Commit");
    }
    process.stdout.write("Cross-device MLS E2E: third group member processing Remove Commit.\n");
    const memberAfterRemoval = await syncMlsConversation(restartedB, conversationId);
    process.stdout.write("Cross-device MLS E2E: third member processed Remove Commit.\n");
    if (memberAfterRemoval.processed < 1) {
      throw new Error("The other conversation member did not receive the canonical coordinator Commit");
    }
    let revokedPollingBlocked = false;
    try {
      await target.transport.pollDeliveries(conversationId);
    } catch {
      revokedPollingBlocked = true;
    }
    if (!revokedPollingBlocked) {
      throw new Error("The revoked sibling device could still poll new MLS deliveries");
    }
    process.stdout.write(
      "Local Worker + persistent D1 cross-device MLS revocation E2E passed: two active sibling sessions, target leaf added, target server-revoked, one sibling elected and committed, lagging sibling synchronized exact delivery bytes then observed target already excluded without a second Commit, and revoked polling denied.\n",
    );

    const backupFetch = authenticatedFetch(baseUrl, accountA.token);
    const backupUrl = baseUrl + "/api/v1/mls/history-backups";
    const backupPayload = randomBytes(300_000);
    const backupManifest = {
      accountPublicId: accountA.publicId,
      deviceId: accountA.deviceId,
      snapshotId: randomUUID(),
      revision: 1,
      expectedRevision: null,
      schemaVersion: 1,
      chunkCount: 2,
      totalBytes: backupPayload.byteLength,
      ciphertextSha256: sha256Base64Url(backupPayload),
      salt: randomBytes(16).toString("base64url"),
      nonce: randomBytes(12).toString("base64url"),
    };
    const backupManifestBytes = encodeMlsHistoryBackupManifest(backupManifest);
    const backupSignature = Buffer.from(await accountA.session.cipherSuite.signature.sign(
      accountA.session.signatureKeyPair.signKey,
      backupManifestBytes,
    )).toString("base64url");
    backupManifestBytes.fill(0);

    const startBackupResponse = await backupFetch(backupUrl + "/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manifest: backupManifest, signature: backupSignature }),
    });
    if (startBackupResponse.status !== 201) {
      throw new Error("Local Worker rejected a valid signed history backup start: " +
        startBackupResponse.status + " " + await startBackupResponse.text());
    }

    for (let index = 0; index < backupManifest.chunkCount; index += 1) {
      const start = index * 256 * 1024;
      const end = Math.min(backupPayload.byteLength, start + 256 * 1024);
      const chunk = Buffer.from(backupPayload.subarray(start, end));
      const chunkResponse = await backupFetch(
        backupUrl + "/" + backupManifest.snapshotId + "/chunks/" + index,
        { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: chunk },
      );
      if (chunkResponse.status !== 201) {
        throw new Error("Local Worker rejected valid history backup chunk " + index + ": " +
          chunkResponse.status + " " + await chunkResponse.text());
      }
      chunk.fill(0);
    }

    const duplicateChunk = Buffer.from(backupPayload.subarray(0, 256 * 1024));
    const duplicateResponse = await backupFetch(
      backupUrl + "/" + backupManifest.snapshotId + "/chunks/0",
      { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: duplicateChunk },
    );
    duplicateChunk.fill(0);
    if (duplicateResponse.status !== 200) {
      throw new Error("History backup chunk retry was not idempotent");
    }

    const finalizeResponse = await backupFetch(backupUrl + "/" + backupManifest.snapshotId + "/finalize", {
      method: "POST",
    });
    if (finalizeResponse.status !== 200) {
      throw new Error("Local Worker failed to finalize a complete signed history archive: " +
        finalizeResponse.status + " " + await finalizeResponse.text());
    }

    const activeResponse = await backupFetch(backupUrl + "/active", { method: "GET" });
    if (!activeResponse.ok) throw new Error("Local Worker did not expose the active MLS history archive");
    const activeBackup = await activeResponse.json();
    if (activeBackup.manifest.snapshotId !== backupManifest.snapshotId ||
        activeBackup.manifest.revision !== 1 ||
        activeBackup.signature !== backupSignature ||
        activeBackup.signingPublicKey !== accountA.signingPublicKey ||
        !await verifyMlsHistoryBackupManifestSignature(
          activeBackup.manifest, activeBackup.signingPublicKey, activeBackup.signature,
        )) {
      throw new Error("Downloaded history backup manifest signature or metadata did not verify");
    }

    const downloadedChunks = [];
    for (let index = 0; index < backupManifest.chunkCount; index += 1) {
      const chunkResponse = await backupFetch(
        backupUrl + "/" + backupManifest.snapshotId + "/chunks/" + index,
        { method: "GET" },
      );
      if (!chunkResponse.ok) throw new Error("Local Worker could not download active history chunk " + index);
      downloadedChunks.push(Buffer.from(await chunkResponse.arrayBuffer()));
    }
    const downloadedArchive = Buffer.concat(downloadedChunks);
    if (!downloadedArchive.equals(backupPayload)) {
      throw new Error("Downloaded encrypted history archive differs from uploaded ciphertext");
    }
    downloadedArchive.fill(0);
    backupPayload.fill(0);

    const nextPayload = randomBytes(4096);
    const nextManifest = {
      ...backupManifest,
      snapshotId: randomUUID(),
      revision: 2,
      expectedRevision: 1,
      chunkCount: 1,
      totalBytes: nextPayload.byteLength,
      ciphertextSha256: sha256Base64Url(nextPayload),
      salt: randomBytes(16).toString("base64url"),
      nonce: randomBytes(12).toString("base64url"),
    };
    const nextManifestBytes = encodeMlsHistoryBackupManifest(nextManifest);
    const nextSignature = Buffer.from(await accountA.session.cipherSuite.signature.sign(
      accountA.session.signatureKeyPair.signKey,
      nextManifestBytes,
    )).toString("base64url");
    nextManifestBytes.fill(0);
    const nextStart = await backupFetch(backupUrl + "/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manifest: nextManifest, signature: nextSignature }),
    });
    if (nextStart.status !== 201) throw new Error("Second signed history backup revision did not start");
    const nextChunk = Buffer.from(nextPayload);
    const nextChunkResponse = await backupFetch(
      backupUrl + "/" + nextManifest.snapshotId + "/chunks/0",
      { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: nextChunk },
    );
    nextChunk.fill(0);
    if (nextChunkResponse.status !== 201) throw new Error("Second signed history backup chunk was rejected");
    const nextFinalize = await backupFetch(backupUrl + "/" + nextManifest.snapshotId + "/finalize", {
      method: "POST",
    });
    if (nextFinalize.status !== 200) {
      throw new Error("CAS did not publish the second encrypted backup revision: " +
        nextFinalize.status + " " + await nextFinalize.text());
    }
    const latestResponse = await backupFetch(backupUrl + "/active", { method: "GET" });
    const latestBackup = await latestResponse.json();
    if (latestBackup.manifest.revision !== 2 ||
        latestBackup.manifest.snapshotId !== nextManifest.snapshotId) {
      throw new Error("Active history backup pointer did not advance to revision 2");
    }
    nextPayload.fill(0);

    const crossAccountResponse = await authenticatedFetch(baseUrl, accountB.token)(
      backupUrl + "/active", { method: "GET" },
    );
    if (crossAccountResponse.status !== 404) {
      throw new Error("A different account could read another account's active history backup");
    }

    const staleManifest = {
      ...nextManifest,
      snapshotId: randomUUID(),
      revision: 2,
      expectedRevision: 1,
    };
    const staleBytes = encodeMlsHistoryBackupManifest(staleManifest);
    const staleSignature = Buffer.from(await accountA.session.cipherSuite.signature.sign(
      accountA.session.signatureKeyPair.signKey,
      staleBytes,
    )).toString("base64url");
    staleBytes.fill(0);
    const staleStart = await backupFetch(backupUrl + "/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manifest: staleManifest, signature: staleSignature }),
    });
    if (staleStart.status !== 409) {
      throw new Error("Worker accepted a stale history backup revision instead of rejecting its CAS");
    }

    let pendingClientUpload = null;
    const pendingUploadStore = {
      async getPendingUpload(accountId) {
        return pendingClientUpload && pendingClientUpload.accountPublicId === accountId
          ? structuredClone(pendingClientUpload)
          : null;
      },
      async putPendingUpload(upload) {
        if (pendingClientUpload &&
            pendingClientUpload.manifest.snapshotId !== upload.manifest.snapshotId) return false;
        pendingClientUpload = structuredClone(upload);
        return true;
      },
      async removePendingUpload(accountId, snapshotId) {
        if (!pendingClientUpload ||
            pendingClientUpload.accountPublicId !== accountId ||
            pendingClientUpload.manifest.snapshotId !== snapshotId) return false;
        pendingClientUpload = null;
        return true;
      },
    };
    let loseFirstChunkResponse = true;
    const interruptingBackupFetch = async (input, init = {}) => {
      const response = await backupFetch(input, init);
      if (loseFirstChunkResponse &&
          init.method === "PUT" &&
          String(input).includes("/chunks/0")) {
        loseFirstChunkResponse = false;
        throw new Error("simulated network interruption after chunk commit");
      }
      return response;
    };
    const interruptedBackupApi = createMlsHistoryBackupApi(interruptingBackupFetch);
    let interruptionObserved = false;
    try {
      await interruptedBackupApi.upload({
        session: accountA.session,
        vault,
        masterKey: masterA.masterKey,
        pendingUploadStore,
      });
    } catch (error) {
      interruptionObserved = String(error).includes("simulated network interruption");
    }
    if (!interruptionObserved || !pendingClientUpload) {
      throw new Error("Interrupted client backup upload did not retain its encrypted pending snapshot");
    }

    const historyBackupApi = createMlsHistoryBackupApi(backupFetch);
    const clientUpload = await historyBackupApi.upload({
      session: accountA.session,
      vault,
      masterKey: masterA.masterKey,
      pendingUploadStore,
    });
    if (pendingClientUpload !== null) {
      throw new Error("Successful resumed client backup upload did not clear its pending snapshot");
    }
    if (clientUpload.revision !== 3 || !clientUpload.snapshotId ||
        !Number.isSafeInteger(clientUpload.createdAt)) {
      throw new Error("Client MLS history backup API did not publish revision 3");
    }

    const clientDownload = await historyBackupApi.download({
      accountPublicId: accountA.publicId,
      masterKey: masterA.masterKey,
    });
    if (!clientDownload ||
        clientDownload.revision !== 3 ||
        clientDownload.snapshotId !== clientUpload.snapshotId ||
        clientDownload.records.length === 0) {
      throw new Error("Client MLS history backup API did not restore completed vault messages");
    }
    const restoredHistoryRecords = clientDownload.records.length;
    clientDownload.records.forEach(record => record.payload.fill(0));

    // Verify the same encrypted archive can be recovered in a separate clean
    // Chromium BrowserContext with no prior IndexedDB or local-storage state.
    backupBrowserServer = await startHistoryBackupBrowserServer(baseUrl, accountA.token);
    backupBrowser = await chromium.launch({ headless: true });
    const cleanBackupContext = await backupBrowser.newContext({ serviceWorkers: "block" });
    // The local test proxy authenticates Worker API requests for this isolated
    // context; no cookie, IndexedDB or local-storage state is seeded in Chromium.
    const cleanBackupPage = await cleanBackupContext.newPage();
    const cleanBackupPageErrors = [];
    cleanBackupPage.on("pageerror", error => cleanBackupPageErrors.push(error.message));
    await cleanBackupPage.goto(
      backupBrowserServer.url + "/scripts/fixtures/mls-history-backup-browser.html",
      { waitUntil: "networkidle" },
    );
    await cleanBackupPage.waitForFunction(
      () => typeof window.restoreHistoryBackupInFreshBrowser === "function",
      null,
      { timeout: 20000 },
    );
    const cleanContextResult = await cleanBackupPage.evaluate(async (input) => {
      return window.restoreHistoryBackupInFreshBrowser(input);
    }, {
      accountPublicId: accountA.publicId,
      opaqueExportKey: opaqueExportKeyA,
      passwordKeyEnvelope: masterA.passwordKeyEnvelope,
    });
    if (cleanBackupPageErrors.length > 0) {
      throw new Error("Clean backup browser page errors: " + JSON.stringify(cleanBackupPageErrors));
    }
    if (cleanContextResult.hadArchiveBefore !== false ||
        cleanContextResult.localStorageEntriesBefore !== 0 ||
        cleanContextResult.revision !== clientUpload.revision ||
        cleanContextResult.snapshotId !== clientUpload.snapshotId ||
        cleanContextResult.recordCount !== restoredHistoryRecords ||
        cleanContextResult.cachedLocally !== true ||
        cleanContextResult.localSnapshotId !== clientUpload.snapshotId ||
        cleanContextResult.localRevision !== clientUpload.revision ||
        cleanContextResult.renderedConversationCount < 1 ||
        cleanContextResult.renderedMessageCount !== cleanContextResult.applicationMessageCount ||
        cleanContextResult.renderedReadOnlyCount !== cleanContextResult.applicationMessageCount ||
        cleanContextResult.renderedMessageTexts.length !== cleanContextResult.applicationMessageCount) {
      throw new Error("Clean second-browser encrypted history restore did not match the remote snapshot: " +
        JSON.stringify(cleanContextResult));
    }
    await cleanBackupContext.close();
    await backupBrowser.close();
    backupBrowser = null;
    await backupBrowserServer.server.close();
    backupBrowserServer = null;

    // Now verify a genuinely new device can restore old read-only history,
    // start with no MLS ClientState, and join only through its own targeted Welcome.
    let freshDeviceSession = null;
    let freshArchiveMap = null;
    let freshBeforeWelcome = null;
    let oldDeviceAfterCommit = null;
    let freshAfterWelcome = null;
    let freshLiveAfterWelcome = null;
    try {
      const currentHistoryApi = createMlsHistoryBackupApi(backupFetch);
      const currentBackup = await currentHistoryApi.upload({
        session: accountA.session,
        vault,
        masterKey: masterA.masterKey,
      });
      const freshDownload = await currentHistoryApi.download({
        accountPublicId: accountA.publicId,
        masterKey: masterA.masterKey,
      });
      if (!freshDownload ||
          freshDownload.snapshotId !== currentBackup.snapshotId ||
          freshDownload.revision !== currentBackup.revision) {
        throw new Error("Latest real MLS history snapshot could not be restored on the new device");
      }
      freshArchiveMap = decodeMlsHistoryArchiveMessages(freshDownload.records);
      const archivedConversation = freshArchiveMap.get(conversationId) ?? [];
      const archivedTexts = archivedConversation.map(item => decoder.decode(item.message));
      if (archivedConversation.length < 3 ||
          !archivedTexts.includes("Local Worker + D1 MLS message A to B") ||
          !archivedTexts.includes("Local Worker + D1 MLS message B to A") ||
          !archivedTexts.includes("MLS survives manager restart on local D1") ||
          archivedConversation.some(item => item.archived !== true)) {
        throw new Error("The new device archive does not contain the completed two-way MLS history as read-only messages");
      }

      const freshDeviceRecords = new Map();
      const freshDeviceKeyStore = {
        async get(accountPublicId) {
          const value = freshDeviceRecords.get(accountPublicId);
          return value ? structuredClone(value) : null;
        },
        async put(record) {
          freshDeviceRecords.set(record.accountPublicId, structuredClone(record));
        },
        async remove(accountPublicId) {
          freshDeviceRecords.delete(accountPublicId);
        },
      };
      const freshDeviceFetch = authenticatedFetch(baseUrl, accountA.freshDeviceToken);
      const freshDeviceRegistration = createDeviceRegistrationManager({
        fetcher: freshDeviceFetch,
        store: freshDeviceKeyStore,
      });
      freshDeviceSession = await freshDeviceRegistration.ensureRegistered(
        accountA.publicId,
        masterA.masterKey,
      );
      const freshVault = createMlsStateVault(createMemoryStore());
      const freshLocks = createTestLockManager();
      const freshTransport = createMlsTransportApi(
        freshDeviceFetch,
        freshDeviceSession,
      );
      const freshManager = makeManager(
        accountA,
        masterA.masterKey,
        freshTransport,
        freshVault,
        freshLocks,
        freshDeviceSession,
        freshDeviceFetch,
      );
      const hasFreshDeviceGroup = async () => {
        const group = await loadMlsConversationGroup(freshManager, conversationId);
        if (!group) return false;
        await group.close();
        return true;
      };

      if (await hasFreshDeviceGroup()) {
        throw new Error("A fresh device unexpectedly inherited old MLS group state");
      }
      freshBeforeWelcome = await syncMlsConversation(freshManager, conversationId);
      if (freshBeforeWelcome.joined ||
          freshBeforeWelcome.acceptedWelcomes.length !== 0 ||
          await hasFreshDeviceGroup()) {
        throw new Error("Restoring archived history incorrectly joined or created an MLS group before Welcome");
      }

      const freshPackageId = randomUUID();
      const freshPublished = await freshManager.publishKeyPackage(freshPackageId);
      if (freshPublished.packageId !== freshPackageId) {
        throw new Error("Fresh device did not publish its own MLS KeyPackage");
      }
      const packagesForFreshDevice = await restartedB.listKeyPackages(conversationId, 20);
      if (!packagesForFreshDevice.some(item =>
        item.packageId === freshPackageId &&
        item.ownerPublicId === accountA.publicId &&
        item.deviceId === freshDeviceSession.deviceId
      )) {
        throw new Error("The existing group member could not find the newly registered device KeyPackage");
      }

      await prepareMlsConversationInvitation(
        restartedB,
        conversationId,
        accountA.publicId,
        freshPackageId,
      );
      const freshInvitationPackets = await flushMlsConversationOutbox(restartedB, conversationId);
      if (freshInvitationPackets !== 2) {
        throw new Error("The new device invitation did not durably deliver both Commit and targeted Welcome");
      }

      // Existing members receive the Commit. Per-device receipts ensure the old
      // device does not even receive the Welcome addressed to its new sibling.
      oldDeviceAfterCommit = await syncMlsConversation(restartedA, conversationId);
      if (!oldDeviceAfterCommit.joined ||
          oldDeviceAfterCommit.skippedWelcomes.length !== 0 ||
          oldDeviceAfterCommit.acceptedWelcomes.length !== 0) {
        throw new Error("The existing device failed to process the Commit or received the Welcome targeted to its new sibling");
      }

      freshAfterWelcome = await syncMlsConversation(freshManager, conversationId);
      if (!freshAfterWelcome.joined ||
          freshAfterWelcome.acceptedWelcomes.length !== 1 ||
          freshAfterWelcome.skippedWelcomes.length !== 0 ||
          !await hasFreshDeviceGroup()) {
        throw new Error("The fresh device did not join the MLS group by accepting its targeted Welcome");
      }

      if (freshAfterWelcome.messages.some(item =>
        archivedTexts.includes(decoder.decode(item.message))
      )) {
        throw new Error("Old archived messages were imported into the new device MLS ClientState");
      }

      const postWelcomeText = "Live MLS message after the fresh device accepted Welcome";
      const postWelcomeBytes = encoder.encode(postWelcomeText);
      try {
        await sendMlsConversationMessage(restartedA, conversationId, postWelcomeBytes);
      } finally {
        postWelcomeBytes.fill(0);
      }
      freshLiveAfterWelcome = await syncMlsConversation(freshManager, conversationId);
      if (!freshLiveAfterWelcome.joined ||
          !freshLiveAfterWelcome.messages.some(item =>
            item.direction === "inbound" && decoder.decode(item.message) === postWelcomeText
          )) {
        throw new Error("The fresh device could not decrypt a new live MLS message after Welcome");
      }

      const mergedAfterWelcome = mergeMlsConversationMessages(
        freshLiveAfterWelcome.messages,
        freshArchiveMap.get(conversationId) ?? [],
      );
      const mergedArchivedCount = mergedAfterWelcome.filter(item => item.archived).length;
      const mergedLiveCount = mergedAfterWelcome.filter(item => !item.archived).length;
      if (mergedArchivedCount !== archivedConversation.length ||
          mergedLiveCount !== freshLiveAfterWelcome.messages.length ||
          mergedAfterWelcome.filter(item => decoder.decode(item.message) === postWelcomeText).length !== 1) {
        throw new Error("Read-only archive and post-Welcome live MLS history did not merge without duplication");
      }

      process.stdout.write(
        "Fresh-device MLS rejoin E2E passed: remote read-only archive restored without ClientState; new device registered its own KeyPackage; old device processed Commit and left targeted Welcome untouched; fresh device joined only after Welcome, then decrypted a new live message ("
        + mergedArchivedCount + " archived + " + mergedLiveCount + " live).\\n",
      );
    } finally {
      for (const result of [freshBeforeWelcome, oldDeviceAfterCommit, freshAfterWelcome, freshLiveAfterWelcome]) {
        for (const message of result?.messages ?? []) {
          message.message.fill(0);
          message.authenticatedData.fill(0);
        }
      }
      wipeMlsHistoryArchiveMap(freshArchiveMap ?? new Map());
      freshDeviceSession?.dispose();
    }

    process.stdout.write(
      "Clean second-browser MLS history restore E2E passed: no prior IndexedDB, same recovered account master key, verified remote manifest/chunks/AAD and new encrypted IndexedDB snapshot (" +
      cleanContextResult.recordCount + " records; " +
      cleanContextResult.renderedMessageCount + " messages rendered read-only across " +
      cleanContextResult.renderedConversationCount + " conversations).\\n",
    );

    process.stdout.write(
      "Client MLS history backup API E2E passed: vault encryption, signed multipart upload, manifest/chunk download, digest verification and authenticated history restore (" +
      restoredHistoryRecords + " records).\\n",
    );

    process.stdout.write(
      "Local Worker + D1 MLS history backup E2E passed: signed start, chunk retry, finalize, manifest verification, two-chunk download, revision CAS and cross-account isolation.\\n",
    );

    process.stdout.write(
      "Local Worker + persistent D1 MLS E2E passed: publish, claim, Commit/Welcome, two-way ciphertext, history restore and post-restart send.\n",
    );
  } finally {
    firstMessage?.fill(0);
    replyMessage?.fill(0);
    restartMessage?.fill(0);
    for (const item of attempts) item.bytes?.fill(0);
    accountA?.session.dispose();
    for (const device of accountA?.siblingDevices ?? []) device.session.dispose();
    accountB?.session.dispose();
    if (backupBrowser) await backupBrowser.close().catch(() => undefined);
    if (backupBrowserServer) await backupBrowserServer.server.close().catch(() => undefined);
    await stopWorker(worker);
    await rm(tempRoot, { recursive: true, force: true });
  }
}

await main();
