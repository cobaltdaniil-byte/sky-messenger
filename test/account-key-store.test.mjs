import test from "node:test";
import assert from "node:assert/strict";
import {
  createAccountKeyMaterial,
  createAccountKeyStoreProof,
  verifyAccountKeyStoreProof,
} from "../.test-build/src/client/key-envelopes.js";

const phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

async function makeMasterKey(byte) {
  const material = await createAccountKeyMaterial(
    Buffer.alloc(64, byte).toString("base64url"),
    phrase,
    {},
  );
  return material.masterKey;
}

test("remembered account key proof is bound to the exact account and master key", async () => {
  const masterKey = await makeMasterKey(0x41);
  const wrongKey = await makeMasterKey(0x42);
  const proof = await createAccountKeyStoreProof(masterKey, "123456789");

  assert.equal(await verifyAccountKeyStoreProof(masterKey, "123456789", proof), true);
  assert.equal(await verifyAccountKeyStoreProof(masterKey, "987654321", proof), false);
  assert.equal(await verifyAccountKeyStoreProof(wrongKey, "123456789", proof), false);
});

test("remembered account key proof rejects malformed account identifiers", async () => {
  const masterKey = await makeMasterKey(0x43);
  await assert.rejects(
    () => createAccountKeyStoreProof(masterKey, "not-an-account"),
    /Invalid MLS envelope binding/u,
  );
});
