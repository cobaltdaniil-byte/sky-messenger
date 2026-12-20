import test from "node:test";
import assert from "node:assert/strict";
import {
  isSkyVoiceMessageMarker,
  parseSkyVoiceMessageMarker,
  SKY_VOICE_MESSAGE_PREFIX,
} from "../.test-build/src/voice-message-format.js";

const mediaId = "623e4567-e89b-42d3-a456-426614174104";

test("parses the native SKY voice marker and normalizes its metadata", () => {
  const marker = SKY_VOICE_MESSAGE_PREFIX + JSON.stringify({
    version: 1,
    mediaId: mediaId.toUpperCase(),
    contentType: "audio/webm",
    durationMs: 12_500,
    sizeBytes: 12048,
  });
  assert.equal(isSkyVoiceMessageMarker(marker), true);
  assert.deepEqual(parseSkyVoiceMessageMarker(marker), {
    version: 1,
    mediaId,
    contentType: "audio/webm",
    durationMs: 12_500,
    sizeBytes: 12048,
  });
});

test("rejects malformed, oversized and unsupported voice metadata markers", () => {
  assert.equal(parseSkyVoiceMessageMarker("ordinary chat text"), null);
  assert.equal(parseSkyVoiceMessageMarker(SKY_VOICE_MESSAGE_PREFIX + "{bad-json"), null);
  assert.equal(parseSkyVoiceMessageMarker(SKY_VOICE_MESSAGE_PREFIX + "x".repeat(513)), null);
  assert.equal(parseSkyVoiceMessageMarker(SKY_VOICE_MESSAGE_PREFIX + JSON.stringify({
    version: 2, mediaId, contentType: "audio/webm", durationMs: 1000, sizeBytes: 8,
  })), null);
  assert.equal(parseSkyVoiceMessageMarker(SKY_VOICE_MESSAGE_PREFIX + JSON.stringify({
    version: 1, mediaId, contentType: "video/webm", durationMs: 1000, sizeBytes: 8,
  })), null);
  assert.equal(parseSkyVoiceMessageMarker(SKY_VOICE_MESSAGE_PREFIX + JSON.stringify({
    version: 1, mediaId, contentType: "audio/webm", durationMs: 999, sizeBytes: 8,
  })), null);
  assert.equal(parseSkyVoiceMessageMarker(SKY_VOICE_MESSAGE_PREFIX + JSON.stringify({
    version: 1, mediaId, contentType: "audio/webm", durationMs: 1000, sizeBytes: 0,
  })), null);
});
