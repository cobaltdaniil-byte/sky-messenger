import { registerPlugin } from "./capacitor-core/index.js";
import { createCapacitorNativeMlsKeyBridge } from "./js/capacitor-mls-key-bridge.js";

const nativePlugin = registerPlugin("SkyNativeMlsKey");
const bridge = createCapacitorNativeMlsKeyBridge(nativePlugin);
const scope = {
  accountPublicId: "123456789",
  deviceId: "123e4567-e89b-42d3-a456-426614174000",
};
const savedKey = "sky-keystore-capacitor-poc-v1";
const output = document.querySelector("#output");
const status = document.querySelector("#status");
const buttons = [...document.querySelectorAll("button")];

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
  output.textContent = lines.join("\n");
}

function setBusy(busy) {
  for (const button of buttons) button.disabled = busy;
  if (busy) {
    status.textContent = "RUNNING";
    status.dataset.state = "busy";
    output.textContent = "Calling the native Android Keystore plugin…";
  }
}

async function makePayload(publicKeyBase64Url) {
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
  const publicKeyBytes = base64UrlToBytes(publicKeyBase64Url);
  if (publicKeyBytes.byteLength !== 32) throw new Error("Saved Ed25519 public key has the wrong length");
  const payload = await makePayload(publicKeyBase64Url);
  try {
    const signature = await bridge.sign({ scope, handle, message: payload });
    const publicKey = await crypto.subtle.importKey("raw", publicKeyBytes, { name: "Ed25519" }, false, ["verify"]);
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
  try {
    await bridge.inspect({ scope: { ...scope, accountPublicId: "987654321" }, handle });
    return false;
  } catch {
    return true;
  }
}

async function generateIdentity() {
  if (localStorage.getItem(savedKey)) {
    throw new Error("A test identity already exists. Restore it or delete it before generating another.");
  }
  const generated = await bridge.generateKeyPair({ scope, purpose: "device-signing" });
  const publicKeyBase64Url = bytesToBase64Url(generated.publicKey);
  localStorage.setItem(savedKey, JSON.stringify({ handle: generated.handle, publicKeyBase64Url }));
  const signatureVerified = await proveSigning(generated.handle, publicKeyBase64Url);
  const info = await bridge.inspect({ scope, handle: generated.handle });
  const wrongScopeRejected = await checkWrongScope(generated.handle);
  if (!wrongScopeRejected) throw new Error("Native key was accepted under a different account scope");
  writeResult([
    "Result: SUCCESS",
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
  const record = readSavedIdentity();
  const signatureVerified = await proveSigning(record.handle, record.publicKeyBase64Url);
  const info = await bridge.inspect({ scope, handle: record.handle });
  const wrongScopeRejected = await checkWrongScope(record.handle);
  if (!wrongScopeRejected) throw new Error("Native key was accepted under a different account scope");
  writeResult([
    "Result: SUCCESS",
    "Action: restored saved handle through Capacitor WebView bridge",
    "Handle prefix: " + record.handle.handleId.slice(0, 8) + "…",
    "Native Ed25519 signature verified in WebView: " + (signatureVerified ? "YES" : "NO"),
    "Wrong account scope rejected: " + (wrongScopeRejected ? "YES" : "NO"),
    "Security level: " + info.securityLevel,
    "Hardware-backed: " + info.hardwareBacked,
    "Private-key bytes exported: NO"
  ]);
}

async function deleteIdentity() {
  const record = readSavedIdentity();
  await bridge.delete({ scope, handle: record.handle });
  let missingHandleRejected = false;
  try {
    await bridge.inspect({ scope, handle: record.handle });
  } catch {
    missingHandleRejected = true;
  }
  if (!missingHandleRejected) throw new Error("Deleted native handle was still usable");
  localStorage.removeItem(savedKey);
  writeResult(["Result: SUCCESS", "Exact account/device-scoped native alias deleted.", "Missing handle rejected: YES", "Saved opaque handle removed: YES"]);
}

async function run(action) {
  setBusy(true);
  try {
    await action();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error && error.stack ? error.stack : "Stack unavailable";
    writeResult([
      "Result: FAILED",
      "Action: " + action.name,
      "Error: " + message,
      "Stack:",
      ...stack.split("\n").slice(0, 8),
      "No software-key fallback was attempted."
    ], false);
  } finally {
    setBusy(false);
  }
}

document.querySelector("#generate").addEventListener("click", () => void run(generateIdentity));
document.querySelector("#restore").addEventListener("click", () => void run(restoreIdentity));
document.querySelector("#delete").addEventListener("click", () => void run(deleteIdentity));
