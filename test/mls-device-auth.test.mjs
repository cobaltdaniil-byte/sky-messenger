import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultCredentialTypes,
  generateKeyPackage,
  getCiphersuiteImpl,
} from "ts-mls";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function equalBytes(left, right) {
  if (!(left instanceof Uint8Array) || !(right instanceof Uint8Array) || left.length !== right.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

function createRegisteredDeviceAuthService(activeDevices) {
  function isActive(item) {
    const credential = item?.credential;
    if (!credential || credential.credentialType !== defaultCredentialTypes.basic ||
        !(credential.identity instanceof Uint8Array) ||
        !(item.signaturePublicKey instanceof Uint8Array)) {
      return false;
    }

    let identity;
    try {
      identity = decoder.decode(credential.identity);
    } catch {
      return false;
    }

    const registeredKey = activeDevices.get(identity);
    return registeredKey instanceof Uint8Array && equalBytes(registeredKey, item.signaturePublicKey);
  }

  return {
    batchSize: 32,
    async validateCredentialBatch(batches) {
      for (const batch of batches) {
        for (const item of batch) {
          if (!isActive(item)) {
            return { kind: "error", error: "device_not_registered_or_revoked" };
          }
          if (item.oldCredential && !isActive(item.oldCredential)) {
            return { kind: "error", error: "previous_device_credential_not_active" };
          }
        }
      }
      return { kind: "ok" };
    },
  };
}

test("MLS credential validation accepts only a registered active device key", async () => {
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const activeDevices = new Map();
  const authService = createRegisteredDeviceAuthService(activeDevices);

  const deviceId = "123e4567-e89b-42d3-a456-426614174000";
  const identity = JSON.stringify({
    version: 1,
    accountPublicId: "123456789",
    deviceId,
    signingKeyFingerprint: "fingerprint-for-test-only",
  });
  const keyPackage = await generateKeyPackage({
    credential: {
      credentialType: defaultCredentialTypes.basic,
      identity: encoder.encode(identity),
    },
    cipherSuite,
  });

  const credentialItem = {
    credential: keyPackage.publicPackage.leafNode.credential,
    signaturePublicKey: keyPackage.publicPackage.leafNode.signaturePublicKey,
  };

  assert.deepEqual(
    await authService.validateCredentialBatch([[credentialItem]]),
    { kind: "error", error: "device_not_registered_or_revoked" },
  );

  activeDevices.set(identity, new Uint8Array(credentialItem.signaturePublicKey));
  assert.deepEqual(await authService.validateCredentialBatch([[credentialItem]]), { kind: "ok" });

  activeDevices.delete(identity);
  assert.deepEqual(
    await authService.validateCredentialBatch([[credentialItem]]),
    { kind: "error", error: "device_not_registered_or_revoked" },
  );
});

test("MLS credential validation rejects a registered identity paired with a substituted signing key", async () => {
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const activeDevices = new Map();
  const authService = createRegisteredDeviceAuthService(activeDevices);

  const identity = JSON.stringify({
    version: 1,
    accountPublicId: "123456789",
    deviceId: "123e4567-e89b-42d3-a456-426614174001",
    signingKeyFingerprint: "fingerprint-for-test-only",
  });
  const registered = await generateKeyPackage({
    credential: { credentialType: defaultCredentialTypes.basic, identity: encoder.encode(identity) },
    cipherSuite,
  });
  const attacker = await generateKeyPackage({
    credential: { credentialType: defaultCredentialTypes.basic, identity: encoder.encode(identity) },
    cipherSuite,
  });

  activeDevices.set(identity, new Uint8Array(registered.publicPackage.leafNode.signaturePublicKey));
  const substituted = {
    credential: attacker.publicPackage.leafNode.credential,
    signaturePublicKey: attacker.publicPackage.leafNode.signaturePublicKey,
  };

  assert.deepEqual(
    await authService.validateCredentialBatch([[substituted]]),
    { kind: "error", error: "device_not_registered_or_revoked" },
  );
});
