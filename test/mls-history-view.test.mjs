import test from "node:test";
import assert from "node:assert/strict";
import { encodeMlsInboxRecord } from "../.test-build/src/client/mls-inbox-record.js";
import {
  decodeMlsHistoryArchiveMessages,
  mergeMlsConversationMessages,
  wipeMlsHistoryArchiveMap,
  parseVoiceMessagePayload,
  createVoiceAudioSource,
  createSeekableVoiceAudioSource,
  retainVoiceAudioObjectUrls,
  revokeVoiceAudioObjectUrls,
} from "../.test-build/src/client/mls-history-view.js";

const groupRecordId = "sky-group-record";
const conversationA = "123e4567-e89b-42d3-a456-426614174001";
const conversationB = "223e4567-e89b-42d3-a456-426614174002";
const encoder = new TextEncoder();

function archiveRecord({
  conversationId = conversationA,
  deliveryId = "323e4567-e89b-42d3-a456-426614174003",
  direction = "inbound",
  text = "архивное сообщение",
  createdAt = 1_800_000_000_000,
  messageKind = "applicationMessage",
} = {}) {
  const recordId = `inbox:${groupRecordId}:${deliveryId}`;
  return {
    recordId,
    payload: encodeMlsInboxRecord({
      groupRecordId,
      queueRecordId: recordId,
      deliveryId,
      digest: "A".repeat(43),
      processedAt: createdAt,
      direction,
      status: direction === "inbound" ? "processed" : "sent",
      messageKind,
      ...(messageKind === "applicationMessage" ? { conversationId, createdAt } : {}),
    }, messageKind === "applicationMessage" ? encoder.encode(text) : null, new Uint8Array([1, 2])),
  };
}

test("restored archive messages are grouped by conversation and input plaintext buffers are wiped", () => {
  const first = archiveRecord({ text: "первое" });
  const second = archiveRecord({
    conversationId: conversationB,
    deliveryId: "423e4567-e89b-42d3-a456-426614174004",
    text: "другое окно",
    createdAt: 1_800_000_000_010,
  });
  const marker = archiveRecord({
    deliveryId: "523e4567-e89b-42d3-a456-426614174005",
    messageKind: "newState",
  });

  const archive = decodeMlsHistoryArchiveMessages([first, second, marker]);

  assert.deepEqual([...archive.keys()].sort(), [conversationA, conversationB].sort());
  assert.equal(archive.get(conversationA)?.length, 1);
  assert.equal(archive.get(conversationB)?.length, 1);
  assert.equal(new TextDecoder().decode(archive.get(conversationA)?.[0]?.message), "первое");
  assert.equal(archive.get(conversationA)?.[0]?.archived, true);
  assert.ok(first.payload.every(byte => byte === 0));
  assert.ok(second.payload.every(byte => byte === 0));
  assert.ok(marker.payload.every(byte => byte === 0));

  wipeMlsHistoryArchiveMap(archive);
  assert.equal(archive.size, 0);
});

test("archived and live messages merge in chronological order without duplicate delivery IDs", () => {
  const old = archiveRecord({
    deliveryId: "623e4567-e89b-42d3-a456-426614174006",
    text: "старое",
    createdAt: 1_800_000_000_000,
  });
  const duplicate = archiveRecord({
    deliveryId: "723e4567-e89b-42d3-a456-426614174007",
    text: "текущее",
    createdAt: 1_800_000_000_020,
  });
  const archive = decodeMlsHistoryArchiveMessages([old, duplicate]);
  const archived = archive.get(conversationA) ?? [];
  const live = [{
    deliveryId: "723e4567-e89b-42d3-a456-426614174007",
    direction: "outbound",
    createdAt: 1_800_000_000_020,
    message: encoder.encode("текущее"),
    authenticatedData: new Uint8Array([1, 2]),
    senderLeafIndex: 0,
  }];

  const combined = mergeMlsConversationMessages(live, archived);
  assert.equal(combined.length, 2);
  assert.deepEqual(combined.map(item => item.createdAt), [1_800_000_000_000, 1_800_000_000_020]);
  assert.equal(combined[0]?.archived, true);
  assert.equal(combined[1]?.archived, false);

  wipeMlsHistoryArchiveMap(archive);
  for (const item of live) {
    item.message.fill(0);
    item.authenticatedData.fill(0);
  }
});

test("malformed and unsupported archive records are omitted without retaining payload bytes", () => {
  const malformed = { recordId: "inbox:bad", payload: new Uint8Array([1, 2, 3]) };
  const unsupported = archiveRecord({ messageKind: "newState" });
  const archive = decodeMlsHistoryArchiveMessages([malformed, unsupported]);

  assert.equal(archive.size, 0);
  assert.ok(malformed.payload.every(byte => byte === 0));
  assert.ok(unsupported.payload.every(byte => byte === 0));
});


