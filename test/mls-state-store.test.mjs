import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultCredentialTypes,
  generateKeyPackageWithKey,
  generateSignatureKeyPair,
  getCiphersuiteImpl,
} from "ts-mls";
import { createAccountKeyMaterial, decryptMlsQueueBytes, encryptMlsQueueBytes } from "../.test-build/src/client/key-envelopes.js";
import { createMlsStateVault } from "../.test-build/src/client/mls-vault.js";
import { createIndexedDbMlsStateStore } from "../.test-build/src/client/mls-state-store.js";

function fakeIndexedDb() {
  const records = new Map();
  const stores = new Map();
  let initialized = false;
  const keyOf = (key) => JSON.stringify(key);

  const database = {
    objectStoreNames: {
      contains(name) { return stores.has(name); },
    },
    createObjectStore(name) {
      const data = records;
      const store = {
        createIndex() {},
        index() {
          const transaction = this.transaction;
          return {
            getAll(accountPublicId) {
              return makeRequest(() => [...data.values()]
                .filter((value) => value.accountPublicId === accountPublicId)
                .map((value) => structuredClone(value)), transaction);
            },
          };
        },
        get(key) {
          const transaction = this.transaction;
          return makeRequest(() => {
            const value = data.get(keyOf(key));
            return value === undefined ? undefined : structuredClone(value);
          }, transaction);
        },
        put(value) {
          const transaction = this.transaction;
          return makeRequest(() => {
            const key = [value.accountPublicId, value.recordId];
            data.set(keyOf(key), structuredClone(value));
            return key;
          }, transaction);
        },
        delete(key) {
          const transaction = this.transaction;
          return makeRequest(() => {
            data.delete(keyOf(key));
            return undefined;
          }, transaction);
        },
        transaction: null,
      };
      stores.set(name, store);
      return store;
    },
    transaction(name) {
      const transaction = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        pending: 0,
        addRequest() { this.pending += 1; },
        finishRequest(error) {
          this.pending -= 1;
          if (error) { this.onabort?.({ target: this }); return; }
          if (this.pending === 0) queueMicrotask(() => this.oncomplete?.({ target: this }));
        },
        objectStore() {
          const base = stores.get(name);
          return Object.create(base, {
            transaction: { value: transaction, enumerable: true },
          });
        },
      };
      return transaction;
    },
    close() {},
  };

  function makeRequest(operation, transaction) {
    transaction.addRequest();
    const request = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        request.result = operation();
        request.onsuccess?.({ target: request });
        transaction.finishRequest();
      } catch (error) {
        request.error = error;
        request.onerror?.({ target: request });
        transaction.finishRequest(error);
        transaction.onerror?.({ target: transaction });
      }
    });
    return request;
  }

  return {
    records,
    factory: {
      open() {
        const request = {
          result: null,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        queueMicrotask(() => {
          request.result = database;
          if (!initialized) {
            initialized = true;
            request.onupgradeneeded?.({ target: request });
          }
          request.onsuccess?.({ target: request });
        });
        return request;
      },
    },
  };
}

async function makePrivateKeyPackage() {
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
  const fingerprint = Buffer.from(
    await crypto.subtle.digest("SHA-256", signatureKeyPair.publicKey),
  ).toString("base64url");
  return generateKeyPackageWithKey({
    credential: {
      credentialType: defaultCredentialTypes.basic,
      identity: new TextEncoder().encode(JSON.stringify({
        version: 1,
        accountPublicId: "123456789",
        deviceId: "123e4567-e89b-42d3-a456-426614174000",
        signingKeyFingerprint: fingerprint,
      })),
    },
    cipherSuite,
    signatureKeyPair,
  });
}


test("MLS transport queue envelopes are encrypted and bound to account and record identity", async () => {
  const keyMaterial = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x42).toString("base64url"),
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    {},
  );
  const binding = { accountPublicId: "123456789", recordId: "outbox:group-one:message-one" };
  const payload = new TextEncoder().encode(JSON.stringify({
    version: 1,
    direction: "outbound",
    packetType: "application",
    clientMessageId: "message-one",
    wire: Buffer.from([0, 1, 2, 255]).toString("base64url"),
  }));
  const envelope = await encryptMlsQueueBytes(keyMaterial.masterKey, binding, payload);
  assert.notEqual(envelope.ciphertext, Buffer.from(payload).toString("base64url"));
  const restored = await decryptMlsQueueBytes(keyMaterial.masterKey, binding, envelope);
  assert.deepEqual(restored, payload);
  restored.fill(0);
  await assert.rejects(
    decryptMlsQueueBytes(keyMaterial.masterKey, { ...binding, recordId: "outbox:other" }, envelope),
  );
  payload.fill(0);
});

