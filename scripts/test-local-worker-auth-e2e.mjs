import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as opaque from "@serenity-kit/opaque";
import { chromium } from "playwright";
import { AuthApiError, createAuthApi } from "../.test-build/src/client/auth-api.js";
import { createAuthFlow } from "../.test-build/src/client/auth-flow.js";
import { createDeviceRegistrationManager } from "../.test-build/src/client/device-registration.js";
import { createMlsGroupManager } from "../.test-build/src/client/mls-group-manager.js";
import { createMlsStateVault } from "../.test-build/src/client/mls-vault.js";
import { encodeMlsInboxRecord } from "../.test-build/src/client/mls-inbox-record.js";
import { createMlsHistoryBackupApi } from "../.test-build/src/client/mls-history-backup-api.js";
import {
  flushMlsConversationOutbox,
  prepareMlsConversationInvitation,
  queueMlsConversationMessage,
  syncMlsConversation,
} from "../.test-build/src/client/mls-conversation-service.js";
import { createMlsTransportApi } from "../.test-build/src/client/mls-transport-api.js";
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
const decoder = new TextDecoder();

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

async function inspectRememberedAccountKeyRecords(page) {
  return page.evaluate(async () => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open("sky-messenger-account-key-vault", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("account-keys")) {
          request.result.createObjectStore("account-keys", { keyPath: "accountPublicId" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("Could not inspect remembered account keys"));
      request.onblocked = () => reject(new Error("Remembered account key database is blocked"));
    });

    try {
      if (!database.objectStoreNames.contains("account-keys")) return [];
      const records = await new Promise((resolve, reject) => {
        const request = database.transaction("account-keys", "readonly")
          .objectStore("account-keys")
          .getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("Could not read remembered account keys"));
      });
      return records.map((record) => ({
        accountPublicId: record.accountPublicId,
        fields: Object.keys(record).sort(),
        keyType: record.masterKey?.type ?? null,
        extractable: record.masterKey?.extractable ?? null,
        algorithm: record.masterKey?.algorithm?.name ?? null,
        usages: Array.isArray(record.masterKey?.usages) ? [...record.masterKey.usages] : [],
        proofPresent: Boolean(record.proof && record.proof.version === 1),
      }));
    } finally {
      database.close();
    }
  });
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

