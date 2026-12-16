import { registerPlugin } from "./capacitor-core/index.js";
import { createCapacitorNativeMlsKeyBridge } from "./js/capacitor-mls-key-bridge.js";

const diagnostics = window.__skyPocDiagnostics;
if (!diagnostics) {
  throw new Error("POC diagnostic bootstrap is missing; diagnostics.js did not initialize");
}
diagnostics.setStage("main.js module evaluation started");

let nativePlugin;
let bridge;
try {
  diagnostics.setStage("Capacitor registerPlugin");
  nativePlugin = registerPlugin("SkyNativeMlsKey");
  const nativeAudioRoute = registerPlugin("SkyAudioRoute");
  window.SkyNativeAudioRoute = nativeAudioRoute;
  diagnostics.attachNativePlugin(nativePlugin);

  diagnostics.setStage("Create JavaScript-to-native bridge adapter");
  bridge = createCapacitorNativeMlsKeyBridge(nativePlugin);
} catch (error) {
  diagnostics.captureFailure("Module initialization failed", error);
  throw error;
}

const scope = {
  accountPublicId: "123456789",
  deviceId: "123e4567-e89b-42d3-a456-426614174000",
};
const savedKey = "sky-keystore-capacitor-poc-v1";
const output = document.querySelector("#output");
const status = document.querySelector("#status");
const actionButtons = [...document.querySelectorAll("button[data-action]")];
const copyButton = document.querySelector("#copy-diagnostics");

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

function base64UrlToBytes(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value) || value.length % 4 === 1) {
    throw new Error("Saved public key encoding is invalid");
  }
  const normalized = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function readSavedIdentity() {
  const raw = localStorage.getItem(savedKey);
  if (!raw) throw new Error("No saved test identity. Generate one first.");
  const value = JSON.parse(raw);
  if (!value || !value.handle || typeof value.publicKeyBase64Url !== "string") {
    throw new Error("Saved test identity is malformed");
  }
  return value;
}

function writeResult(lines, success = true) {
  status.textContent = success ? "SUCCESS" : "FAILED";
  status.dataset.state = success ? "success" : "error";
  output.textContent = Array.isArray(lines) ? lines.join("\n") : String(lines);
}

function setBusy(busy) {
  for (const button of actionButtons) button.disabled = busy;
  if (busy) {
    status.textContent = "RUNNING";
    status.dataset.state = "busy";
    output.textContent = "Running POC 54 preflight and Android Keystore operation…";
  }
}

function assertWebViewFeatures() {
  diagnostics.setStage("Preflight: required WebView APIs");
  const missing = [];
  if (typeof window.TextEncoder !== "function") missing.push("TextEncoder");
  if (typeof window.btoa !== "function") missing.push("btoa");
  if (typeof window.atob !== "function") missing.push("atob");
  if (!window.crypto || typeof window.crypto.getRandomValues !== "function") missing.push("crypto.getRandomValues");
  if (!window.crypto || !window.crypto.subtle) missing.push("crypto.subtle");
  if (missing.length) throw new Error("Required WebView API(s) unavailable: " + missing.join(", "));
  diagnostics.record("Required WebView APIs are present");
}

async function runNativePreflight() {
  assertWebViewFeatures();

  diagnostics.setStage("Preflight: check Capacitor native platform");
  const capacitor = window.Capacitor;
  if (capacitor && typeof capacitor.isNativePlatform === "function" && !capacitor.isNativePlatform()) {
    throw new Error("Capacitor reports that this page is not running on a native platform");
  }
  if (capacitor && typeof capacitor.getPlatform === "function") {
    diagnostics.record("Capacitor platform", capacitor.getPlatform());
  }

  diagnostics.setStage("Preflight: inspect native plugin proxy");
  if (!nativePlugin || typeof nativePlugin.generateKeyPair !== "function") {
    throw new Error("SkyNativeMlsKey.generateKeyPair is not callable from JavaScript");
  }
  diagnostics.record("Native plugin proxy exposes generateKeyPair");

  if (capacitor && typeof capacitor.isPluginAvailable === "function") {
    const available = capacitor.isPluginAvailable("SkyNativeMlsKey");
    diagnostics.record("Capacitor isPluginAvailable(SkyNativeMlsKey)", available);
  }

  diagnostics.setStage("Preflight: call native getDiagnostics()");
  if (typeof nativePlugin.getDiagnostics !== "function") {
    throw new Error("Native plugin has no getDiagnostics() method; wrong or stale APK may be installed");
  }
  const nativeInfo = await nativePlugin.getDiagnostics();
  diagnostics.setNativeInfo(nativeInfo);
  diagnostics.record("Native getDiagnostics() completed");
  return nativeInfo;
}