test("MLS IndexedDB store isolates compound account/record keys and deletes exact records", async () => {
  const fake = fakeIndexedDb();
  const store = createIndexedDbMlsStateStore(fake.factory);
  const envelope = {
    version: 1,
    salt: "A".repeat(22),
    nonce: "B".repeat(16),
    ciphertext: "C".repeat(48),
  };

  await store.put({
    accountPublicId: "123456789",
    recordId: "group:one",
    kind: "client-state",
    envelope,
  });
  await store.put({
    accountPublicId: "987654321",
    recordId: "group:one",
    kind: "client-state",
    envelope,
  });

  assert.equal((await store.get("123456789", "group:one")).accountPublicId, "123456789");
  assert.equal((await store.get("987654321", "group:one")).accountPublicId, "987654321");
  assert.equal(await store.get("123456789", "group:other"), null);

  await store.remove("123456789", "group:one");
  assert.equal(await store.get("123456789", "group:one"), null);
  assert.notEqual(await store.get("987654321", "group:one"), null);
});


test("MLS state store writes multiple encrypted records in one batch", async () => {
  const fake = fakeIndexedDb();
  const store = createIndexedDbMlsStateStore(fake.factory);
  const envelope = {
    version: 1,
    salt: "A".repeat(22),
    nonce: "B".repeat(16),
    ciphertext: "C".repeat(48),
  };
  await store.putBatch([
    { accountPublicId: "123456789", recordId: "group:one", kind: "client-state", envelope },
    { accountPublicId: "123456789", recordId: "outbox:group:one:message-1", kind: "transport-outbox", envelope },
  ]);
  assert.equal((await store.get("123456789", "group:one")).kind, "client-state");
  assert.equal((await store.get("123456789", "outbox:group:one:message-1")).kind, "transport-outbox");
  await assert.rejects(
    store.putBatch([
      { accountPublicId: "123456789", recordId: "duplicate", kind: "client-state", envelope },
      { accountPublicId: "123456789", recordId: "duplicate", kind: "transport-outbox", envelope },
    ]),
    /duplicate record keys/u,
  );
  await assert.rejects(store.putBatch([]), /between 1 and 8/u);
});


test("MLS vault atomically stores and restores the public/private KeyPackage pair", async () => {
  const fake = fakeIndexedDb();
  const store = createIndexedDbMlsStateStore(fake.factory);
  const vault = createMlsStateVault(store);
  const keyMaterial = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x43).toString("base64url"),
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    {},
  );
  const generated = await makePrivateKeyPackage();
  const privateRecordId = "key-package:123e4567-e89b-42d3-a456-426614174002";
  const publicRecordId = "public-key-package:123e4567-e89b-42d3-a456-426614174002";

  await vault.saveKeyPackagePair(
    keyMaterial.masterKey, "123456789", privateRecordId,
    generated.privatePackage, publicRecordId, generated.publicPackage,
  );

  const storedPrivate = await store.get("123456789", privateRecordId);
  const storedPublic = await store.get("123456789", publicRecordId);
  assert.equal(storedPrivate.kind, "private-key-package");
  assert.equal(storedPublic.kind, "public-key-package");
  const raw = JSON.stringify([storedPrivate, storedPublic]);
  for (const secret of [
    generated.privatePackage.initPrivateKey,
    generated.privatePackage.hpkePrivateKey,
    generated.privatePackage.signaturePrivateKey,
  ]) assert.equal(raw.includes(Buffer.from(secret).toString("base64url")), false);
  assert.equal(raw.includes(Buffer.from(generated.publicPackage.initKey).toString("base64url")), false);

  const privateLease = await vault.loadPrivateKeyPackage(keyMaterial.masterKey, "123456789", privateRecordId);
  const publicLease = await vault.loadPublicKeyPackage(keyMaterial.masterKey, "123456789", publicRecordId);
  assert.ok(privateLease);
  assert.ok(publicLease);
  assert.deepEqual(privateLease.value, generated.privatePackage);
  assert.deepEqual(publicLease.value, generated.publicPackage);
  privateLease.dispose();
  publicLease.dispose();

  await vault.remove("123456789", privateRecordId);
  await vault.remove("123456789", publicRecordId);
  assert.equal(await store.get("123456789", privateRecordId), null);
  assert.equal(await store.get("123456789", publicRecordId), null);
});

