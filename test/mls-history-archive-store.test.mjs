import test from "node:test";
import assert from "node:assert/strict";
import { createIndexedDbMlsHistoryArchiveStore } from "../.test-build/src/client/mls-history-archive-store.js";
import { createAccountKeyMaterial } from "../.test-build/src/client/key-envelopes.js";
import { encodeMlsInboxRecord } from "../.test-build/src/client/mls-inbox-record.js";
import {
  restoreMlsHistoryBackupFromStore,
  saveMlsHistoryBackupFromVault,
} from "../.test-build/src/client/mls-history-backup.js";

function fakeIndexedDb({ failPut = false } = {}) {
  const records = new Map();
  const pendingRecords = new Map();
  let initialized = false;
  const stores = new Map();
  const recordsByStore = new Map([
    ["active-snapshots", records],
    ["pending-uploads", pendingRecords],
  ]);
  const keyOf = key => String(key);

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
        transaction.error = error;
        request.onerror?.({ target: request });
        transaction.finishRequest(error);
        transaction.onerror?.({ target: transaction });
      }
    });
    return request;
  }

  const database = {
    objectStoreNames: { contains(name) { return stores.has(name); } },
    createObjectStore(name) {
      const data = recordsByStore.get(name) ?? new Map();
      recordsByStore.set(name, data);
      const store = {
        createIndex() {},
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
            if (failPut) throw new DOMException("Storage quota exceeded", "QuotaExceededError");
            data.set(keyOf(value.accountPublicId), structuredClone(value));
            return value.accountPublicId;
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
    transaction(name, mode) {
      const transaction = {
        mode,
        oncomplete: null,
        onerror: null,
        onabort: null,
        pending: 0,
        aborted: false,
        addRequest() { this.pending += 1; },
        finishRequest(error) {
          this.pending -= 1;
          if (error) {
            this.aborted = true;
            this.onabort?.({ target: this });
            return;
          }
          if (this.pending === 0) queueMicrotask(() => {
            if (!this.aborted) this.oncomplete?.({ target: this });
          });
        },
        abort() {
          this.aborted = true;
          this.error ??= new DOMException("Transaction aborted", "AbortError");
          queueMicrotask(() => this.onabort?.({ target: this }));
        },
        objectStore() {
          return Object.create(stores.get(name), {
            transaction: { value: transaction, enumerable: true },
          });
        },
      };
      return transaction;
    },
    close() {},
  };

  return {
    records,
    pendingRecords,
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

const accountPublicId = "123456789";
const firstSnapshot = {
  accountPublicId,
  snapshotId: "123e4567-e89b-42d3-a456-426614174002",
  revision: 1,
  createdAt: 1_800_000_000_000,
  envelope: {
    version: 1,
    salt: "A".repeat(22),
    nonce: "B".repeat(16),
    ciphertext: "C".repeat(128),
  },
};

function nextSnapshot(revision) {
  return {
    ...firstSnapshot,
    snapshotId: revision === 2
      ? "223e4567-e89b-42d3-a456-426614174003"
      : "323e4567-e89b-42d3-a456-426614174004",
    revision,
    createdAt: firstSnapshot.createdAt + revision,
    envelope: { ...firstSnapshot.envelope, ciphertext: "D".repeat(128) },
  };
}

test("dedicated archive store atomically creates, advances and reads the active encrypted snapshot", async () => {
  const fake = fakeIndexedDb();
  const store = createIndexedDbMlsHistoryArchiveStore(fake.factory);

  assert.equal(await store.getActive(accountPublicId), null);
  assert.equal(await store.compareAndSwap(firstSnapshot, null), true);
  assert.deepEqual(await store.getActive(accountPublicId), firstSnapshot);

  const second = nextSnapshot(2);
  assert.equal(await store.compareAndSwap(second, 1), true);
  assert.deepEqual(await store.getActive(accountPublicId), second);
  assert.equal(fake.records.size, 1, "the dedicated store keeps one active snapshot per account");
  assert.equal(JSON.stringify([...fake.records.values()]).includes("PLAINTEXT"), false);
});

test("archive compare-and-swap rejects stale or competing revisions without replacing the active snapshot", async () => {
  const store = createIndexedDbMlsHistoryArchiveStore(fakeIndexedDb().factory);
  assert.equal(await store.compareAndSwap(firstSnapshot, null), true);

  const winning = nextSnapshot(2);
  const stale = {
    ...nextSnapshot(2),
    snapshotId: "423e4567-e89b-42d3-a456-426614174005",
  };
  assert.equal(await store.compareAndSwap(winning, 1), true);
  assert.equal(await store.compareAndSwap(stale, 1), false);
  assert.deepEqual(await store.getActive(accountPublicId), winning);
  await assert.rejects(() => store.compareAndSwap(nextSnapshot(1), 1), /advance beyond the cached revision/u);
});

test("archive removal requires the exact active revision and cannot delete a newer snapshot", async () => {
  const store = createIndexedDbMlsHistoryArchiveStore(fakeIndexedDb().factory);
  assert.equal(await store.compareAndSwap(firstSnapshot, null), true);
  assert.equal(await store.removeActive(accountPublicId, 2), false);
  assert.notEqual(await store.getActive(accountPublicId), null);
  assert.equal(await store.removeActive(accountPublicId, 1), true);
  assert.equal(await store.getActive(accountPublicId), null);
  assert.equal(await store.removeActive(accountPublicId, 1), false);
});

test("archive store rejects malformed account IDs, snapshot IDs, envelopes and revisions", async () => {
  const store = createIndexedDbMlsHistoryArchiveStore(fakeIndexedDb().factory);
  await assert.rejects(() => store.getActive("not-an-account"), /account ID/u);
  await assert.rejects(() => store.compareAndSwap({ ...firstSnapshot, snapshotId: "bad" }, null), /Malformed/u);
  await assert.rejects(() => store.compareAndSwap({
    ...firstSnapshot,
    envelope: { ...firstSnapshot.envelope, ciphertext: "not base64!" },
  }, null), /Malformed/u);
  await assert.rejects(() => store.compareAndSwap(firstSnapshot, 0), /expected MLS history archive revision/u);
  assert.equal(await store.compareAndSwap(firstSnapshot, null), true);
  await assert.rejects(
    () => store.compareAndSwap({ ...firstSnapshot, createdAt: firstSnapshot.createdAt + 1 }, 1),
    /advance beyond the cached revision/u,
  );
});

test("archive store propagates IndexedDB quota failures and leaves no active snapshot", async () => {
  const fake = fakeIndexedDb({ failPut: true });
  const store = createIndexedDbMlsHistoryArchiveStore(fake.factory);
  await assert.rejects(() => store.compareAndSwap(firstSnapshot, null), /quota exceeded/iu);
  assert.equal(fake.records.size, 0);
});

test("archive store fails closed on corrupted IndexedDB snapshot metadata", async () => {
  const fake = fakeIndexedDb();
  fake.records.set(accountPublicId, {
    ...firstSnapshot,
    revision: 0,
  });
  const store = createIndexedDbMlsHistoryArchiveStore(fake.factory);
  await assert.rejects(() => store.getActive(accountPublicId), /Malformed MLS history archive/u);
});


test("vault backup is encrypted at rest in the dedicated IndexedDB database and restores through that store", async () => {
  const fake = fakeIndexedDb();
  const archiveStore = createIndexedDbMlsHistoryArchiveStore(fake.factory);
  const material = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x54).toString("base64url"),
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    { displayName: "archive database integration" },
  );
  const groupRecordId = "group:archive-store-test";
  const conversationId = "523e4567-e89b-42d3-a456-426614174004";
  const deliveryId = "323e4567-e89b-42d3-a456-426614174002";
  const recordId = "inbox:" + groupRecordId + ":" + deliveryId;
  const message = new TextEncoder().encode("history remains encrypted at rest");
  const payload = encodeMlsInboxRecord({
    groupRecordId,
    queueRecordId: recordId,
    deliveryId,
    digest: "A".repeat(43),
    processedAt: 1_800_000_000_000,
    messageKind: "applicationMessage",
    conversationId,
    createdAt: 1_800_000_000_001,
  }, message, new Uint8Array([3, 4]));
  const vault = {
    async listQueueRecords(_masterKey, accountId, kind) {
      assert.equal(accountId, accountPublicId);
      assert.equal(kind, "transport-inbox");
      return [{ recordId, payload: payload.slice() }];
    },
  };

  const saved = await saveMlsHistoryBackupFromVault(
    vault, archiveStore, material.masterKey, accountPublicId,
  );
  assert.equal(saved.revision, 1);
  assert.equal(fake.records.size, 1);
  const stored = fake.records.get(accountPublicId);
  assert.ok(stored);
  assert.equal(JSON.stringify(stored).includes(Buffer.from(message).toString("base64url")), false);
  assert.equal(JSON.stringify(stored).includes("history remains encrypted at rest"), false);

  const restored = await restoreMlsHistoryBackupFromStore(
    archiveStore, material.masterKey, accountPublicId,
  );
  assert.equal(restored.length, 1);
  assert.equal(restored[0].recordId, recordId);
  assert.deepEqual(restored[0].payload, payload);
  restored.forEach(item => item.payload.fill(0));
  payload.fill(0);
  message.fill(0);
});


test("local archive cache can import a later remote revision when earlier snapshots were created on another device", async () => {
  const store = createIndexedDbMlsHistoryArchiveStore(fakeIndexedDb().factory);
  const remoteRevisionSeven = {
    ...firstSnapshot,
    snapshotId: "923e4567-e89b-42d3-a456-426614174902",
    revision: 7,
    createdAt: firstSnapshot.createdAt + 7,
  };
  assert.equal(await store.compareAndSwap(remoteRevisionSeven, null), true);
  assert.deepEqual(await store.getActive(accountPublicId), remoteRevisionSeven);
  const staleWriter = {
    ...remoteRevisionSeven,
    snapshotId: "b23e4567-e89b-42d3-a456-426614174904",
  };
  assert.equal(await store.compareAndSwap(staleWriter, 6), false);
  assert.equal(await store.compareAndSwap({
    ...remoteRevisionSeven,
    snapshotId: "a23e4567-e89b-42d3-a456-426614174903",
    revision: 8,
  }, 7), true);
});


test("pending history upload persists only a signed encrypted envelope and can be reopened after a new store instance", async () => {
  const fake = fakeIndexedDb();
  const firstStore = createIndexedDbMlsHistoryArchiveStore(fake.factory);
  const reopenedStore = createIndexedDbMlsHistoryArchiveStore(fake.factory);
  const manifest = {
    accountPublicId,
    deviceId: "123e4567-e89b-42d3-a456-426614174001",
    snapshotId: "223e4567-e89b-42d3-a456-426614174002",
    revision: 1,
    expectedRevision: null,
    schemaVersion: 1,
    chunkCount: 1,
    totalBytes: 16,
    ciphertextSha256: "D".repeat(43),
    salt: "A".repeat(22),
    nonce: "B".repeat(16),
  };
  const upload = {
    accountPublicId,
    createdAt: 1_800_000_000_000,
    manifest,
    signature: "C".repeat(86),
    envelope: {
      version: 1,
      salt: manifest.salt,
      nonce: manifest.nonce,
      ciphertext: "A".repeat(22),
    },
  };

  assert.equal(await firstStore.getPendingUpload(accountPublicId), null);
  assert.equal(await firstStore.putPendingUpload(upload), true);
  assert.equal(fake.pendingRecords.size, 1);
  assert.deepEqual(await reopenedStore.getPendingUpload(accountPublicId), upload);
  assert.equal(JSON.stringify([...fake.pendingRecords.values()]).includes("PLAINTEXT"), false);

  const competing = {
    ...upload,
    manifest: { ...manifest, snapshotId: "323e4567-e89b-42d3-a456-426614174003" },
  };
  assert.equal(await reopenedStore.putPendingUpload(competing), false);
  assert.deepEqual(await firstStore.getPendingUpload(accountPublicId), upload);
  assert.equal(await reopenedStore.removePendingUpload(accountPublicId, competing.manifest.snapshotId), false);
  assert.equal(await reopenedStore.removePendingUpload(accountPublicId, manifest.snapshotId), true);
  assert.equal(await firstStore.getPendingUpload(accountPublicId), null);
});

test("pending history upload store rejects tampered manifest and envelope context", async () => {
  const store = createIndexedDbMlsHistoryArchiveStore(fakeIndexedDb().factory);
  const manifest = {
    accountPublicId,
    deviceId: "123e4567-e89b-42d3-a456-426614174001",
    snapshotId: "223e4567-e89b-42d3-a456-426614174002",
    revision: 1,
    expectedRevision: null,
    schemaVersion: 1,
    chunkCount: 1,
    totalBytes: 16,
    ciphertextSha256: "D".repeat(43),
    salt: "A".repeat(22),
    nonce: "B".repeat(16),
  };
  const upload = {
    accountPublicId,
    createdAt: 1_800_000_000_000,
    manifest,
    signature: "C".repeat(86),
    envelope: {
      version: 1,
      salt: manifest.salt,
      nonce: manifest.nonce,
      ciphertext: "A".repeat(22),
    },
  };
  await assert.rejects(() => store.putPendingUpload({
    ...upload,
    envelope: { ...upload.envelope, salt: "F".repeat(22) },
  }), /Malformed MLS history pending upload/u);
  await assert.rejects(() => store.putPendingUpload({
    ...upload,
    signature: "bad",
  }), /Malformed MLS history pending upload metadata/u);
});
