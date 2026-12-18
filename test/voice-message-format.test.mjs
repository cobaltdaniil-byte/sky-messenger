import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceMessageMarker, parseVoiceMessageMarker } from "../.test-build/src/voice-message-format.js";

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