test("MLS vault stores only encrypted KeyPackage bytes and restores after a fresh read", async () => {
  const fake = fakeIndexedDb();
  const store = createIndexedDbMlsStateStore(fake.factory);
  const vault = createMlsStateVault(store);
  const keyMaterial = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x42).toString("base64url"),
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    {},
  );
  const generated = await makePrivateKeyPackage();
  const recordId = "key-package:device-1";

  await vault.savePrivateKeyPackage(
    keyMaterial.masterKey,
    "123456789",
    recordId,
    generated.privatePackage,
  );

  const stored = await store.get("123456789", recordId);
  assert.equal(stored.kind, "private-key-package");
  assert.equal(stored.envelope.version, 1);
  const storedText = JSON.stringify(stored);
  for (const secret of [
    generated.privatePackage.initPrivateKey,
    generated.privatePackage.hpkePrivateKey,
    generated.privatePackage.signaturePrivateKey,
  ]) {
    assert.equal(
      storedText.includes(Buffer.from(secret).toString("base64url")),
      false,
      "IndexedDB must not contain a plaintext private-key encoding",
    );
  }

  const restored = await vault.loadPrivateKeyPackage(
    keyMaterial.masterKey,
    "123456789",
    recordId,
  );
  assert.ok(restored);
  assert.deepEqual(restored.value.initPrivateKey, generated.privatePackage.initPrivateKey);
  assert.deepEqual(restored.value.hpkePrivateKey, generated.privatePackage.hpkePrivateKey);
  assert.deepEqual(restored.value.signaturePrivateKey, generated.privatePackage.signaturePrivateKey);
  restored.dispose();

  await vault.remove("123456789", recordId);
  assert.equal(await store.get("123456789", recordId), null);
});


test("pending composer drafts are encrypted, account-bound and restorable from the MLS vault", async () => {
  const fake = fakeIndexedDb();
  const store = createIndexedDbMlsStateStore(fake.factory);
  const vault = createMlsStateVault(store);
  const keyMaterial = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x47).toString("base64url"),
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    {},
  );
  const conversationId = "523e4567-e89b-42d3-a456-426614174104";
  const plaintext = new TextEncoder().encode("Сообщение дождётся защищённого подключения.");
  const recordId = "pending-message-draft:" + conversationId;

  await vault.savePendingMessageDraft(keyMaterial.masterKey, "123456789", conversationId, plaintext);
  const stored = await store.get("123456789", recordId);
  assert.equal(stored.kind, "pending-message-draft");
  assert.equal(
    JSON.stringify(stored).includes(Buffer.from(plaintext).toString("base64url")),
    false,
    "IndexedDB must contain only an encrypted pending draft",
  );

  const restored = await vault.loadPendingMessageDraft(
    keyMaterial.masterKey, "123456789", conversationId,
  );
  assert.deepEqual(restored, plaintext);
  restored.fill(0);
  assert.equal(
    await vault.loadPendingMessageDraft(keyMaterial.masterKey, "987654321", conversationId),
    null,
    "a draft must be isolated to its account",
  );

  await vault.removePendingMessageDraft("123456789", conversationId);
  assert.equal(
    await vault.loadPendingMessageDraft(keyMaterial.masterKey, "123456789", conversationId),
    null,
  );
  plaintext.fill(0);
});


test("MLS vault stores, lists and restores invitation operations only as purpose-separated ciphertext", async () => {
  const fake = fakeIndexedDb();
  const store = createIndexedDbMlsStateStore(fake.factory);
  const vault = createMlsStateVault(store);
  const keyMaterial = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x46).toString("base64url"),
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    {},
  );
  const recordId = "invitation:123e4567-e89b-42d3-a456-426614174000";
  const payload = new TextEncoder().encode(JSON.stringify({
    version: 1,
    operationId: "123e4567-e89b-42d3-a456-426614174000",
    status: "prepared",
    conversationId: "523e4567-e89b-42d3-a456-426614174104",
    recipientPublicId: "987654321",
    keyPackageId: "723e4567-e89b-42d3-a456-426614174105",
    createdAt: 1_800_000_000_000,
  }));
  await vault.saveInvitationOperation(keyMaterial.masterKey, "123456789", recordId, payload);
  const stored = await store.get("123456789", recordId);
  assert.equal(stored.kind, "invitation-operation");
  assert.equal(JSON.stringify(stored).includes(Buffer.from(payload).toString("base64url")), false);
  const restored = await vault.loadInvitationOperation(keyMaterial.masterKey, "123456789", recordId);
  assert.deepEqual(restored, payload);
  restored.fill(0);
  const listed = await vault.listInvitationOperations(keyMaterial.masterKey, "123456789");
  assert.equal(listed.length, 1);
  assert.equal(listed[0].recordId, recordId);
  assert.deepEqual(listed[0].payload, payload);
  listed[0].payload.fill(0);
  assert.equal(await vault.loadInvitationOperation(keyMaterial.masterKey, "987654321", recordId), null);
  await vault.remove("123456789", recordId);
  assert.equal(await vault.loadInvitationOperation(keyMaterial.masterKey, "123456789", recordId), null);
  payload.fill(0);
});
