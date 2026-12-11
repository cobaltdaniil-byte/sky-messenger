import test from "node:test";
import assert from "node:assert/strict";
import { createMlsDeviceAuthenticationService } from "../.test-build/src/mls/authentication-service.js";

const encoder = new TextEncoder();

async function makeDevice(accountPublicId, deviceId) {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const signaturePublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const digest = await crypto.subtle.digest("SHA-256", signaturePublicKey);
  const signingKeyFingerprint = Buffer.from(digest).toString("base64url");
  const credential = {
    credentialType: 1,
    identity: encoder.encode(JSON.stringify({
      version: 1,
      accountPublicId,
      deviceId,
      signingKeyFingerprint,
    })),
  };

  return {
    credential,
    signaturePublicKey,
    registryRecord: {
      accountPublicId,
      deviceId,
      signingKeyFingerprint,
      signingPublicKey: Buffer.from(signaturePublicKey).toString("base64url"),
    },
  };
}

function createRegistryDb(records) {
  return {
    prepare(query) {
      assert.match(query, /INNER JOIN accounts/);
      return {
        bind(accountPublicId, deviceId, fingerprint, publicKey) {
          return {
            async first() {
              const match = records.find((record) =>
                record.accountPublicId === accountPublicId &&
                record.deviceId === deviceId &&
                record.signingKeyFingerprint === fingerprint &&
                record.signingPublicKey === publicKey
              );
              return match
                ? { device_uuid: deviceId, revoked_at: match.revokedAt ?? null }
                : null;
            },
          };
        },
      };
    },
  };
}

test("MLS AuthenticationService accepts only a key registered to an active account device", async () => {
  const device = await makeDevice("123456789", "123e4567-e89b-42d3-a456-426614174000");
  const db = createRegistryDb([device.registryRecord]);
  const service = createMlsDeviceAuthenticationService(db);

  assert.equal(service.batchSize, 32);
  assert.deepEqual(await service.validateCredentialBatch([[device]]), { kind: "ok" });
  assert.deepEqual(
    await service.validateCredentialBatch([[{ ...device, signaturePublicKey: new Uint8Array(32) }]]),
    { kind: "error", error: "device_not_registered_or_revoked" },
  );
  assert.match(
    (await service.validateCredentialBatch([[device]])).kind,
    /^ok$/u,
  );
});

test("MLS AuthenticationService rejects unknown, revoked and cross-account devices", async () => {
  const device = await makeDevice("123456789", "123e4567-e89b-42d3-a456-426614174000");
  const emptyService = createMlsDeviceAuthenticationService(createRegistryDb([]));
  assert.deepEqual(
    await emptyService.validateCredentialBatch([[device]]),
    { kind: "error", error: "device_not_registered_or_revoked" },
  );

  const crossAccountCredential = {
    ...device.credential,
    identity: encoder.encode(JSON.stringify({
      version: 1,
      accountPublicId: "987654321",
      deviceId: "123e4567-e89b-42d3-a456-426614174000",
      signingKeyFingerprint: device.registryRecord.signingKeyFingerprint,
    })),
  };
  const registryService = createMlsDeviceAuthenticationService(createRegistryDb([device.registryRecord]));
  assert.deepEqual(
    await registryService.validateCredentialBatch([[
      { ...device, credential: crossAccountCredential },
    ]]),
    { kind: "error", error: "device_not_registered_or_revoked" },
  );
});

test("only the exact revoked device invited by a pre-revocation Commit may validate historically", async () => {
  const historical = await makeDevice("123456789", "123e4567-e89b-42d3-a456-426614174010");
  const otherRevoked = await makeDevice("123456789", "123e4567-e89b-42d3-a456-426614174011");
  const active = await makeDevice("123456789", "123e4567-e89b-42d3-a456-426614174012");
  const records = [
    { ...historical.registryRecord, revokedAt: 200 },
    { ...otherRevoked.registryRecord, revokedAt: 200 },
    active.registryRecord,
  ];
  const db = createRegistryDb(records);
  const service = createMlsDeviceAuthenticationService(db, historical.registryRecord.deviceId);

  assert.deepEqual(await service.validateCredentialBatch([[historical]]), { kind: "ok" });
  assert.deepEqual(await service.validateCredentialBatch([[active]]), { kind: "ok" });
  assert.deepEqual(
    await service.validateCredentialBatch([[otherRevoked]]),
    { kind: "error", error: "device_not_registered_or_revoked" },
  );
  const spoofedKey = { ...historical, signaturePublicKey: otherRevoked.signaturePublicKey };
  assert.deepEqual(
    await service.validateCredentialBatch([[spoofedKey]]),
    { kind: "error", error: "device_not_registered_or_revoked" },
  );
  assert.deepEqual(
    await createMlsDeviceAuthenticationService(db).validateCredentialBatch([[historical]]),
    { kind: "error", error: "device_not_registered_or_revoked" },
  );
});

test("MLS credential updates require an active old credential for the same device", async () => {
  const current = await makeDevice("123456789", "123e4567-e89b-42d3-a456-426614174000");
  const other = await makeDevice("123456789", "123e4567-e89b-42d3-a456-426614174001");
  const db = createRegistryDb([current.registryRecord, other.registryRecord]);
  const service = createMlsDeviceAuthenticationService(db);

  assert.deepEqual(
    await service.validateCredentialBatch([[
      { ...current, oldCredential: other },
    ]]),
    { kind: "error", error: "previous_device_credential_not_active" },
  );
  assert.deepEqual(
    await service.validateCredentialBatch([[
      { ...current, oldCredential: current },
    ]]),
    { kind: "ok" },
  );
});

test("MLS AuthenticationService fails closed on malformed credentials, oversized batches and registry errors", async () => {
  const device = await makeDevice("123456789", "123e4567-e89b-42d3-a456-426614174000");
  const service = createMlsDeviceAuthenticationService(createRegistryDb([device.registryRecord]));

  assert.deepEqual(
    await service.validateCredentialBatch([[
      { ...device, credential: { ...device.credential, credentialType: 2 } },
    ]]),
    { kind: "error", error: "device_not_registered_or_revoked" },
  );
  assert.deepEqual(
    await service.validateCredentialBatch([Array.from({ length: 33 }, () => device)]),
    { kind: "error", error: "invalid_credential_batch" },
  );

  const unavailable = createMlsDeviceAuthenticationService({
    prepare() { throw new Error("database unavailable"); },
  });
  assert.deepEqual(
    await unavailable.validateCredentialBatch([[device]]),
    { kind: "error", error: "device_registry_unavailable" },
  );
});
