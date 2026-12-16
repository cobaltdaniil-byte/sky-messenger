import test from "node:test";
import assert from "node:assert/strict";
import { createCapacitorNativeMlsKeyBridge } from "../.test-build/src/client/capacitor-mls-key-bridge.js";
import { encodeNativeMlsKeyHandle } from "../.test-build/src/client/mls-native-key-handles.js";

const scope = {
  accountPublicId: "123456789",
  deviceId: "123e4567-e89b-42d3-a456-426614174000",
};
const handle = {
  version: 1,
  algorithm: "Ed25519",
  purpose: "device-signing",
  handleId: Buffer.alloc(32, 0x2a).toString("base64url"),
};
const publicKey = Buffer.alloc(32, 0x31);
const signature = Buffer.alloc(64, 0x42);
const message = Buffer.from("SKY-DEVICE-REGISTRATION-v1");

const hardwareInfo = {
  algorithm: "Ed25519",
  purpose: "device-signing",
  securityLevel: "trusted-environment",
  hardwareBacked: true,
};

function createPlugin(overrides = {}) {
  const calls = [];
  const plugin = {
    calls,
    async generateKeyPair(input) {
      calls.push({ method: "generateKeyPair", input });
      return {
        handle,
        publicKeyBase64Url: publicKey.toString("base64url"),
        info: hardwareInfo,
      };
    },
    async sign(input) {
      calls.push({ method: "sign", input });
      return { signatureBase64Url: signature.toString("base64url") };
    },
    async inspect(input) {
      calls.push({ method: "inspect", input });
      return hardwareInfo;
    },
    async delete(input) {
      calls.push({ method: "delete", input });
    },
    ...overrides,
  };
  return plugin;
}

test("Capacitor adapter maps generate, sign, inspect and delete to the MLS bridge contract", async () => {
  const plugin = createPlugin();
  const bridge = createCapacitorNativeMlsKeyBridge(plugin);

  const generated = await bridge.generateKeyPair({ scope, purpose: "device-signing" });
  assert.deepEqual(generated.handle, handle);
  assert.deepEqual(generated.publicKey, new Uint8Array(publicKey));
  assert.deepEqual(generated.info, hardwareInfo);
  assert.equal(encodeNativeMlsKeyHandle(generated.handle).byteLength, 39);

  const signed = await bridge.sign({ scope, handle, message: new Uint8Array(message) });
  assert.deepEqual(signed, new Uint8Array(signature));

  const inspected = await bridge.inspect({ scope, handle });
  assert.deepEqual(inspected, hardwareInfo);
  await bridge.delete({ scope, handle });

  assert.deepEqual(plugin.calls.map((call) => call.method), [
    "generateKeyPair",
    "sign",
    "inspect",
    "delete",
  ]);
  assert.equal(plugin.calls[1].input.messageBase64Url, message.toString("base64url"));
  assert.equal(plugin.calls[1].input.handle.handleId, handle.handleId);
});

test("Capacitor adapter deletes a newly generated native key when its response is malformed", async () => {
  const plugin = createPlugin({
    async generateKeyPair(input) {
      this.calls.push({ method: "generateKeyPair", input });
      return {
        handle,
        publicKeyBase64Url: Buffer.alloc(31, 0x31).toString("base64url"),
        info: hardwareInfo,
      };
    },
  });
  const bridge = createCapacitorNativeMlsKeyBridge(plugin);

  await assert.rejects(() => bridge.generateKeyPair({ scope, purpose: "device-signing" }));
  assert.deepEqual(plugin.calls.map((call) => call.method), ["generateKeyPair", "delete"]);
});

test("Capacitor adapter rejects inconsistent KeyInfo instead of overstating hardware backing", async () => {
  const plugin = createPlugin({
    async inspect(input) {
      this.calls.push({ method: "inspect", input });
      return { ...hardwareInfo, securityLevel: "software" };
    },
  });
  const bridge = createCapacitorNativeMlsKeyBridge(plugin);

  await assert.rejects(() => bridge.inspect({ scope, handle }), /inconsistent hardware security/);
});

test("Capacitor adapter rejects invalid account/device scopes before invoking native code", async () => {
  const plugin = createPlugin();
  const bridge = createCapacitorNativeMlsKeyBridge(plugin);

  await assert.rejects(() => bridge.inspect({
    scope: { ...scope, accountPublicId: "not-an-account" },
    handle,
  }));
  assert.equal(plugin.calls.length, 0);
});

test("Capacitor adapter rejects oversized messages and malformed handles before native signing", async () => {
  const plugin = createPlugin();
  const bridge = createCapacitorNativeMlsKeyBridge(plugin);

  await assert.rejects(() => bridge.sign({
    scope,
    handle,
    message: new Uint8Array(64 * 1024 + 1),
  }));
  await assert.rejects(() => bridge.sign({
    scope,
    handle: { ...handle, handleId: "invalid" },
    message: new Uint8Array(message),
  }));
  assert.equal(plugin.calls.length, 0);
});

test("Capacitor adapter requires a 64-byte canonical Ed25519 signature from native code", async () => {
  const plugin = createPlugin({
    async sign(input) {
      this.calls.push({ method: "sign", input });
      return { signatureBase64Url: Buffer.alloc(63, 0x42).toString("base64url") };
    },
  });
  const bridge = createCapacitorNativeMlsKeyBridge(plugin);

  await assert.rejects(() => bridge.sign({ scope, handle, message: new Uint8Array(message) }));
});