test("conflicting duplicate archive delivery IDs fail closed and wipe all input records", () => {
  const first = archiveRecord({
    deliveryId: "823e4567-e89b-42d3-a456-426614174008",
    text: "original",
  });
  const conflicting = archiveRecord({
    deliveryId: "823e4567-e89b-42d3-a456-426614174008",
    text: "substituted",
  });
  assert.throws(
    () => decodeMlsHistoryArchiveMessages([first, conflicting]),
    /Conflicting archived MLS messages/u,
  );
  assert.ok(first.payload.every(byte => byte === 0));
  assert.ok(conflicting.payload.every(byte => byte === 0));
});


test("parses three-minute WebM/Opus voice payloads in current and legacy formats", () => {
  const audio = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03]).toString("base64");
  assert.deepEqual(parseVoiceMessagePayload("SKYVOICE2|180000|" + audio), {
    durationMs: 180000,
    encodedAudio: audio,
  });
  assert.deepEqual(parseVoiceMessagePayload("SKYVOICE1|6000|" + audio), {
    durationMs: 6000,
    encodedAudio: audio,
  });
});

test("rejects malformed, oversized and over-three-minute voice payloads", () => {
  const audio = Buffer.from([0x01, 0x02, 0x03]).toString("base64");
  assert.equal(parseVoiceMessagePayload("ordinary text"), null);
  assert.equal(parseVoiceMessagePayload("SKYVOICE2|180001|" + audio), null);
  assert.equal(parseVoiceMessagePayload("SKYVOICE2|499|" + audio), null);
  assert.equal(parseVoiceMessagePayload("SKYVOICE2|180000|***="), null);
  assert.equal(parseVoiceMessagePayload("SKYVOICE2|180000|" + "A".repeat(437004)), null);
});


test("voice audio Blob URLs stay valid across rerenders and are pruned after a message leaves history", () => {
  const deliveryId = "923e4567-e89b-42d3-a456-426614174009";
  const encodedAudio = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03]).toString("base64");
  const payload = { durationMs: 6000, encodedAudio };

  revokeVoiceAudioObjectUrls();
  try {
    const firstUrl = createVoiceAudioSource(payload, deliveryId);
    assert.ok(firstUrl);
    assert.equal(createVoiceAudioSource(payload, deliveryId), firstUrl);

    retainVoiceAudioObjectUrls(new Set([deliveryId]));
    assert.equal(createVoiceAudioSource(payload, deliveryId), firstUrl);

    retainVoiceAudioObjectUrls(new Set());
    const replacementUrl = createVoiceAudioSource(payload, deliveryId);
    assert.ok(replacementUrl);
    assert.notEqual(replacementUrl, firstUrl);
  } finally {
    revokeVoiceAudioObjectUrls();
  }
});

test("seek preparation converts WebM audio into a browser-seekable PCM WAV and caches it", async () => {
  const deliveryId = "a2345678-e89b-42d3-a456-426614174010";
  const payload = {
    durationMs: 1000,
    encodedAudio: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).toString("base64"),
  };
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const createdBlobs = [];
  const revokedUrls = [];
  let decodeCount = 0;
  URL.createObjectURL = (blob) => {
    createdBlobs.push(blob);
    return "blob:sky-seekable-" + String(createdBlobs.length);
  };
  URL.revokeObjectURL = (url) => revokedUrls.push(url);

  const audioData = new Float32Array(800);
  audioData.set([0, 0.5, -0.5, 1]);
  const decodedAudio = {
    length: audioData.length,
    numberOfChannels: 1,
    sampleRate: 8000,
    getChannelData: () => audioData,
  };
  const decoder = async () => {
    decodeCount += 1;
    return decodedAudio;
  };

  try {
    retainVoiceAudioObjectUrls(new Set([deliveryId]));
    const firstUrl = await createSeekableVoiceAudioSource(payload, deliveryId, decoder);
    assert.equal(firstUrl, "blob:sky-seekable-1");
    assert.equal(decodeCount, 1);
    assert.equal(createdBlobs[0].type, "audio/wav");

    const bytes = new DataView(await createdBlobs[0].arrayBuffer());
    assert.equal(String.fromCharCode(...new Uint8Array(bytes.buffer, 0, 4)), "RIFF");
    assert.equal(String.fromCharCode(...new Uint8Array(bytes.buffer, 8, 4)), "WAVE");
    assert.equal(bytes.getUint16(22, true), 1);
    assert.equal(bytes.getUint32(24, true), 16000);
    assert.equal(bytes.getUint16(34, true), 16);
    assert.equal(bytes.getUint32(40, true), 3200);
    assert.equal(bytes.getInt16(46, true), 8192);
    assert.equal(bytes.byteLength, 3244);

    assert.equal(
      await createSeekableVoiceAudioSource(payload, deliveryId, decoder),
      firstUrl,
    );
    assert.equal(decodeCount, 1);

    retainVoiceAudioObjectUrls(new Set());
    assert.deepEqual(revokedUrls, [firstUrl]);
  } finally {
    revokeVoiceAudioObjectUrls();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  }
});
