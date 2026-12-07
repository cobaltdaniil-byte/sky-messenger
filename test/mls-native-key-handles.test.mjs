import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeNativeMlsKeyHandle,
  encodeNativeMlsKeyHandle,
  isNativeMlsKeyHandle,
} from "../.test-build/src/client/mls-native-key-handles.js";

const handle = {
  version: 1,
  algorithm: "Ed25519",
  purpose: "device-signing",
  handleId: Buffer.alloc(32, 0x5a).toString("base64url"),
};

test("native Ed25519 device key handles round-trip without containing private-key bytes", () => {
  const encoded = encodeNativeMlsKeyHandle(handle);
  assert.deepEqual(decodeNativeMlsKeyHandle(encoded), handle);
  assert.equal(encoded.byteLength, 39);
  assert.equal(isNativeMlsKeyHandle(encoded), true);
  assert.notEqual(Buffer.from(encoded).toString("base64url"), handle.handleId);
});

test("native device key handle encoding and decoding use defensive copies", () => {
  const encoded = encodeNativeMlsKeyHandle(handle);
  const decoded = decodeNativeMlsKeyHandle(encoded);
  const firstDecodedId = decoded.handleId;

  encoded.fill(0);
  assert.equal(
    decodeNativeMlsKeyHandle(encodeNativeMlsKeyHandle(handle)).handleId,
    firstDecodedId,
  );
});

test("native device key handles reject raw private-key bytes and malformed lengths", () => {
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

test("native device key handles reject unknown versions, purposes and all-zero IDs", () => {
  const valid = encodeNativeMlsKeyHandle(handle);

  const badVersion = valid.slice();
  badVersion[5] = 2;
  assert.throws(() => decodeNativeMlsKeyHandle(badVersion));

  const x25519InitPurpose = valid.slice();
  x25519InitPurpose[6] = 2;
  assert.throws(() => decodeNativeMlsKeyHandle(x25519InitPurpose));

  const x25519HpkePurpose = valid.slice();
  x25519HpkePurpose[6] = 3;
  assert.throws(() => decodeNativeMlsKeyHandle(x25519HpkePurpose));

  const zeroId = valid.slice();
  zeroId.fill(0, 7);
  assert.throws(() => decodeNativeMlsKeyHandle(zeroId));
});

test("native device key handle rejects invalid metadata and non-canonical IDs", () => {
  assert.throws(() => encodeNativeMlsKeyHandle({ ...handle, algorithm: "X25519" }));
  assert.throws(() => encodeNativeMlsKeyHandle({ ...handle, purpose: "mls-hpke" }));
  assert.throws(() => encodeNativeMlsKeyHandle({ ...handle, handleId: "short" }));
});
