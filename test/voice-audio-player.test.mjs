import test from "node:test";
import assert from "node:assert/strict";
import {
  formatVoiceAudioTime,
  voiceAudioProgress,
  voiceAudioSeekTime,
} from "../.test-build/src/client/voice-audio-player.js";

test("voice player formats current and total time without negative or non-finite values", () => {
  assert.equal(formatVoiceAudioTime(0), "00:00");
  assert.equal(formatVoiceAudioTime(65.9), "01:05");
  assert.equal(formatVoiceAudioTime(3_661), "61:01");
  assert.equal(formatVoiceAudioTime(Number.NaN), "00:00");
  assert.equal(formatVoiceAudioTime(-10), "00:00");
});

test("voice player maps audio time to a bounded seek track", () => {
  assert.equal(voiceAudioProgress(0, 60), 0);
  assert.equal(voiceAudioProgress(15, 60), 250);
  assert.equal(voiceAudioProgress(30, 60), 500);
  assert.equal(voiceAudioProgress(90, 60), 1_000);
  assert.equal(voiceAudioProgress(-5, 60), 0);
  assert.equal(voiceAudioProgress(10, 0), 0);
});

test("voice player maps a dragged seek position back to audio time", () => {
  assert.equal(voiceAudioSeekTime(0, 60), 0);
  assert.equal(voiceAudioSeekTime(250, 60), 15);
  assert.equal(voiceAudioSeekTime(500, 60), 30);
  assert.equal(voiceAudioSeekTime(1_000, 60), 60);
  assert.equal(voiceAudioSeekTime(-20, 60), 0);
  assert.equal(voiceAudioSeekTime(1_500, 60), 60);
  assert.equal(voiceAudioSeekTime(500, Number.NaN), 0);
});
