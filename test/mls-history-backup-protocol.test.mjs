import test from "node:test";
import assert from "node:assert/strict";
import { encodeMlsHistoryBackupManifest } from "../.test-build/src/mls/history-backup-protocol.js";

const manifest = {
  accountPublicId: "123456789",
  deviceId: "123e4567-e89b-42d3-a456-426614174001",
  snapshotId: "223e4567-e89b-42d3-a456-426614174002",
  revision: 1,
  expectedRevision: null,
  schemaVersion: 1,
  chunkCount: 1,
  totalBytes: 512,
  ciphertextSha256: "A".repeat(43),
  salt: "B".repeat(22),
  nonce: "C".repeat(16),
};

test("MLS history backup manifest uses a deterministic domain-separated canonical encoding", () => {
  const first = encodeMlsHistoryBackupManifest(manifest);
  const second = encodeMlsHistoryBackupManifest({ ...manifest });
  assert.deepEqual(first, second);
  const text = new TextDecoder().decode(first);
  assert.equal(text.split("\n").length, 12);
  assert.equal(text.split("\n")[0], "SKY-MESSENGER|MLS-HISTORY-BACKUP|v1");
  assert.equal(text.split("\n")[5], "none");
});

test("MLS history backup manifest binds account, device, revision, cipher digest and envelope parameters", () => {
  const baseline = encodeMlsHistoryBackupManifest(manifest);
  const variants = [
    { ...manifest, accountPublicId: "987654321" },
    { ...manifest, deviceId: "323e4567-e89b-42d3-a456-426614174003" },
    { ...manifest, snapshotId: "423e4567-e89b-42d3-a456-426614174004" },
    { ...manifest, revision: 2, expectedRevision: 1 },
    { ...manifest, ciphertextSha256: "D".repeat(43) },
    { ...manifest, salt: "E".repeat(22) },
    { ...manifest, nonce: "F".repeat(16) },
  ];
  for (const variant of variants) {
    assert.notDeepEqual(encodeMlsHistoryBackupManifest(variant), baseline);
  }
  baseline.fill(0);
});

test("MLS history backup manifest rejects invalid revisions, chunking and cryptographic metadata", () => {
  const invalid = [
    { ...manifest, revision: 2 },
    { ...manifest, expectedRevision: 0 },
    { ...manifest, chunkCount: 2 },
    { ...manifest, totalBytes: 8 * 1024 * 1024 + 1, chunkCount: 32 },
    { ...manifest, ciphertextSha256: "short" },
    { ...manifest, salt: "bad" },
    { ...manifest, nonce: "bad" },
    { ...manifest, deviceId: "not-a-uuid" },
  ];
  for (const candidate of invalid) {
    assert.throws(() => encodeMlsHistoryBackupManifest(candidate), /Invalid MLS history backup manifest/u);
  }
});
