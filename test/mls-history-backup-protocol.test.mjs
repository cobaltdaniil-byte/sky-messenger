import test from "node:test";
import assert from "node:assert/strict";
import { getPublicKeyAsync, signAsync } from "@noble/ed25519";
import {
  decodeMlsHistoryBackupBase64Url,
  encodeMlsHistoryBackupBase64Url,
  encodeMlsHistoryBackupManifest,
  verifyMlsHistoryBackupManifestSignature,
} from "../.test-build/src/mls/history-backup-protocol.js";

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


test("history backup manifest signature verifies only for the exact account, device and snapshot fields", async () => {
  const secretKey = new Uint8Array(32).fill(0x71);
  const publicKey = await getPublicKeyAsync(secretKey);
  const message = encodeMlsHistoryBackupManifest(manifest);
  const signature = await signAsync(message, secretKey);
  const publicKeyText = encodeMlsHistoryBackupBase64Url(publicKey);
  const signatureText = encodeMlsHistoryBackupBase64Url(signature);

  assert.equal(await verifyMlsHistoryBackupManifestSignature(
    manifest, publicKeyText, signatureText,
  ), true);
  assert.equal(await verifyMlsHistoryBackupManifestSignature(
    { ...manifest, revision: 2, expectedRevision: 1 }, publicKeyText, signatureText,
  ), false);
  assert.equal(await verifyMlsHistoryBackupManifestSignature(
    manifest, encodeMlsHistoryBackupBase64Url(new Uint8Array(32).fill(0x72)), signatureText,
  ), false);
  assert.equal(await verifyMlsHistoryBackupManifestSignature(
    manifest, "invalid", signatureText,
  ), false);
  assert.deepEqual(decodeMlsHistoryBackupBase64Url(publicKeyText, 32), publicKey);
  assert.equal(decodeMlsHistoryBackupBase64Url(publicKeyText, 31), null);
  message.fill(0);
  signature.fill(0);
  secretKey.fill(0);
});


test("MLS backup base64url encoder replaces both standard base64 punctuation characters canonically", () => {
  const bytes = new Uint8Array([0xfb, 0xff, 0xff]);
  const encoded = encodeMlsHistoryBackupBase64Url(bytes);
  assert.equal(encoded, "-___");
  assert.deepEqual(decodeMlsHistoryBackupBase64Url(encoded, 3), bytes);
  assert.equal(decodeMlsHistoryBackupBase64Url("+///", 3), null);
  bytes.fill(0);
});
