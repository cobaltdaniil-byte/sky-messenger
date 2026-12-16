import test from "node:test";
import assert from "node:assert/strict";
import { createNativeDeviceRegistrationManager, createDeviceRegistrationManager } from "../.test-build/src/client/device-registration.js";
import { createAccountKeyMaterial, decryptDeviceSigningKey } from "../.test-build/src/client/key-envelopes.js";
import { decodeNativeMlsKeyHandle } from "../.test-build/src/client/mls-native-key-handles.js";
import { verifyDeviceRegistration } from "../.test-build/src/device-identity.js";

const accountPublicId = "123456789";
const recoveryPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function base64Url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

class FakeNativeKeyBridge {
  keys = new Map();
  generated = 0;
  signed = 0;

  async generateKeyPair({ scope, purpose }) {
    assert.equal(purpose, "device-signing");
    const pair = await crypto.subtle.generateKey(
      { name: "Ed25519" },
      false,
      ["sign", "verify"],
    );
    const handle = {
      version: 1,
      algorithm: "Ed25519",
      purpose: "device-signing",
      handleId: base64Url(crypto.getRandomValues(new Uint8Array(32))),
    };
    this.keys.set(handle.handleId, { pair, scope: { ...scope } });
    this.generated += 1;
    return {
      handle,
      publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
      info: {
        algorithm: "Ed25519",
        purpose: "device-signing",
        securityLevel: "software",
        hardwareBacked: false,
      },
    };
  }

  async sign({ scope, handle, message }) {
    const record = this.keys.get(handle.handleId);
    if (!record ||
        record.scope.accountPublicId !== scope.accountPublicId ||
        record.scope.deviceId !== scope.deviceId) {
      throw new Error("native_key_handle_missing_or_wrong_scope");
    }
    this.signed += 1;
    return new Uint8Array(await crypto.subtle.sign("Ed25519", record.pair.privateKey, message));
  }

  async inspect({ scope, handle }) {
    const record = this.keys.get(handle.handleId);
    if (!record ||
        record.scope.accountPublicId !== scope.accountPublicId ||
        record.scope.deviceId !== scope.deviceId) {
      throw new Error("native_key_handle_missing_or_wrong_scope");
    }
    return {
      algorithm: "Ed25519",
      purpose: "device-signing",
      securityLevel: "software",
      hardwareBacked: false,
    };
  }

  async delete({ scope, handle }) {
    const record = this.keys.get(handle.handleId);
    if (!record ||
        record.scope.accountPublicId !== scope.accountPublicId ||
        record.scope.deviceId !== scope.deviceId) {
      throw new Error("native_key_handle_missing_or_wrong_scope");
    }
    this.keys.delete(handle.handleId);
  }
}

function createMemoryDeviceStore() {
  const records = new Map();
  return {
    records,
    async get(id) { return records.get(id) ?? null; },
    async put(record) { records.set(record.accountPublicId, structuredClone(record)); },
    async remove(id) { records.delete(id); },
  };
}

function createRegistrationFetcher() {
  const calls = [];
  return {
    calls,
    async fetcher(path, init = {}) {
      calls.push({ path, init });
      if (path === "/api/v1/devices/challenge") {
        return new Response(JSON.stringify({
          challenge: Buffer.alloc(32, 0x35).toString("base64url"),
          expiresAt: Date.now() + 60_000,
        }), { status: 200 });
      }
      assert.equal(path, "/api/v1/devices/register");
      const body = JSON.parse(init.body);
      const verified = await verifyDeviceRegistration(
        accountPublicId,
        body.deviceId,
        body.publicKey,
        body.challenge,
        body.signature,
      );
      assert.ok(verified, "the current Worker device-registration payload must verify");
      return new Response(JSON.stringify({
        ok: true,
        device: { id: body.deviceId, fingerprint: verified.fingerprint },
      }), { status: 201 });
    },
  };
}

