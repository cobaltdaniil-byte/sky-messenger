import test from "node:test";
import assert from "node:assert/strict";
import {
  formatVoiceAudioTime,
  voiceAudioProgress,
  voiceAudioSeekTime,
  voiceAudioProgressFromPointer,
  voiceAudioWaveformHeight,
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


test("voice player maps pointer taps and drags to the correct visible track position", () => {
  assert.equal(voiceAudioProgressFromPointer(100, 100, 200), 0);
  assert.equal(voiceAudioProgressFromPointer(150, 100, 200), 250);
  assert.equal(voiceAudioProgressFromPointer(200, 100, 200), 500);
  assert.equal(voiceAudioProgressFromPointer(300, 100, 200), 1_000);
  assert.equal(voiceAudioProgressFromPointer(50, 100, 200), 0);
  assert.equal(voiceAudioProgressFromPointer(350, 100, 200), 1_000);
  assert.equal(voiceAudioProgressFromPointer(100, 100, 0), 0);
});


test("voice waveform bars stay visible and scale smoothly for quiet speech", () => {
  const silenceHeight = voiceAudioWaveformHeight(0);
  const quietHeight = voiceAudioWaveformHeight(2);
  const mediumHeight = voiceAudioWaveformHeight(25);
  const loudHeight = voiceAudioWaveformHeight(100);
  assert.ok(silenceHeight >= 9 && silenceHeight <= 11);
  assert.ok(quietHeight > silenceHeight);
  assert.ok(mediumHeight > quietHeight);
  assert.ok(loudHeight > mediumHeight);
  assert.ok(loudHeight <= 33);
  assert.equal(voiceAudioWaveformHeight(Number.NaN), silenceHeight);
});
