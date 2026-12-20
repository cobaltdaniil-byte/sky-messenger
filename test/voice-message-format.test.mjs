import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceMessageMarker, parseVoiceMessageMarker, resolveVoiceAudioContentType } from "../.test-build/src/voice-message-format.js";

const sample = {
  version: 1,
  mediaId: "123e4567-e89b-42d3-a456-426614174000",
  contentType: "audio/webm",
  durationMs: 42_000,
  sizeBytes: 120_000,
};

test("voice message marker round-trips supported audio metadata", () => {
  const marker = createVoiceMessageMarker(sample);
  assert.deepEqual(parseVoiceMessageMarker(marker), sample);
});

test("voice message parser rejects malformed and oversized metadata", () => {
  assert.equal(parseVoiceMessageMarker("SKY_VOICE_V1:[]"), null);
  assert.equal(parseVoiceMessageMarker("SKY_VOICE_V1:{"), null);
  assert.throws(() => createVoiceMessageMarker({ ...sample, sizeBytes: 8 * 1024 * 1024 }));
  assert.equal(parseVoiceMessageMarker("ordinary chat text"), null);
});


test("voice recording resolves the real container even when MediaRecorder omits its MIME type", () => {
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
  const ogg = new Uint8Array([0x4f, 0x67, 0x67, 0x53]);
  const mp4 = new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0]);
  const mp3 = new Uint8Array([0x49, 0x44, 0x33]);

  assert.equal(resolveVoiceAudioContentType("", [], webm), "audio/webm");
  assert.equal(resolveVoiceAudioContentType("", ["audio/ogg;codecs=opus"], ogg), "audio/ogg");
  assert.equal(resolveVoiceAudioContentType("", [], mp4), "audio/mp4");
  assert.equal(resolveVoiceAudioContentType("", [], mp3), "audio/mpeg");
});

test("voice recording normalizes browser MIME parameters and safely rejects unknown containers", () => {
  assert.equal(
    resolveVoiceAudioContentType("audio/webm;codecs=opus", [], new Uint8Array([0, 0, 0, 0])),
    "audio/webm",
  );
  assert.equal(
    resolveVoiceAudioContentType("", ["application/octet-stream"], new Uint8Array([0, 0, 0, 0])),
    null,
  );
});
