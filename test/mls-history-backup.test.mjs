import test from "node:test";
import assert from "node:assert/strict";
import { encodeMlsInboxRecord } from "../.test-build/src/client/mls-inbox-record.js";
import { createAccountKeyMaterial } from "../.test-build/src/client/key-envelopes.js";
import {
  createEncryptedMlsHistoryBackup,
  createEncryptedMlsHistoryBackupFromVault,
  saveMlsHistoryBackupFromVault,
  restoreMlsHistoryBackupFromStore,
  restoreEncryptedMlsHistoryBackup,
} from "../.test-build/src/client/mls-history-backup.js";
import { generateRecoveryPhrase } from "../.test-build/src/client/recovery.js";
import { createMlsHistoryBackupApi } from "../.test-build/src/client/mls-history-backup-api.js";
import {
  decodeMlsHistoryArchive,
  encodeMlsHistoryArchive,
} from "../.test-build/src/client/mls-history-backup.js";

const groupRecordId = "group:sky-test";
const conversationId = "523e4567-e89b-42d3-a456-426614174004";
const deliveryId = "323e4567-e89b-42d3-a456-426614174002";

function historyRecord(recordId, direction = "inbound") {
  const id = direction === "outbound"
    ? "423e4567-e89b-42d3-a456-426614174003"
    : deliveryId;
  return {
    recordId,
    payload: encodeMlsInboxRecord({
      groupRecordId,
      queueRecordId: recordId,
      deliveryId: id,
      digest: "A".repeat(43),
      processedAt: 1_800_000_000_000,
      direction,
      status: direction === "inbound" ? "processed" : "sent",
      messageKind: "applicationMessage",
      conversationId,
      createdAt: 1_800_000_000_001,
    }, new Uint8Array([0, 1, 0xff, 9]), new Uint8Array([4, 0, 5])),
  };
}

test("MLS history archive round-trips only completed inbound and outbound application records", () => {
  const inbound = historyRecord("inbox:" + groupRecordId + ":" + deliveryId);
  const outbound = historyRecord("inbox:" + groupRecordId + ":outbound", "outbound");
  const encoded = encodeMlsHistoryArchive([outbound, inbound]);
  const decoded = decodeMlsHistoryArchive(encoded);

  assert.deepEqual(decoded.map(record => record.recordId), [inbound.recordId, outbound.recordId].sort());
  assert.deepEqual(decoded.map(record => record.payload), [inbound, outbound]
    .sort((left, right) => left.recordId.localeCompare(right.recordId))
    .map(record => record.payload));
  for (const record of decoded) record.payload.fill(0);
  encoded.fill(0);
  inbound.payload.fill(0);
  outbound.payload.fill(0);
});

test("MLS history archive excludes legacy markers and non-application state records", () => {
  const legacyId = "inbox:" + groupRecordId + ":legacy";
  const legacy = {
    recordId: legacyId,
    payload: new TextEncoder().encode(JSON.stringify({
      version: 1,
      direction: "inbound",
      status: "processed",
      groupRecordId,
      queueRecordId: legacyId,
      deliveryId,
      digest: "A".repeat(43),
      processedAt: 1_800_000_000_000,
    })),
  };
  const stateId = "inbox:" + groupRecordId + ":state";
  const state = {
    recordId: stateId,
    payload: encodeMlsInboxRecord({
      groupRecordId,
      queueRecordId: stateId,
      deliveryId,
      digest: "B".repeat(43),
      processedAt: 1_800_000_000_000,
      messageKind: "newState",
    }, null, new Uint8Array([7])),
  };
  const history = historyRecord("inbox:" + groupRecordId + ":history");
  const encoded = encodeMlsHistoryArchive([legacy, state, history]);
  const decoded = decodeMlsHistoryArchive(encoded);

  assert.deepEqual(decoded.map(record => record.recordId), [history.recordId]);
  decoded.forEach(record => record.payload.fill(0));
  encoded.fill(0);
  legacy.payload.fill(0);
  state.payload.fill(0);
  history.payload.fill(0);
});

test("MLS history archive rejects storage-key substitution and duplicate IDs", () => {
  const valid = historyRecord("inbox:" + groupRecordId + ":valid");
  assert.throws(
    () => encodeMlsHistoryArchive([{ ...valid, recordId: "inbox:other-group:valid" }]),
    /storage key/u,
  );
  assert.throws(
    () => encodeMlsHistoryArchive([valid, valid]),
    /Duplicate/u,
  );
  valid.payload.fill(0);
});

