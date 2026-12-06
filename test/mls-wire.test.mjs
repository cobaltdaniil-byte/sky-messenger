import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultCredentialTypes,
  generateKeyPackage,
  getCiphersuiteImpl,
  protocolVersions,
  wireformats,
} from "ts-mls";
import {
  decodeMlsWireMessage,
  encodeMlsWireMessage,
  MAX_MLS_WIRE_MESSAGE_BYTES,
} from "../.test-build/src/client/mls-wire.js";

test("MLS wire codec round-trips a KeyPackage and detaches decoded bytes from input", async () => {
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const generated = await generateKeyPackage({
    credential: {
      credentialType: defaultCredentialTypes.basic,
      identity: new TextEncoder().encode("sky-wire-codec-test"),
    },
    cipherSuite,
  });
  const message = {
    version: protocolVersions.mls10,
    wireformat: wireformats.mls_key_package,
    keyPackage: generated.publicPackage,
  };

  const serialized = encodeMlsWireMessage(message);
  const decoded = decodeMlsWireMessage(serialized);
  assert.equal(decoded.wireformat, wireformats.mls_key_package);
  assert.deepEqual(decoded, message);

  // The parser must not return views into the supplied transport buffer.
  serialized.fill(0);
  assert.deepEqual(decoded, message);
});

test("MLS wire codec rejects truncated, trailing and oversized payloads", async () => {
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const generated = await generateKeyPackage({
    credential: {
      credentialType: defaultCredentialTypes.basic,
      identity: new TextEncoder().encode("sky-wire-boundary-test"),
    },
    cipherSuite,
  });
  const message = {
    version: protocolVersions.mls10,
    wireformat: wireformats.mls_key_package,
    keyPackage: generated.publicPackage,
  };
  const serialized = encodeMlsWireMessage(message);

  assert.throws(() => decodeMlsWireMessage(serialized.slice(0, -1)));
  assert.throws(() => decodeMlsWireMessage(
    Uint8Array.from([...serialized, 0]),
  ));
  assert.throws(() => decodeMlsWireMessage(
    new Uint8Array(MAX_MLS_WIRE_MESSAGE_BYTES + 1),
  ));
  assert.throws(() => decodeMlsWireMessage(new Uint8Array()));
});
