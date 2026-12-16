import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeMlsInvitationOperation,
  encodeMlsInvitationOperation,
  mlsInvitationOperationRecordId,
} from "../.test-build/src/client/mls-invitation-ledger.js";

const prepared = {
  version: 1,
  operationId: "423e4567-e89b-42d3-a456-426614174106",
  status: "prepared",
  conversationId: "523e4567-e89b-42d3-a456-426614174104",
  recipientPublicId: "987654321",
  keyPackageId: "723e4567-e89b-42d3-a456-426614174105",
  deviceId: null,
  groupRecordId: "group:U0tZLW1lc3Nlbmdlci1ncm91cA",
  createdAt: 1_800_000_000_000,
  updatedAt: 1_800_000_000_000,
  committedAt: null,
  epoch: null,
  commitQueueRecordId: null,
  welcomeQueueRecordId: null,
};

test("MLS invitation operation codec round-trips a prepared record and derives a stable record key", () => {
  const encoded = encodeMlsInvitationOperation(prepared);
  assert.deepEqual(decodeMlsInvitationOperation(encoded), prepared);
  assert.equal(mlsInvitationOperationRecordId(prepared.operationId), "invitation:" + prepared.operationId);
  encoded.fill(0);
});

test("MLS invitation operation codec requires complete committed metadata", () => {
  const committed = {
    ...prepared,
    status: "committed",
    deviceId: "223e4567-e89b-42d3-a456-426614174106",
    updatedAt: 1_800_000_000_100,
    committedAt: 1_800_000_000_100,
    epoch: "12",
    commitQueueRecordId: "outbox:group:commit-1",
    welcomeQueueRecordId: "outbox:group:welcome-1",
  };
  assert.deepEqual(decodeMlsInvitationOperation(encodeMlsInvitationOperation(committed)), committed);
  assert.throws(() => encodeMlsInvitationOperation({ ...committed, welcomeQueueRecordId: null }), /Invalid MLS invitation operation record|incomplete/u);
});

test("MLS invitation operation codec rejects unknown fields, malformed IDs and oversized payloads", () => {
  assert.throws(() => encodeMlsInvitationOperation({ ...prepared, extra: true }), /Invalid MLS invitation operation record/u);
  assert.throws(() => encodeMlsInvitationOperation({ ...prepared, operationId: "bad" }), /Invalid MLS invitation operation record/u);
  assert.throws(() => decodeMlsInvitationOperation(new Uint8Array(16 * 1024 + 1)), /Invalid MLS invitation operation payload/u);
});