test("MLS history archive decoder rejects tampering, truncation, unknown versions and trailing bytes", () => {
  const record = historyRecord("inbox:" + groupRecordId + ":valid");
  const encoded = encodeMlsHistoryArchive([record]);
  assert.throws(() => decodeMlsHistoryArchive(encoded.slice(0, -1)), /lengths|Truncated/u);
  const wrongVersion = encoded.slice();
  new DataView(wrongVersion.buffer).setUint16(4, 2, false);
  assert.throws(() => decodeMlsHistoryArchive(wrongVersion), /version/u);
  const trailing = new Uint8Array(encoded.byteLength + 1);
  trailing.set(encoded);
  assert.throws(() => decodeMlsHistoryArchive(trailing), /trailing/u);
  encoded.fill(0);
  wrongVersion.fill(0);
  trailing.fill(0);
  record.payload.fill(0);
});

test("MLS history archive refuses empty and oversized input collections", () => {
  assert.throws(() => encodeMlsHistoryArchive([]), /No completed/u);
  assert.throws(() => encodeMlsHistoryArchive(new Array(4097)), /record count/u);
});


test("encrypted MLS history backup restores only with the same account, snapshot and revision", async () => {
  const material = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x42).toString("base64url"),
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    { displayName: "backup test" },
  );
  const context = {
    accountPublicId: "123456789",
    snapshotId: "123e4567-e89b-42d3-a456-426614174002",
    revision: 7,
  };
  const record = historyRecord("inbox:" + groupRecordId + ":encrypted-backup");
  const envelope = await createEncryptedMlsHistoryBackup(material.masterKey, context, [record]);
  const restored = await restoreEncryptedMlsHistoryBackup(material.masterKey, context, envelope);

  assert.equal(restored.length, 1);
  assert.equal(restored[0]?.recordId, record.recordId);
  assert.deepEqual(restored[0]?.payload, record.payload);
  await assert.rejects(() => restoreEncryptedMlsHistoryBackup(
    material.masterKey,
    { ...context, accountPublicId: "987654321" },
    envelope,
  ));
  await assert.rejects(() => restoreEncryptedMlsHistoryBackup(
    material.masterKey,
    { ...context, revision: 8 },
    envelope,
  ));
  await assert.rejects(() => restoreEncryptedMlsHistoryBackup(
    material.masterKey,
    { ...context, snapshotId: "123e4567-e89b-42d3-a456-426614174003" },
    envelope,
  ));
  restored.forEach(item => item.payload.fill(0));
  record.payload.fill(0);
});

test("encrypted MLS history backup rejects malformed snapshot context before encryption", async () => {
  const material = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x42).toString("base64url"),
    generateRecoveryPhrase(),
    { displayName: "backup test" },
  );
  const record = historyRecord("inbox:" + groupRecordId + ":context");
  await assert.rejects(() => createEncryptedMlsHistoryBackup(
    material.masterKey,
    { accountPublicId: "123456789", snapshotId: "not-a-uuid", revision: 1 },
    [record],
  ), /Invalid MLS history backup context/u);
  record.payload.fill(0);
});


test("vault export reads only inbox records, filters transient markers and wipes decrypted queue payloads", async () => {
  const material = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x42).toString("base64url"),
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    { displayName: "vault export test" },
  );
  const context = {
    accountPublicId: "123456789",
    snapshotId: "123e4567-e89b-42d3-a456-426614174002",
    revision: 8,
  };
  const history = historyRecord("inbox:" + groupRecordId + ":vault-history");
  const markerId = "inbox:" + groupRecordId + ":vault-state";
  const marker = {
    recordId: markerId,
    payload: encodeMlsInboxRecord({
      groupRecordId,
      queueRecordId: markerId,
      deliveryId,
      digest: "C".repeat(43),
      processedAt: 1_800_000_000_000,
      messageKind: "newState",
    }, null, new Uint8Array([1, 2])),
  };
  let requestedKind = "";
  const vault = {
    async listQueueRecords(_masterKey, accountPublicId, kind) {
      assert.equal(accountPublicId, context.accountPublicId);
      requestedKind = kind;
      return [history, marker];
    },
  };
  const envelope = await createEncryptedMlsHistoryBackupFromVault(vault, material.masterKey, context);
  assert.equal(requestedKind, "transport-inbox");
  assert.ok(history.payload.every(byte => byte === 0));
  assert.ok(marker.payload.every(byte => byte === 0));
  const restored = await restoreEncryptedMlsHistoryBackup(material.masterKey, context, envelope);
  assert.deepEqual(restored.map(item => item.recordId), [history.recordId]);
  restored.forEach(item => item.payload.fill(0));
});


