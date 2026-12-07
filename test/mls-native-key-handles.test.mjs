import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeNativeMlsKeyHandle,
  encodeNativeMlsKeyHandle,
  isNativeMlsKeyHandle,
} from "../.test-build/src/client/mls-native-key-handles.js";

const HANDLE_ID = Buffer.alloc(32, 0x5a).toString("base64url");

const handles = [
  { version: 1, algorithm: "Ed25519", purpose: "device-signing", handleId: HANDLE_ID },
  { version: 1, algorithm: "X25519", purpose: "mls-init", handleId: Buffer.alloc(32, 0x6b).toString("base64url") },
  { version: 1, algorithm: "X25519", purpose: "mls-hpke", handleId: Buffer.alloc(32, 0x7c).toString("base64url") },
];

test("native MLS key handles round-trip all supported key purposes without private bytes", () => {
  for (const handle of handles) {
    const encoded = encodeNativeMlsKeyHandle(handle);
    const decoded = decodeNativeMlsKeyHandle(encoded);

    assert.deepEqual(decoded, handle);
    assert.equal(encoded.byteLength, 39);
    assert.equal(isNativeMlsKeyHandle(encoded), true);
    assert.notEqual(Buffer.from(encoded).toString("base64url"), handle.handleId);
  }
});

test("native MLS key handle encoding and decoding use defensive copies", () => {
  const encoded = encodeNativeMlsKeyHandle(handles[0]);
  const decoded = decodeNativeMlsKeyHandle(encoded);
  const firstDecodedId = decoded.handleId;

  encoded.fill(0);
  assert.equal(decodeNativeMlsKeyHandle(encodeNativeMlsKeyHandle(handles[0])).handleId, firstDecodedId);
});

test("native MLS key handles reject raw private-key bytes and malformed lengths", () => {
  for (const candidate of [
    new Uint8Array(32).fill(0x42),
    new Uint8Array(39),
    new Uint8Array(40).fill(0x42),
    new Uint8Array(38).fill(0x42),
  ]) {
    assert.equal(isNativeMlsKeyHandle(candidate), false);
    assert.throws(() => decodeNativeMlsKeyHandle(candidate));
  }
});

test("native MLS key handles reject unknown versions, purposes and all-zero IDs", () => {
  const valid = encodeNativeMlsKeyHandle(handles[0]);

  const badMagic = valid.slice();
  badMagic[5] = 2;
  assert.throws(() => decodeNativeMlsKeyHandle(badMagic));

  const badPurpose = valid.slice();
  badPurpose[6] = 99;
  assert.throws(() => decodeNativeMlsKeyHandle(badPurpose));

  const zeroId = valid.slice();
  zeroId.fill(0, 7);
  assert.throws(() => decodeNativeMlsKeyHandle(zeroId));
});

test("native MLS key handles enforce purpose-to-algorithm binding", () => {
  assert.throws(() => encodeNativeMlsKeyHandle({
    version: 1,
    algorithm: "X25519",
    purpose: "device-signing",
    handleId: HANDLE_ID,
  }));
  assert.throws(() => encodeNativeMlsKeyHandle({
    version: 1,
    algorithm: "Ed25519",
    purpose: "mls-hpke",
    handleId: HANDLE_ID,
  }));
  assert.throws(() => encodeNativeMlsKeyHandle({
    version: 1,
    algorithm: "Ed25519",
    purpose: "device-signing",
    handleId: "short",
  }));
});
