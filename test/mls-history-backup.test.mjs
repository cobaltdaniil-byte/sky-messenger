import test from "node:test";
import assert from "node:assert/strict";
import { encodeMlsInboxRecord } from "../.test-build/src/client/mls-inbox-record.js";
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