test("vault history backup persists one encrypted snapshot and restores it through the archive store", async () => {
  const material = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x52).toString("base64url"),
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    { displayName: "backup integration" },
  );
  const recordId = "inbox:" + groupRecordId + ":persisted-history";
  const record = historyRecord(recordId);
  let active = null;
  let lastExpectedRevision = undefined;
  const vault = {
    async listQueueRecords(_masterKey, accountId, kind) {
      assert.equal(accountId, "123456789");
      assert.equal(kind, "transport-inbox");
      return [{ recordId, payload: record.payload.slice() }];
    },
  };
  const archiveStore = {
    async getActive(accountId) {
      assert.equal(accountId, "123456789");
      return active ? structuredClone(active) : null;
    },
    async compareAndSwap(snapshot, expectedRevision) {
      lastExpectedRevision = expectedRevision;
      if ((active?.revision ?? null) !== expectedRevision) return false;
      active = structuredClone(snapshot);
      return true;
    },
  };

  const saved = await saveMlsHistoryBackupFromVault(
    vault, archiveStore, material.masterKey, "123456789",
  );
  assert.equal(saved.revision, 1);
  assert.equal(lastExpectedRevision, null);
  assert.ok(active);
  assert.equal(JSON.stringify(active).includes(Buffer.from(record.payload).toString("base64url")), false);
  assert.equal(active.envelope.version, 1);

  const restored = await restoreMlsHistoryBackupFromStore(
    archiveStore, material.masterKey, "123456789",
  );
  assert.equal(restored.length, 1);
  assert.equal(restored[0].recordId, recordId);
  assert.deepEqual(restored[0].payload, record.payload);

  const nextSaved = await saveMlsHistoryBackupFromVault(
    vault, archiveStore, material.masterKey, "123456789",
  );
  assert.equal(nextSaved.revision, 2);
  assert.equal(lastExpectedRevision, 1);
  assert.equal((await restoreMlsHistoryBackupFromStore(
    archiveStore, material.masterKey, "123456789",
  )).length, 1);

  restored.forEach(item => item.payload.fill(0));
  record.payload.fill(0);
});

test("vault history backup refuses to overwrite a snapshot after a concurrent revision wins", async () => {
  const material = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x53).toString("base64url"),
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    { displayName: "backup conflict" },
  );
  const recordId = "inbox:" + groupRecordId + ":conflict";
  const record = historyRecord(recordId);
  let active = {
    accountPublicId: "123456789",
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
  const vault = {
    async listQueueRecords() {
      return [{ recordId, payload: record.payload.slice() }];
    },
  };
  const archiveStore = {
    async getActive() { return structuredClone(active); },
    async compareAndSwap() {
      active = { ...active, revision: 2 };
      return false;
    },
  };

  await assert.rejects(() => saveMlsHistoryBackupFromVault(
    vault, archiveStore, material.masterKey, "123456789",
  ), /changed during backup/u);
  assert.equal(active.revision, 2);
  record.payload.fill(0);
});

test("history restore returns null when no local encrypted archive exists", async () => {
  const result = await restoreMlsHistoryBackupFromStore(
    { async getActive() { return null; } },
    {} ,
    "123456789",
  );
  assert.equal(result, null);
});


test("remote MLS history backup treats only an explicit backup_not_found response as an empty archive", async () => {
  const response404 = (body) => new Response(JSON.stringify(body), {
    status: 404,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
  const input = { accountPublicId: "123456789", masterKey: {} };

  const emptyArchiveApi = createMlsHistoryBackupApi(async () =>
    response404({ error: "backup_not_found" }));
  assert.equal(await emptyArchiveApi.download(input), null);

  const missingRouteApi = createMlsHistoryBackupApi(async () =>
    response404({ error: "not_found" }));
  await assert.rejects(() => missingRouteApi.download(input), /not_found/u);

  const nonJsonRouteApi = createMlsHistoryBackupApi(async () =>
    new Response("<!doctype html><title>Not found</title>", {
      status: 404,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    }));
  await assert.rejects(
    () => nonJsonRouteApi.download(input),
    /mls_history_backup_invalid_server_response/u,
  );
});