test("Android device registration stores and restores a scoped opaque Ed25519 handle", async () => {
  const account = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x42).toString("base64url"),
    recoveryPhrase,
    {},
  );
  const bridge = new FakeNativeKeyBridge();
  const store = createMemoryDeviceStore();
  const network = createRegistrationFetcher();
  const manager = createNativeDeviceRegistrationManager(bridge, {
    store,
    fetcher: network.fetcher,
  });

  const first = await manager.ensureRegistered(accountPublicId, account.masterKey);
  const firstDeviceId = first.deviceId;
  assert.equal(first.signingKeyFormat, "native-handle");
  assert.equal(bridge.generated, 1);
  assert.equal(bridge.signed, 1);
  assert.equal(network.calls.filter((call) => call.path === "/api/v1/devices/register").length, 1);

  const decodedHandle = decodeNativeMlsKeyHandle(first.signatureKeyPair.signKey);
  assert.equal(decodedHandle.purpose, "device-signing");
  const saved = store.records.get(accountPublicId);
  assert.ok(saved);
  assert.equal(saved.envelope.version, 1);
  assert.notEqual(saved.envelope.ciphertext, Buffer.from(first.signatureKeyPair.signKey).toString("base64url"));

  const restored = await decryptDeviceSigningKey(account.masterKey, saved.envelope);
  assert.equal(restored.keyFormat, "native-handle");
  assert.deepEqual(restored.signingPrivateKey, first.signatureKeyPair.signKey);
  restored.signingPrivateKey.fill(0);
  restored.signingPublicKey.fill(0);

  first.dispose();
  assert.ok(first.signatureKeyPair.signKey.every((byte) => byte === 0));

  const second = await manager.ensureRegistered(accountPublicId, account.masterKey);
  assert.equal(second.deviceId, firstDeviceId);
  assert.equal(second.signingKeyFormat, "native-handle");
  assert.equal(bridge.generated, 1, "restore must not silently generate a replacement identity");
  assert.equal(bridge.signed, 2);
  second.dispose();
});

test("Android device registration fails closed when its stored native handle is missing", async () => {
  const account = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x42).toString("base64url"),
    recoveryPhrase,
    {},
  );
  const bridge = new FakeNativeKeyBridge();
  const store = createMemoryDeviceStore();
  const network = createRegistrationFetcher();
  const manager = createNativeDeviceRegistrationManager(bridge, {
    store,
    fetcher: network.fetcher,
  });

  const first = await manager.ensureRegistered(accountPublicId, account.masterKey);
  const scope = { accountPublicId, deviceId: first.deviceId };
  const handle = decodeNativeMlsKeyHandle(first.signatureKeyPair.signKey);
  await bridge.delete({ scope, handle });
  first.dispose();

  await assert.rejects(
    () => manager.ensureRegistered(accountPublicId, account.masterKey),
    /native_key_handle_missing_or_wrong_scope/u,
  );

  assert.equal(bridge.generated, 1, "a missing native handle must not create a replacement identity");
  assert.equal(bridge.signed, 1, "a deleted native handle must not sign again");
  assert.equal(
    network.calls.filter((call) => call.path === "/api/v1/devices/register").length,
    1,
    "a missing native handle must not submit another device registration",
  );
});

test("browser device registration fails closed when it encounters an Android-only key handle", async () => {
  const account = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x42).toString("base64url"),
    recoveryPhrase,
    {},
  );
  const bridge = new FakeNativeKeyBridge();
  const store = createMemoryDeviceStore();
  const network = createRegistrationFetcher();
  const nativeManager = createNativeDeviceRegistrationManager(bridge, {
    store,
    fetcher: network.fetcher,
  });
  const nativeSession = await nativeManager.ensureRegistered(accountPublicId, account.masterKey);
  nativeSession.dispose();

  const browserManager = createDeviceRegistrationManager({ store, fetcher: network.fetcher });
  await assert.rejects(
    () => browserManager.ensureRegistered(accountPublicId, account.masterKey),
    (error) => error instanceof Error &&
      error.code === "native_device_key_requires_native_provider",
  );
  assert.equal(bridge.generated, 1);
  assert.equal(bridge.signed, 1, "browser fallback must not sign using handle bytes");
});
