import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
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
    assert.equal(await page.locator("#stories-panel").isVisible(), true,
      "Stories rail must be visible on the Chats home screen");
    await page.locator("#stories-rail").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#stories-panel .story-create").waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await page.locator("#chat-category-tabs").isVisible(), true,
      "Chat categories must be available on the Chats home screen");
    assert.equal(await page.locator("#unread-chat-badge").isVisible(), false,
      "The global unread-chat badge must be hidden when there are no unread conversations");
    assert.equal(await page.locator("[data-rail-stories]").count(), 0,
      "Stories must remain in the Chats view and must not occupy a redundant sidebar item");
    assert.equal(await page.locator(".messenger-bottom-nav > button").last().getAttribute("data-main-nav"), "profile",
      "Settings must be the final item at the bottom of the navigation rail");
    await page.locator('[data-main-nav="contacts"]').click();
    assert.equal(await page.locator("#main-view-contacts").isVisible(), true,
      "The Contacts navigation item must open the Contacts view");
    await page.locator('[data-main-nav="calls"]').click();
    assert.equal(await page.locator("#main-view-calls").isVisible(), true,
      "The Calls navigation item must open the honest not-yet-connected state");
    await page.locator('[data-main-nav="profile"]').click();
    assert.equal(await page.locator("#main-view-profile").isVisible(), true,
      "The Profile navigation item must expose account and device controls");
    await page.locator('[data-settings-target="chats"]').click();
    assert.match(await page.locator('[data-settings-target="chats"]').textContent() ?? "", /Темы/u,
      "The settings item for appearance must be called Themes, not Chats");
    await page.locator('[data-settings-target="language"]').click();
    assert.equal(await page.locator("#settings-language-select option").count(), 5,
      "The language selector must offer Russian, English, German, Turkish and Simplified Chinese");
    await page.locator('[data-settings-target="chats"]').click();
    assert.equal(await page.locator("[data-theme-choice]").count(), 6,
      "The appearance picker must offer six distinct visual themes");
    await page.locator('[data-theme-choice="ocean"]').click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "ocean",
      "Selecting Ocean must apply the selected palette");
    await page.locator('[data-theme-choice="graphite"]').click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "graphite",
      "Selecting Graphite must apply the dark graphite palette");
    await page.locator('[data-theme-choice="light"]').click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light",
      "The original Light palette must remain available");
    await page.locator('[data-settings-target="language"]').click();
    await page.locator("#settings-language-select").selectOption("en");
    assert.equal((await page.locator('[data-main-nav="chats"] [data-i18n="nav.chats"]').textContent())?.trim(), "Chats",
      "Selecting English must translate the main navigation");
    await page.locator("#settings-language-select").selectOption("ru");

    await page.locator('[data-settings-target="devices"]').click();
    const firstCurrentDevice = page.locator("#device-management-list .device-item[data-current-device='true']");
    await firstCurrentDevice.waitFor({ state: "visible", timeout: 15000 });
    await firstCurrentDevice.locator(".device-name-input").fill("E2E Browser Device");
    await firstCurrentDevice.locator(".device-name-form button").click();
    await page.waitForFunction(() => {
      const current = document.querySelector("#device-management-list .device-item[data-current-device='true']");
      return current?.querySelector(".device-name-input")?.value === "E2E Browser Device";
    }, null, { timeout: 15000 });

    await page.locator('[data-rail-bots]').click();
    await page.locator('[data-bot-view="manage"]').click();
    await page.locator("#bot-owner-studio h3 .botfather-verified-badge").waitFor({ state: "visible", timeout: 10000 });
    assert.match(await page.locator("#bot-owner-studio h3").textContent() ?? "", /BotFather/u,
      "The verified BotFather helper must be the self-service bot creation and management entry point");

    const createdBotUsername = "sky_e2e_" + Date.now().toString(36) + "bot";
    await page.locator("#bot-create-name").fill("SKY E2E Helper");
    await page.locator("#bot-create-username").fill(createdBotUsername);
    await page.locator("#bot-create-description").fill("Created by the isolated BotFather E2E test.");
    await page.locator("#bot-create-commands").fill("start, help");
    await page.locator("#bot-create-submit").click();
    await page.locator("#bot-token-reveal").waitFor({ state: "visible", timeout: 15000 });
    await page.locator("#my-bots-list .bot-owned-card").filter({ hasText: createdBotUsername })
      .waitFor({ state: "visible", timeout: 15000 });
    const ownedBotCard = page.locator("#my-bots-list .bot-owned-card").filter({ hasText: createdBotUsername });
    await ownedBotCard.locator(".bot-owned-edit-details summary").click();
    const ownedBotFields = ownedBotCard.locator(".bot-owned-edit-form input, .bot-owned-edit-form textarea");
    await ownedBotFields.nth(0).fill("SKY E2E Helper Updated");
    const updatedBotUsername = "sky_e2e_edit_" + Date.now().toString(36) + "bot";
    await ownedBotFields.nth(1).fill(updatedBotUsername);
    await ownedBotFields.nth(2).fill("Updated profile through BotFather.");
    await ownedBotFields.nth(3).fill("start, help, status");
    await ownedBotCard.locator(".bot-owned-edit-form button[type='submit']").click();
    await page.waitForFunction((username) => {
      const cards = [...document.querySelectorAll("#my-bots-list .bot-owned-card")];
      return cards.some((card) =>
        card.textContent?.includes("@"+username) &&
        card.textContent?.includes("Updated profile through BotFather.") &&
        card.textContent?.includes("/status"));
    }, updatedBotUsername, { timeout: 15000 });

    await page.locator('[data-chat-category="all"]').click();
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
    // Backup controls are grouped under the dedicated Data & Storage settings tab.
    // showAccount() deliberately returns to Chats after password/recovery authentication.
    await page.locator('[data-main-nav="profile"]').click();
    await page.locator('[data-settings-target="storage"]').click();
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

    await page.locator('[data-settings-target="account"]').click();
    await page.locator("#logout-button").waitFor({ state: "visible", timeout: 10000 });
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
    await passwordPage.locator('[data-settings-target="devices"]').click();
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
      true,
      "Cloud chat must be available immediately after password login without an MLS Welcome",
    );
    assert.equal(
      await passwordPage.locator("#mls-setup-panel").isVisible(),
      false,
      "The password-login chat must not expose internal MLS setup controls",
    );
    assert.equal(
      await passwordPage.locator("#mls-message-input").isEnabled(),
      true,
      "The cloud message composer must be enabled after password login",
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
    await recoveryPage.locator('[data-settings-target="devices"]').click();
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
        item.querySelector(".device-mls-retry-button") === null;
    }, firstDeviceId, { timeout: 20000 });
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
      "A recovered account can send through cloud chat immediately without a new MLS Welcome",
    );
    assert.equal(
      await recoveryPage.locator("#mls-setup-panel").isVisible(),
      false,
      "A chat must not expose internal MLS device/key setup",
    );
    assert.equal(
      await recoveryPage.locator("#mls-message-input").isEnabled(),
      true,
      "The cloud chat composer must be enabled as soon as the conversation opens",
    );
    assert.equal(
      await recoveryPage.locator("#mls-message-send").isEnabled(),
      true,
      "The cloud chat Send action must not wait for KeyPackage or Welcome",
    );

    const cloudPwaMessage = "PWA cloud message from a recovered device";
    await recoveryPage.locator("#mls-message-input").fill(cloudPwaMessage);
    await recoveryPage.locator("#mls-message-send").click();
    const cloudArticle = recoveryPage.locator("#message-history article")
      .filter({ hasText: cloudPwaMessage });
    await cloudArticle.waitFor({ state: "visible", timeout: 20000 });
    try {
      await recoveryPage.waitForFunction(
        () => document.querySelector("#mls-message-input")?.value === "",
        null,
        { timeout: 10000 },
      );
    } catch (error) {
      const composerState = await recoveryPage.evaluate(() => ({
        value: document.querySelector("#mls-message-input")?.value ?? null,
        status: document.querySelector("#mls-message-status")?.textContent ?? null,
        buttonDisabled: document.querySelector("#mls-message-send")?.disabled ?? null,
        conversationId: document.querySelector("#conversation-preview")?.getAttribute("data-conversation-id") ?? null,
        messageVisible: [...document.querySelectorAll("#message-history article")]
          .some((article) => article.textContent?.includes("PWA cloud message from a recovered device")),
      }));
      throw new Error(
        "Cloud message was rendered but the composer did not clear: " +
        JSON.stringify(composerState) + "; " +
        (error instanceof Error ? error.message : String(error)),
      );
    }
    assert.equal(
      await cloudArticle.locator(".item-meta").filter({ hasText: "Архив · только чтение" }).count(),
      0,
      "A newly sent cloud message must render as live history, not as a read-only archive",
    );
    assert.ok(apiResponses.some((response) =>
      response.path === "/api/v1/conversations/" + seededHistory.conversationId + "/messages" &&
      response.status === 201
    ), "The recovered device must write a cloud-encrypted message to the server");
    assert.ok(apiResponses.some((response) =>
      response.path === "/api/v1/conversations/" + seededHistory.conversationId + "/messages" &&
      response.status === 200
    ), "The client must reload cloud message history after sending");
    assert.equal(
      requestBodies.join("\\n").includes(seededHistory.messageText),
      false,
      "Archived message plaintext must not be sent in browser API request bodies",
    );
    assert.equal(
      requestBodies.join("\\n").includes(cloudPwaMessage),
      false,
      "Cloud message plaintext must not be sent in browser API request bodies",
    );
    let peerReceivedCloudMessage = false;
    const peerMessageDeadline = Date.now() + 15000;
    while (!peerReceivedCloudMessage && Date.now() < peerMessageDeadline) {
      peerReceivedCloudMessage = await seededHistory.peerReceivedMessage(cloudPwaMessage);
      if (!peerReceivedCloudMessage) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
      }
    }
    assert.equal(
      peerReceivedCloudMessage,
      true,
      "The other authenticated account must receive the server-decrypted cloud message",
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
      "Local Chromium PWA E2E passed: clean-context recovery restored read-only legacy history, cloud chat was immediately available without MLS Welcome, a new encrypted cloud message was delivered to another account, revoking the secondary device invalidated its cookie, the primary device remained active, and logout removed the recovered session.",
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
    assert.equal(createdGroup.joinedAccountCount, 2,
      "Cloud groups grant account access immediately to the creator and accepted first member");
    assert.equal(createdGroup.pendingInviteCount, 0,
      "Cloud group creation must not create an MLS pending-invite record");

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

    // The second account may keep several authenticated devices without
    // publishing MLS KeyPackages. Cloud chat access is account-scoped.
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
    const secondaryRegistration = createDeviceRegistrationManager({
      fetcher: peerSecondaryClient.network.fetcher,
      store: secondaryDeviceStore,
    });
    peerSecondarySession = await secondaryRegistration.ensureRegistered(
      peerSecondaryLogin.account.id,
      peerSecondaryMasterKey,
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
      "Revoking the old device must invalidate its cookie session");

    // The last active-device guard is independent of MLS: the account must
    // keep at least one device able to manage its sessions and recovery.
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
        const response = await peerSecondaryClient.network.fetcher(
          "/api/v1/conversations/" + conversationId + "/messages",
          { method: "GET", headers: { Accept: "application/json" } },
        );
        if (!response.ok) {
          throw new Error("Peer cloud-message history failed: HTTP " + response.status);
        }
        const body = await response.json();
        return Array.isArray(body.messages) && body.messages.some((item) =>
          item && item.text === expectedText && Number(item.sender_is_self) === 0
        );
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
  void serverPublicKey;
  const browser = await chromium.launch({ headless: true });
  const contexts = await Promise.all([
    browser.newContext({ serviceWorkers: "block" }),
    browser.newContext({ serviceWorkers: "block" }),
    browser.newContext({ serviceWorkers: "block" }),
  ]);
  const [pageA, pageB, pageC] = await Promise.all(contexts.map((context) => context.newPage()));
  const pages = [pageA, pageB, pageC];
  const pageErrors = [];
  const apiFailures = [];
  const requestBodies = [];
  const messageBodies = [];
  const apiResponses = [];
  const mlsRequests = [];
  const stage = { value: "logging in to three independent PWA accounts" };

  for (const [index, page] of pages.entries()) {
    page.on("pageerror", (error) => pageErrors.push("page " + index + ": " + error.message));
    page.on("request", (request) => {
      try {
        const url = new URL(request.url());
        if (!url.pathname.startsWith("/api/v1/")) return;
        const pathname = url.pathname;
        if (pathname.includes("/mls/deliveries") ||
            pathname.includes("/mls/key-packages") ||
            pathname.includes("/mls/group-invitations")) {
          mlsRequests.push({ page: index, method: request.method(), path: pathname });
        }
        if (request.method() === "POST") {
          const body = request.postDataBuffer();
          if (body) {
            const copy = Buffer.from(body);
            requestBodies.push(copy);
            if (pathname.startsWith("/api/v1/conversations/") && pathname.endsWith("/messages")) {
              messageBodies.push(copy);
            }
          }
        }
      } catch {
        // Ignore non-URL browser requests.
      }
    });
    page.on("response", async (response) => {
      try {
        const url = new URL(response.url());
        if (!url.pathname.startsWith("/api/v1/")) return;
        apiResponses.push({
          page: index,
          path: url.pathname,
          method: response.request().method(),
          status: response.status(),
        });
        if (apiResponses.length > 300) apiResponses.shift();
        if (response.status() < 400) return;
        const body = await response.json().catch(() => null);
        const code = body && typeof body.error === "string" ? body.error : "";
        if ((url.pathname === "/api/v1/auth/me" && response.status() === 401) ||
            (url.pathname === "/api/v1/mls/history-backups/active" &&
              response.status() === 404 && code === "backup_not_found") ||
            (url.pathname.endsWith("/name") &&
              response.request().method() === "PATCH" &&
              response.status() === 403 && code === "group_creator_required") ||
            (url.pathname.endsWith("/members") &&
              response.request().method() === "GET" &&
              response.status() === 404 && code === "conversation_not_found") ||
            ((url.pathname.endsWith("/members") || url.pathname.endsWith("/messages")) &&
              response.status() === 404 && code === "conversation_not_found") ||
            (url.pathname === "/api/v1/stories/" + url.pathname.split("/").at(-1) &&
              response.request().method() === "GET" &&
              response.status() === 404 && code === "story_not_found") ||
            (url.pathname.endsWith("/caption") &&
              response.request().method() === "GET" &&
              response.status() === 404)) return;
        apiFailures.push({
          page: index,
          path: url.pathname,
          method: response.request().method(),
          status: response.status(),
          code,
        });
      } catch {
        // Keep only sanitized API response metadata.
      }
    });
  }

  async function login(page, loginName, password) {
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    try {
      await page.locator("#account-panel").waitFor({ state: "visible", timeout: 5000 });
    } catch {
      await page.locator("#login-identifier").fill(loginName);
      await page.locator("#login-password").fill(password);
      await page.locator("#login-submit").click();
    }
    await page.locator("#account-panel").waitFor({ state: "visible", timeout: 30000 });
    await page.waitForFunction(
      () => (document.querySelector("#server-status")?.textContent ?? "")
        .toLowerCase().includes("устройство подтверждено"),
      null,
      { timeout: 30000 },
    );
    const copy = (await page.locator("#account-copy").textContent()) ?? "";
    const publicId = copy.match(/SKY ID ([0-9]{9}|1)/u)?.[1];
    if (!publicId) throw new Error("PWA login did not expose a valid SKY ID");
    return publicId;
  }

  async function api(page, path, method = "GET", body = undefined, expectedStatus = 200) {
    const result = await page.evaluate(async ({ path, method, body }) => {
      const response = await fetch("/api/v1/" + path, {
        method,
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const payload = await response.json().catch(() => null);
      return { status: response.status, payload };
    }, { path, method, body });
    if (result.status !== expectedStatus) {
      throw new Error(
        method + " /api/v1/" + path + " returned HTTP " + result.status +
        "; expected " + expectedStatus + "; payload=" + JSON.stringify(result.payload),
      );
    }
    return result.payload;
  }

  async function openConversation(page, conversationId) {
    await page.locator('[data-main-nav="chats"]').click();
    const item = page.locator(
      '#conversation-list button[data-conversation-id="' + conversationId + '"]',
    );
    await item.waitFor({ state: "visible", timeout: 20000 });
    await item.click();
    await page.waitForFunction(
      (id) => document.querySelector("#conversation-preview")?.getAttribute("data-conversation-id") === id &&
        document.querySelector("#conversation-preview")?.hidden === false,
      conversationId,
      { timeout: 15000 },
    );
    await page.locator("#mls-message-form").waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await page.locator("#mls-setup-panel").isVisible(), false,
      "Cloud chats must not expose MLS setup controls");
    assert.equal(await page.locator("#mls-message-input").isEnabled(), true,
      "The cloud chat composer must be enabled without a KeyPackage or Welcome");
    assert.equal(await page.locator("#mls-message-send").isEnabled(), true,
      "The cloud chat Send action must be enabled immediately");
  }

  async function sendAndReceive(sender, receivers, text) {
    const composer = sender.locator("#mls-message-input");
    const lines = text.split(String.fromCharCode(10));
    await composer.fill(lines[0] ?? "");
    for (const line of lines.slice(1)) {
      await composer.press("Shift+Enter");
      await composer.type(line);
    }
    assert.equal(await composer.inputValue(), text,
      "Shift+Enter must insert a newline without submitting the draft");
    await composer.press("Enter");
    const senderArticle = sender.locator("#message-history article").filter({ hasText: text });
    await senderArticle.waitFor({ state: "visible", timeout: 20000 });
    await sender.waitForFunction(
      () => document.querySelector("#mls-message-input")?.value === "",
      null,
      { timeout: 10000 },
    );
    assert.equal(
      await senderArticle.locator(".item-meta").filter({ hasText: "Архив · только чтение" }).count(),
      0,
      "A newly sent cloud message must render as live history",
    );
    for (const receiver of receivers) {
      await receiver.locator("#message-history article").filter({ hasText: text })
        .waitFor({ state: "visible", timeout: 25000 });
    }
  }

  try {
    const [accountAId, accountBId, accountCId] = await Promise.all([
      login(pageA, accountALogin, accountAPassword),
      login(pageB, accountBLogin, accountBPassword),
      login(pageC, accountCLogin, accountCPassword),
    ]);
    if (new Set([accountAId, accountBId, accountCId]).size !== 3) {
      throw new Error("The three browser PWA contexts must use independent SKY accounts");
    }

    stage.value = "create and accept direct contacts";
    await api(pageA, "contacts/request", "POST", { publicId: accountBId }, 201);
    const directAB = await api(pageB, "contacts/accept", "POST", { publicId: accountAId });
    assert.ok(typeof directAB.conversationId === "string", "The first direct conversation must be created");

    await api(pageA, "contacts/request", "POST", { publicId: accountCId }, 201);
    const directAC = await api(pageC, "contacts/accept", "POST", { publicId: accountAId });
    assert.ok(typeof directAC.conversationId === "string", "The second direct conversation must be created");

    // This setup accepts contacts through the test API rather than the UI.
    // Reload B so the normal initial conversation fetch includes the new direct chat.
    await pageB.reload();
    await pageB.locator("#stories-rail").waitFor({ state: "visible", timeout: 30000 });
    await pageB.waitForFunction((conversationId) =>
      [...document.querySelectorAll("#conversation-list button.conversation-button")]
        .some((button) => button.dataset.conversationId === conversationId),
    directAB.conversationId, { timeout: 20000 });

    stage.value = "publish encrypted contact-only text Story and enforce an exclusion";
    await api(pageA, "story-exclusions", "PUT", { publicId: accountCId });
    await pageA.locator("#stories-panel .story-create").click();
    await pageA.locator(".story-composer-dialog").waitFor({ state: "visible", timeout: 10000 });
    await pageA.locator("#story-camera-button").waitFor({ state: "visible", timeout: 5000 });
    await pageA.locator("#story-gallery-button").waitFor({ state: "visible", timeout: 5000 });
    await pageA.locator('[data-story-kind="text"]').click();
    const storyText = "SKY Stories encrypted cloud text E2E";
    await pageA.locator("#story-text-input").fill(storyText);
    await pageA.locator("#story-caption-position").selectOption("top");
    await pageA.locator("#story-caption-size").selectOption("large");
    await pageA.locator("#story-text-background").selectOption("violet");
    await pageA.locator("#story-publish-button").click();
    await pageA.locator(".story-composer-dialog").waitFor({ state: "hidden", timeout: 15000 });
    const authorStories = await api(pageA, "stories");
    const publishedStory = authorStories.stories.find((story) =>
      story.authorPublicId === accountAId && story.kind === "text");
    assert.ok(publishedStory?.id, "The author must see the newly published text Story");
    assert.ok(publishedStory.expiresAt > publishedStory.createdAt,
      "A Story must have a server-generated expiry after publication");

    await pageB.locator("#stories-panel .stories-refresh").click();
    const peerStories = await api(pageB, "stories");
    assert.ok(peerStories.stories.some((story) => story.id === publishedStory.id),
      "The allowed direct-chat contact must receive the published Story in their feed");
    const peerStoryBubble = pageB.locator("#stories-rail button.story-bubble")
      .filter({ hasText: publishedStory.authorName });
    await peerStoryBubble.waitFor({ state: "visible", timeout: 15000 });
    await pageB.waitForFunction((conversationId) => {
      const button = [...document.querySelectorAll("#conversation-list button.conversation-button")]
        .find((item) => item.dataset.conversationId === conversationId);
      return Boolean(button?.querySelector(".conversation-avatar-wrap.has-active-story"));
    }, directAB.conversationId, { timeout: 20000 });
    const excludedStories = await api(pageC, "stories");
    assert.equal(excludedStories.stories.some((story) => story.id === publishedStory.id), false,
      "An explicitly excluded contact must not receive the Story in their feed");
    await api(pageC, "stories/" + publishedStory.id, "GET", undefined, 404);

    stage.value = "view Story, react and verify unique viewer list";
    await peerStoryBubble.click();
    await pageB.locator(".story-viewer-dialog").waitFor({ state: "visible", timeout: 10000 });
    await pageB.locator(".story-viewer-text").filter({ hasText: storyText })
      .waitFor({ state: "visible", timeout: 10000 });
    const textPresentation = await pageB.locator(".story-viewer-text").evaluate((node) => ({
      position: node.getAttribute("data-position"),
      size: node.getAttribute("data-size"),
      background: node.getAttribute("data-background"),
    }));
    assert.deepEqual(textPresentation, {
      position: "top",
      size: "large",
      background: "violet",
    }, "Encrypted text-story presentation settings must survive publication and viewing");
    await pageB.locator(".story-reaction-button").filter({ hasText: "❤️" }).click();
    await pageB.locator("#story-viewer-close").click();
    const reactedStories = await api(pageA, "stories");
    assert.equal(reactedStories.stories.find((story) => story.id === publishedStory.id)?.reactionCount, 1,
      "A Story reaction must be persisted and visible to its author");
    const storyViewers = await api(pageA, "stories/" + publishedStory.id + "/viewers");
    assert.ok(storyViewers.viewers.some((viewer) => viewer.publicId === accountBId),
      "Opening Story content must create exactly one viewer entry for the viewing account");

    stage.value = "delete the Story early and verify feed removal";
    await api(pageA, "stories/" + publishedStory.id, "DELETE");
    const remainingStories = await api(pageB, "stories");
    assert.equal(remainingStories.stories.some((story) => story.id === publishedStory.id), false,
      "Deleting a Story early must immediately remove it from viewers' feeds");

    stage.value = "publish a cropped encrypted photo Story from the gallery";
    const ownStoryAdd = pageA.locator("#stories-rail button.story-bubble-add");
    if (await ownStoryAdd.count()) await ownStoryAdd.click();
    else await pageA.locator("#stories-panel .story-create").click();
    await pageA.locator(".story-composer-dialog").waitFor({ state: "visible", timeout: 10000 });
    const photoBase64 = await pageA.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 120;
      canvas.height = 200;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas is unavailable in the Stories E2E browser.");
      const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height);
      gradient.addColorStop(0, "#287fb0");
      gradient.addColorStop(1, "#b36b94");
      context.fillStyle = gradient;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = "#ffffff";
      context.fillRect(28, 42, 64, 116);
      return canvas.toDataURL("image/jpeg", 0.9).split(",")[1] ?? "";
    });
    assert.ok(photoBase64.length > 100, "The browser must create a non-empty image fixture");
    await pageA.locator("#story-file-input").setInputFiles({
      name: "sky-story-e2e.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.from(photoBase64, "base64"),
    });
    await pageA.locator("#story-photo-tools").waitFor({ state: "visible", timeout: 5000 });
    await pageA.locator("#story-photo-frame").selectOption("square");
    await pageA.locator("#story-photo-focus-x").evaluate((node) => {
      node.value = "70";
      node.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await pageA.locator("#story-photo-focus-y").evaluate((node) => {
      node.value = "35";
      node.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await pageA.locator("#story-caption-input").fill("SKY cropped image caption");
    await pageA.locator("#story-caption-position").selectOption("center");
    await pageA.locator("#story-caption-size").selectOption("small");
    await pageA.locator("#story-text-background").selectOption("blue");
    await pageA.locator("#story-publish-button").click();
    await pageA.locator(".story-composer-dialog").waitFor({ state: "hidden", timeout: 15000 });
    const photoStories = await api(pageA, "stories");
    const publishedPhotoStory = photoStories.stories.find((story) =>
      story.authorPublicId === accountAId && story.kind === "photo");
    assert.ok(publishedPhotoStory?.id, "The cropped photo Story must be saved by the server");

    await pageB.locator("#stories-panel .stories-refresh").click();
    const peerPhotoStories = await api(pageB, "stories");
    assert.ok(peerPhotoStories.stories.some((story) => story.id === publishedPhotoStory.id),
      "The allowed contact must receive the encrypted photo Story");
    const photoStoryBubble = pageB.locator("#stories-rail button.story-bubble")
      .filter({ hasText: publishedPhotoStory.authorName });
    await photoStoryBubble.waitFor({ state: "visible", timeout: 10000 });
    await photoStoryBubble.click();
    await pageB.locator(".story-viewer-dialog").waitFor({ state: "visible", timeout: 10000 });
    await pageB.locator(".story-viewer-image").waitFor({ state: "visible", timeout: 10000 });
    await pageB.locator(".story-viewer-caption")
      .filter({ hasText: "SKY cropped image caption" })
      .waitFor({ state: "visible", timeout: 10000 });
    const photoPresentation = await pageB.locator(".story-viewer-caption").evaluate((node) => ({
      position: node.getAttribute("data-position"),
      size: node.getAttribute("data-size"),
      background: node.getAttribute("data-background"),
    }));
    assert.deepEqual(photoPresentation, {
      position: "center",
      size: "small",
      background: "blue",
    }, "Encrypted photo-caption presentation settings must survive publication and viewing");
    await pageB.locator("#story-viewer-close").click();
    await api(pageA, "stories/" + publishedPhotoStory.id, "DELETE");

    stage.value = "create a three-member cloud group";
    const groupId = randomUUID();
    const groupName = "SKY Cloud Group E2E";
    const created = await api(pageA, "conversations/groups", "POST", {
      conversationId: groupId,
      groupName,
      memberPublicId: accountBId,
    }, 201);
    assert.equal(created.memberCount, 2);
    assert.equal(created.joinedAccountCount, 2);
    assert.equal(created.pendingInviteCount, 0,
      "New cloud groups must not create MLS pending-invite records");

    await pageA.reload({ waitUntil: "networkidle" });
    await pageA.locator("#account-panel").waitFor({ state: "visible", timeout: 30000 });
    await openConversation(pageA, groupId);
    await pageA.locator("#group-info-trigger").click();
    await pageA.locator("#group-members-panel").waitFor({ state: "visible", timeout: 10000 });
    await pageA.locator("#group-member-add-form").waitFor({ state: "visible", timeout: 10000 });
    await pageA.locator("#group-member-add-select").selectOption(accountCId);
    await pageA.waitForFunction(
      () => {
        const button = document.querySelector("#group-member-add-submit");
        return button instanceof HTMLButtonElement && !button.disabled;
      },
      null,
      { timeout: 10000 },
    );
    await pageA.locator("#group-member-add-submit").click();
    await pageA.waitForFunction(
      (publicId) => {
        const members = [...document.querySelectorAll("#group-members-list .group-member-item")];
        return members.length === 3 &&
          members.some((item) => item.textContent?.includes("SKY ID " + publicId));
      },
      accountCId,
      { timeout: 15000 },
    );

    const roster = await api(pageA, "conversations/" + groupId + "/members");
    assert.equal(roster.members.length, 3);
    assert.equal(roster.pendingInvite, null);
    assert.equal(roster.canInvite, true);
    assert.ok(roster.members.some((item) => item.public_id === accountAId && item.role === "owner"));
    assert.ok(roster.members.some((item) => item.public_id === accountBId && item.status === "joined"));
    assert.ok(roster.members.some((item) => item.public_id === accountCId && item.status === "joined"));

    stage.value = "verify account-level group administration";
    const renamed = await api(pageA, "conversations/" + groupId + "/name", "PATCH", {
      groupName: "SKY Cloud Group Renamed E2E",
    });
    assert.equal(renamed.groupName, "SKY Cloud Group Renamed E2E");
    const deniedRename = await api(pageB, "conversations/" + groupId + "/name", "PATCH", {
      groupName: "Non-owner rename must fail",
    }, 403);
    assert.equal(deniedRename.error, "group_creator_required");

    stage.value = "refresh the three PWA chat lists and open the direct conversation";
    for (const page of pages) {
      await page.reload({ waitUntil: "networkidle" });
      await page.locator("#account-panel").waitFor({ state: "visible", timeout: 30000 });
    }
    await Promise.all([
      openConversation(pageA, directAB.conversationId),
      openConversation(pageB, directAB.conversationId),
    ]);
    stage.value = "exchange encrypted direct messages";
    const directMessage = ["PWA cloud direct message A", "to B"].join(String.fromCharCode(10));
    const directReply = "PWA cloud direct reply B to A";
    await sendAndReceive(pageA, [pageB], directMessage);
    await sendAndReceive(pageB, [pageA], directReply);

    stage.value = "open the same cloud group on all three accounts";
    await Promise.all(pages.map((page) => openConversation(page, groupId)));
    stage.value = "exchange encrypted group messages between all three accounts";
    const groupMessages = [
      { sender: pageA, receivers: [pageB, pageC], text: "PWA cloud group message A to everyone" },
      { sender: pageB, receivers: [pageA, pageC], text: "PWA cloud group message B to everyone" },
      { sender: pageC, receivers: [pageA, pageB], text: "PWA cloud group message C to everyone" },
    ];
    for (const item of groupMessages) {
      await sendAndReceive(item.sender, item.receivers, item.text);
    }

    stage.value = "remove the third account while preserving other messages and direct chat";
    await openConversation(pageC, directAC.conversationId);
    const removed = await api(pageA, "conversations/" + groupId + "/members", "DELETE", {
      memberPublicId: accountCId,
    });
    assert.equal(removed.memberPublicId, accountCId);
    const ownerRoster = await api(pageA, "conversations/" + groupId + "/members");
    assert.equal(ownerRoster.members.length, 2);
    assert.equal(ownerRoster.pendingInvite, null);
    const removedMemberRoster = await api(pageC, "conversations/" + groupId + "/members", "GET", undefined, 404);
    assert.equal(removedMemberRoster.error, "conversation_not_found");
    await openConversation(pageA, groupId);
    await openConversation(pageB, groupId);
    await sendAndReceive(pageA, [pageB], "PWA cloud group message after removing third account");

    stage.value = "verify removing a group member does not remove an independent direct conversation";
    await openConversation(pageA, directAC.conversationId);
    await openConversation(pageC, directAC.conversationId);
    await sendAndReceive(pageC, [pageA], "PWA cloud direct message after group removal");

    stage.value = "verify no plaintext or legacy MLS handshake was used for cloud messages";
    for (const plaintext of [
      directMessage, directReply,
      ...groupMessages.map((item) => item.text),
      "PWA cloud group message after removing third account",
      "PWA cloud direct message after group removal",
      accountAPassword, accountBPassword, accountCPassword,
    ]) {
      const needle = Buffer.from(plaintext, "utf8");
      for (const body of messageBodies) {
        assert.equal(body.includes(needle), false,
          "Plaintext must never appear in cloud-message POST bodies");
      }
    }
    assert.equal(mlsRequests.length, 0,
      "Normal direct and group cloud messaging must not publish KeyPackages, Commit or Welcome packets");
    assert.equal(apiFailures.length, 0,
      "Three-user cloud messaging produced API failures: " + JSON.stringify(apiFailures));
    assert.equal(pageErrors.length, 0,
      "Three-user cloud messaging produced browser errors: " + pageErrors.join("; "));
    assert.ok(apiResponses.some((item) => item.method === "POST" &&
      item.path === "/api/v1/conversations/" + directAB.conversationId + "/messages" &&
      item.status === 201), "The direct conversation must persist encrypted messages");
    assert.ok(apiResponses.some((item) => item.method === "POST" &&
      item.path === "/api/v1/conversations/" + groupId + "/messages" &&
      item.status === 201), "The group conversation must persist encrypted messages");

    console.log(
      "Three-user Chromium PWA cloud E2E passed: three independent logins, direct contact chats, account-owned group creation and member addition, owner-only group rename, encrypted direct and group messages in both directions, immediate group membership, member removal without deleting history, unaffected direct chat, no plaintext request bodies, and no MLS KeyPackage/Commit/Welcome traffic.",
    );
  } catch (error) {
    throw new Error(
      "Three-user Chromium PWA cloud messaging E2E failed at stage '" + stage.value + "': " +
      (error instanceof Error ? error.message : String(error)) +
      "; apiFailures=" + JSON.stringify(apiFailures) +
      "; apiResponses=" + JSON.stringify(apiResponses.slice(-40)) +
      "; pageErrors=" + JSON.stringify(pageErrors),
    );
  } finally {
    for (const body of requestBodies) body.fill(0);
    for (const body of messageBodies) body.fill(0);
    for (const context of contexts) await context.close().catch(() => {});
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
    const messageKeyPair = generateKeyPairSync("rsa", {
      modulusLength: 3072,
      publicKeyEncoding: { type: "spki", format: "der" },
      privateKeyEncoding: { type: "pkcs8", format: "der" },
    });
    const messageEncryptionPublicKey = Buffer.from(messageKeyPair.publicKey).toString("base64url");
    const messageEncryptionPrivateKey = Buffer.from(messageKeyPair.privateKey).toString("base64url");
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
          "MESSAGE_ENCRYPTION_PUBLIC_KEY",
          "MESSAGE_ENCRYPTION_PRIVATE_KEY",
        ],
      },
    };
    await writeFile(configPath, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    const tempVars = [
      "OPAQUE_SERVER_SETUP=" + serverSetup,
      "OPAQUE_DUMMY_REGISTRATION_RECORD=" + dummyRecord,
      "AUTH_INDEX_SECRET=" + randomBytes(32).toString("base64url"),
      "OWNER_BOOTSTRAP_TOKEN=" + ownerBootstrapToken,
      "MESSAGE_ENCRYPTION_PUBLIC_KEY=" + messageEncryptionPublicKey,
      "MESSAGE_ENCRYPTION_PRIVATE_KEY=" + messageEncryptionPrivateKey,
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
