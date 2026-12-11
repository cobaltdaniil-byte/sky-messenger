import test from "node:test";
import assert from "node:assert/strict";
import {
  createGroup,
  defaultCredentialTypes,
  generateKeyPackageWithKey,
  getCiphersuiteImpl,
  unsafeTestingAuthenticationService,
} from "ts-mls";
import { createAccountKeyMaterial } from "../.test-build/src/client/key-envelopes.js";
import {
  decodeNativeMlsKeyHandle,
} from "../.test-build/src/client/mls-native-key-handles.js";
import { createNativeEd25519SignatureProvider } from "../.test-build/src/client/mls-native-signature-provider.js";
import {
  decryptClientState,
  encryptClientState,
} from "../.test-build/src/client/mls-private-state.js";

const encoder = new TextEncoder();
const scope = {
  accountPublicId: "123456789",
  deviceId: "123e4567-e89b-42d3-a456-426614174000",
};
const recoveryPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function encodeBase64Url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

class FakeNativeKeyBridge {
  #keys = new Map();
  signCount = 0;

  async generateKeyPair({ scope: requestedScope, purpose }) {
    assert.equal(purpose, "device-signing");
    const pair = await crypto.subtle.generateKey(
      { name: "Ed25519" },
      false,
      ["sign", "verify"],
    );
    const id = encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const handle = {
      version: 1,
      algorithm: "Ed25519",
      purpose: "device-signing",
      handleId: id,
    };
    this.#keys.set(id, {
      pair,
      scope: { ...requestedScope },
    });
    return {
      handle,
      publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
      info: {
        algorithm: "Ed25519",
        purpose: "device-signing",
        securityLevel: "software",
        hardwareBacked: false,
      },
    };
  }

  async sign({ scope: requestedScope, handle, message }) {
    const record = this.#keys.get(handle.handleId);
    if (
      !record ||
      record.scope.accountPublicId !== requestedScope.accountPublicId ||
      record.scope.deviceId !== requestedScope.deviceId
    ) {
      throw new Error("native_key_handle_missing_or_wrong_scope");
    }
    this.signCount += 1;
    return new Uint8Array(await crypto.subtle.sign("Ed25519", record.pair.privateKey, message));
  }

  async deriveSharedSecret() {
    throw new Error("not_implemented_in_signature_only_poc");
  }

  async inspect({ scope: requestedScope, handle }) {
    const record = this.#keys.get(handle.handleId);
    if (
      !record ||
      record.scope.accountPublicId !== requestedScope.accountPublicId ||
      record.scope.deviceId !== requestedScope.deviceId
    ) {
      throw new Error("native_key_handle_missing_or_wrong_scope");
    }
    return {
      algorithm: "Ed25519",
      purpose: "device-signing",
      securityLevel: "software",
      hardwareBacked: false,
    };
  }

  async delete({ scope: requestedScope, handle }) {
    const record = this.#keys.get(handle.handleId);
    if (
      !record ||
      record.scope.accountPublicId !== requestedScope.accountPublicId ||
      record.scope.deviceId !== requestedScope.deviceId
    ) {
      throw new Error("native_key_handle_missing_or_wrong_scope");
    }
    this.#keys.delete(handle.handleId);
  }
}

test("native Ed25519 signature handle signs a ts-mls KeyPackage without exporting the private key", async () => {
  const bridge = new FakeNativeKeyBridge();
  const provider = createNativeEd25519SignatureProvider({ bridge, scope });
  const cipherSuite = await getCiphersuiteImpl(
    "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
    provider,
  );
  const signatureKeyPair = await cipherSuite.signature.keygen();

  const handle = decodeNativeMlsKeyHandle(signatureKeyPair.signKey);
  assert.equal(handle.purpose, "device-signing");
  assert.equal(handle.algorithm, "Ed25519");

  const credential = {
    credentialType: defaultCredentialTypes.basic,
    identity: encoder.encode(JSON.stringify({
      version: 1,
      accountPublicId: scope.accountPublicId,
      deviceId: scope.deviceId,
      signingKeyFingerprint: encodeBase64Url(
        new Uint8Array(await crypto.subtle.digest("SHA-256", signatureKeyPair.publicKey)),
      ),
    })),
  };

  const generated = await generateKeyPackageWithKey({
    credential,
    cipherSuite,
    signatureKeyPair,
  });

  assert.deepEqual(generated.privatePackage.signaturePrivateKey, signatureKeyPair.signKey);
  assert.ok(bridge.signCount >= 2, "ts-mls KeyPackage generation must call the native signing bridge");

  const probe = encoder.encode("native Ed25519 provider signature probe");
  const probeSignature = await cipherSuite.signature.sign(signatureKeyPair.signKey, probe);
  assert.equal(
    await cipherSuite.signature.verify(signatureKeyPair.publicKey, probe, probeSignature),
    true,
  );
});

