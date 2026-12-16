import test from "node:test";
import assert from "node:assert/strict";
import { createDeviceRegistrationManager } from "../.test-build/src/client/device-registration.js";
import { createAccountKeyMaterial } from "../.test-build/src/client/key-envelopes.js";

test("device registration rejects an invalid account identifier before touching storage", async () => {
  let touched = false;
  const manager = createDeviceRegistrationManager({
    store: {
      async get() { touched = true; return null; },
      async put() { touched = true; },
      async remove() { touched = true; },
    },
    fetcher: async () => { throw new Error("network must not be used"); },
  });

  await assert.rejects(
    () => manager.ensureRegistered("invalid", {}),
    /Идентификатор аккаунта некорректен/,
  );
  assert.equal(touched, false);
});


test("device registration persists an encrypted key and reuses it on the next login", async () => {
  const account = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x42).toString("base64url"),
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    {},
  );
  const records = new Map();
  const store = {
    async get(id) { return records.get(id) ?? null; },
    async put(record) { records.set(record.accountPublicId, structuredClone(record)); },
    async remove(id) { records.delete(id); },
  };

  let generated = 0;
  let registrations = 0;
  const cipherSuite = {
    signature: {
      async sign(signKey) {
        assert.equal(signKey.length, 48);
        return new Uint8Array(64).fill(7);
      },
    },
  };
  const fetcher = async (path, init = {}) => {
    if (path === "/api/v1/devices/challenge") {
      return new Response(JSON.stringify({
        challenge: Buffer.alloc(32, 1).toString("base64url"),
        expiresAt: Date.now() + 60_000,
      }), { status: 200 });
    }
    assert.equal(path, "/api/v1/devices/register");
    registrations += 1;
    const body = JSON.parse(init.body);
    const digest = await crypto.subtle.digest("SHA-256", body.publicKey
      ? Uint8Array.from(Buffer.from(body.publicKey, "base64url"))
      : new Uint8Array(32));
    return new Response(JSON.stringify({
      ok: true,
      device: {
        id: body.deviceId,
        fingerprint: Buffer.from(digest).toString("base64url"),
      },
    }), { status: 201 });
  };

  const manager = createDeviceRegistrationManager({
    store,
    fetcher,
    getCipherSuite: async () => cipherSuite,
    generateKeyPair: async () => {
      generated += 1;
      return {
        signKey: new Uint8Array(48).fill(2),
        publicKey: new Uint8Array(32).fill(3),
      };
    },
  });

  const first = await manager.ensureRegistered("123456789", account.masterKey);
  const firstDeviceId = first.deviceId;
  assert.equal(first.fingerprint.length, 43);
  assert.equal(records.size, 1);
  assert.notEqual(
    records.get("123456789").envelope.ciphertext,
    Buffer.from(first.signatureKeyPair.signKey).toString("base64url"),
  );
  first.dispose();
  assert.ok(first.signatureKeyPair.signKey.every((byte) => byte === 0));

  const second = await manager.ensureRegistered("123456789", account.masterKey);
  assert.equal(second.deviceId, firstDeviceId);
  assert.equal(generated, 1);
  assert.equal(registrations, 2);
  second.dispose();
});


test("a revoked stored device is replaced by one fresh identity without reviving the revoked server record", async () => {
  const account = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x43).toString("base64url"),
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    {},
  );
  const records = new Map();
  const revokedDeviceIds = new Set();
  const deletedKeys = [];
  let generated = 0;
  let registrations = 0;
  let challenges = 0;
  const store = {
    async get(id) { return records.get(id) ?? null; },
    async put(record) { records.set(record.accountPublicId, structuredClone(record)); },
    async remove(id) { records.delete(id); },
  };
  const cipherSuite = {
    signature: {
      async sign() { return new Uint8Array(64).fill(9); },
    },
  };
  const fetcher = async (path, init = {}) => {
    if (path === "/api/v1/devices/challenge") {
      challenges += 1;
      return new Response(JSON.stringify({
        challenge: Buffer.alloc(32, challenges).toString("base64url"),
        expiresAt: Date.now() + 60_000,
      }), { status: 200 });
    }
    assert.equal(path, "/api/v1/devices/register");
    registrations += 1;
    const body = JSON.parse(init.body);
    if (revokedDeviceIds.has(body.deviceId)) {
      return new Response(JSON.stringify({ error: "device_revoked" }), { status: 403 });
    }
    const publicKey = Uint8Array.from(Buffer.from(body.publicKey, "base64url"));
    const digest = await crypto.subtle.digest("SHA-256", publicKey);
    return new Response(JSON.stringify({
      ok: true,
      device: {
        id: body.deviceId,
        fingerprint: Buffer.from(digest).toString("base64url"),
      },
    }), { status: 201 });
  };

  const manager = createDeviceRegistrationManager({
    store,
    fetcher,
    getCipherSuite: async () => cipherSuite,
    generateKeyPair: async () => {
      generated += 1;
      return {
        signKey: new Uint8Array(48).fill(generated),
        publicKey: new Uint8Array(32).fill(generated + 1),
      };
    },
    deleteKeyPair: async (scope, keyPair, keyFormat) => {
      deletedKeys.push({ scope, keyPair, keyFormat });
    },
  });

  const original = await manager.ensureRegistered("123456789", account.masterKey);
  const revokedDeviceId = original.deviceId;
  original.dispose();
  const oldEnvelope = records.get("123456789").envelope;
  revokedDeviceIds.add(revokedDeviceId);

  const replacement = await manager.ensureRegistered("123456789", account.masterKey);
  assert.notEqual(replacement.deviceId, revokedDeviceId);
  assert.equal(revokedDeviceIds.has(revokedDeviceId), true,
    "the old server-side device stays revoked");
  assert.equal(generated, 2, "one fresh signing key is generated");
  assert.equal(challenges, 3, "the failed identity and replacement each get a fresh challenge");
  assert.equal(registrations, 3, "the replacement is registered after the revoked identity is rejected");
  assert.equal(deletedKeys.length, 1, "the retired native/software key handle is cleaned up once");
  assert.equal(deletedKeys[0].scope.deviceId, revokedDeviceId);
  assert.equal(deletedKeys[0].keyFormat, "software");
  assert.ok(deletedKeys[0].keyPair.signKey.every((byte) => byte === 0),
    "the retired signing key is wiped after registration");
  assert.notEqual(records.get("123456789").envelope.ciphertext, oldEnvelope.ciphertext,
    "the new identity is stored in a fresh encrypted envelope");
  replacement.dispose();
  assert.ok(replacement.signatureKeyPair.signKey.every((byte) => byte === 0));
});