async function makePayload(publicKeyBase64Url) {
  diagnostics.setStage("Create registration challenge");
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const challengeText = bytesToBase64Url(challenge);
  challenge.fill(0);
  return new TextEncoder().encode([
    "SKY-DEVICE-REGISTRATION-WEBVIEW-POC-v1",
    scope.accountPublicId,
    scope.deviceId,
    publicKeyBase64Url,
    challengeText,
  ].join("\n"));
}

async function proveSigning(handle, publicKeyBase64Url) {
  diagnostics.setStage("Decode and validate native public key");
  const publicKeyBytes = base64UrlToBytes(publicKeyBase64Url);
  if (publicKeyBytes.byteLength !== 32) throw new Error("Saved Ed25519 public key has the wrong length");
  const payload = await makePayload(publicKeyBase64Url);
  try {
    diagnostics.setStage("Call native Android Keystore sign()");
    const signature = await bridge.sign({ scope, handle, message: payload });
    diagnostics.setStage("Import Ed25519 public key into WebCrypto");
    const publicKey = await crypto.subtle.importKey("raw", publicKeyBytes, { name: "Ed25519" }, false, ["verify"]);
    diagnostics.setStage("Verify native signature in WebView");
    const verified = await crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, payload);
    signature.fill(0);
    if (!verified) throw new Error("WebView could not verify the native Ed25519 signature");
    return true;
  } finally {
    payload.fill(0);
    publicKeyBytes.fill(0);
  }
}

async function checkWrongScope(handle) {
  diagnostics.setStage("Verify wrong account scope is rejected");
  try {
    await bridge.inspect({ scope: { ...scope, accountPublicId: "987654321" }, handle });
    return false;
  } catch {
    return true;
  }
}

async function generateIdentity() {
  await runNativePreflight();

  diagnostics.setStage("Check whether a test identity is already stored");
  if (localStorage.getItem(savedKey)) {
    throw new Error("A test identity already exists. Restore it or delete it before generating another.");
  }

  diagnostics.setStage("Call native Android Keystore generateKeyPair()");
  const generated = await bridge.generateKeyPair({ scope, purpose: "device-signing" });

  diagnostics.setStage("Encode public key and persist opaque handle");
  const publicKeyBase64Url = bytesToBase64Url(generated.publicKey);
  localStorage.setItem(savedKey, JSON.stringify({ handle: generated.handle, publicKeyBase64Url }));

  const signatureVerified = await proveSigning(generated.handle, publicKeyBase64Url);
  diagnostics.setStage("Inspect generated Android Keystore key");
  const info = await bridge.inspect({ scope, handle: generated.handle });
  const wrongScopeRejected = await checkWrongScope(generated.handle);
  if (!wrongScopeRejected) throw new Error("Native key was accepted under a different account scope");
  writeResult([
    "Result: SUCCESS",
    "Build ID: " + diagnostics.buildId,
    "Action: generated and called through Capacitor WebView bridge",
    "Handle prefix: " + generated.handle.handleId.slice(0, 8) + "…",
    "Native Ed25519 signature verified in WebView: " + (signatureVerified ? "YES" : "NO"),
    "Wrong account scope rejected: " + (wrongScopeRejected ? "YES" : "NO"),
    "Security level: " + info.securityLevel,
    "Hardware-backed: " + info.hardwareBacked,
    "Private-key bytes exported: NO"
  ]);
}

async function restoreIdentity() {
  await runNativePreflight();
  diagnostics.setStage("Read saved opaque identity handle");
  const record = readSavedIdentity();
  const signatureVerified = await proveSigning(record.handle, record.publicKeyBase64Url);
  diagnostics.setStage("Inspect restored Android Keystore key");
  const info = await bridge.inspect({ scope, handle: record.handle });
  const wrongScopeRejected = await checkWrongScope(record.handle);
  if (!wrongScopeRejected) throw new Error("Native key was accepted under a different account scope");
  writeResult([
    "Result: SUCCESS",
    "Build ID: " + diagnostics.buildId,
    "Action: restored saved handle through Capacitor WebView bridge",
    "Handle prefix: " + record.handle.handleId.slice(0, 8) + "…",
    "Native Ed25519 signature verified in WebView: " + (signatureVerified ? "YES" : "NO"),
    "Wrong account scope rejected: " + (wrongScopeRejected ? "YES" : "NO"),
    "Security level: " + info.securityLevel,
    "Hardware-backed: " + info.hardwareBacked,
    "Private-key bytes exported: NO"
  ]);
}