test("native Ed25519 signature handle survives ClientState encryption and restore", async () => {
  const bridge = new FakeNativeKeyBridge();
  const provider = createNativeEd25519SignatureProvider({ bridge, scope });
  const cipherSuite = await getCiphersuiteImpl(
    "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
    provider,
  );
  const signatureKeyPair = await cipherSuite.signature.keygen();
  const credential = {
    credentialType: defaultCredentialTypes.basic,
    identity: encoder.encode("native-signature-handle-client-state"),
  };
  const generated = await generateKeyPackageWithKey({
    credential,
    cipherSuite,
    signatureKeyPair,
  });
  const groupId = encoder.encode("native-signature-handle-group");
  const state = await createGroup({
    context: {
      cipherSuite,
      authService: unsafeTestingAuthenticationService,
    },
    groupId,
    keyPackage: generated.publicPackage,
    privateKeyPackage: generated.privatePackage,
  });

  assert.deepEqual(state.signaturePrivateKey, signatureKeyPair.signKey);

  const account = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x42).toString("base64url"),
    recoveryPhrase,
    {},
  );
  const binding = {
    accountPublicId: scope.accountPublicId,
    recordId: "group:native-signature-handle-group",
  };
  const envelope = await encryptClientState(account.masterKey, binding, state);
  const restored = await decryptClientState(account.masterKey, binding, envelope);

  try {
    assert.deepEqual(restored.value.signaturePrivateKey, signatureKeyPair.signKey);
    const message = encoder.encode("sign after restored ClientState");
    const signature = await cipherSuite.signature.sign(
      restored.value.signaturePrivateKey,
      message,
    );
    assert.equal(
      await cipherSuite.signature.verify(
        generated.publicPackage.leafNode.signaturePublicKey,
        message,
        signature,
      ),
      true,
    );
  } finally {
    restored.dispose();
  }
});

test("native Ed25519 signature handle fails closed for wrong account or device scope", async () => {
  const bridge = new FakeNativeKeyBridge();
  const provider = createNativeEd25519SignatureProvider({ bridge, scope });
  const cipherSuite = await getCiphersuiteImpl(
    "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
    provider,
  );
  const signatureKeyPair = await cipherSuite.signature.keygen();
  const wrongProvider = createNativeEd25519SignatureProvider({
    bridge,
    scope: { ...scope, accountPublicId: "987654321" },
  });
  const wrongCipherSuite = await getCiphersuiteImpl(
    "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
    wrongProvider,
  );

  await assert.rejects(() => wrongCipherSuite.signature.sign(
    signatureKeyPair.signKey,
    encoder.encode("must not sign for another account"),
  ));
});

test("native Ed25519 POC refuses raw bytes and non-supported MLS ciphersuites", async () => {
  const bridge = new FakeNativeKeyBridge();
  const provider = createNativeEd25519SignatureProvider({ bridge, scope });
  const cipherSuite = await getCiphersuiteImpl(
    "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
    provider,
  );
  await assert.rejects(() => cipherSuite.signature.sign(
    new Uint8Array(32).fill(0x33),
    encoder.encode("raw key bytes are not a handle"),
  ));
  await assert.rejects(() => getCiphersuiteImpl(
    "MLS_128_DHKEMX25519_CHACHA20POLY1305_SHA256_Ed25519",
    provider,
  ));
});