async function runPwaBrowserE2E(baseUrl, login, password, phoneNumber, markRecoveryKeyLegacy, seedHistoryArchive) {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ serviceWorkers: "block" });
  let recoveryContext = null;
  let passwordContext = null;
  const page = await context.newPage();
  const requestBodies = [];
  const pageErrors = [];
  const apiResponses = [];

  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", async (response) => {
    try {
      const url = new URL(response.url());
      if (!url.pathname.startsWith("/api/v1/")) return;
      let code = "";
      if (!response.ok()) {
        const payload = await response.json().catch(() => null);
        if (payload && typeof payload.error === "string") code = payload.error;
      }
      apiResponses.push({ path: url.pathname, status: response.status(), code });
    } catch {
      // Only safe route/status metadata is collected for test diagnostics.
    }
  });
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    try {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/v1/")) {
        const body = request.postData();
        if (body) requestBodies.push(body);
      }
    } catch {
      // Ignore non-URL browser requests; they are outside the authenticated API.
    }
  });

  let recoveryPhrase = "";
  let seededHistory = null;
  try {
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    assert.equal(await page.locator("#remember-device").count(), 0,
      "SKY must not ask the user to opt into persistent login");
    await page.locator("#tab-register").click();
    await page.locator("#register-submit").waitFor({ state: "visible" });
    await page.waitForFunction(
      () => {
        const button = document.querySelector("#register-submit");
        return button !== null && !button.disabled;
      },
      null,
      { timeout: 15000 },
    );

    await page.locator("#register-name").fill("SKY Browser User");
    await page.locator("#register-login").fill(login);
    await page.locator("#register-phone").fill(phoneNumber);
    await page.locator("#register-password").fill(password);
    await page.locator("#register-submit").click();

    try {
      await page.locator("#recovery-root .recovery-word strong").first().waitFor({
        state: "visible",
        timeout: 15000,
      });
    } catch (error) {
      const registerError = (await page.locator("#register-message").textContent())?.trim() || "";
      const serverStatus = (await page.locator("#server-status").textContent())?.trim() || "";
      throw new Error(
        "PWA registration did not open recovery setup: " +
        (error instanceof Error ? error.message : "unknown browser error") +
        "; formError=" + registerError +
        "; serverStatus=" + serverStatus +
        "; apiResponses=" + JSON.stringify(apiResponses) +
        "; pageErrors=" + JSON.stringify(pageErrors),
      );
    }
    const recoveryWords = await page.locator("#recovery-root .recovery-word strong").allTextContents();
    assert.equal(recoveryWords.length, 12, "PWA must display twelve recovery words");
    recoveryPhrase = recoveryWords.join(" ");

    await page.getByRole("button", { name: "Я записал слова" }).click();
    await page.locator('input[name="recovery-word-3"]').fill(recoveryWords[2] ?? "");
    await page.locator('input[name="recovery-word-5"]').fill(recoveryWords[4] ?? "");
    await page.locator('input[name="recovery-word-11"]').fill(recoveryWords[10] ?? "");
    await page.getByRole("button", { name: "Подтвердить" }).click();

    await page.locator("#account-panel").waitFor({ state: "visible", timeout: 30000 });
    assert.equal(await page.locator("#main-view-chats").isVisible(), true,
      "Successful registration must land on the SKY Chats home screen");
    assert.equal(await page.locator("#stories-panel").isVisible(), false,
      "Stories stay hidden until publishing and viewing are implemented");
    assert.equal(await page.locator("#chat-category-tabs").isVisible(), true,
      "Chat categories must be available on the Chats home screen");
    assert.equal(await page.locator("#unread-chat-badge").isVisible(), false,
      "The global unread-chat badge must be hidden when there are no unread conversations");
    await page.locator('[data-main-nav="contacts"]').click();
    assert.equal(await page.locator("#main-view-contacts").isVisible(), true,
      "The Contacts navigation item must open the Contacts view");
    await page.locator('[data-main-nav="calls"]').click();
    assert.equal(await page.locator("#main-view-calls").isVisible(), true,
      "The Calls navigation item must open the honest not-yet-connected state");
    await page.locator('[data-main-nav="profile"]').click();
    assert.equal(await page.locator("#main-view-profile").isVisible(), true,
      "The Profile navigation item must expose account and device controls");
    await page.locator('[data-main-nav="chats"]').click();
    const createdAccountText = await page.locator("#account-copy").textContent();
    assert.match(createdAccountText ?? "", /SKY ID [0-9]{9}/u);
    const accountId = createdAccountText?.match(/SKY ID ([0-9]{9})/u)?.[1];
    assert.ok(accountId, "PWA registration must return a nine-digit SKY ID");
    const rememberedRecords = await inspectRememberedAccountKeyRecords(page);
    assert.equal(rememberedRecords.length, 1,
      "Registration must automatically persist exactly one account key");
    assert.equal(rememberedRecords[0]?.accountPublicId, accountId);
    assert.deepEqual(rememberedRecords[0]?.fields,
      ["accountPublicId", "masterKey", "proof", "savedAt"],
      "IndexedDB must store only the account ID, non-extractable key, proof and timestamp");
    assert.equal(rememberedRecords[0]?.keyType, "secret");
    assert.equal(rememberedRecords[0]?.extractable, false,
      "The remembered CryptoKey must be non-extractable");
    assert.equal(rememberedRecords[0]?.algorithm, "HKDF");
    assert.deepEqual(rememberedRecords[0]?.usages, ["deriveKey"]);
    assert.equal(rememberedRecords[0]?.proofPresent, true);
    await markRecoveryKeyLegacy(accountId);

    await page.waitForFunction(
      () => document.querySelector("#server-status")?.textContent
        ?.toLowerCase().includes("устройство подтверждено") === true,
      null,
      { timeout: 30000 },
    );

    const registeredCookies = await context.cookies(baseUrl);
    const registrationCookie = registeredCookies.find((cookie) => cookie.name === "__Host-sky_session");
    assert.ok(registrationCookie, "PWA registration must establish a session cookie");
    assert.equal(registrationCookie.httpOnly, true);
    assert.equal(registrationCookie.secure, true);
    assert.equal(registrationCookie.sameSite, "Strict");
    assert.ok(
      registrationCookie.expires - Date.now() / 1000 > 360 * 24 * 60 * 60,
      "The persistent session cookie must remain valid for at least one year",
    );

    // A trusted browser reload must restore the server cookie and the same
    // non-extractable account master key from IndexedDB without a password prompt.
    await page.reload({ waitUntil: "networkidle" });
    await page.locator("#account-panel").waitFor({ state: "visible", timeout: 30000 });
    const refreshedCookies = await context.cookies(baseUrl);
    const refreshedSessionCookie = refreshedCookies.find((cookie) => cookie.name === "__Host-sky_session");
    assert.ok(refreshedSessionCookie, "Returning to SKY must retain the HttpOnly session cookie");
    assert.ok(
      refreshedSessionCookie.expires - Date.now() / 1000 > 360 * 24 * 60 * 60,
      "Opening SKY again must renew the long-lived session cookie",
    );
    assert.ok(
      (await page.locator("#account-copy").textContent())?.includes(accountId),
      "A trusted browser reload must restore the same account",
    );
    await page.waitForFunction(
      () => document.querySelector("#server-status")?.textContent
        ?.includes("Сессия восстановлена автоматически") === true,
      null,
      { timeout: 30000 },
    );
    assert.ok(apiResponses.some((response) =>
      response.path === "/api/v1/auth/me" && response.status === 200
    ), "PWA reload must validate the existing HttpOnly session with /auth/me");
    assert.equal((await inspectRememberedAccountKeyRecords(page)).length, 1,
      "Reload must preserve exactly one remembered account key");

    // Logout lives in Profile, so open that view before using the control.
    await page.locator('[data-main-nav="profile"]').click();
    await page.locator("#logout-button").waitFor({ state: "visible", timeout: 10000 });

    // Explicit logout must revoke the cookie and delete the remembered local key.
    await page.locator("#logout-button").click();
    await page.locator("#panel-login").waitFor({ state: "visible", timeout: 15000 });
    assert.equal(await page.locator("#account-panel").isVisible(), false);
    assert.equal(
      (await context.cookies(baseUrl)).some((cookie) => cookie.name === "__Host-sky_session"),
      false,
      "Explicit logout must clear the HttpOnly session cookie",
    );
    assert.deepEqual(await inspectRememberedAccountKeyRecords(page), [],
      "Explicit logout must delete the remembered CryptoKey from IndexedDB");

    await page.locator("#login-identifier").fill(login);
    await page.locator("#login-password").fill("incorrect-browser-password");
    await page.locator("#login-submit").click();
    await page.waitForFunction(
      () => (document.querySelector("#login-message")?.textContent ?? "").trim().length > 0,
      null,
      { timeout: 15000 },
    );
    assert.equal(await page.locator("#account-panel").isVisible(), false);
    // Correct password login also remembers this device automatically.
    await page.locator("#login-password").fill(password);
    await page.locator("#login-submit").click();
    await page.locator('#recovery-root textarea[name="existing-recovery-phrase"]').waitFor({
      state: "visible",
      timeout: 30000,
    });

    // A valid but unrelated phrase must be rejected locally before the server
    // issues a challenge. The prompt must remain usable for the original phrase.
    const wrongRecoveryPhrase = generateRecoveryPhrase();
    assert.notEqual(wrongRecoveryPhrase, recoveryPhrase);
    await page.locator('#recovery-root textarea[name="existing-recovery-phrase"]').fill(wrongRecoveryPhrase);
    await page.getByRole("button", { name: "Подтвердить прежнюю фразу" }).click();
    await page.locator("#recovery-root .recovery-error").waitFor({ state: "visible" });
    await page.waitForFunction(
      () => document.querySelector("#recovery-root .recovery-error")?.textContent
        ?.includes("не подходит к текущему аккаунту") === true,
      null,
      { timeout: 10000 },
    );
    assert.equal(
      apiResponses.some((response) => response.path === "/api/v1/auth/recovery/enroll/start"),
      false,
      "An unrelated phrase must not request an enrollment challenge",
    );
    assert.equal(
      await page.locator('#recovery-root textarea[name="existing-recovery-phrase"]').inputValue(),
      "",
      "A rejected phrase must be cleared from the prompt",
    );

    await page.locator('#recovery-root textarea[name="existing-recovery-phrase"]').fill(recoveryPhrase);
    await page.getByRole("button", { name: "Подтвердить прежнюю фразу" }).click();
    await page.locator("#account-panel").waitFor({ state: "visible", timeout: 30000 });
    const loggedInText = await page.locator("#account-copy").textContent();
    assert.ok(loggedInText?.includes(accountId), "Password login must restore the same SKY account");
    const passwordLoginRecords = await inspectRememberedAccountKeyRecords(page);
    assert.equal(passwordLoginRecords.length, 1,
      "A successful password login must automatically persist exactly one account key");
    assert.equal(passwordLoginRecords[0]?.accountPublicId, accountId);
    await page.waitForFunction(
      () => document.querySelector("#server-status")?.textContent
        ?.toLowerCase().includes("прежний код восстановления подтверждён") === true,
      null,
      { timeout: 30000 },
    );
    // The backup controls live in Profile, while showAccount() deliberately
    // returns to Chats after password/recovery authentication.
    await page.locator('[data-main-nav="profile"]').click();
    await page.locator("#history-backup-save").waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await page.locator("#history-backup-save").isVisible(), true,
      "Authenticated account must show the manual backup action");
    assert.equal(await page.locator("#history-backup-download").isVisible(), true,
      "Authenticated account must show the archive download action");
    assert.equal(await page.locator("#history-backup-save").isEnabled(), true,
      "Backup upload is enabled only after this device is confirmed");
    assert.equal(await page.locator("#history-backup-download").isEnabled(), true,
      "Backup download is enabled only after this device is confirmed");
    await page.locator("#history-backup-download").click();
    await page.waitForFunction(
      () => document.querySelector("#history-backup-status")?.textContent
        ?.includes("На сервере пока нет резервной копии") === true,
      null,
      { timeout: 15000 },
    );
    seededHistory = await seedHistoryArchive();
    assert.ok(seededHistory?.conversationId && seededHistory?.messageText,
      "The clean-browser recovery scenario must have a signed remote archive in a real conversation");
    assert.ok(
      apiResponses.some((response) =>
        response.path === "/api/v1/auth/recovery/enroll/finish" && response.status === 200
      ),
      "Legacy recovery enrollment must complete through the authenticated challenge endpoint",
    );

    await page.locator("#logout-button").click();
    await page.locator("#account-panel").waitFor({ state: "hidden", timeout: 15000 });
    const cookiesAfterLogout = await context.cookies(baseUrl);
    assert.equal(
      cookiesAfterLogout.some((cookie) => cookie.name === "__Host-sky_session"),
      false,
      "Logout must remove the browser session cookie",
    );

    // A fresh browser with the password must restore the account and remote history
    // without inheriting the first context's device key, session or IndexedDB.
    passwordContext = await browser.newContext({ serviceWorkers: "block" });
    const passwordPage = await passwordContext.newPage();
    passwordPage.on("pageerror", (error) => pageErrors.push(error.message));
    passwordPage.on("request", (request) => {
      if (request.method() !== "POST") return;
      try {
        const url = new URL(request.url());
        if (url.pathname.startsWith("/api/v1/")) {
          const body = request.postData();
          if (body) requestBodies.push(body);
        }
      } catch {
        // Ignore non-URL browser requests.
      }
    });
    passwordPage.on("response", async (response) => {
      try {
        const url = new URL(response.url());
        if (!url.pathname.startsWith("/api/v1/")) return;
        let code = "";
        if (!response.ok()) {
          const payload = await response.json().catch(() => null);
          if (payload && typeof payload.error === "string") code = payload.error;
        }
        apiResponses.push({ path: url.pathname, status: response.status(), code });
      } catch {
        // Collect route/status metadata only.
      }
    });
    await passwordPage.goto(baseUrl, { waitUntil: "networkidle" });
    await passwordPage.waitForFunction(
      () => {
        const button = document.querySelector("#login-submit");
        return button !== null && !button.disabled;
      },
      null,
      { timeout: 15000 },
    );
    assert.equal((await passwordContext.cookies(baseUrl)).some(
      (cookie) => cookie.name === "__Host-sky_session",
    ), false);
    await passwordPage.locator("#login-identifier").fill(login);
    await passwordPage.locator("#login-password").fill(password);
    await passwordPage.locator("#login-submit").click();
    await passwordPage.locator("#account-panel").waitFor({ state: "visible", timeout: 30000 });
    assert.ok(
      (await passwordPage.locator("#account-copy").textContent())?.includes(accountId),
      "A clean browser password login must unlock the same SKY account",
    );
    await passwordPage.waitForFunction(
      () => document.querySelector("#server-status")?.textContent
        ?.toLowerCase().includes("криптографическое устройство подтверждено") === true,
      null,
      { timeout: 30000 },
    );
    await passwordPage.locator('[data-main-nav="profile"]').click();
    const passwordCurrentDevice = passwordPage.locator(
      "#device-management-list .device-item[data-current-device='true']",
    );
    await passwordCurrentDevice.waitFor({ state: "visible", timeout: 15000 });
    const firstDeviceId = await passwordCurrentDevice.getAttribute("data-device-id");
    assert.ok(firstDeviceId, "Password login must register and list its current device");
    assert.equal(
      await passwordPage.locator("#device-management-list .device-item[data-current-device='true']").count(),
      1,
      "The password-login device must be marked current",
    );
    await passwordPage.waitForFunction(
      () => document.querySelector("#history-backup-status")?.textContent
        ?.includes("Сообщений в переписках: 1") === true,
      null,
      { timeout: 30000 },
    );
    assert.ok(apiResponses.some((response) =>
      response.path === "/api/v1/mls/history-backups/active" && response.status === 200
    ), "Clean password login must automatically download the authenticated remote archive");
    await passwordPage.locator('[data-main-nav="chats"]').click();
    // The test account now also has a group with this peer; bind the
    // history assertion to the exact direct conversation, not a shared display name.
    const passwordConversation = passwordPage.locator(
      '#conversation-list button[data-conversation-id="' + seededHistory.conversationId + '"]',
    );
    await passwordConversation.waitFor({ state: "visible", timeout: 15000 });
    await passwordConversation.click();
    const passwordRestoredArticle = passwordPage.locator("#message-history article")
      .filter({ hasText: seededHistory.messageText });
    await passwordRestoredArticle.waitFor({ state: "visible", timeout: 15000 });
    assert.equal(
      await passwordRestoredArticle.locator(".item-meta")
        .filter({ hasText: "Архив · только чтение" }).count(),
      1,
      "Clean password login must render the signed archive in the matching real conversation",
    );
    assert.equal(
      await passwordPage.locator("#mls-message-form").isVisible(),
      false,
      "Password-based history restore must not unlock live MLS messaging before a fresh Welcome",
    );
    assert.equal(
      requestBodies.join("\\n").includes(seededHistory.messageText),
      false,
      "Archived message plaintext must not be sent in clean-browser password login requests",
    );
    // Keep this first device's cookie session alive until a second clean browser revokes it.

    // A completely separate BrowserContext has no cookies, localStorage or IndexedDB
    // from the first device. The twelve-word recovery phrase must be sufficient to
    // restore the same account master key and create a fresh device identity.
    recoveryContext = await browser.newContext({ serviceWorkers: "block" });
    const recoveryPage = await recoveryContext.newPage();
    const recoveryLiveEvents = [];
    recoveryPage.on("websocket", (webSocket) => {
      let isSkyLiveSocket = false;
      try {
        isSkyLiveSocket = new URL(webSocket.url()).pathname === "/api/v1/live";
      } catch {
        return;
      }
      if (!isSkyLiveSocket) return;
      webSocket.on("framereceived", (frame) => {
        const payload = String(frame.payload);
        try {
          const event = JSON.parse(payload);
          if (event && typeof event === "object" && !Array.isArray(event)) {
            recoveryLiveEvents.push({
              type: typeof event.type === "string" ? event.type : "unknown",
              conversationId: typeof event.conversationId === "string" ? event.conversationId : null,
              createdAt: typeof event.createdAt === "number" ? event.createdAt : null,
            });
          }
        } catch {
          recoveryLiveEvents.push({ type: "non-json-frame" });
        }
        if (recoveryLiveEvents.length > 30) recoveryLiveEvents.shift();
      });
      webSocket.on("socketerror", (error) => {
        recoveryLiveEvents.push({ type: "socket-error", message: String(error).slice(0, 180) });
        if (recoveryLiveEvents.length > 30) recoveryLiveEvents.shift();
      });
    });
    recoveryPage.on("pageerror", (error) => pageErrors.push(error.message));
    recoveryPage.on("request", (request) => {
      if (request.method() !== "POST") return;
      try {
        const url = new URL(request.url());
        if (url.pathname.startsWith("/api/v1/")) {
          const body = request.postData();
          if (body) requestBodies.push(body);
        }
      } catch {
        // Ignore non-URL browser requests.
      }
    });
    recoveryPage.on("response", async (response) => {
      try {
        const url = new URL(response.url());
        if (!url.pathname.startsWith("/api/v1/")) return;
        let code = "";
        if (!response.ok()) {
          const payload = await response.json().catch(() => null);
          if (payload && typeof payload.error === "string") code = payload.error;
        }
        apiResponses.push({ path: url.pathname, status: response.status(), code });
      } catch {
        // Collect route/status metadata only.
      }
    });

    await recoveryPage.goto(baseUrl, { waitUntil: "networkidle" });
    assert.equal(await recoveryContext.cookies(baseUrl).then((items) =>
      items.some((cookie) => cookie.name === "__Host-sky_session")), false);
    await recoveryPage.locator('[data-tab="recoveryInfo"]').click();
    await recoveryPage.locator("#recovery-login").fill(login);
    await recoveryPage.locator("#recovery-phrase").fill(recoveryPhrase);
    await recoveryPage.locator("#recovery-submit").click();

    try {
      await recoveryPage.locator("#account-panel").waitFor({ state: "visible", timeout: 30000 });
    } catch (error) {
      const recoveryError = (await recoveryPage.locator("#recovery-message").textContent())?.trim() || "";
      const recoveryStatus = (await recoveryPage.locator("#server-status").textContent())?.trim() || "";
      throw new Error(
        "Clean-context phrase recovery failed: " +
        (error instanceof Error ? error.message : "unknown browser error") +
        "; formError=" + recoveryError +
        "; serverStatus=" + recoveryStatus +
        "; apiResponses=" + JSON.stringify(apiResponses) +
        "; pageErrors=" + JSON.stringify(pageErrors),
      );
    }

    const recoveredAccountText = await recoveryPage.locator("#account-copy").textContent();
    assert.ok(
      recoveredAccountText?.includes(accountId),
      "A clean browser context must recover the same SKY account",
    );
    assert.equal(
      await recoveryPage.locator("#recovery-phrase").inputValue(),
      "",
      "The recovery phrase must be cleared from the browser form after success",
    );
    await recoveryPage.waitForFunction(
      () => {
        const status = document.querySelector("#server-status")?.textContent?.toLowerCase() ?? "";
        return status.includes("новое криптографическое устройство создано и подтверждено");
      },
      null,
      { timeout: 30000 },
    );

    await recoveryPage.waitForFunction((id) => {
      const items = [...document.querySelectorAll("#device-management-list .device-item")];
      const current = items.find((item) => item.getAttribute("data-current-device") === "true");
      const oldDevice = items.find((item) => item.getAttribute("data-device-id") === id);
      return Boolean(current && oldDevice &&
        current.getAttribute("data-device-id") !== id);
    }, firstDeviceId, { timeout: 15000 });
    await recoveryPage.locator('[data-main-nav="profile"]').click();
    const currentDeviceItem = recoveryPage.locator("#device-management-list .device-item[data-current-device='true']");
    await currentDeviceItem.waitFor({ state: "visible", timeout: 15000 });
    const currentDeviceId = await currentDeviceItem.getAttribute("data-device-id");
    assert.ok(currentDeviceId && currentDeviceId !== firstDeviceId,
      "The clean recovery browser must register a second, distinct current device");
    assert.equal(
      await currentDeviceItem.locator(".device-revoke-button").count(),
      0,
      "The current device must not show a revoke button",
    );
    const currentRevokeStatus = await recoveryPage.evaluate(async (id) => {
      const response = await fetch(`/api/v1/devices/${id}/revoke`, {
        method: "POST",
        credentials: "same-origin",
      });
      return response.status;
    }, currentDeviceId);
    assert.equal(currentRevokeStatus, 409,
      "The server must refuse revoking the device bound to the current session");

    const oldDeviceItem = recoveryPage.locator(`#device-management-list .device-item[data-device-id="${firstDeviceId}"]`);
    await oldDeviceItem.waitFor({ state: "visible", timeout: 15000 });
    assert.equal(await oldDeviceItem.locator(".device-revoke-button").count(), 1,
      "A different active device must expose a revoke action");
    recoveryPage.once("dialog", async (dialog) => {
      assert.equal(dialog.type(), "confirm");
      await dialog.accept();
    });
    await oldDeviceItem.locator(".device-revoke-button").click();
    await recoveryPage.waitForFunction((id) => {
      const item = [...document.querySelectorAll("#device-management-list .device-item")]
        .find((element) => element.getAttribute("data-device-id") === id);
      return item?.textContent?.includes("Отозвано") === true &&
        item.querySelector(".device-revoke-button") === null &&
        item.querySelector(".device-mls-retry-button") !== null;
    }, firstDeviceId, { timeout: 20000 });
    assert.equal(await oldDeviceItem.locator(".device-mls-retry-button").count(), 1,
      "A revoked device must expose a safe retry action for local MLS exclusion");
    await oldDeviceItem.locator(".device-mls-retry-button").click();
    await recoveryPage.waitForFunction(
      () => document.querySelector("#device-management-status")?.textContent
        ?.includes("Проверка MLS завершена") === true,
      null,
      { timeout: 15000 },
    );
    const revokedOldSessionStatus = await passwordPage.evaluate(async () =>
      (await fetch("/api/v1/auth/me", { cache: "no-store", credentials: "same-origin" })).status
    );
    assert.equal(revokedOldSessionStatus, 401,
      "Revoking the old device from the PWA must invalidate its still-open browser cookie session");
    assert.equal(
      await recoveryPage.locator("#device-management-list .device-item[data-current-device='true']").count(),
      1,
      "The new current device must remain active after revoking the old one",
    );

    await recoveryPage.waitForFunction(
      () => document.querySelector("#history-backup-status")?.textContent
        ?.includes("Сообщений в переписках: 1") === true,
      null,
      { timeout: 30000 },
    );
    assert.ok(apiResponses.some((response) =>
      response.path === "/api/v1/mls/history-backups/active" && response.status === 200
    ), "Clean-context recovery must automatically download the authenticated remote archive");
    await recoveryPage.locator('[data-main-nav="chats"]').click();
    const restoredConversation = recoveryPage.locator(
      '#conversation-list button[data-conversation-id="' + seededHistory.conversationId + '"]',
    );
    await restoredConversation.waitFor({ state: "visible", timeout: 15000 });
    await restoredConversation.click();
    const restoredArticle = recoveryPage.locator("#message-history article")
      .filter({ hasText: seededHistory.messageText });
    await restoredArticle.waitFor({ state: "visible", timeout: 15000 });
    assert.equal(
      await restoredArticle.locator(".item-meta").filter({ hasText: "Архив · только чтение" }).count(),
      1,
      "Recovered messages must appear inside the matching real PWA conversation as read-only history",
    );
    assert.equal(
      await recoveryPage.locator("#mls-message-form").isVisible(),
      true,
      "A new device may prepare a draft immediately while the encrypted group connection is established",
    );
    assert.equal(
      await recoveryPage.locator("#mls-setup-panel").isVisible(),
      false,
      "A direct chat must not expose the internal device/key setup panel",
    );
    assert.equal(
      await recoveryPage.locator("#mls-message-send").isEnabled(),
      true,
      "A direct chat must let the user queue Send while the app completes its automatic secure setup",
    );
    const queuedPwaMessage = "PWA message queued before the peer opens the chat";
    await recoveryPage.locator("#mls-message-input").fill(queuedPwaMessage);
    await recoveryPage.locator("#mls-message-send").click();
    await recoveryPage.waitForFunction(
      () => document.querySelector("#mls-message-send")?.disabled === true,
      null,
      { timeout: 5000 },
    );
    assert.equal(
      await recoveryPage.locator("#mls-message-input").inputValue(),
      queuedPwaMessage,
      "A message clicked before Welcome acceptance must remain in the composer until automatic send",
    );

    assert.equal(seededHistory.accountPublicId, accountId,
      "The peer invitation must target the recovered PWA account");
    assert.equal(
      await recoveryPage.locator("#mls-publish-key-package").isVisible(),
      false,
      "A recovered device must publish its MLS KeyPackage automatically without exposing a manual action",
    );

    const invitation = await seededHistory.inviteFreshDevice(accountId, currentDeviceId);
    assert.equal(invitation.queued, 2,
      "A second account must deliver both the Commit and the Welcome to the fresh PWA device");
    assert.equal(invitation.deviceId, currentDeviceId,
      "Commit and Welcome must target the exact current device registered by the clean recovery browser");
    assert.ok(invitation.packageId && invitation.deviceId,
      "The Welcome must target the published KeyPackage and its registered device");

    // The PWA receives the durable inbox notification through its device-scoped
    // WebSocket. The database inbox remains authoritative; no periodic D1 poll
    // is added for this recovery path.
    const queuedArticle = recoveryPage.locator("#message-history article")
      .filter({ hasText: queuedPwaMessage });
    try {
      await queuedArticle.waitFor({ state: "visible", timeout: 30000 });
    } catch (error) {
      const diagnostics = await recoveryPage.evaluate(() => ({
        setupStatus: document.querySelector("#mls-setup-status")?.textContent ?? null,
        messageStatus: document.querySelector("#mls-message-status")?.textContent ?? null,
        composerText: document.querySelector("#mls-message-input") instanceof HTMLTextAreaElement
          ? document.querySelector("#mls-message-input").value
          : document.querySelector("#mls-message-input") instanceof HTMLInputElement
            ? document.querySelector("#mls-message-input").value
            : null,
        sendDisabled: document.querySelector("#mls-message-send") instanceof HTMLButtonElement
          ? document.querySelector("#mls-message-send").disabled
          : null,
        currentConversationId: document.querySelector("#conversation-preview")?.getAttribute("data-conversation-id") ?? null,
        historyText: document.querySelector("#message-history")?.textContent?.slice(-500) ?? null,
      }));
      const relevantResponses = apiResponses.filter((response) =>
        response.path.includes("/mls/deliveries") ||
        response.path.includes("/mls/key-packages") ||
        response.path.includes("/mls/group-invitations")
      ).slice(-30);
      throw new Error(
        "Queued PWA message was not sent after the exact device accepted Commit/Welcome: " +
        (error instanceof Error ? error.message : "unknown wait error") +
        "; deviceId=" + currentDeviceId +
        "; diagnostics=" + JSON.stringify(diagnostics) +
        "; deliveryResponses=" + JSON.stringify(relevantResponses) +
        "; liveEvents=" + JSON.stringify(recoveryLiveEvents) +
        "; pageErrors=" + JSON.stringify(pageErrors),
      );
    }
    assert.equal(
      await recoveryPage.locator("#mls-message-input").inputValue(),
      "",
      "The queued composer text must clear only after the joined MLS session accepts the message locally",
    );
    assert.equal(
      await recoveryPage.locator("#mls-setup-panel").isVisible(),
      false,
      "Direct-chat key setup must stay invisible after Welcome acceptance",
    );
    await recoveryPage.waitForFunction(
      () => {
        const form = document.querySelector("#mls-message-form");
        const input = document.querySelector("#mls-message-input");
        const send = document.querySelector("#mls-message-send");
        return form !== null && !form.hidden &&
          input !== null && !input.disabled &&
          send !== null && !send.disabled;
      },
      null,
      { timeout: 30000 },
    );

    assert.equal(
      await restoredArticle.locator(".item-meta").filter({ hasText: "Архив · только чтение" }).count(),
      1,
      "Accepting the fresh Welcome must leave restored messages in the read-only archive",
    );
    // A background inbox refresh must not flicker or disable the user's
    // Send control. Hold the next MLS delivery request until the composer is
    // inspected, then await the route handler before removing the interception.
    let releaseHeldSync;
    let markHeldSyncStarted;
    let markHeldSyncFinished;
    const heldSyncStarted = new Promise((resolve) => { markHeldSyncStarted = resolve; });
    const heldSyncHandlerFinished = new Promise((resolve) => { markHeldSyncFinished = resolve; });
    const heldSyncGate = new Promise((resolve) => { releaseHeldSync = resolve; });
    let heldSyncRequest = false;
    const deliveryRoute = "**/api/v1/conversations/*/mls/deliveries*";
    await recoveryPage.route(deliveryRoute, async (route) => {
      if (!heldSyncRequest && route.request().method() === "GET") {
        heldSyncRequest = true;
        markHeldSyncStarted();
        await heldSyncGate;
        try {
          await route.continue();
        } finally {
          markHeldSyncFinished();
        }
        return;
      }
      await route.continue();
    });
    try {
      await recoveryPage.evaluate(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await Promise.race([
        heldSyncStarted,
        new Promise((_, reject) => setTimeout(
          () => reject(new Error("The forced background MLS sync did not start")),
          10000,
        )),
      ]);
      assert.equal(
        await recoveryPage.locator("#mls-message-send").isEnabled(),
        true,
        "Background MLS synchronization must not disable the Send button",
      );
    } finally {
      releaseHeldSync();
      if (heldSyncRequest) await heldSyncHandlerFinished;
      await recoveryPage.unroute(deliveryRoute);
    }

    const livePwaMessage = "PWA live message after accepting a targeted MLS Welcome";
    await recoveryPage.locator("#mls-message-input").fill(livePwaMessage);
    await recoveryPage.locator("#mls-message-send").click();
    const liveArticle = recoveryPage.locator("#message-history article")
      .filter({ hasText: livePwaMessage });
    await liveArticle.waitFor({ state: "visible", timeout: 20000 });
    assert.equal(
      await liveArticle.locator(".item-meta").filter({ hasText: "Архив · только чтение" }).count(),
      0,
      "A new post-Welcome message must be rendered as live MLS content, not archived history",
    );
    await recoveryPage.waitForFunction(
      () => {
        const send = document.querySelector("#mls-message-send");
        return send !== null && !send.disabled;
      },
      null,
      { timeout: 20000 },
    );

    let peerReceivedLiveMessage = false;
    const peerMessageDeadline = Date.now() + 15000;
    while (!peerReceivedLiveMessage && Date.now() < peerMessageDeadline) {
      peerReceivedLiveMessage = await seededHistory.peerReceivedMessage(livePwaMessage);
      if (!peerReceivedLiveMessage) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
      }
    }
    assert.equal(
      peerReceivedLiveMessage,
      true,
      "The second account must decrypt the live message sent through the newly unlocked PWA composer",
    );
    assert.equal(
      requestBodies.join("\\n").includes(seededHistory.messageText),
      false,
      "Archived message plaintext must not be sent in browser API request bodies",
    );
    assert.equal(
      requestBodies.join("\\n").includes(livePwaMessage),
      false,
      "Live MLS plaintext must not be sent in browser API request bodies",
    );

    const recoveredCookies = await recoveryContext.cookies(baseUrl);
    const recoveredCookie = recoveredCookies.find((cookie) => cookie.name === "__Host-sky_session");
    assert.ok(recoveredCookie, "Phrase recovery must create a new authenticated session");
    assert.equal(recoveredCookie.httpOnly, true);
    assert.equal(recoveredCookie.secure, true);
    assert.equal(recoveredCookie.sameSite, "Strict");

    // Password/phrase recovery returns to Chats; logout is inside Profile.
    await recoveryPage.locator('[data-main-nav="profile"]').click();
    await recoveryPage.locator("#logout-button").waitFor({ state: "visible", timeout: 10000 });
    await recoveryPage.locator("#logout-button").click();
    await recoveryPage.locator("#account-panel").waitFor({ state: "hidden", timeout: 15000 });
    assert.equal(
      (await recoveryContext.cookies(baseUrl)).some((cookie) => cookie.name === "__Host-sky_session"),
      false,
      "Recovery session must be removable through logout",
    );

    const allRequestBodies = requestBodies.join("\\n");
    assert.equal(allRequestBodies.includes(password), false, "Password must not appear in PWA API request bodies");
    assert.equal(allRequestBodies.includes(phoneNumber), false, "Phone number must not appear in PWA API request bodies");
    assert.equal(allRequestBodies.includes(recoveryPhrase), false, "Recovery phrase must never leave the browser");
    assert.equal(pageErrors.length, 0, pageErrors.join("; "));
    console.log(
      "Local Chromium PWA E2E passed: clean-context recovery restored read-only history, revoking the secondary device removed its KeyPackage and bound auth cookie, signed MLS polling was rejected, the primary device remained active, and the PWA completed targeted Welcome/live-send flow.",
    );
  } finally {
    if (seededHistory && typeof seededHistory.disposePeer === "function") {
      await seededHistory.disposePeer().catch(() => {});
    }
    recoveryPhrase = "";
    await passwordContext?.close();
    await recoveryContext?.close();
    await context.close();
    await browser.close();
  }
}

