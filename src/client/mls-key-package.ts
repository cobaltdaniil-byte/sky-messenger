import {
  defaultCredentialTypes,
  generateKeyPackageWithKey,
  type PrivateKeyPackage,
  type KeyPackage,
} from "ts-mls";
import type { ActiveDeviceSession } from "./device-registration.js";

const encoder = new TextEncoder();

export interface DeviceKeyPackage {
  credentialIdentity: Uint8Array;
  publicPackage: KeyPackage;
  privatePackage: PrivateKeyPackage;
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) {
    difference |= left[index]! ^ right[index]!;
  }
  return difference === 0;
}

/**
 * Builds an MLS KeyPackage using the exact Ed25519 key registered for this
 * account/device. Private HPKE material is returned to the caller and must be
 * encrypted before persistence; only publicPackage is safe to publish.
 */
export async function createDeviceKeyPackage(
  session: ActiveDeviceSession,
): Promise<DeviceKeyPackage> {
  const identity = {
    version: 1,
    accountPublicId: session.accountPublicId,
    deviceId: session.deviceId,
    signingKeyFingerprint: session.fingerprint,
  };
  const credentialIdentity = encoder.encode(JSON.stringify(identity));

  const generated = await generateKeyPackageWithKey({
    credential: {
      credentialType: defaultCredentialTypes.basic,
      identity: credentialIdentity,
    },
    cipherSuite: session.cipherSuite,
    signatureKeyPair: session.signatureKeyPair,
  });

  if (!equalBytes(
    generated.publicPackage.leafNode.signaturePublicKey,
    session.signatureKeyPair.publicKey,
  )) {
    generated.privatePackage.initPrivateKey.fill(0);
    generated.privatePackage.hpkePrivateKey.fill(0);
    throw new Error("MLS KeyPackage signing key does not match the registered device key");
  }

  const signedCredential = generated.publicPackage.leafNode.credential;
  if (
    !("identity" in signedCredential) ||
    signedCredential.credentialType !== defaultCredentialTypes.basic ||
    !equalBytes(signedCredential.identity, credentialIdentity)
  ) {
    generated.privatePackage.initPrivateKey.fill(0);
    generated.privatePackage.hpkePrivateKey.fill(0);
    throw new Error("MLS KeyPackage credential identity changed during generation");
  }

  if (generated.privatePackage.signaturePrivateKey !== session.signatureKeyPair.signKey) {
    generated.privatePackage.initPrivateKey.fill(0);
    generated.privatePackage.hpkePrivateKey.fill(0);
    throw new Error("MLS KeyPackage did not retain the registered device signing key");
  }

  return {
    credentialIdentity,
    publicPackage: generated.publicPackage,
    privatePackage: generated.privatePackage,
  };
}
