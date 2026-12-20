import test from "node:test";
import assert from "node:assert/strict";
import { parseHttpByteRange } from "../.test-build/src/media-byte-range.js";

test("media byte range returns the full response when Range is absent", () => {
  assert.deepEqual(parseHttpByteRange(null, 100), { kind: "full" });
});

test("media byte range supports closed and open-ended browser seek ranges", () => {
  assert.deepEqual(parseHttpByteRange("bytes=10-29", 100), {
    kind: "partial", start: 10, end: 29,
  });
  assert.deepEqual(parseHttpByteRange("bytes=80-", 100), {
    kind: "partial", start: 80, end: 99,
  });
  assert.deepEqual(parseHttpByteRange("bytes=90-150", 100), {
    kind: "partial", start: 90, end: 99,
  });
});

test("media byte range supports suffix ranges", () => {
  assert.deepEqual(parseHttpByteRange("bytes=-20", 100), {
    kind: "partial", start: 80, end: 99,
  });
  assert.deepEqual(parseHttpByteRange("bytes=-200", 100), {
    kind: "partial", start: 0, end: 99,
  });
});

test("media byte range rejects malformed, multiple and unsatisfiable ranges", () => {
  for (const header of [
    "items=0-10",
    "bytes=",
    "bytes=-0",
    "bytes=10-9",
    "bytes=100-",
    "bytes=0-10,20-30",
    "bytes=999999999999999999999-",
    "bytes=1-2-3",
  ]) {
    assert.deepEqual(parseHttpByteRange(header, 100), { kind: "invalid" }, header);
  }
  assert.deepEqual(parseHttpByteRange("bytes=0-", 0), { kind: "invalid" });
  assert.deepEqual(parseHttpByteRange("bytes=0-", Number.NaN), { kind: "invalid" });
});