function createMemoryMlsStateStore() {
  const records = new Map();
  const keyOf = (accountId, recordId) => accountId + ":" + recordId;
  return {
    async get(accountId, recordId) {
      const record = records.get(keyOf(accountId, recordId));
      return record ? structuredClone(record) : null;
    },
    async listByAccount(accountId) {
      return [...records.values()]
        .filter((item) => item.accountPublicId === accountId)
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
    clear() {
      records.clear();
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

async function seedHistoryArchiveForFreshPwaDevice(input) {
  const accountClient = createAuthClient(input.baseUrl, input.serverPublicKey);
  const peerClient = createAuthClient(input.baseUrl, input.serverPublicKey);
  let masterKey = null;
  let deviceSession = null;
  let accountGroupManager = null;
  let accountGroupStateStore = null;
  let inboxPayload = null;
  let peerMasterKey = null;
  let peerSession = null;
  let peerManager = null;
  let peerStateStore = null;
  let peerSecondaryClient = null;
  let peerSecondaryMasterKey = null;
  let peerLegacyClient = null;
  let peerLegacyMasterKey = null;
  let peerSecondarySession = null;
  let peerSecondaryManager = null;
  let peerSecondaryStateStore = null;
  let transferPeerOwnership = false;

  try {
    const accountLogin = await accountClient.flow.login({
      login: input.login,
      password: input.password,
    });
    masterKey = accountLogin.masterKey;
    const peerLogin = await peerClient.flow.login({
      login: input.peerLogin,
      password: input.peerPassword,
    });
    peerMasterKey = peerLogin.masterKey;

    const requestResponse = await accountClient.network.fetcher("/api/v1/contacts/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publicId: peerLogin.account.id }),
    });
    if (!requestResponse.ok) {
      throw new Error("Could not create the browser account's real test conversation: " +
        requestResponse.status + " " + await requestResponse.text());
    }

    const acceptResponse = await peerClient.network.fetcher("/api/v1/contacts/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publicId: accountLogin.account.id }),
    });
    if (!acceptResponse.ok) {
      throw new Error("Could not accept the browser account's test contact: " +
        acceptResponse.status + " " + await acceptResponse.text());
    }
    const accepted = await acceptResponse.json();
    if (typeof accepted.conversationId !== "string") {
      throw new Error("Contact acceptance did not return a real conversation ID");
    }

    const deviceStore = {
      async get() { return null; },
      async put() {},
      async remove() {},
    };
    const deviceManager = createDeviceRegistrationManager({
      fetcher: accountClient.network.fetcher,
      store: deviceStore,
    });
    deviceSession = await deviceManager.ensureRegistered(accountLogin.account.id, masterKey);

    const messageText = "Archived message restored on a clean browser";
    const messageBytes = encoder.encode(messageText);
    const authenticatedData = encoder.encode("SKY local history archive E2E");
    const conversationId = accepted.conversationId;

    const peerDeviceStore = {
      async get() { return null; },
      async put() {},
      async remove() {},
    };
    const peerDeviceRegistration = createDeviceRegistrationManager({
      fetcher: peerClient.network.fetcher,
      store: peerDeviceStore,
    });
    peerSession = await peerDeviceRegistration.ensureRegistered(
      peerLogin.account.id,
      peerMasterKey,
    );

    const groupCreationInput = {
      conversationId: randomUUID(),
      groupName: "SKY local MLS group E2E",
      memberPublicId: peerLogin.account.id,
    };
    const groupRequest = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(groupCreationInput),
    };
    const groupResponse = await accountClient.network.fetcher(
      "/api/v1/conversations/groups",
      groupRequest,
    );
    if (!groupResponse.ok) {
      throw new Error("Could not create an authenticated MLS group: " +
        groupResponse.status + " " + await groupResponse.text());
    }
    const createdGroup = await groupResponse.json();
    assert.equal(createdGroup.conversationId, groupCreationInput.conversationId);
    assert.equal(createdGroup.groupName, groupCreationInput.groupName);
    assert.equal(createdGroup.creatorDeviceId, deviceSession.deviceId,
      "The initial MLS participant must be the exact registered session device");
    assert.equal(createdGroup.memberCount, 2);
    assert.equal(createdGroup.joinedAccountCount, 1,
      "Only the creator device may join before a targeted Welcome is accepted");
    assert.equal(createdGroup.pendingInviteCount, 1,
      "The accepted contact must remain a serialized pending MLS invitation");

    const duplicateGroupResponse = await accountClient.network.fetcher(
      "/api/v1/conversations/groups",
      groupRequest,
    );
    assert.equal(duplicateGroupResponse.status, 200,
      "Retrying the same group request must be idempotent");
    const duplicateGroup = await duplicateGroupResponse.json();
    assert.equal(duplicateGroup.duplicate, true);
    assert.equal(duplicateGroup.creatorDeviceId, deviceSession.deviceId);

    const groupConflictResponse = await accountClient.network.fetcher(
      "/api/v1/conversations/groups",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...groupCreationInput, groupName: "Different group name" }),
      },
    );
    assert.equal(groupConflictResponse.status, 409,
      "A used conversation ID must not be rebound to different group metadata");

    const invalidGroupNameResponse = await accountClient.network.fetcher(
      "/api/v1/conversations/groups",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...groupCreationInput,
          conversationId: randomUUID(),
          groupName: "   ",
        }),
      },
    );
    assert.equal(invalidGroupNameResponse.status, 400);

    const missingGroupInviteeResponse = await accountClient.network.fetcher(
      "/api/v1/conversations/groups",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: randomUUID(),
          groupName: "Missing invitee",
          memberPublicId: "999999999",
        }),
      },
    );
    assert.equal(missingGroupInviteeResponse.status, 404);

    const noSessionGroupResponse = await fetch(
      new URL("/api/v1/conversations/groups", input.baseUrl),
      {
        method: "POST",
        headers: { Origin: input.baseUrl, "Content-Type": "application/json" },
        body: JSON.stringify(groupCreationInput),
      },
    );
    assert.equal(noSessionGroupResponse.status, 401,
      "Group creation must require an authenticated cookie session");

    const peerConversationResponse = await peerClient.network.fetcher("/api/v1/conversations");
    assert.equal(peerConversationResponse.ok, true);
    const peerConversations = await peerConversationResponse.json();
    assert.equal(peerConversations.groupFeaturesAvailable, true,
      "The real local D1 must expose all device-scoped group tables before enabling the group category");
    const listedGroup = peerConversations.conversations.find((conversation) =>
      conversation.conversation_uuid === groupCreationInput.conversationId &&
      conversation.kind === "group");
    assert.ok(listedGroup,
      "Both accepted group members must see the account-level group conversation");
    assert.equal(listedGroup.group_name, groupCreationInput.groupName);
    assert.equal(listedGroup.created_by_device_uuid, deviceSession.deviceId);
    assert.equal(listedGroup.created_by_public_id, accountLogin.account.id);
    assert.equal(listedGroup.member_count, 2);
    assert.equal(listedGroup.other_public_id, null,
      "A group must not be presented as a direct conversation with one arbitrary member");

    peerStateStore = createMemoryMlsStateStore();
    peerManager = createMlsGroupManager({
      session: peerSession,
      masterKey: peerMasterKey,
      vault: createMlsStateVault(peerStateStore),
      locks: createTestLockManager(),
      fetcher: peerClient.network.fetcher,
      transport: createMlsTransportApi(peerClient.network.fetcher, peerSession),
    });

    const oldDevicePackageId = randomUUID();
    await peerManager.publishKeyPackage(oldDevicePackageId);

    let secondaryDeviceRecord = null;
    const secondaryDeviceStore = {
      async get() { return secondaryDeviceRecord; },
      async put(record) { secondaryDeviceRecord = record; },
      async remove() { secondaryDeviceRecord = null; },
    };
    peerSecondaryClient = createAuthClient(input.baseUrl, input.serverPublicKey);
    const peerSecondaryLogin = await peerSecondaryClient.flow.login({
      login: input.peerLogin,
      password: input.peerPassword,
    });
    if (peerSecondaryLogin.account.id !== peerLogin.account.id) {
      throw new Error("The separate device session must authenticate the same peer account");
    }
    peerSecondaryMasterKey = peerSecondaryLogin.masterKey;

    const supersededSessionResponse = await peerClient.network.fetcher("/api/v1/auth/me", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    assert.equal(supersededSessionResponse.status, 401,
      "A later login must invalidate the previous app's cookie session");
    await assert.rejects(
      () => peerManager.publishKeyPackage(randomUUID()),
      /not_authenticated/u,
      "The old app must not make authenticated MLS requests after a newer login",
    );
    const secondaryRegistration = createDeviceRegistrationManager({
      fetcher: peerSecondaryClient.network.fetcher,
      store: secondaryDeviceStore,
    });
    peerSecondarySession = await secondaryRegistration.ensureRegistered(
      peerSecondaryLogin.account.id,
      peerSecondaryMasterKey,
    );
    peerSecondaryStateStore = createMemoryMlsStateStore();
    peerSecondaryManager = createMlsGroupManager({
      session: peerSecondarySession,
      masterKey: peerSecondaryMasterKey,
      vault: createMlsStateVault(peerSecondaryStateStore),
      locks: createTestLockManager(),
      fetcher: peerSecondaryClient.network.fetcher,
      transport: createMlsTransportApi(peerSecondaryClient.network.fetcher, peerSecondarySession),
    });

    // Exercise the named-group invitation lifecycle from the latest authenticated peer app.
    // The previous app session is invalidated, while the registered device identity
    // remains until the owner explicitly revokes that device.
    accountGroupStateStore = createMemoryMlsStateStore();
    const accountGroupVault = createMlsStateVault(accountGroupStateStore);
    let dropFinalizationResponse = true;
    const creatorFetcher = async (request, init) => {
      const response = await accountClient.network.fetcher(request, init);
      const requestUrl = request instanceof Request ? request.url : String(request);
      if (dropFinalizationResponse &&
          requestUrl.includes("/mls/group-invitations/finalize")) {
        dropFinalizationResponse = false;
        const accepted = await response.clone().json();
        assert.equal(accepted.ok, true);
        assert.equal(accepted.finalized, true,
          "The local Worker must finalize the exact group invitation before the simulated lost response");
        throw new Error("simulated lost Worker group invitation finalization response");
      }
      return response;
    };
    accountGroupManager = createMlsGroupManager({
      session: deviceSession,
      masterKey,
      vault: accountGroupVault,
      locks: createTestLockManager(),
      fetcher: creatorFetcher,
      transport: createMlsTransportApi(creatorFetcher, deviceSession),
    });
    const primaryGroupPackageId = randomUUID();
    await peerSecondaryManager.publishKeyPackage(primaryGroupPackageId);
    const availablePrimaryPackages = await accountGroupManager.listKeyPackages(
      groupCreationInput.conversationId, 20,
    );
    const primaryGroupPackage = availablePrimaryPackages.find((item) =>
      item.packageId === primaryGroupPackageId &&
      item.ownerPublicId === peerLogin.account.id &&
      item.deviceId === peerSecondarySession.deviceId,
    );
    assert.ok(primaryGroupPackage,
      "The group creator must discover the exact registered invitee device KeyPackage");
    assert.ok(
      availablePrimaryPackages.some((item) =>
        item.packageId === oldDevicePackageId && item.deviceId === peerSession.deviceId
      ),
      "Signing the old app out must not revoke its registered device or stored KeyPackages",
    );

    const invitation = await prepareMlsConversationInvitation(
      accountGroupManager,
      groupCreationInput.conversationId,
      peerLogin.account.id,
      primaryGroupPackage.packageId,
    );
    assert.equal(invitation.deviceId, peerSecondarySession.deviceId);
    assert.equal(invitation.queuedPacketCount, 2);

    // Advance the new MLS epoch and queue an application packet before the
    // invitation is finalized. Finalization must backfill a receipt for the
    // exact pending Welcome device without opening delivery to other devices.
    const preFinalizationGroupMessage = encoder.encode("SKY group message before finalization");
    const preFinalizationAssociatedData = encoder.encode("SKY named MLS group E2E");
    try {
      await queueMlsConversationMessage(
        accountGroupManager,
        groupCreationInput.conversationId,
        preFinalizationGroupMessage,
        preFinalizationAssociatedData,
      );
    } finally {
      preFinalizationGroupMessage.fill(0);
      preFinalizationAssociatedData.fill(0);
    }

    await assert.rejects(
      () => flushMlsConversationOutbox(accountGroupManager, groupCreationInput.conversationId),
      /simulated lost Worker group invitation finalization response/u,
      "A lost HTTP response after the D1 commit must retain both immutable outbox packets",
    );
    assert.equal(dropFinalizationResponse, false);
    const finalizedPackets = await flushMlsConversationOutbox(
      accountGroupManager, groupCreationInput.conversationId,
    );
    assert.equal(finalizedPackets, 2,
      "A retry must idempotently reuse the exact Commit and targeted Welcome pair");

    const oldDeviceTransport = createMlsTransportApi(
      peerClient.network.fetcher, peerSession,
    );
    await assert.rejects(
      () => oldDeviceTransport.pollDeliveries(groupCreationInput.conversationId),
      /not_authenticated/u,
      "The previous app session must not receive MLS deliveries after a new login",
    );

    // Queue an application packet in the new MLS epoch before the invitee
    // ACKs Welcome. The server must retain one receipt for that exact pending device.
    const preAckGroupMessage = encoder.encode("SKY group message before Welcome ACK");
    const preAckAssociatedData = encoder.encode("SKY named MLS group E2E");
    try {
      await queueMlsConversationMessage(
        accountGroupManager,
        groupCreationInput.conversationId,
        preAckGroupMessage,
        preAckAssociatedData,
      );
    } finally {
      preAckGroupMessage.fill(0);
      preAckAssociatedData.fill(0);
    }
    assert.equal(
      await flushMlsConversationOutbox(accountGroupManager, groupCreationInput.conversationId),
      1,
      "A finalized pending invite must receive new-epoch application packets before Welcome ACK",
    );

    const acceptedGroupInvite = await syncMlsConversation(
      peerSecondaryManager, groupCreationInput.conversationId,
    );
    try {
      assert.equal(acceptedGroupInvite.joined, true,
        "The selected primary device must join only after accepting its targeted Welcome");
      assert.equal(acceptedGroupInvite.acceptedWelcomes.length, 1);
      assert.equal(acceptedGroupInvite.acceptedWelcomes[0].keyPackageId, primaryGroupPackageId);
      assert.ok(acceptedGroupInvite.messages.some((item) =>
        item.direction === "inbound" &&
        decoder.decode(item.message) === "SKY group message before Welcome ACK",
      ), "The exact Welcome-accepted device must decrypt queued new-epoch application data");
      assert.ok(acceptedGroupInvite.messages.some((item) =>
        item.direction === "inbound" &&
        decoder.decode(item.message) === "SKY group message before finalization",
      ), "Finalization must backfill a receipt for application data sent before the Commit/Welcome pair was finalized");
    } finally {
      for (const item of acceptedGroupInvite.messages) {
        item.message.fill(0);
        item.authenticatedData.fill(0);
      }
    }

    await assert.rejects(
      () => oldDeviceTransport.pollDeliveries(groupCreationInput.conversationId),
      /not_authenticated/u,
      "The superseded device remains signed out after the new device joins",
    );

    const groupMessage = encoder.encode("Device-scoped SKY group delivery E2E");
    const groupAssociatedData = encoder.encode("SKY named MLS group E2E");
    try {
      await queueMlsConversationMessage(
        accountGroupManager,
        groupCreationInput.conversationId,
        groupMessage,
        groupAssociatedData,
      );
    } finally {
      groupMessage.fill(0);
      groupAssociatedData.fill(0);
    }

    // Reuse a genuine encrypted application wire packet to verify the server
    // rejects an unjoined sibling device after client-side wire validation.
    const queuedCreatorRecords = await accountGroupVault.listQueueRecords(
      masterKey, accountLogin.account.id, "transport-outbox",
    );
    let validGroupApplication = null;
    try {
      for (const record of queuedCreatorRecords) {
        try {
          const queued = JSON.parse(decoder.decode(record.payload));
          if (queued.packetType === "application" && typeof queued.wireBytes === "string") {
            validGroupApplication = Uint8Array.from(Buffer.from(queued.wireBytes, "base64url"));
            break;
          }
        } finally {
          record.payload.fill(0);
        }
      }
    } finally {
      for (const record of queuedCreatorRecords) record.payload.fill(0);
    }
    assert.ok(validGroupApplication, "A genuine encrypted MLS application packet must be queued");
    try {
      await assert.rejects(
        () => oldDeviceTransport.sendDelivery(
          groupCreationInput.conversationId,
          "application",
          validGroupApplication,
          randomUUID(),
        ),
        /not_authenticated/u,
        "A superseded app session must be rejected before attempting to send into the group",
      );
    } finally {
      validGroupApplication.fill(0);
    }

    assert.equal(
      await flushMlsConversationOutbox(accountGroupManager, groupCreationInput.conversationId),
      1,
      "The joined group creator must be able to deliver another encrypted application message after ACK",
    );

    const receivedGroupMessage = await syncMlsConversation(
      peerSecondaryManager, groupCreationInput.conversationId,
    );
    try {
      assert.ok(receivedGroupMessage.joined);
      assert.ok(receivedGroupMessage.messages.some((item) =>
        item.direction === "inbound" &&
        decoder.decode(item.message) === "Device-scoped SKY group delivery E2E",
      ), "The exact Welcome-accepted device must decrypt the group application message");
    } finally {
      for (const item of receivedGroupMessage.messages) {
        item.message.fill(0);
        item.authenticatedData.fill(0);
      }
    }

    const peerOutboundGroupMessage = encoder.encode("SKY group message from the new device E2E");
    const peerOutboundAssociatedData = encoder.encode("SKY named MLS group E2E");
    try {
      await queueMlsConversationMessage(
        peerSecondaryManager,
        groupCreationInput.conversationId,
        peerOutboundGroupMessage,
        peerOutboundAssociatedData,
      );
    } finally {
      peerOutboundGroupMessage.fill(0);
      peerOutboundAssociatedData.fill(0);
    }
    assert.equal(
      await flushMlsConversationOutbox(peerSecondaryManager, groupCreationInput.conversationId),
      1,
      "The newly authenticated device must be able to send an encrypted group message",
    );
    const creatorReceivedPeerMessage = await syncMlsConversation(
      accountGroupManager, groupCreationInput.conversationId,
    );
    try {
      assert.ok(creatorReceivedPeerMessage.messages.some((item) =>
        item.direction === "inbound" &&
        decoder.decode(item.message) === "SKY group message from the new device E2E",
      ), "Another group member must decrypt a message sent by the newly authenticated device");
    } finally {
      for (const item of creatorReceivedPeerMessage.messages) {
        item.message.fill(0);
        item.authenticatedData.fill(0);
      }
    }

    await assert.rejects(
      () => oldDeviceTransport.pollDeliveries(groupCreationInput.conversationId),
      /not_authenticated/u,
      "The previous app session remains logged out after the group messages are sent",
    );

    accountGroupManager = null;
    accountGroupStateStore.clear();
    accountGroupStateStore = null;

    const secondaryPackageId = randomUUID();
    await peerSecondaryManager.publishKeyPackage(secondaryPackageId);
    const accountObserverTransport = createMlsTransportApi(accountClient.network.fetcher, deviceSession);
    const packagesBeforeRevoke = await accountObserverTransport.listKeyPackages(conversationId, 20);
    assert.ok(
      packagesBeforeRevoke.some((item) =>
        item.packageId === secondaryPackageId && item.deviceId === peerSecondarySession.deviceId
      ),
      "A second registered device's KeyPackage must be visible before revoke",
    );

    const deviceListResponse = await peerSecondaryClient.network.fetcher("/api/v1/devices", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    assert.equal(deviceListResponse.status, 200);
    const deviceList = await deviceListResponse.json();
    assert.ok(Array.isArray(deviceList.devices));
    const activeDevicesBeforeRevoke = deviceList.devices.filter((item) => item.revokedAt === null);
    assert.equal(activeDevicesBeforeRevoke.length, 2,
      "The account must list both active registered devices");
    assert.ok(deviceList.devices.every((item) =>
      !("signingPublicKey" in item) && !("privateKey" in item) && !("signatureKey" in item)
    ), "Device inventory must never expose key material");

    const revokeResponse = await peerSecondaryClient.network.fetcher(
      "/api/v1/devices/" + encodeURIComponent(peerSession.deviceId) + "/revoke",
      { method: "POST" },
    );
    assert.equal(revokeResponse.status, 200);
    const revokeResult = await revokeResponse.json();
    assert.equal(revokeResult.ok, true);
    assert.equal(revokeResult.revoked, true);
    assert.equal(revokeResult.deviceId, peerSession.deviceId);

    const deviceListAfterResponse = await peerSecondaryClient.network.fetcher("/api/v1/devices", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const deviceListAfter = await deviceListAfterResponse.json();
    const revokedDevice = deviceListAfter.devices.find((item) => item.id === peerSession.deviceId);
    assert.equal(typeof revokedDevice?.revokedAt, "number",
      "Revoked device state must be visible in the account's device inventory");
    const revokedSessionResponse = await peerClient.network.fetcher("/api/v1/auth/me", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    assert.equal(revokedSessionResponse.status, 401,
      "The old app's cookie must remain invalid after explicit device revocation");
    const packagesAfterRevoke = await accountObserverTransport.listKeyPackages(conversationId, 20);
    assert.ok(
      packagesAfterRevoke.some((item) => item.packageId === secondaryPackageId),
      "The currently authenticated device's KeyPackage must remain available after revoking the old device",
    );

    const revokedTransport = createMlsTransportApi(peerClient.network.fetcher, peerSession);
    await assert.rejects(
      () => revokedTransport.pollDeliveries(conversationId),
      /not_authenticated/u,
      "The old device must not poll MLS deliveries with its superseded cookie",
    );
    await peerSecondaryManager.publishKeyPackage(randomUUID());

    const repeatedRevoke = await peerSecondaryClient.network.fetcher(
      "/api/v1/devices/" + encodeURIComponent(peerSession.deviceId) + "/revoke",
      { method: "POST" },
    );
    assert.equal(repeatedRevoke.status, 200);
    assert.equal((await repeatedRevoke.json()).alreadyRevoked, true,
      "Device revoke must be idempotent");

    // Use a legacy, unbound session to exercise the independent last-active-device
    // guard. A session bound to the target device is correctly rejected earlier by
    // current_device_cannot_be_revoked, which is covered by the browser UI E2E.
    peerLegacyClient = createAuthClient(input.baseUrl, input.serverPublicKey);
    const peerLegacyLogin = await peerLegacyClient.flow.login({
      login: input.peerLogin,
      password: input.peerPassword,
    });
    if (peerLegacyLogin.account.id !== peerLogin.account.id) {
      throw new Error("The unbound legacy session must authenticate the same peer account");
    }
    peerLegacyMasterKey = peerLegacyLogin.masterKey;
    const lastDeviceRevoke = await peerLegacyClient.network.fetcher(
      "/api/v1/devices/" + encodeURIComponent(peerSecondarySession.deviceId) + "/revoke",
      { method: "POST" },
    );
    assert.equal(lastDeviceRevoke.status, 409);
    assert.equal((await lastDeviceRevoke.json()).error, "last_active_device",
      "The account must retain at least one active device");
    await peerLegacyClient.api.logout();
    peerLegacyMasterKey = null;
    peerLegacyClient = null;

    // Restore the one active login on the exact same persisted device identity.
    const restoredPeerLogin = await peerSecondaryClient.flow.login({
      login: input.peerLogin,
      password: input.peerPassword,
    });
    assert.equal(restoredPeerLogin.account.id, peerLogin.account.id);
    peerSecondaryMasterKey = restoredPeerLogin.masterKey;
    const previousPeerSession = peerSecondarySession;
    const restoredPeerSession = await secondaryRegistration.ensureRegistered(
      restoredPeerLogin.account.id,
      peerSecondaryMasterKey,
    );
    assert.equal(restoredPeerSession.deviceId, previousPeerSession.deviceId,
      "A later login must reuse the same registered device identity");
    if (restoredPeerSession !== previousPeerSession) previousPeerSession.dispose();
    peerSecondarySession = restoredPeerSession;
    peerSecondaryManager = createMlsGroupManager({
      session: peerSecondarySession,
      masterKey: peerSecondaryMasterKey,
      vault: createMlsStateVault(peerSecondaryStateStore),
      locks: createTestLockManager(),
      fetcher: peerSecondaryClient.network.fetcher,
      transport: createMlsTransportApi(peerSecondaryClient.network.fetcher, peerSecondarySession),
    });

    const deliveryId = randomUUID();
    const groupRecordId = "group:" + conversationId;
    const recordId = "inbox:" + groupRecordId + ":" + deliveryId;
    const createdAt = Date.now() - 60000;
    const digest = createHash("sha256").update(messageBytes).digest("base64url");
    inboxPayload = encodeMlsInboxRecord({
      direction: "outbound",
      status: "sent",
      groupRecordId,
      queueRecordId: recordId,
      deliveryId,
      digest,
      processedAt: createdAt,
      messageKind: "applicationMessage",
      conversationId,
      createdAt,
      senderLeafIndex: 0,
    }, messageBytes, authenticatedData);
    messageBytes.fill(0);
    authenticatedData.fill(0);

    const vault = {
      async listQueueRecords() {
        return [{ recordId, payload: inboxPayload.slice() }];
      },
    };
    const backupApi = createMlsHistoryBackupApi(accountClient.network.fetcher);
    const uploaded = await backupApi.upload({
      session: deviceSession,
      vault,
      masterKey,
    });
    if (uploaded.revision !== 1 || !uploaded.snapshotId) {
      throw new Error("The auth E2E account's encrypted history archive was not published");
    }

    transferPeerOwnership = true;
    return {
      conversationId,
      messageText,
      snapshotId: uploaded.snapshotId,
      revision: uploaded.revision,
      accountPublicId: accountLogin.account.id,
      async inviteFreshDevice(targetPublicId, expectedDeviceId) {
        if (!peerSecondaryManager || !peerSecondarySession) {
          throw new Error("Current peer MLS device is already disposed");
        }
        if (typeof expectedDeviceId !== "string" || expectedDeviceId.length === 0) {
          throw new Error("The fresh PWA device ID is required for a device-targeted invitation");
        }
        const packageDeadline = Date.now() + 15000;
        let targetPackage = undefined;
        let observedPackages = [];
        while (!targetPackage && Date.now() < packageDeadline) {
          const packages = await peerSecondaryManager.listKeyPackages(conversationId, 20);
          observedPackages = packages
            .filter((item) => item.ownerPublicId === targetPublicId)
            .map((item) => ({ packageId: item.packageId, deviceId: item.deviceId }));
          targetPackage = packages.find((item) =>
            item.ownerPublicId === targetPublicId && item.deviceId === expectedDeviceId
          );
          if (!targetPackage) await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
        }
        if (!targetPackage) {
          throw new Error(
            "Peer could not find the fresh PWA device's KeyPackage for device " +
            expectedDeviceId + "; observed packages=" + JSON.stringify(observedPackages),
          );
        }
        await prepareMlsConversationInvitation(
          peerSecondaryManager,
          conversationId,
          targetPublicId,
          targetPackage.packageId,
        );
        const queued = await flushMlsConversationOutbox(peerSecondaryManager, conversationId);
        if (queued !== 2) {
          throw new Error("Peer did not durably deliver both Commit and targeted Welcome to the fresh PWA device");
        }
        return {
          packageId: targetPackage.packageId,
          deviceId: targetPackage.deviceId,
          queued,
        };
      },
      async peerReceivedMessage(expectedText) {
        if (!peerSecondaryManager) throw new Error("Current peer MLS device is already disposed");
        const synced = await syncMlsConversation(peerSecondaryManager, conversationId);
        try {
          return synced.joined && synced.messages.some((item) =>
            item.direction === "inbound" && decoder.decode(item.message) === expectedText
          );
        } finally {
          for (const item of synced.messages) {
            item.message.fill(0);
            item.authenticatedData.fill(0);
          }
        }
      },
      async disposePeer() {
        peerManager = null;
        peerSession?.dispose();
        peerSession = null;
        peerSecondaryManager = null;
        peerSecondarySession?.dispose();
        peerSecondarySession = null;
        peerMasterKey = null;
        peerStateStore?.clear();
        peerStateStore = null;
        peerSecondaryStateStore?.clear();
        peerSecondaryStateStore = null;
        await peerSecondaryClient?.api.logout().catch(() => {});
        peerSecondaryClient = null;
        peerSecondaryMasterKey = null;
        await peerClient.api.logout().catch(() => {});
      },
    };
  } finally {
    peerLegacyMasterKey = null;
    await peerLegacyClient?.api.logout().catch(() => {});
    inboxPayload?.fill(0);
    accountGroupManager = null;
    accountGroupStateStore?.clear();
    accountGroupStateStore = null;
    deviceSession?.dispose();
    masterKey = null;
    await accountClient.api.logout().catch(() => {});
    if (!transferPeerOwnership) {
      peerSession?.dispose();
      peerSession = null;
      peerSecondaryManager = null;
      peerSecondarySession?.dispose();
      peerSecondarySession = null;
      peerMasterKey = null;
      peerStateStore?.clear();
      peerSecondaryStateStore?.clear();
      peerSecondaryStateStore = null;
      await peerSecondaryClient?.api.logout().catch(() => {});
      peerSecondaryClient = null;
      peerSecondaryMasterKey = null;
      await peerClient.api.logout().catch(() => {});
    }
  }
}

// Auth rate limiting is intentionally shared by source IP across accounts.
// The browser recovery E2E above performs several legitimate logins; start the
// next independent browser-login scenario in a fresh 60-second login bucket.
async function waitForNextAuthRateLimitWindow() {
  const windowMs = 60_000;
  const delayMs = windowMs - (Date.now() % windowMs) + 1_000;
  console.log("Separating browser auth E2E scenarios by the configured login rate-limit window.");
  await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
}

async function runThreeUserPwaMessagingE2E(
  baseUrl,
  serverPublicKey,
  accountALogin,
  accountAPassword,
  accountBLogin,
  accountBPassword,
  accountCLogin,
  accountCPassword,
) {
  const browser = await chromium.launch({ headless: true });
  const contextA = await browser.newContext({ serviceWorkers: "block" });
  const contextB = await browser.newContext({ serviceWorkers: "block" });
  const contextC = await browser.newContext({ serviceWorkers: "block" });
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  const pageC = await contextC.newPage();
  const pageErrors = [];
  const apiFailures = [];
  const requestBodies = [];
  const groupMlsNetworkEvents = [];
  const pendingGroupMlsRequests = new Map();
  const groupLiveEvents = [];
  const groupBrowserWarnings = [];
  let firstGroupConversationId = null;
  let thirdGroupMemberAddOutcome = null;
  let e2eStage = "initializing three independent PWA accounts";
  const forbiddenPlaintext = [
    accountAPassword,
    accountBPassword,
    accountCPassword,
    "PWA UI message A to B after MLS Welcome",
    "PWA UI reply B to A after MLS Welcome",
    "PWA UI message queued during simulated offline delivery",
    "PWA UI message after browser reload and MLS restore",
    "PWA group message B to A after targeted Welcome",
    "PWA group reply A to B after targeted Welcome",
    "PWA group message B to C after sequential Welcome",
    "PWA group message C to A after sequential Welcome",
    "PWA group message B to A after removing third member",
    "PWA group message attempt from removed third member",
    "PWA direct message C to B after group removal",
    "PWA group message B to C after same-device rejoin",
  ];

  for (const [pageIndex, page] of [pageA, pageB, pageC].entries()) {
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() !== "warning" && message.type() !== "error") return;
      const line = message.text();
      if (!/\[SKY\] Background MLS (?:invitation|KeyPackage lookup|KeyPackage publication|synchronization) failed:/u.test(line)) return;
      groupBrowserWarnings.push({
        page: pageIndex,
        type: message.type(),
        message: line.slice(0, 320),
      });
      if (groupBrowserWarnings.length > 30) groupBrowserWarnings.shift();
    });
    page.on("websocket", (socket) => {
      let socketPath = "";
      try {
        socketPath = new URL(socket.url()).pathname;
      } catch {
        return;
      }
      if (socketPath !== "/api/v1/live") return;
      groupLiveEvents.push({ page: pageIndex, kind: "connected" });
      socket.on("framereceived", (frame) => {
        const payload = String(frame.payload);
        if (payload === "pong") return;
        try {
          const event = JSON.parse(payload);
          if (!event || typeof event !== "object" || Array.isArray(event)) return;
          groupLiveEvents.push({
            page: pageIndex,
            kind: "event",
            type: typeof event.type === "string" ? event.type : "unknown",
            conversationId: typeof event.conversationId === "string" ? event.conversationId : null,
          });
        } catch {
          groupLiveEvents.push({ page: pageIndex, kind: "non-json-frame" });
        }
        if (groupLiveEvents.length > 60) groupLiveEvents.shift();
      });
      socket.on("socketerror", (error) => {
        groupLiveEvents.push({ page: pageIndex, kind: "socket-error", message: String(error).slice(0, 160) });
        if (groupLiveEvents.length > 60) groupLiveEvents.shift();
      });
    });
    page.on("response", async (response) => {
      try {
        const url = new URL(response.url());
        const matchingRequest = pendingGroupMlsRequests.get(response.request());
        if (matchingRequest) {
          pendingGroupMlsRequests.delete(response.request());
          groupMlsNetworkEvents.push({
            ...matchingRequest,
            kind: "response",
            status: response.status(),
            durationMs: Date.now() - matchingRequest.startedAt,
          });
          if (groupMlsNetworkEvents.length > 100) groupMlsNetworkEvents.shift();
        }
        // A new account has no remote history archive, and a guest page load
        // intentionally probes /auth/me before credentials are entered.
        const payload = response.status() >= 400
          ? await response.json().catch(() => null)
          : null;
        const errorCode = payload && typeof payload.error === "string" ? payload.error : "";
        const expectedEmptyArchive =
          url.pathname === "/api/v1/mls/history-backups/active" &&
          response.status() === 404 &&
          errorCode === "backup_not_found";
        const expectedUnauthenticatedSession =
          url.pathname === "/api/v1/auth/me" &&
          response.status() === 401 &&
          errorCode === "not_authenticated";
        // The group-creation E2E deliberately replaces one successful 201
        // response with this exact 503 to simulate a lost response. Keep all
        // other API errors visible to the shared failure assertion.
        const expectedGroupCreationResponseLoss =
          url.pathname === "/api/v1/conversations/groups" &&
          response.status() === 503 &&
          errorCode === "simulated_group_response_loss";
        const expectedPendingGroupInviteGate =
          firstGroupConversationId !== null &&
          url.pathname === "/api/v1/conversations/" + firstGroupConversationId + "/members" &&
          response.request().method() === "POST" &&
          response.status() === 409 &&
          errorCode === "group_invite_pending";
        const expectedNonCreatorGroupInvite =
          firstGroupConversationId !== null &&
          url.pathname === "/api/v1/conversations/" + firstGroupConversationId + "/members" &&
          response.request().method() === "POST" &&
          response.status() === 403 &&
          errorCode === "group_creator_device_required";
        const expectedNonCreatorGroupInviteCancellation =
          firstGroupConversationId !== null &&
          url.pathname === "/api/v1/conversations/" + firstGroupConversationId + "/members" &&
          response.request().method() === "DELETE" &&
          response.status() === 403 &&
          errorCode === "group_creator_device_required";
        const expectedCancellationAfterWelcomeStarted =
          firstGroupConversationId !== null &&
          url.pathname === "/api/v1/conversations/" + firstGroupConversationId + "/members" &&
          response.request().method() === "DELETE" &&
          response.status() === 409 &&
          errorCode === "group_invite_already_advanced";
        const expectedNonCreatorGroupRename =
          firstGroupConversationId !== null &&
          url.pathname === "/api/v1/conversations/" + firstGroupConversationId + "/name" &&
          response.request().method() === "PATCH" &&
          response.status() === 403 &&
          errorCode === "group_creator_device_required";
        const expectedInvalidGroupRename =
          firstGroupConversationId !== null &&
          url.pathname === "/api/v1/conversations/" + firstGroupConversationId + "/name" &&
          response.request().method() === "PATCH" &&
          response.status() === 400 &&
          errorCode === "invalid_group_name";
        const expectedRemovedGroupRosterAccess =
          firstGroupConversationId !== null &&
          url.pathname === "/api/v1/conversations/" + firstGroupConversationId + "/members" &&
          response.request().method() === "GET" &&
          response.status() === 404 &&
          errorCode === "conversation_not_found";
        const expectedRemovedGroupDeliveryAccess =
          firstGroupConversationId !== null &&
          url.pathname === "/api/v1/conversations/" + firstGroupConversationId + "/mls/deliveries" &&
          (response.request().method() === "GET" || response.request().method() === "POST") &&
          response.status() === 404 &&
          errorCode === "conversation_not_found";
        if (url.pathname.startsWith("/api/v1/") &&
            response.status() >= 400 &&
            !expectedEmptyArchive &&
            !expectedUnauthenticatedSession &&
            !expectedGroupCreationResponseLoss &&
            !expectedPendingGroupInviteGate &&
            !expectedNonCreatorGroupInvite &&
            !expectedNonCreatorGroupInviteCancellation &&
            !expectedCancellationAfterWelcomeStarted &&
            !expectedNonCreatorGroupRename &&
            !expectedInvalidGroupRename &&
            !expectedRemovedGroupRosterAccess &&
            !expectedRemovedGroupDeliveryAccess) {
          apiFailures.push({
            path: url.pathname,
            status: response.status(),
            code: errorCode,
          });
        }
      } catch {
        // Only sanitized route/status metadata is collected.
      }
    });
    page.on("request", (request) => {
      try {
        const url = new URL(request.url());
        if (!url.pathname.startsWith("/api/v1/")) return;
        const isGroupMlsRequest =
          url.pathname === "/api/v1/mls/key-packages" ||
          url.pathname.includes("/mls/key-packages") ||
          url.pathname.includes("/mls/deliveries") ||
          url.pathname.includes("/mls/group-invitations") ||
          (firstGroupConversationId !== null &&
            url.pathname === "/api/v1/conversations/" + firstGroupConversationId + "/members");
        if (isGroupMlsRequest) {
          const metadata = {
            page: pageIndex,
            method: request.method(),
            path: url.pathname,
            startedAt: Date.now(),
          };
          pendingGroupMlsRequests.set(request, metadata);
          groupMlsNetworkEvents.push({ ...metadata, kind: "request" });
          if (groupMlsNetworkEvents.length > 100) groupMlsNetworkEvents.shift();
        }
        if (request.method() !== "POST") return;
        const body = request.postDataBuffer();
        if (body) requestBodies.push(Buffer.from(body));
      } catch {
        // Ignore non-API and non-URL requests.
      }
    });
    page.on("requestfailed", (request) => {
      const metadata = pendingGroupMlsRequests.get(request);
      if (!metadata) return;
      pendingGroupMlsRequests.delete(request);
      groupMlsNetworkEvents.push({
        ...metadata,
        kind: "request-failed",
        error: request.failure()?.errorText?.slice(0, 180) ?? "unknown",
        durationMs: Date.now() - metadata.startedAt,
      });
      if (groupMlsNetworkEvents.length > 100) groupMlsNetworkEvents.shift();
    });
  }

  async function login(page, loginName, password, allowExistingArchive = false) {
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    // The page may restore an existing trusted session. Only submit credentials
    // when the cookie has no matching local remembered key.
    try {
      await page.locator("#account-panel").waitFor({ state: "visible", timeout: 5000 });
    } catch {
      await page.waitForFunction(
        () => {
          const button = document.querySelector("#login-submit");
          return button !== null && !button.disabled;
        },
        null,
        { timeout: 15000 },
      );
      await page.locator("#login-identifier").fill(loginName);
      await page.locator("#login-password").fill(password);
      await page.locator("#login-submit").click();
    }
    await page.locator("#account-panel").waitFor({ state: "visible", timeout: 30000 });
    await page.waitForFunction(
      () => document.querySelector("#server-status")?.textContent
        ?.toLowerCase().includes("устройство подтверждено") === true,
      null,
      { timeout: 30000 },
    );
    await page.waitForFunction(
      (allowArchive) => {
        const status = document.querySelector("#history-backup-status")?.textContent ?? "";
        return status.includes("Резервной копии истории этого аккаунта пока нет.") ||
          (allowArchive && [
            "Зашифрованная история синхронизирована.",
            "Резервная копия проверена, но отображаемых сообщений в ней нет.",
            "Локальная резервная копия открыта.",
          ].some((message) => status.includes(message)));
      },
      allowExistingArchive,
      { timeout: 15000 },
    );
    const text = (await page.locator("#account-copy").textContent()) ?? "";
    const publicId = text.match(/SKY ID ([0-9]{9}|1)\b/u)?.[1];
    if (!publicId) throw new Error("PWA login did not expose a valid SKY ID");
    return publicId;
  }

  async function waitForContactsLoaded(page) {
    await page.waitForFunction(
      () => {
        const list = document.querySelector("#contact-list");
        return list !== null &&
          list.childElementCount > 0 &&
          !(list.textContent ?? "").includes("Загружаем контакты…");
      },
      null,
      { timeout: 15000 },
    );
  }

  async function requestContactFromProfile(page, publicId) {
    await page.locator("#contact-sky-id").fill(publicId);
    await page.locator("#contact-add-form button[type='submit']").click();
    const profileDialog = page.locator("#contact-profile-dialog");
    await profileDialog.waitFor({ state: "visible", timeout: 10000 });
    const addButton = page.locator("#contact-profile-add");
    await addButton.waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await addButton.isEnabled(), true,
      "A user who is not yet a contact must be addable from their profile");
    assert.equal((await addButton.textContent())?.trim(), "Добавить в контакты");
    await addButton.click();
    await page.waitForFunction(
      () => document.querySelector("#contact-profile-status")?.textContent
        ?.includes("Запрос отправлен.") === true,
      null,
      { timeout: 15000 },
    );
    await profileDialog.locator("[data-close-profile]").click();
    await waitForContactsLoaded(page);
    const outgoingRequest = page.locator("#contact-list .messenger-item")
      .filter({ has: page.getByText("SKY ID " + publicId, { exact: true }) });
    await outgoingRequest.waitFor({ state: "visible", timeout: 10000 });
  }

  async function waitForConversationsLoaded(page) {
    await page.waitForFunction(
      () => {
        const list = document.querySelector("#conversation-list");
        return list !== null &&
          list.childElementCount > 0 &&
          !(list.textContent ?? "").includes("Загружаем переписки…");
      },
      null,
      { timeout: 15000 },
    );
  }

  async function verifyMainNavigation(page) {
    await page.locator("#main-view-chats").waitFor({ state: "visible", timeout: 10000 });
    for (const view of ["contacts", "calls", "profile", "chats"]) {
      await page.locator(`[data-main-nav="${view}"]`).click();
      await page.locator(`#main-view-${view}`).waitFor({ state: "visible", timeout: 10000 });
      assert.equal(
        await page.locator("#stories-panel").isVisible(),
        false,
        "Stories remain hidden in every navigation view until the feature is implemented",
      );
      assert.equal(
        await page.locator("#chat-category-tabs").isVisible(),
        view === "chats",
        "Chat categories must only appear in the Chats view",
      );
      assert.equal(
        await page.locator(`[data-main-nav="${view}"]`).getAttribute("aria-current"),
        "page",
        "The active navigation item must be exposed to assistive technology",
      );
    }

    // Exercise the same signed-in shell at phone and desktop widths. The bottom
    // bar belongs to touch-sized mobile, while desktop keeps a left navigation rail.
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileShell = await page.evaluate(() => {
      const shell = document.querySelector(".page-shell");
      const nav = document.querySelector(".messenger-bottom-nav");
      const sidebar = document.querySelector(".chat-sidebar");
      return {
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        shellWidth: shell ? Math.round(shell.getBoundingClientRect().width) : 0,
        shellHeight: shell ? Math.round(shell.getBoundingClientRect().height) : 0,
        navDisplay: nav ? getComputedStyle(nav).display : "missing",
        navPosition: nav ? getComputedStyle(nav).position : "missing",
        sidebarDisplay: sidebar ? getComputedStyle(sidebar).display : "missing",
      };
    });
    assert.equal(mobileShell.shellWidth, mobileShell.viewportWidth,
      "The installed phone shell must fill the device width");
    assert.ok(mobileShell.shellHeight >= mobileShell.viewportHeight - 1,
      "The installed phone shell must fill the visible device height");
    assert.equal(mobileShell.navDisplay, "grid",
      "Mobile navigation must be a visible bottom bar");
    assert.equal(mobileShell.navPosition, "relative",
      "Mobile navigation must remain in the app layout above the system safe area");
    assert.equal(mobileShell.sidebarDisplay, "flex",
      "The mobile Chats view must show the full-height conversation list");

    await page.setViewportSize({ width: 1440, height: 900 });
    const desktopShell = await page.evaluate(() => {
      const nav = document.querySelector(".messenger-bottom-nav");
      const workspace = document.querySelector(".chat-workspace");
      return {
        navDisplay: nav ? getComputedStyle(nav).display : "missing",
        navPosition: nav ? getComputedStyle(nav).position : "missing",
        navWidth: nav ? getComputedStyle(nav).width : "missing",
        workspaceColumns: workspace ? getComputedStyle(workspace).gridTemplateColumns : "missing",
      };
    });
    assert.equal(desktopShell.navDisplay, "flex",
      "Desktop navigation must remain available as a vertical rail");
    assert.equal(desktopShell.navPosition, "relative",
      "Desktop navigation rail must participate in the app grid");
    assert.equal(desktopShell.navWidth, "154px",
      "The approved desktop navigation rail must keep its 154px branded column");
    assert.equal(desktopShell.workspaceColumns.trim().split(/\s+/u).length, 2,
      "Desktop chat workspace must keep the list and conversation side by side");

    const unreadBadge = page.locator("#unread-chat-badge");
    assert.equal(await unreadBadge.count(), 1, "The aggregate unread badge must exist in the Chats navigation item");
    if (await unreadBadge.isVisible()) {
      const unreadChatCount = Number((await unreadBadge.textContent())?.trim());
      assert.ok(
        Number.isSafeInteger(unreadChatCount) && unreadChatCount > 0,
        "A visible aggregate unread badge must display a positive conversation count",
      );
      const chatsLabel = await page.locator('[data-main-nav="chats"]').getAttribute("aria-label");
      assert.ok(
        chatsLabel?.includes(String(unreadChatCount)),
        "The visible aggregate unread count must be exposed in the Chats accessible label",
      );
    }
  }

  async function verifyMessengerSearch(page, peerPublicId) {
    // The global search is available from the Chats view; it is collapsed in
    // Contacts and while a conversation is open.
    await page.locator('[data-main-nav="chats"]').click();
    await waitForConversationsLoaded(page);
    const conversation = page.locator("#conversation-list button.conversation-button")
      .filter({ hasText: "SKY Local User" });
    await conversation.waitFor({ state: "visible", timeout: 15000 });

    const search = page.locator("#main-search");
    const searchToggle = page.locator("#main-search-toggle");
    if (await searchToggle.getAttribute("aria-expanded") !== "true") {
      await searchToggle.click();
    }
    await search.waitFor({ state: "visible", timeout: 5000 });
    await search.fill(peerPublicId);
    await conversation.waitFor({ state: "visible", timeout: 10000 });
    await search.fill("sky-no-match-" + peerPublicId);
    await conversation.waitFor({ state: "hidden", timeout: 10000 });
    await search.fill("");
    await conversation.waitFor({ state: "visible", timeout: 10000 });
    await searchToggle.click();
  }

  async function openConversation(page, peerName) {
    // The previous contact flow may have left this client in Contacts.
    await page.locator('[data-main-nav="chats"]').click();
    await page.locator("#main-view-chats").waitFor({ state: "visible", timeout: 10000 });
    const conversation = page.locator("#conversation-list button")
      .filter({ hasText: peerName }).first();
    await conversation.waitFor({ state: "visible", timeout: 20000 });
    await conversation.click();
    await page.locator("#conversation-preview").waitFor({ state: "visible", timeout: 10000 });
  }

  async function openDirectConversationFromProfile(page, peerPublicId, peerName) {
    await page.locator('[data-main-nav="contacts"]').click();
    await page.locator("#main-view-contacts").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#contact-sky-id").fill(peerPublicId);
    await page.locator("#contact-add-form button[type='submit']").click();
    await page.locator("#contact-profile-dialog").waitFor({ state: "visible", timeout: 10000 });
    const messageButton = page.locator("#contact-profile-message");
    await messageButton.waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await messageButton.isEnabled(), true,
      "An accepted contact must be able to open a direct conversation from their profile");
    await messageButton.click();
    await page.waitForFunction(
      (expected) => document.querySelector("#conversation-title")?.textContent?.trim() === expected &&
        document.querySelector("#conversation-preview")?.hidden === false,
      peerName,
      { timeout: 20000 },
    );
  }

  async function waitForGroupRoster(page, conversationId, predicate, label, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    let lastResponse = null;
    while (Date.now() < deadline) {
      lastResponse = await page.evaluate(async (id) => {
        try {
          const response = await fetch("/api/v1/conversations/" + id + "/members", {
            cache: "no-store",
          });
          return {
            status: response.status,
            payload: await response.json().catch(() => null),
          };
        } catch (error) {
          return {
            status: 0,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }, conversationId);
      if (lastResponse.status === 200 && predicate(lastResponse.payload)) {
        return lastResponse.payload;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw new Error(
      "Timed out waiting for " + label + "; last group roster response: " +
        JSON.stringify(lastResponse),
    );
  }

  async function waitForComposer(page) {
    try {
      await page.waitForFunction(
        () => {
          const form = document.querySelector("#mls-message-form");
          const input = document.querySelector("#mls-message-input");
          const send = document.querySelector("#mls-message-send");
          return form !== null && !form.hidden &&
            input !== null && !input.disabled &&
            send !== null && !send.disabled;
        },
        null,
        { timeout: 30000 },
      );
    } catch (error) {
      const uiState = await page.evaluate(() => {
        const text = (selector) => document.querySelector(selector)?.textContent?.trim() ?? null;
        const form = document.querySelector("#mls-message-form");
        const input = document.querySelector("#mls-message-input");
        const send = document.querySelector("#mls-message-send");
        return {
          conversationTitle: text("#conversation-title"),
          mlsSetupStatus: text("#mls-setup-status"),
          mlsMessageStatus: text("#mls-message-status"),
          groupMembersStatus: text("#group-members-status"),
          groupMembers: [...document.querySelectorAll("#group-members-list .group-member-item")]
            .map((item) => item.textContent?.trim() ?? ""),
          composer: {
            formHidden: form instanceof HTMLElement ? form.hidden : null,
            inputDisabled: input instanceof HTMLInputElement ? input.disabled : null,
            sendDisabled: send instanceof HTMLButtonElement ? send.disabled : null,
          },
        };
      }).catch((diagnosticError) => ({ diagnosticError: String(diagnosticError) }));
      throw new Error(
        "MLS composer was not enabled within 30 seconds; UI state: " +
          JSON.stringify(uiState) + "; cause: " +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  async function sendAndReceive(sender, receiver, text) {
    await sender.locator("#mls-message-input").fill(text);
    await sender.locator("#mls-message-send").click();
    await sender.locator("#message-history article").filter({ hasText: text })
      .waitFor({ state: "visible", timeout: 20000 });
    await receiver.locator("#message-history article").filter({ hasText: text })
      .waitFor({ state: "visible", timeout: 25000 });
  }

  try {
    const accountAId = await login(pageA, accountALogin, accountAPassword);
    const accountBId = await login(pageB, accountBLogin, accountBPassword);
    const accountCId = await login(pageC, accountCLogin, accountCPassword, true);
    if (new Set([accountAId, accountBId, accountCId]).size !== 3) {
      throw new Error("The three browser PWA contexts must use independent SKY accounts");
    }
    await verifyMainNavigation(pageA);
    await verifyMainNavigation(pageB);
    await verifyMainNavigation(pageC);

    e2eStage = "contact request / cancel / decline / accept UI flow";
    // Contact request is created by the first PWA UI, then surfaced and accepted
    // through the second independent PWA UI after it performs a fresh login.
    // The form is inside the Contacts view, while a successful login opens Chats.
    await pageA.locator('[data-main-nav="contacts"]').click();
    e2eStage = "send first contact request from the searched user's profile";
    await requestContactFromProfile(pageA, accountBId);

    // The requester can cancel only their own pending outgoing request.
    const outgoingContact = pageA.locator("#contact-list .messenger-item")
      .filter({ has: pageA.getByText("SKY ID " + accountBId, { exact: true }) });
    e2eStage = "cancel the first outgoing contact request";
    await outgoingContact.getByRole("button", { name: "Отменить запрос" }).click();
    e2eStage = "wait for cancelled contact request";
    await pageA.waitForFunction(
      () => document.querySelector("#contact-message")?.textContent
        ?.includes("Запрос отменён.") === true,
      null,
      { timeout: 15000 },
    );
    await outgoingContact.waitFor({ state: "detached", timeout: 10000 });

    // Reload the independent recipient context: a cancelled request must not
    // appear in its contact list.
    e2eStage = "reload recipient after cancelled contact request";
    const restoredBIdAfterCancel = await login(pageB, accountBLogin, accountBPassword);
    if (restoredBIdAfterCancel !== accountBId) throw new Error("Second PWA context restored a different account after cancel");
    await pageB.locator('[data-main-nav="contacts"]').click();
    await waitForContactsLoaded(pageB);
    const cancelledContact = pageB.locator("#contact-list .messenger-item")
      .filter({ has: pageB.getByText("SKY ID " + accountAId, { exact: true }) });
    if (await cancelledContact.count() !== 0) {
      throw new Error("Cancelled outgoing request remained visible to the recipient");
    }

    // Create a fresh request and verify that the recipient can decline it.
    e2eStage = "send contact request that will be declined from the user's profile";
    await requestContactFromProfile(pageA, accountBId);
    const restoredBId = await login(pageB, accountBLogin, accountBPassword);
    if (restoredBId !== accountBId) throw new Error("Second PWA context restored a different account");
    await pageB.locator('[data-main-nav="contacts"]').click();
    const declinedContact = pageB.locator("#contact-list .messenger-item")
      .filter({ has: pageB.getByText("SKY ID " + accountAId, { exact: true }) });
    await declinedContact.waitFor({ state: "visible", timeout: 15000 });
    e2eStage = "decline the second contact request";
    await declinedContact.getByRole("button", { name: "Отклонить" }).click();
    e2eStage = "wait for declined contact request";
    await pageB.waitForFunction(
      () => document.querySelector("#contact-message")?.textContent
        ?.includes("Запрос отклонён.") === true,
      null,
      { timeout: 15000 },
    );
    await declinedContact.waitFor({ state: "detached", timeout: 10000 });

    // Reload the requester to verify that the rejected request was removed,
    // then create a final request for the accepted-contact MLS E2E scenario.
    e2eStage = "reload requester after declined contact request";
    const restoredAIdAfterDecline = await login(pageA, accountALogin, accountAPassword);
    if (restoredAIdAfterDecline !== accountAId) throw new Error("First PWA context restored a different account after decline");
    await pageA.locator('[data-main-nav="contacts"]').click();
    await waitForContactsLoaded(pageA);
    const declinedContactOnRequester = pageA.locator("#contact-list .messenger-item")
      .filter({ has: pageA.getByText("SKY ID " + accountBId, { exact: true }) });
    if (await declinedContactOnRequester.count() !== 0) {
      throw new Error("Declined incoming request remained visible to its original requester");
    }
    e2eStage = "send final contact request to be accepted from the user's profile";
    await requestContactFromProfile(pageA, accountBId);
    e2eStage = "reload recipient before accepting final contact request";
    const restoredBIdForAccept = await login(pageB, accountBLogin, accountBPassword);
    if (restoredBIdForAccept !== accountBId) throw new Error("Second PWA context restored a different account before accept");
    await pageB.locator('[data-main-nav="contacts"]').click();
    const incomingContact = pageB.locator("#contact-list .messenger-item")
      .filter({ has: pageB.getByText("SKY ID " + accountAId, { exact: true }) });
    await incomingContact.waitFor({ state: "visible", timeout: 15000 });
    e2eStage = "accept final contact request";
    await incomingContact.getByRole("button", { name: "Принять" }).click();
    e2eStage = "wait for accepted contact to refresh";
    await pageB.waitForFunction(
      () => document.querySelector("#contact-message")?.textContent
        ?.includes("Контакт добавлен.") === true,
      null,
      { timeout: 15000 },
    );

    e2eStage = "refresh both accounts after accepting the contact";
    e2eStage = "refresh the requester after contact acceptance";
    // Refresh the requester's own PWA state after acceptance; this verifies
    // the real UI reload/login path instead of seeding a conversation row.
    const restoredAId = await login(pageA, accountALogin, accountAPassword);
    if (restoredAId !== accountAId) throw new Error("First PWA context restored a different account");
    await verifyMessengerSearch(pageA, accountBId);
    e2eStage = "open the newly accepted direct conversation on account A";
    await openConversation(pageA, "SKY Local User");

    const earlyDraft = "PWA draft typed before the peer opens the chat";
    const earlyDraftDeliveryPostsBefore = groupMlsNetworkEvents.filter((event) =>
      event.page === 0 &&
      event.kind === "request" &&
      event.method === "POST" &&
      event.path.endsWith("/mls/deliveries"),
    ).length;
    await pageA.locator("#mls-message-input").fill(earlyDraft);
    assert.equal(
      await pageA.locator("#mls-message-send").isEnabled(),
      true,
      "A direct chat may accept an explicit local send intent while automatic MLS Welcome is pending",
    );
    await pageA.locator("#mls-message-send").click();
    await pageA.waitForFunction(
      () => document.querySelector("#mls-message-status")?.textContent
        ?.includes("Сообщение отправится автоматически, когда защищённое подключение будет готово.") === true,
      null,
      { timeout: 5000 },
    );
    assert.equal(
      await pageA.locator("#mls-message-send").isEnabled(),
      false,
      "The queued send intent must disable duplicate submissions while MLS is pending",
    );
    await pageA.waitForTimeout(300);
    const earlyDraftDeliveryPostsAfter = groupMlsNetworkEvents.filter((event) =>
      event.page === 0 &&
      event.kind === "request" &&
      event.method === "POST" &&
      event.path.endsWith("/mls/deliveries"),
    ).length;
    assert.equal(
      earlyDraftDeliveryPostsAfter,
      earlyDraftDeliveryPostsBefore,
      "No encrypted application packet may leave the device before MLS Welcome completes",
    );

    e2eStage = "open the same direct conversation on account B";
    await openConversation(pageB, "SKY Local Owner");

    if (await pageA.locator(".mls-setup-actions").isVisible() ||
        await pageA.locator("#mls-key-package-list").isVisible() ||
        await pageB.locator(".mls-setup-actions").isVisible() ||
        await pageB.locator("#mls-key-package-list").isVisible()) {
      throw new Error("Direct chats must not expose technical MLS setup controls");
    }
    e2eStage = "wait for automatic direct MLS Welcome on both accounts";
    // Both sides finish the KeyPackage/Commit/Welcome exchange without user action.
    await waitForComposer(pageB);
    await waitForComposer(pageA);
    await pageA.locator("#message-history article").filter({ hasText: earlyDraft })
      .waitFor({ state: "visible", timeout: 20000 });
    await pageB.locator("#message-history article").filter({ hasText: earlyDraft })
      .waitFor({ state: "visible", timeout: 25000 });

    e2eStage = "send and receive normal direct messages";
    await sendAndReceive(
      pageA,
      pageB,
      "PWA UI message A to B after MLS Welcome",
    );
    await sendAndReceive(
      pageB,
      pageA,
      "PWA UI reply B to A after MLS Welcome",
    );

    e2eStage = "retry a direct message after a simulated offline delivery";
    // Simulate one failed application-packet POST. The encrypted outbox must
    // retry automatically; no manual retry button is part of the chat UI.
    let blockedApplicationDelivery = false;
    const deliveryPattern = "**/api/v1/conversations/*/mls/deliveries";
    await pageA.route(deliveryPattern, async (route) => {
      const request = route.request();
      const headers = await request.allHeaders();
      if (!blockedApplicationDelivery &&
          request.method() === "POST" &&
          headers["x-sky-mls-type"] === "application") {
        blockedApplicationDelivery = true;
        await route.abort("failed");
        return;
      }
      await route.continue();
    });
    const retryMessage = "PWA UI message queued during simulated offline delivery";
    await pageA.locator("#mls-message-input").fill(retryMessage);
    await pageA.locator("#mls-message-send").click();
    await pageA.waitForFunction(
      () => document.querySelector("#mls-message-status")?.textContent
        ?.includes("ОШИБКА MLS_DELIVERY_RETRY:") === true,
      null,
      { timeout: 15000 },
    );
    assert.equal(blockedApplicationDelivery, true,
      "The simulated offline test must block the first application delivery request");
    await pageA.unroute(deliveryPattern);
    // The active conversation reconciler retries the exact encrypted packet
    // with its original idempotency key. Prove the peer decrypts it without
    // another user action.
    await pageB.locator("#message-history article")
      .filter({ hasText: retryMessage })
      .waitFor({ state: "visible", timeout: 30000 });
    await pageA.waitForFunction(
      () => document.querySelector("#mls-message-status")?.textContent
        ?.includes("Сообщение отправлено. Ждём подтверждения собеседника.") === true,
      null,
      { timeout: 30000 },
    );

    e2eStage = "reload account A and restore direct MLS history";
    // Reload the sender PWA. Its trusted IndexedDB key and HttpOnly cookie must
    // restore the same encrypted browser device + MLS state without a password.
    const afterReloadId = await login(pageA, accountALogin, accountAPassword);
    if (afterReloadId !== accountAId) throw new Error("PWA reload restored a different account");
    await openConversation(pageA, "SKY Local User");
    await waitForComposer(pageA);
    await pageA.locator("#message-history article")
      .filter({ hasText: "PWA UI message queued during simulated offline delivery" })
      .waitFor({ state: "visible", timeout: 20000 });
    await sendAndReceive(
      pageA,
      pageB,
      "PWA UI message after browser reload and MLS restore",
    );

    e2eStage = "create group through the authenticated PWA form";
    // Create a real group through the authenticated PWA form, then join the
    // invitee's exact browser device through its targeted MLS Welcome.
    let groupName = "SKY PWA group E2E";
    await pageB.locator('[data-chat-category="groups"]').click();
    const createGroupButton = pageB.locator("#group-create-toggle");
    await createGroupButton.waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await createGroupButton.isEnabled(), true,
      "The group creation action must be enabled after local group migrations");
    await createGroupButton.click();
    await pageB.locator("#group-create-form").waitFor({ state: "visible", timeout: 5000 });
    await pageB.locator("#group-create-name").fill(groupName);
    await pageB.locator("#group-create-member").selectOption(accountAId);
    let droppedGroupCreationResponse = false;
    let groupCreationRequestCount = 0;
    const groupCreationRoute = "**/api/v1/conversations/groups";
    await pageB.route(groupCreationRoute, async (route) => {
      const payload = route.request().postDataJSON();
      assert.equal(typeof payload?.conversationId, "string");
      if (firstGroupConversationId === null) {
        firstGroupConversationId = payload.conversationId;
      } else {
        assert.equal(payload.conversationId, firstGroupConversationId,
          "Retry after a lost creation response must reuse the same idempotency ID");
      }
      groupCreationRequestCount += 1;
      const response = await route.fetch();
      if (!droppedGroupCreationResponse && response.status() === 201) {
        droppedGroupCreationResponse = true;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: "simulated_group_response_loss",
            message: "Simulated loss of the successful group creation response",
          }),
        });
        return;
      }
      await route.fulfill({ response });
    });
    assert.equal(await pageB.locator("#group-create-submit").isEnabled(), true,
      "The group create button must be enabled after choosing an accepted contact");
    e2eStage = "first group create submission / simulated lost response";
    await pageB.locator("#group-create-submit").click();
    await pageB.waitForFunction(
      () => document.querySelector("#group-create-status")?.textContent
        ?.includes("Нет подтверждения от сервера.") === true,
      null,
      { timeout: 15000 },
    );
    assert.equal(await pageB.locator("#group-create-submit").textContent(), "Повторить создание");

    // Reload the same tab: the idempotency ID and metadata must survive in session storage.
    const reloadedBId = await login(pageB, accountBLogin, accountBPassword);
    if (reloadedBId !== accountBId) throw new Error("Creator PWA restored a different account during group-create retry");
    await pageB.locator('[data-chat-category="groups"]').click();
    const continueGroupButton = pageB.locator("#group-create-toggle");
    await continueGroupButton.waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await continueGroupButton.textContent(), "Продолжить создание группы");
    await continueGroupButton.click();
    await pageB.locator("#group-create-form").waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await pageB.locator("#group-create-name").inputValue(), groupName);
    assert.equal(await pageB.locator("#group-create-member").inputValue(), accountAId);
    await pageB.locator("#group-create-submit").click();
    await pageB.waitForFunction(
      () => document.querySelector("#group-create-status")?.textContent
        ?.includes("Чат открыт.") === true &&
        document.querySelector("#conversation-title")?.textContent === "SKY PWA group E2E",
      null,
      { timeout: 20000 },
    );
    assert.equal(droppedGroupCreationResponse, true);
    assert.equal(groupCreationRequestCount, 2,
      "The first group response was lost, then one idempotent retry must complete creation");
    await pageB.unroute(groupCreationRoute);

    const ownerGroup = pageB.locator("#conversation-list button.conversation-button")
      .filter({ hasText: groupName });
    await ownerGroup.waitFor({ state: "visible", timeout: 15000 });
    assert.match((await ownerGroup.textContent()) ?? "", /участников: 2/u);
    await pageB.waitForFunction(
      (expected) => document.querySelector("#conversation-title")?.textContent === expected &&
        document.querySelector("#conversation-preview")?.hidden === false,
      groupName,
      { timeout: 15000 },
    );
    assert.equal(await pageB.locator("#mls-setup-panel").isVisible(), false,
      "The group chat must not show technical MLS setup controls");
    const groupHeaderActions = await pageB.locator(".conversation-header-actions").evaluate((element) => ({
      hidden: element instanceof HTMLElement && element.hidden,
      display: getComputedStyle(element).display,
    }));
    assert.deepEqual(groupHeaderActions, { hidden: true, display: "none" },
      "A group conversation must not display inactive call/video controls");
    const groupInfoButton = pageB.locator("#group-info-trigger");
    await groupInfoButton.waitFor({ state: "visible", timeout: 10000 });
    await groupInfoButton.click();
    await pageB.locator("#group-members-panel").waitFor({ state: "visible", timeout: 10000 });
    await pageB.locator("#group-rename-form").waitFor({ state: "visible", timeout: 10000 });

    const invalidGroupRename = await pageB.evaluate(async (conversationId) => {
      const response = await fetch("/api/v1/conversations/" + conversationId + "/name", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupName: "x".repeat(65) }),
      });
      return { status: response.status, payload: await response.json() };
    }, firstGroupConversationId);
    assert.equal(invalidGroupRename.status, 400);
    assert.equal(invalidGroupRename.payload.error, "invalid_group_name");

    const renamedGroupName = "SKY PWA renamed group E2E";
    await pageB.locator("#group-rename-name").fill(renamedGroupName);
    await pageB.locator("#group-rename-submit").click();
    await pageB.waitForFunction(
      (expected) => document.querySelector("#conversation-title")?.textContent === expected &&
        document.querySelector("#group-rename-status")?.textContent
          ?.includes("Название группы сохранено.") === true,
      renamedGroupName,
      { timeout: 15000 },
    );
    groupName = renamedGroupName;
    const renamedOwnerGroup = pageB.locator("#conversation-list button.conversation-button")
      .filter({ hasText: groupName });
    await renamedOwnerGroup.waitFor({ state: "visible", timeout: 10000 });

    const refreshedAId = await login(pageA, accountALogin, accountAPassword);
    if (refreshedAId !== accountAId) throw new Error("Invitee PWA restored a different account before joining the group");
    await pageA.locator('[data-chat-category="groups"]').click();
    const inviteeGroup = pageA.locator("#conversation-list button.conversation-button")
      .filter({ hasText: groupName });
    await inviteeGroup.waitFor({ state: "visible", timeout: 15000 });
    assert.match((await inviteeGroup.textContent()) ?? "", /участников: 2/u);
    // Receiving an invite adds the group to the list but must not force-open
    // it over the user's current conversation. Open it explicitly in the test.
    await inviteeGroup.click();
    await pageA.waitForFunction(
      (expected) => document.querySelector("#conversation-title")?.textContent === expected &&
        document.querySelector("#conversation-preview")?.hidden === false,
      groupName,
      { timeout: 20000 },
    );
    assert.equal(await pageA.locator("#mls-setup-panel").isVisible(), false,
      "The invitee must not see the technical MLS setup panel");
    const unauthorizedRecipientRename = await pageA.evaluate(async ({ conversationId, groupName }) => {
      const response = await fetch("/api/v1/conversations/" + conversationId + "/name", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupName }),
      });
      return { status: response.status, payload: await response.json() };
    }, { conversationId: firstGroupConversationId, groupName: "Recipient must not rename this group" });
    assert.equal(unauthorizedRecipientRename.status, 403);
    assert.equal(unauthorizedRecipientRename.payload.error, "group_creator_device_required");
    assert.equal(await pageA.locator("#mls-setup-panel").isVisible(), false);
    assert.equal(await pageB.locator("#mls-setup-panel").isVisible(), false);
    await waitForGroupRoster(
      pageB,
      firstGroupConversationId,
      (roster) => roster.members?.some((member) =>
        member.public_id === accountAId && member.status === "joined") === true &&
        roster.pendingInvite === null,
      "the first group invitee to join",
      30000,
    );
    await waitForComposer(pageB);
    await waitForComposer(pageA);
    await sendAndReceive(pageB, pageA, "PWA group message B to A after targeted Welcome");
    const compactMessageLayout = await pageB.locator("#message-history .message-bubble")
      .filter({ hasText: "PWA group message B to A after targeted Welcome" })
      .evaluate((item) => {
        const body = item.querySelector(".message-body");
        const meta = item.querySelector(".message-meta-row");
        if (!(body instanceof HTMLElement) || !(meta instanceof HTMLElement)) return null;
        const bodyRect = body.getBoundingClientRect();
        const metaRect = meta.getBoundingClientRect();
        return {
          bubbleDisplay: getComputedStyle(item).display,
          columns: getComputedStyle(item).gridTemplateColumns.trim().split(/\s+/u).length,
          metaColumn: getComputedStyle(meta).gridColumn,
          bodyRight: bodyRect.right,
          metaLeft: metaRect.left,
          bodyBottom: bodyRect.bottom,
          metaBottom: metaRect.bottom,
          bodyHeight: bodyRect.height,
        };
      });
    assert.ok(compactMessageLayout, "A sent group message must expose its text and compact metadata");
    assert.equal(compactMessageLayout.bubbleDisplay, "grid");
    assert.equal(compactMessageLayout.columns, 2,
      "The message text and timestamp/receipts must occupy two side-by-side grid columns");
    assert.equal(compactMessageLayout.metaColumn, "2");
    assert.ok(compactMessageLayout.bodyRight < compactMessageLayout.metaLeft,
      "Timestamp and delivery checks must sit to the right of the message text");
    assert.ok(Math.abs(compactMessageLayout.bodyBottom - compactMessageLayout.metaBottom) <= 2,
      "Timestamp and delivery checks must align with the message text on the same row");
    assert.ok(compactMessageLayout.bodyHeight < 32,
      "The short regression message must stay on one text line");
    const ownGroupAuthor = await pageB.locator("#message-history .message-bubble")
      .filter({ hasText: "PWA group message B to A after targeted Welcome" })
      .locator(".message-author-row")
      .evaluate((row) => ({
        name: row.querySelector(".message-author")?.textContent?.trim() ?? "",
        avatar: row.querySelector(".message-author-avatar")?.textContent?.trim() ?? "",
        borderRadius: row.querySelector(".message-author-avatar")
          ? getComputedStyle(row.querySelector(".message-author-avatar")).borderRadius
          : "",
      }));
    assert.equal(ownGroupAuthor.name, "SKY Local User",
      "A group message must show the real display name of its sender");
    assert.equal(ownGroupAuthor.avatar, "SL");
    assert.equal(ownGroupAuthor.borderRadius, "50%",
      "A group sender avatar must be circular");

    await sendAndReceive(pageA, pageB, "PWA group reply A to B after targeted Welcome");
    const inboundGroupAuthor = await pageB.locator("#message-history .message-bubble")
      .filter({ hasText: "PWA group reply A to B after targeted Welcome" })
      .evaluate((item) => {
        const row = item.querySelector(".message-author-row");
        const avatar = row?.querySelector(".message-author-avatar");
        const body = item.querySelector(".message-body");
        const rowRect = row?.getBoundingClientRect();
        const bodyRect = body?.getBoundingClientRect();
        return {
          name: row?.querySelector(".message-author")?.textContent?.trim() ?? "",
          avatar: avatar?.textContent?.trim() ?? "",
          borderRadius: avatar ? getComputedStyle(avatar).borderRadius : "",
          rowBottom: rowRect?.bottom ?? -1,
          bodyTop: bodyRect?.top ?? -1,
        };
      });
    assert.equal(inboundGroupAuthor.name, "SKY Local Owner",
      "An incoming group message must resolve the sender from the authenticated MLS leaf identity");
    assert.equal(inboundGroupAuthor.avatar, "SL");
    assert.equal(inboundGroupAuthor.borderRadius, "50%");
    assert.ok(inboundGroupAuthor.bodyTop >= inboundGroupAuthor.rowBottom,
      "The message text must appear below the sender avatar and name");

    // Verify that an active conversation becomes a true edge-to-edge phone
    // screen, then returns to the side-by-side Telegram Web workspace on desktop.
    await pageA.setViewportSize({ width: 390, height: 844 });
    const mobileConversation = await pageA.evaluate(() => {
      const preview = document.querySelector("#conversation-preview");
      const back = document.querySelector("#conversation-back-button");
      const sidebar = document.querySelector(".chat-sidebar");
      const bottomNav = document.querySelector(".messenger-bottom-nav");
      const rect = preview?.getBoundingClientRect();
      return {
        position: preview ? getComputedStyle(preview).position : "missing",
        top: rect ? Math.round(rect.top) : -1,
        width: rect ? Math.round(rect.width) : 0,
        height: rect ? Math.round(rect.height) : 0,
        backVisible: Boolean(back && getComputedStyle(back).display !== "none"),
        sidebarDisplay: sidebar ? getComputedStyle(sidebar).display : "missing",
        bottomNavDisplay: bottomNav ? getComputedStyle(bottomNav).display : "missing",
      };
    });
    assert.equal(mobileConversation.position, "fixed",
      "An open phone conversation must occupy its own full-screen view");
    assert.equal(mobileConversation.top, 0,
      "The mobile conversation must start at the top safe-area boundary");
    assert.equal(mobileConversation.width, 390,
      "The mobile conversation must span the full device width");
    assert.ok(mobileConversation.height >= 844,
      "The mobile conversation must use the visible device height");
    assert.equal(mobileConversation.backVisible, true,
      "The mobile conversation header must expose an interactive Back control");
    assert.equal(mobileConversation.sidebarDisplay, "none",
      "The chat list must be hidden behind the active mobile conversation");
    assert.equal(mobileConversation.bottomNavDisplay, "none",
      "The bottom navigation must stay out of the way inside an open conversation");

    await pageA.setViewportSize({ width: 1440, height: 900 });
    const desktopConversation = await pageA.evaluate(() => {
      const preview = document.querySelector("#conversation-preview");
      const sidebar = document.querySelector(".chat-sidebar");
      const workspace = document.querySelector(".chat-workspace");
      return {
        previewPosition: preview ? getComputedStyle(preview).position : "missing",
        sidebarDisplay: sidebar ? getComputedStyle(sidebar).display : "missing",
        columns: workspace ? getComputedStyle(workspace).gridTemplateColumns : "missing",
      };
    });
    assert.equal(desktopConversation.previewPosition, "static",
      "Desktop conversations must remain inside the right workspace column");
    assert.equal(desktopConversation.sidebarDisplay, "flex",
      "Desktop must keep the chat list visible beside the conversation");
    assert.equal(desktopConversation.columns.trim().split(/\s+/u).length, 2,
      "The active desktop chat must use two side-by-side workspace columns");

    // A second device belonging to the creator's same account may read the
    // roster, but must not inherit the original device's invitation authority.
    const siblingCreatorClient = createAuthClient(baseUrl, serverPublicKey);
    let siblingCreatorMasterKey = null;
    let siblingCreatorSession = null;
    try {
      const siblingCreatorLogin = await siblingCreatorClient.flow.login({
        login: accountBLogin,
        password: accountBPassword,
      });
      if (siblingCreatorLogin.account.id !== accountBId) {
        throw new Error("The sibling creator device authenticated a different SKY account");
      }
      siblingCreatorMasterKey = siblingCreatorLogin.masterKey;
      const siblingDeviceStore = {
        async get() { return null; },
        async put() {},
        async remove() {},
      };
      const siblingDeviceRegistration = createDeviceRegistrationManager({
        fetcher: siblingCreatorClient.network.fetcher,
        store: siblingDeviceStore,
      });
      siblingCreatorSession = await siblingDeviceRegistration.ensureRegistered(
        siblingCreatorLogin.account.id,
        siblingCreatorMasterKey,
      );
      const siblingCreatorTransport = createMlsTransportApi(
        siblingCreatorClient.network.fetcher,
        siblingCreatorSession,
      );
      const siblingGroupDeliveries = await siblingCreatorTransport.pollDeliveries(
        firstGroupConversationId,
      );
      assert.equal(siblingGroupDeliveries.deliveries.length, 0,
        "A sibling device for the creator account must not receive group MLS messages without its own Welcome");
      const siblingRosterResponse = await siblingCreatorClient.network.fetcher(
        "/api/v1/conversations/" + firstGroupConversationId + "/members",
      );
      assert.equal(siblingRosterResponse.status, 200);
      const siblingRoster = await siblingRosterResponse.json();
      assert.equal(siblingRoster.isCreatorDevice, false,
        "A sibling device must not inherit the exact creator-device MLS role");
      assert.equal(siblingRoster.canInvite, false,
        "A sibling device must not be allowed to reserve the group's next invite slot");
      const siblingRenameResponse = await siblingCreatorClient.network.fetcher(
        "/api/v1/conversations/" + firstGroupConversationId + "/name",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ groupName: "Sibling device must not rename this group" }),
        },
      );
      assert.equal(siblingRenameResponse.status, 403);
      assert.equal((await siblingRenameResponse.json()).error, "group_creator_device_required",
        "A sibling device must not inherit the original creator device's rename authority");
      const siblingInviteResponse = await siblingCreatorClient.network.fetcher(
        "/api/v1/conversations/" + firstGroupConversationId + "/members",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ memberPublicId: accountCId }),
        },
      );
      assert.equal(siblingInviteResponse.status, 403);
      assert.equal((await siblingInviteResponse.json()).error, "group_creator_device_required",
        "Only the exact original creator device may add group members");
    } finally {
      await siblingCreatorClient.api.logout().catch(() => {});
      siblingCreatorSession?.dispose();
      siblingCreatorSession = null;
      siblingCreatorMasterKey = null;
    }

    // The first invite must be acknowledged before the creator can reserve the
    // serialized pending slot for a third account.
    await pageB.locator("#group-member-add-form")
      .waitFor({ state: "visible", timeout: 25000 });
    const firstJoinedMember = pageB.locator("#group-members-list .group-member-item")
      .filter({ has: pageB.getByText("SKY ID " + accountAId, { exact: true }) });
    await firstJoinedMember.waitFor({ state: "visible", timeout: 15000 });
    assert.match((await firstJoinedMember.textContent()) ?? "", /В группе/u);

    // Keep the third invitee offline while the test exercises cancellation
    // of a pending slot before its device has published a KeyPackage.
    await contextC.setOffline(true);
    const addThirdMember = pageB.locator("#group-member-add-select");
    assert.equal(await pageB.locator("#group-member-add-submit").isEnabled(), false,
      "The add-member action must stay disabled until a valid contact is selected");
    await addThirdMember.selectOption(accountCId);
    // A roster refresh may complete between selecting the contact and
    // submitting. It must preserve the selection instead of resetting the
    // required field to its empty placeholder and silently blocking submit.
    await pageB.locator("#group-members-refresh").click();
    await pageB.waitForFunction(
      (expected) => {
        const select = document.querySelector("#group-member-add-select");
        const refresh = document.querySelector("#group-members-refresh");
        const submit = document.querySelector("#group-member-add-submit");
        return select instanceof HTMLSelectElement &&
          select.value === expected &&
          refresh instanceof HTMLButtonElement &&
          !refresh.disabled &&
          submit instanceof HTMLButtonElement &&
          !submit.disabled;
      },
      accountCId,
      { timeout: 10000 },
    );
    const thirdMemberAddRoute = "**/api/v1/conversations/*/members";
    await pageB.route(thirdMemberAddRoute, async (route) => {
      const request = route.request();
      const requestUrl = new URL(request.url());
      if (request.method() !== "POST" ||
          requestUrl.pathname !== "/api/v1/conversations/" + firstGroupConversationId + "/members") {
        await route.continue();
        return;
      }
      const requestPayload = request.postDataJSON();
      const response = await route.fetch();
      const responsePayload = await response.json().catch(() => null);
      thirdGroupMemberAddOutcome = {
        status: response.status(),
        requestPayload,
        responsePayload,
      };
      await route.fulfill({ response });
    });
    await pageB.locator("#group-member-add-submit").click();
    await pageB.waitForFunction(
      () => document.querySelector("#group-members-status")?.textContent
        ?.includes("Подключаем") === true,
      null,
      { timeout: 15000 },
    );
    await pageB.unroute(thirdMemberAddRoute);
    assert.deepEqual(thirdGroupMemberAddOutcome, {
      // The first successful insert creates a new pending invitation (201).
      // A repeated request for that same pending target is the 200 idempotent path.
      status: 201,
      requestPayload: { memberPublicId: accountCId },
      responsePayload: {
        ok: true,
        conversationId: firstGroupConversationId,
        memberPublicId: accountCId,
        status: "pending",
        duplicate: false,
      },
    }, "The exact third-member request must reach the server and reserve its pending slot");
    assert.equal(await pageB.locator("#group-member-add-form").isVisible(), false,
      "The creator must not be offered another invitation while one Welcome is pending");

    // Retrying the exact same target while its Welcome is still pending must
    // return that existing slot instead of allocating another invitation.
    const pendingInviteRetry = await pageB.evaluate(async ({ conversationId, memberPublicId }) => {
      const response = await fetch("/api/v1/conversations/" + conversationId + "/members", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberPublicId }),
      });
      return { status: response.status, payload: await response.json() };
    }, { conversationId: firstGroupConversationId, memberPublicId: accountCId });
    assert.equal(pendingInviteRetry.status, 200);
    assert.equal(pendingInviteRetry.payload.status, "pending");
    assert.equal(pendingInviteRetry.payload.duplicate, true,
      "A retry for the same pending invite must not create another pending slot");

    const blockedConcurrentInvite = await pageB.evaluate(async ({ conversationId, memberPublicId }) => {
      const response = await fetch("/api/v1/conversations/" + conversationId + "/members", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberPublicId }),
      });
      return { status: response.status, payload: await response.json() };
    }, { conversationId: firstGroupConversationId, memberPublicId: accountAId });
    assert.equal(blockedConcurrentInvite.status, 409);
    assert.equal(blockedConcurrentInvite.payload.error, "group_invite_pending",
      "The server must reject a second pending group invitation even if the UI is bypassed");

    // The creator now checks for an already-published KeyPackage immediately
    // after reserving the pending invite. The server may reach waiting_for_welcome_ack
    // before the invitee comes back online.
    e2eStage = "verify automatic Commit/Welcome for an already-published KeyPackage";
    await waitForGroupRoster(
      pageB,
      firstGroupConversationId,
      (roster) => {
        const joined = roster.members?.some((member) =>
          member.public_id === accountCId && member.status === "joined") === true;
        const waitingForWelcomeAck = roster.pendingInvite?.publicId === accountCId &&
          roster.pendingInvite?.stage === "waiting_for_welcome_ack";
        return waitingForWelcomeAck || (roster.pendingInvite === null && joined);
      },
      "the third invite to reach Welcome acknowledgement or finish joining",
      20000,
    );

    // Do not race a cancellation request against the creator's asynchronous
    // KeyPackage claim / Commit / Welcome flush. The definitive assertions for
    // this path are that the offline invite remains pending, then joins after
    // the invitee reconnects and ACKs its targeted Welcome.

    // The invited browser was offline while the creator found its existing
    // KeyPackage. Bring it online now; it must accept the targeted Welcome.
    await contextC.setOffline(false);
    const refreshedCId = await login(pageC, accountCLogin, accountCPassword, true);
    if (refreshedCId !== accountCId) throw new Error("Third PWA context restored a different SKY account");
    await pageC.locator('[data-chat-category="groups"]').click();
    const thirdInviteeGroup = pageC.locator("#conversation-list button.conversation-button")
      .filter({ hasText: groupName });
    await thirdInviteeGroup.waitFor({ state: "visible", timeout: 20000 });
    await thirdInviteeGroup.click();
    assert.equal(await thirdInviteeGroup.getAttribute("data-conversation-kind"), "group",
      "The third invitee's selected row must represent a group conversation");
    assert.equal(await thirdInviteeGroup.getAttribute("data-conversation-id"), firstGroupConversationId,
      "The third invitee must select the exact newly invited group, not a similarly named direct chat");
    await pageC.waitForFunction(
      (expected) => document.querySelector("#conversation-title")?.textContent?.trim() === expected &&
        document.querySelector("#conversation-preview")?.hidden === false,
      groupName,
      { timeout: 20000 },
    );
    assert.equal(await pageC.locator("#mls-setup-panel").isVisible(), false,
      "The third invitee must not see technical MLS setup controls");
    const thirdInviteeGroupInfo = pageC.locator("#group-info-trigger");
    await thirdInviteeGroupInfo.waitFor({ state: "visible", timeout: 10000 });
    await thirdInviteeGroupInfo.click();
    await pageC.waitForFunction(
      (expectedGroupName) =>
        document.querySelector("#conversation-title")?.textContent?.trim() === expectedGroupName &&
        document.querySelector("#group-members-panel") instanceof HTMLElement &&
        !document.querySelector("#group-members-panel").hidden,
      groupName,
      { timeout: 10000 },
    );
    assert.equal(await pageC.locator("#group-member-add-form").isVisible(), false,
      "A non-creator invitee must not see the creator-only add-member form");
    const unauthorizedGroupMemberAdd = await pageC.evaluate(
      async ({ conversationId, memberPublicId }) => {
        const response = await fetch("/api/v1/conversations/" + conversationId + "/members", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ memberPublicId }),
        });
        return { status: response.status, payload: await response.json() };
      },
      { conversationId: firstGroupConversationId, memberPublicId: accountAId },
    );
    assert.equal(unauthorizedGroupMemberAdd.status, 403);
    assert.equal(unauthorizedGroupMemberAdd.payload.error, "group_creator_device_required",
      "Only the original creator device may add group members");
    const unauthorizedInviteCancellation = await pageC.evaluate(
      async ({ conversationId, memberPublicId }) => {
        const response = await fetch("/api/v1/conversations/" + conversationId + "/members", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ memberPublicId }),
        });
        return { status: response.status, payload: await response.json() };
      },
      { conversationId: firstGroupConversationId, memberPublicId: accountCId },
    );
    assert.equal(unauthorizedInviteCancellation.status, 403);
    assert.equal(unauthorizedInviteCancellation.payload.error, "group_creator_device_required",
      "A joined invitee must not manage or remove its own group membership");
    assert.equal(await pageC.locator("#mls-setup-panel").isVisible(), false);
    assert.equal(await pageB.locator("#mls-setup-panel").isVisible(), false);
    const inviteeDeviceInventory = await pageC.evaluate(async () => {
      const response = await fetch("/api/v1/devices");
      return { status: response.status, payload: await response.json() };
    });
    assert.equal(inviteeDeviceInventory.status, 200);
    const inviteeCurrentDevice = inviteeDeviceInventory.payload.devices
      .find((device) => device.isCurrentDevice === true);
    assert.ok(inviteeCurrentDevice?.id, "The third invitee must expose its current device ID");

    await waitForGroupRoster(
      pageB,
      firstGroupConversationId,
      (roster) => roster.pendingInvite === null && roster.members.some((item) =>
        item.public_id === accountCId && item.status === "joined"),
      "the third group member to join",
      30000,
    );
    await pageB.locator("#group-members-refresh").click();
    await waitForComposer(pageC);
    await waitForComposer(pageB);
    await waitForComposer(pageA);

    // The creator and both invitees have now converged on the joined MLS epoch.

    // Playwright's Chromium pages are normally emulated as active; bringToFront()
    // is not a reliable way to simulate real background-tab throttling. Dispatch
    // the foreground notification explicitly and verify that the PWA requests sync.
    await pageC.evaluate(() => {
      if (document.visibilityState === "visible") {
        document.dispatchEvent(new Event("visibilitychange"));
      }
    });
    await waitForComposer(pageC);
    await waitForComposer(pageB);
    await waitForComposer(pageA);

    await pageB.locator("#group-members-list .group-member-item")
      .filter({ has: pageB.getByText("SKY ID " + accountCId, { exact: true }) })
      .waitFor({ state: "visible", timeout: 15000 });
    await pageB.waitForFunction(
      () => {
        const form = document.querySelector("#group-member-add-form");
        const status = document.querySelector("#group-members-status")?.textContent ?? "";
        return form instanceof HTMLElement && !form.hidden &&
          (status.includes("Можно добавить ещё одного участника.") ||
            status.includes("Других контактов для добавления пока нет."));
      },
      null,
      { timeout: 30000 },
    );
    const joinedThirdMember = pageB.locator("#group-members-list .group-member-item")
      .filter({ has: pageB.getByText("SKY ID " + accountCId, { exact: true }) });
    await joinedThirdMember.waitFor({ state: "visible", timeout: 15000 });
    assert.match((await joinedThirdMember.textContent()) ?? "", /В группе/u);

    // Every account must see the actual group creator as owner; the current
    // viewer must not be promoted to owner merely by reading the roster.
    const groupRoleSnapshots = await Promise.all([pageA, pageB, pageC].map((page) =>
      page.evaluate(async (conversationId) => {
        const response = await fetch("/api/v1/conversations/" + conversationId + "/members");
        return { status: response.status, payload: await response.json() };
      }, firstGroupConversationId),
    ));
    for (const snapshot of groupRoleSnapshots) {
      assert.equal(snapshot.status, 200);
      const roleFor = (publicId) =>
        snapshot.payload.members.find((member) => member.public_id === publicId)?.role;
      assert.equal(roleFor(accountBId), "owner",
        "The original creator must remain the owner from every participant's view");
      assert.equal(roleFor(accountAId), "member",
        "The first invitee must not be marked as a group creator");
      assert.equal(roleFor(accountCId), "member",
        "The third invitee must not be marked as a group creator");
    }
    const creatorRoleRow = pageB.locator("#group-members-list .group-member-item")
      .filter({ has: pageB.getByText("SKY ID " + accountBId, { exact: true }) });
    assert.match((await creatorRoleRow.textContent()) ?? "", /Создатель группы/u);
    const thirdInviteeRoleRow = pageC.locator("#group-members-list .group-member-item")
      .filter({ has: pageC.getByText("SKY ID " + accountCId, { exact: true }) });
    assert.match((await thirdInviteeRoleRow.textContent()) ?? "", /Участник/u);
    assert.doesNotMatch((await thirdInviteeRoleRow.textContent()) ?? "", /Создатель группы/u);

    // Repeating the same add after the exact Welcome ACK is also idempotent:
    // it confirms the member is joined rather than opening another pending slot.
    const completedInviteRetry = await pageB.evaluate(async ({ conversationId, memberPublicId }) => {
      const response = await fetch("/api/v1/conversations/" + conversationId + "/members", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberPublicId }),
      });
      return { status: response.status, payload: await response.json() };
    }, { conversationId: firstGroupConversationId, memberPublicId: accountCId });
    assert.equal(completedInviteRetry.status, 200);
    assert.equal(completedInviteRetry.payload.status, "joined");
    assert.equal(completedInviteRetry.payload.duplicate, true);

    await sendAndReceive(pageB, pageC, "PWA group message B to C after sequential Welcome");
    await pageA.locator("#message-history article")
      .filter({ hasText: "PWA group message B to C after sequential Welcome" })
      .waitFor({ state: "visible", timeout: 25000 });
    await sendAndReceive(pageC, pageA, "PWA group message C to A after sequential Welcome");
    await pageB.locator("#message-history article")
      .filter({ hasText: "PWA group message C to A after sequential Welcome" })
      .waitFor({ state: "visible", timeout: 25000 });

    // Only the original creator device may remove a joined group member.
    const thirdMemberRowOnCreator = pageB.locator("#group-members-list .group-member-item")
      .filter({ has: pageB.getByText("SKY ID " + accountCId, { exact: true }) });
    const creatorRemovalButton = thirdMemberRowOnCreator.getByRole("button", {
      name: "Удалить из группы", exact: true,
    });
    await creatorRemovalButton.waitFor({ state: "visible", timeout: 15000 });
    assert.equal(await pageA.locator("#group-members-list .group-member-remove-button").count(), 0,
      "A joined non-creator account must not see the member-removal action");
    assert.equal(await pageC.locator("#group-members-list .group-member-remove-button").count(), 0,
      "The target account must not see a member-removal action for itself");

    // Accept the native confirmation and wait for the real Worker/D1
    // membership change to become visible in the creator's roster.
    pageB.once("dialog", (dialog) => void dialog.accept());
    await creatorRemovalButton.click();
    await waitForGroupRoster(
      pageB,
      firstGroupConversationId,
      (roster) => !roster.members.some((item) =>
        item.public_id === accountCId && item.status === "joined"),
      "the removed member to leave the server-side group roster",
      30000,
    );
    await pageB.locator("#group-members-refresh").click();
    await thirdMemberRowOnCreator.waitFor({ state: "detached", timeout: 30000 });
    const creatorRosterAfterRemoval = await pageB.evaluate(async (conversationId) => {
      const response = await fetch("/api/v1/conversations/" + conversationId + "/members");
      return { status: response.status, payload: await response.json() };
    }, firstGroupConversationId);
    assert.equal(creatorRosterAfterRemoval.status, 200);
    assert.equal(
      creatorRosterAfterRemoval.payload.members.some((item) =>
        item.public_id === accountCId && item.status === "joined"
      ),
      false,
      "The Worker must retire the removed account's group membership after accepting Remove Commit",
    );
    assert.equal(
      creatorRosterAfterRemoval.payload.members.filter((item) => item.status === "joined").length,
      2,
      "Only the creator and remaining invited member must stay in the group",
    );

    // The removed account may still hold its old local MLS epoch, but the
    // Worker no longer exposes this conversation or accepts its deliveries.
    const removedRosterAccess = await pageC.evaluate(async (conversationId) => {
      const response = await fetch("/api/v1/conversations/" + conversationId + "/members");
      return { status: response.status, payload: await response.json() };
    }, firstGroupConversationId);
    assert.equal(removedRosterAccess.status, 404);
    assert.equal(removedRosterAccess.payload.error, "conversation_not_found");
    const removedMemberMessage = "PWA group message attempt from removed third member";
    await pageC.locator("#mls-message-input").fill(removedMemberMessage);
    await pageC.locator("#mls-message-send").click();
    await pageC.waitForFunction(
      () => {
        const status = document.querySelector("#mls-message-status")?.textContent ?? "";
        return status.includes("сервер отклонил отправку") &&
          status.includes("mls_http_404_conversation_not_found");
      },
      null,
      { timeout: 20000 },
    );
    assert.equal(
      await pageA.locator("#message-history article")
        .filter({ hasText: removedMemberMessage }).count(),
      0,
      "An excluded account must not deliver a new application message to the remaining members",
    );
    assert.equal(
      await pageB.locator("#message-history article")
        .filter({ hasText: "PWA group message attempt from removed third member" }).count(),
      0,
      "The group creator must not receive application data from the removed account",
    );

    // Removal advances MLS for the remaining clients. Prove the two remaining
    // members can still exchange new-epoch ciphertext after the target is gone.
    await waitForComposer(pageA);
    await waitForComposer(pageB);
    await sendAndReceive(
      pageB,
      pageA,
      "PWA group message B to A after removing third member",
    );

    // Removing a user from one group must not affect their independent direct
    // conversation with the same creator account. The group invite established
    // the contact relationship, but the direct conversation row is created only
    // when each side opens the profile's "Написать" action.
    await openDirectConversationFromProfile(pageC, accountBId, "SKY Local User");
    await openDirectConversationFromProfile(pageB, accountCId, "SKY Browser User");
    await waitForComposer(pageC);
    await waitForComposer(pageB);
    await sendAndReceive(
      pageC,
      pageB,
      "PWA direct message C to B after group removal",
    );

    // Re-invite the same SKY account to the same group. The browser remains
    // logged in on the same device and still has its previous encrypted MLS
    // history, but its old KeyPackage was consumed by the first Welcome.
    await pageB.locator('[data-chat-category="groups"]').click();
    const creatorGroupForRejoin = pageB.locator("#conversation-list button.conversation-button")
      .filter({ hasText: groupName });
    await creatorGroupForRejoin.waitFor({ state: "visible", timeout: 15000 });
    await creatorGroupForRejoin.click();
    await pageB.locator("#group-member-add-form").waitFor({ state: "visible", timeout: 15000 });
    await pageB.locator("#group-member-add-select").selectOption(accountCId);
    await pageB.locator("#group-member-add-submit").click();
    await pageB.waitForFunction(
      () => document.querySelector("#group-members-status")?.textContent
        ?.includes("Подключаем") === true,
      null,
      { timeout: 15000 },
    );

    // A group-list refresh on the same browser context must detect the new
    // pending invitation and publish a fresh KeyPackage rather than trusting
    // the expiry timestamp cached from the first membership.
    await pageC.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const rejoinGroupOnC = pageC.locator("#conversation-list button.conversation-button")
      .filter({ hasText: groupName });
    await rejoinGroupOnC.waitFor({ state: "visible", timeout: 20000 });
    await rejoinGroupOnC.click();
    assert.equal(await rejoinGroupOnC.getAttribute("data-conversation-id"), firstGroupConversationId);
    await pageC.waitForFunction(
      (expected) => document.querySelector("#conversation-title")?.textContent?.trim() === expected &&
        document.querySelector("#conversation-preview")?.hidden === false,
      groupName,
      { timeout: 20000 },
    );
    await pageC.waitForFunction(
      () => document.querySelector("#group-members-status")?.textContent
        ?.includes("Подключаем") === true ||
        document.querySelector("#mls-setup-status")?.textContent
          ?.includes("Устройство подготовлено.") === true,
      null,
      { timeout: 20000 },
    );
    await pageC.waitForFunction(
      () => document.querySelector("#mls-setup-status")?.textContent
        ?.includes("Устройство подготовлено.") === true,
      null,
      { timeout: 20000 },
    );
    assert.equal(
      await pageC.locator("#mls-message-send").isDisabled(),
      false,
      "Send must remain clickable while a group device is waiting for its fresh Welcome",
    );
    const messageDeliveriesBeforeBlockedSend = groupMlsNetworkEvents.filter((item) =>
      item.page === 2 && item.kind === "request" && item.method === "POST" &&
      item.path.endsWith("/mls/deliveries"),
    ).length;
    await pageC.locator("#mls-message-input").fill("PWA message must wait for device Welcome");
    await pageC.locator("#mls-message-send").click();
    await pageC.waitForFunction(
      () => document.querySelector("#mls-message-status")?.textContent
        ?.includes("ОШИБКА MLS_DEVICE_REJOIN_PENDING") === true,
      null,
      { timeout: 5000 },
    );
    assert.equal(
      await pageC.locator("#mls-message-input").inputValue(),
      "PWA message must wait for device Welcome",
      "A blocked group message must remain in the composer for debugging instead of disappearing",
    );
    const messageDeliveriesAfterBlockedSend = groupMlsNetworkEvents.filter((item) =>
      item.page === 2 && item.kind === "request" && item.method === "POST" &&
      item.path.endsWith("/mls/deliveries"),
    ).length;
    assert.equal(
      messageDeliveriesAfterBlockedSend,
      messageDeliveriesBeforeBlockedSend,
      "The clickable debug button must not send plaintext or create an MLS delivery before this device joins",
    );
    // Allow one five-second fallback poll to run. It must not publish the same
    // pending-rejoin KeyPackage again while the first one is still valid.
    await pageC.waitForTimeout(6000);

    const rejoinDeviceInventory = await pageC.evaluate(async () => {
      const response = await fetch("/api/v1/devices");
      return { status: response.status, payload: await response.json() };
    });
    assert.equal(rejoinDeviceInventory.status, 200);
    const rejoinCurrentDevice = rejoinDeviceInventory.payload.devices
      .find((device) => device.isCurrentDevice === true);
    assert.ok(rejoinCurrentDevice?.id, "The same re-invited device must remain registered");

    await waitForGroupRoster(
      pageB,
      firstGroupConversationId,
      (roster) => {
        const joined = roster.members?.some((member) =>
          member.public_id === accountCId && member.status === "joined") === true;
        const waitingForWelcomeAck = roster.pendingInvite?.publicId === accountCId &&
          roster.pendingInvite?.stage === "waiting_for_welcome_ack";
        return waitingForWelcomeAck || (roster.pendingInvite === null && joined);
      },
      "the re-invite to reach Welcome acknowledgement or finish joining",
      20000,
    );

    await waitForComposer(pageB);
    await waitForComposer(pageC);
    await waitForComposer(pageA);
    await pageC.locator("#message-history article")
      .filter({ hasText: "PWA group message B to C after sequential Welcome" })
      .waitFor({ state: "visible", timeout: 20000 });
    await sendAndReceive(
      pageB,
      pageC,
      "PWA group message B to C after same-device rejoin",
    );
    await pageA.locator("#message-history article")
      .filter({ hasText: "PWA group message B to C after same-device rejoin" })
      .waitFor({ state: "visible", timeout: 25000 });

    for (const plaintext of forbiddenPlaintext) {
      const needle = Buffer.from(plaintext, "utf8");
      for (const body of requestBodies) {
        if (body.includes(needle)) {
          throw new Error("Plaintext credential or MLS message appeared in a browser API request body");
        }
      }
    }
    assert.equal(apiFailures.length, 0,
      "Two-user PWA messaging produced API failures: " + JSON.stringify(apiFailures));
    assert.equal(pageErrors.length, 0,
      "Two-user PWA messaging produced browser errors: " + pageErrors.join("; "));

    console.log(
      "Three-user Chromium PWA E2E passed: independent account login, contact request/accept UI, direct MLS Welcome, PWA group creation with same-ID retry, sequential third-member invite, bidirectional encrypted group messages among all three accounts, creator-only third-member removal, rejection of the removed account later delivery, continued group messaging between remaining members, preserved direct chats, same-device group re-invite with a fresh KeyPackage and preserved local history, and no plaintext in API request bodies.",
    );
  } catch (error) {
    const browserStates = await Promise.all([pageA, pageB, pageC].map(async (page, index) =>
      page.evaluate(({ pageIndex, stage }) => {
        const text = (selector) => document.querySelector(selector)?.textContent?.trim() ?? null;
        return {
          page: pageIndex,
          e2eStage: stage,
          contactMessage: text("#contact-message"),
          groupCreateStatus: text("#group-create-status"),
          groupCreateToggle: document.querySelector("#group-create-toggle") instanceof HTMLButtonElement
            ? {
                hidden: document.querySelector("#group-create-toggle").hidden,
                disabled: document.querySelector("#group-create-toggle").disabled,
                text: document.querySelector("#group-create-toggle").textContent,
              } : null,
          groupCreateSubmit: document.querySelector("#group-create-submit") instanceof HTMLButtonElement
            ? {
                hidden: document.querySelector("#group-create-form") instanceof HTMLFormElement
                  ? document.querySelector("#group-create-form").hidden : null,
                disabled: document.querySelector("#group-create-submit").disabled,
                text: document.querySelector("#group-create-submit").textContent,
                name: document.querySelector("#group-create-name") instanceof HTMLInputElement
                  ? document.querySelector("#group-create-name").value : null,
                selectedContact: document.querySelector("#group-create-member") instanceof HTMLSelectElement
                  ? document.querySelector("#group-create-member").value : null,
                contactOptions: document.querySelector("#group-create-member") instanceof HTMLSelectElement
                  ? [...document.querySelector("#group-create-member").options].map((option) => ({
                      value: option.value, text: option.textContent,
                    })) : [],
              } : null,
          conversationTitle: text("#conversation-title"),
          mlsSetupStatus: text("#mls-setup-status"),
          mlsMessageStatus: text("#mls-message-status"),
          groupMembersStatus: text("#group-members-status"),
          groupMembers: [...document.querySelectorAll("#group-members-list .group-member-item")]
            .map((item) => item.textContent?.trim() ?? ""),
          groupMembersPanelHidden: document.querySelector("#group-members-panel") instanceof HTMLElement
            ? document.querySelector("#group-members-panel").hidden : null,
          groupMemberAddFormHidden: document.querySelector("#group-member-add-form") instanceof HTMLFormElement
            ? document.querySelector("#group-member-add-form").hidden : null,
          groupMemberAddSelect: document.querySelector("#group-member-add-select") instanceof HTMLSelectElement
            ? {
                value: document.querySelector("#group-member-add-select").value,
                disabled: document.querySelector("#group-member-add-select").disabled,
                options: [...document.querySelector("#group-member-add-select").options]
                  .map((option) => ({ value: option.value, selected: option.selected, text: option.textContent })),
              } : null,
          groupMemberAddSubmitDisabled: document.querySelector("#group-member-add-submit") instanceof HTMLButtonElement
            ? document.querySelector("#group-member-add-submit").disabled : null,
          groupMembersRefreshDisabled: document.querySelector("#group-members-refresh") instanceof HTMLButtonElement
            ? document.querySelector("#group-members-refresh").disabled : null,
          inviteButtons: [...document.querySelectorAll("#mls-key-package-list .mls-key-package-option button")]
            .map((button) => ({
              text: button.textContent?.trim() ?? "",
              disabled: button instanceof HTMLButtonElement ? button.disabled : null,
            })),
          invitationRecoveryHelp: text("#invitation-recovery-help"),
          invitationRecoveryItems: [...document.querySelectorAll("#invitation-recovery-list .invitation-recovery-item")]
            .map((item) => item.textContent?.trim() ?? ""),
          keyPackageRefreshDisabled: document.querySelector("#mls-refresh-key-packages") instanceof HTMLButtonElement
            ? document.querySelector("#mls-refresh-key-packages").disabled : null,
          composerVisible: document.querySelector("#mls-message-form") instanceof HTMLElement &&
            !document.querySelector("#mls-message-form").hidden,
        };
      }, { pageIndex: index, stage: e2eStage }).catch((diagnosticError) => ({ page: index, diagnosticError: String(diagnosticError) }))
    ));
    const groupSnapshot = await pageB.evaluate(async (conversationId) => {
      if (!conversationId) return null;
      const response = await fetch("/api/v1/conversations/" + conversationId + "/members");
      return { status: response.status, payload: await response.json() };
    }, firstGroupConversationId).catch((diagnosticError) => ({ diagnosticError: String(diagnosticError) }));
    const details = [
      error instanceof Error ? error.message : String(error),
      "E2E stage: " + e2eStage,
      "Group conversation ID: " + String(firstGroupConversationId),
      "Group server snapshot: " + JSON.stringify(groupSnapshot),
      "Third member add POST result: " + JSON.stringify(thirdGroupMemberAddOutcome),
      "Browser UI states: " + JSON.stringify(browserStates),
      "API failures: " + JSON.stringify(apiFailures),
      "Group MLS network events: " + JSON.stringify(groupMlsNetworkEvents.slice(-50)),
      "Pending group MLS requests: " + JSON.stringify([...pendingGroupMlsRequests.values()].map((item) => ({
        ...item,
        elapsedMs: Date.now() - item.startedAt,
      }))),
      "Group live events: " + JSON.stringify(groupLiveEvents.slice(-50)),
      "Browser errors: " + JSON.stringify(pageErrors),
      "Sanitized background MLS warnings: " + JSON.stringify(groupBrowserWarnings),
    ].join("\n");
    throw new Error("Three-user Chromium PWA messaging E2E failed:\n" + details);
  } finally {
    for (const body of requestBodies) body.fill(0);
    await contextA.close().catch(() => {});
    await contextB.close().catch(() => {});
    await contextC.close().catch(() => {});
    await browser.close().catch(() => {});
  }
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
      durable_objects: {
        bindings: [{
          name: "LIVE_EVENTS",
          class_name: "LiveEventsDurableObject",
        }],
      },
      migrations: [{
        tag: "v1-live-events",
        new_sqlite_classes: ["LiveEventsDurableObject"],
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
    const localHealthResponse = await fetch(baseUrl + "/health");
    if (!localHealthResponse.ok) {
      throw new Error("Local Worker health check failed before browser E2E: HTTP " + localHealthResponse.status);
    }
    const localHealth = await localHealthResponse.json();
    assert.equal(
      localHealth.liveEventsConfigured,
      true,
      "The browser E2E Worker must bind the device-scoped LIVE_EVENTS Durable Object",
    );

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

    const ownerPending = await ownerClient.flow.beginRegistration({
      login: ownerLogin,
      displayName: "SKY Local Owner",
      password: ownerPassword,
      phoneSource: "manual",
      privateProfile: ownerProfile,
    });
    assert.equal(ownerPending.firstAccountSetup, false);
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
    assert.match(ownerRegistration.account.id, /^[0-9]{9}$/u);
    assert.equal(ownerRegistration.account.role, "user");
    assert.equal(ownerRegistration.account.verified, false);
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
    assert.equal((await ownerClient.api.getCurrentAccount()).id, ownerRegistration.account.id);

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
    assert.equal(loggedIn.account.id, ownerRegistration.account.id);
    assert.equal(loggedIn.account.role, "user");
    const profileAfterPasswordLogin = await decryptPrivateProfile(
      loggedIn.masterKey,
      ownerStoredMaterial.privateProfileEnvelope,
    );
    assert.deepEqual(profileAfterPasswordLogin, ownerProfile);
    assert.equal((await loginClient.api.getCurrentAccount()).id, ownerRegistration.account.id);

    const allRequests = [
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

    const browserLogin = "sky-browser-" + randomBytes(4).toString("hex");
    const browserPassword = "SKY-browser-password-for-local-e2e-2026!";
    const browserPhone = "+33600000003";
    await runPwaBrowserE2E(
      baseUrl,
      browserLogin,
      browserPassword,
      browserPhone,
      async (accountPublicId) => {
        if (!/^[0-9]{9}$/u.test(accountPublicId)) {
          throw new Error("Cannot prepare an invalid legacy test account ID");
        }
        const legacySqlPath = join(tempRoot, "mark-browser-account-legacy.sql");
        await writeFile(
          legacySqlPath,
          `UPDATE accounts SET recovery_public_key = NULL WHERE public_id = '${accountPublicId}';`,
          { mode: 0o600 },
        );
        await runWrangler([
          "d1", "execute", databaseName,
          "--local", "--persist-to", statePath,
          "--file", legacySqlPath, "--yes", ...configArgs,
        ]);
      },
      () => seedHistoryArchiveForFreshPwaDevice({
        baseUrl,
        serverPublicKey,
        login: browserLogin,
        password: browserPassword,
        peerLogin: secondLogin,
        peerPassword: secondPassword,
      }),
    );

    // The local Worker rate-limits login/start per source IP, not per account.
    // Let the recovery scenario's login burst expire without changing the limit.
    await waitForNextAuthRateLimitWindow();

    // Run after the fresh-device/archive test: that test intentionally asserts
    // the peer account has exactly the two devices it creates. This UI scenario
    // registers a real third browser device for the same peer account.
    await runThreeUserPwaMessagingE2E(
      baseUrl,
      serverPublicKey,
      ownerLogin,
      ownerPassword,
      secondLogin,
      secondPassword,
      browserLogin,
      browserPassword,
    );

    ownerRegistration.masterKey = null;
    loggedIn.masterKey = null;
    console.log(
      "Local Worker + D1 OPAQUE E2E passed: first regular account registration, encrypted profile/recovery envelopes, duplicate-login rejection, second account, cookie session, wrong-password rejection and successful password login; Chromium PWA restore, targeted Welcome, composer unlock and live-send flow passed.",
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
