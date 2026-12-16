import test from "node:test";
import assert from "node:assert/strict";
import { decodeMlsInboxRecord, encodeMlsInboxRecord } from "../.test-build/src/client/mls-inbox-record.js";

const deliveryId = "323e4567-e89b-42d3-a456-426614174002";
const conversationId = "523e4567-e89b-42d3-a456-426614174004";
const baseHeader = {
  groupRecordId: "group:sky-test",
  queueRecordId: "inbox:group:sky-test:" + deliveryId,
  deliveryId,
  digest: "A".repeat(43),
  processedAt: 1_800_000_000_000,
  messageKind: "applicationMessage",
  conversationId,
  createdAt: 1_800_000_000_001,
  senderLeafIndex: 2,
};

test("binary MLS inbox record round-trips arbitrary message and authenticated data bytes", () => {
  const message = new Uint8Array([0, 1, 0xff, 0x53, 0x4b, 0x59, 0]);
  const aad = new Uint8Array([0xff, 0, 0x41]);
  const encoded = encodeMlsInboxRecord(baseHeader, message, aad);
  const decoded = decodeMlsInboxRecord(encoded);
  assert.equal(decoded.legacy, false);
  assert.equal(decoded.header.version, 2);
  assert.equal(decoded.header.deliveryId, deliveryId);
  assert.equal(decoded.header.conversationId, conversationId);
  assert.equal(decoded.header.createdAt, baseHeader.createdAt);
  assert.equal(decoded.header.senderLeafIndex, 2);
  assert.deepEqual(decoded.applicationMessage, message);
  assert.deepEqual(decoded.authenticatedData, aad);
  encoded.fill(0);
  decoded.applicationMessage?.fill(0);
  decoded.authenticatedData.fill(0);
});

test("binary MLS message history record round-trips outbound direction and bytes", () => {
  const outboundId = "423e4567-e89b-42d3-a456-426614174003";
  const message = new Uint8Array([9, 0, 8, 0xff]);
  const aad = new Uint8Array([7, 6, 0]);
  const encoded = encodeMlsInboxRecord({
    ...baseHeader,
    queueRecordId: "inbox:group:sky-test:" + outboundId,
    deliveryId: outboundId,
    direction: "outbound",
    status: "sent",
    senderLeafIndex: undefined,
  }, message, aad);
  const decoded = decodeMlsInboxRecord(encoded);
  assert.equal(decoded.header.direction, "outbound");
  assert.equal(decoded.header.status, "sent");
  assert.equal(decoded.header.deliveryId, outboundId);
  assert.deepEqual(decoded.applicationMessage, message);
  assert.deepEqual(decoded.authenticatedData, aad);
  encoded.fill(0);
  decoded.applicationMessage?.fill(0);
  decoded.authenticatedData.fill(0);
});

test("binary MLS inbox record preserves non-application state markers", () => {
  const encoded = encodeMlsInboxRecord(
    { ...baseHeader, messageKind: "newState" },
    null,
    new Uint8Array([4, 5]),
  );
  const decoded = decodeMlsInboxRecord(encoded);
  assert.equal(decoded.header.messageKind, "newState");
  assert.equal(decoded.applicationMessage, null);
  assert.deepEqual(decoded.authenticatedData, new Uint8Array([4, 5]));
  encoded.fill(0);
  decoded.authenticatedData.fill(0);
});

test("legacy encrypted JSON inbox markers remain readable but contain no recoverable body", () => {
  const legacy = new TextEncoder().encode(JSON.stringify({
    version: 1,
    direction: "inbound",
    status: "processed",
    groupRecordId: "group:sky-test",
    queueRecordId: "inbox:group:sky-test:" + deliveryId,
    deliveryId,
    digest: "A".repeat(43),
    processedAt: 1_800_000_000_000,
  }));
  const decoded = decodeMlsInboxRecord(legacy);
  assert.equal(decoded.legacy, true);
  assert.equal(decoded.header.version, 1);
  assert.equal(decoded.applicationMessage, null);
  assert.equal(decoded.authenticatedData.byteLength, 0);
});

test("binary MLS inbox decoder rejects truncation, inconsistent lengths and malformed headers", () => {
  const encoded = encodeMlsInboxRecord(baseHeader, new Uint8Array([1, 2, 3]), new Uint8Array([4]));
  assert.throws(() => decodeMlsInboxRecord(encoded.slice(0, 5)), /Unrecognized|Truncated/u);
  assert.throws(() => decodeMlsInboxRecord(encoded.slice(0, -1)), /lengths do not match/u);
  const malformedHeader = encoded.slice();
  new DataView(malformedHeader.buffer).setUint32(4, 0xffff, false);
  assert.throws(() => decodeMlsInboxRecord(malformedHeader), /header length/u);
  encoded.fill(0);
  malformedHeader.fill(0);
});

test("binary MLS inbox encoder enforces the encrypted queue size limit", () => {
  assert.throws(
    () => encodeMlsInboxRecord(baseHeader, new Uint8Array(256 * 1024), new Uint8Array(0)),
    /queue size limit/u,
  );
});