async function expectDeletedNativeHandleRejected(operationName, operation) {
  let rejected = false;
  let rejection;
  try {
    const result = await operation();
    if (result instanceof Uint8Array) result.fill(0);
  } catch (error) {
    rejected = true;
    rejection = error;
  }

  if (!rejected) {
    throw new Error("Deleted native handle still allowed " + operationName);
  }
  const code = rejection && typeof rejection === "object" ? rejection.code : undefined;
  if (code !== "native_key_handle_missing_or_unavailable") {
    const detail = rejection instanceof Error ? rejection.message : String(rejection);
    throw new Error(
      operationName + " after deletion returned an unexpected error. Expected " +
      "native_key_handle_missing_or_unavailable" + "; received " + String(code ?? "no error code") + ". " + detail,
    );
  }
}

async function deleteIdentity() {
  await runNativePreflight();
  diagnostics.setStage("Read saved identity before deletion");
  const record = readSavedIdentity();
  diagnostics.setStage("Call native Android Keystore delete()");
  await bridge.delete({ scope, handle: record.handle });

  const probe = new TextEncoder().encode("SKY-ANDROID-KEYSTORE-DELETED-HANDLE-PROBE-v1");
  try {
    diagnostics.setStage("Verify deleted native handle cannot sign");
    await expectDeletedNativeHandleRejected("sign()", () =>
      bridge.sign({ scope, handle: record.handle, message: probe }),
    );
    diagnostics.setStage("Verify deleted native handle cannot be inspected");
    await expectDeletedNativeHandleRejected("inspect()", () =>
      bridge.inspect({ scope, handle: record.handle }),
    );
  } finally {
    probe.fill(0);
  }

  // Retain the saved test record if either proof fails, so diagnostics can be
  // copied and the exact handle can still be investigated.
  localStorage.removeItem(savedKey);
  writeResult([
    "Result: SUCCESS",
    "Build ID: " + diagnostics.buildId,
    "Exact account/device-scoped native alias deleted.",
    "Native sign rejected after deletion: YES",
    "Native inspect rejected after deletion: YES",
    "Expected native error code: native_key_handle_missing_or_unavailable",
    "Saved opaque handle removed: YES"
  ]);
}

async function run(action) {
  setBusy(true);
  diagnostics.setStage("Button pressed: " + action.name);
  try {
    await action();
    diagnostics.setStage("Operation completed successfully");
  } catch (error) {
    diagnostics.captureFailure("Operation rejected: " + action.name, error);
    writeResult(diagnostics.report(), false);
  } finally {
    setBusy(false);
  }
}

async function copyDiagnostics() {
  const report = output.textContent || diagnostics.report();
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(report);
    } else {
      const helper = document.createElement("textarea");
      helper.value = report;
      helper.setAttribute("readonly", "");
      helper.style.position = "fixed";
      helper.style.opacity = "0";
      document.body.appendChild(helper);
      helper.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(helper);
      if (!copied) throw new Error("Clipboard copy is not supported by this WebView");
    }
    status.textContent = "COPIED";
    status.dataset.state = "success";
  } catch (error) {
    diagnostics.record("Copy diagnostics failed", error.message || String(error));
    status.textContent = "COPY FAILED";
    status.dataset.state = "error";
  }
}

document.querySelector("#generate").addEventListener("click", () => void run(generateIdentity));
document.querySelector("#restore").addEventListener("click", () => void run(restoreIdentity));
document.querySelector("#delete").addEventListener("click", () => void run(deleteIdentity));
copyButton.addEventListener("click", () => void copyDiagnostics());

diagnostics.setStage("main.js initialized; waiting for user action");
diagnostics.record("POC UI handlers installed");
output.textContent = "Build ID: " + diagnostics.buildId + "\nDiagnostic bootstrap active. Press Generate to run full preflight.";
