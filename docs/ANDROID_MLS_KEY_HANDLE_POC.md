# Android MLS opaque-key POC contract

**Status:** isolated TypeScript contract and codec tests added; no native Android bridge or MLS integration yet.  
**Date:** 7 December 2026.

## Goal

Prove that the current `ts-mls@2.0.0` state codec can carry opaque references to Android Keystore keys through its existing byte fields without storing or exporting private-key material to JavaScript.

## Exact fields that need handle support

Inspection of the pinned `ts-mls@2.0.0` sources confirms:

- `PrivateKeyPackage.initPrivateKey`
- `PrivateKeyPackage.hpkePrivateKey`
- `PrivateKeyPackage.signaturePrivateKey`
- `ClientState.signaturePrivateKey` (copied into persisted MLS group state and used by later signature operations)

The existing vault serializes and AES-GCM encrypts the `PrivateKeyPackage` and `ClientState`. A handle codec is therefore only one part of the lifecycle; the native bridge must resolve the same durable handle after process restart and must reject cross-account/device use.

## Handle wire format

`src/client/mls-native-key-handles.ts` defines a fixed-width, versioned 39-byte token:

| Offset | Length | Meaning |
|---|---:|---|
| 0 | 6 | `SKYKH` magic plus format version 1 |
| 6 | 1 | Purpose code: 1 device-signing, 2 MLS init, 3 MLS HPKE |
| 7 | 32 | Random native handle ID |

Purpose determines the algorithm: device-signing is Ed25519; MLS init and HPKE keys are X25519. The token is not a KeyStore alias and does not encode private key bytes. Only this exact format is decoded; malformed, unknown-version, unknown-purpose, all-zero, and wrong-algorithm values fail closed.

The serialized handle bytes must be stored only inside the existing account-bound encrypted vault. The native plugin maps the random ID to its internal Android Keystore alias. It must verify account and device binding on **every** operation; passing scope values from JavaScript is not sufficient unless the native side checks them against its own persisted mapping.

## Native bridge contract

The TypeScript contract exposes only:

- generate a persistent native key pair and return its public key, opaque handle and actual security-level metadata;
- sign a message using an Ed25519 handle;
- derive an X25519 shared secret using an MLS HPKE handle and a peer public key;
- inspect the handle's algorithm, purpose and actual security level;
- delete a handle during device revocation or account/device cleanup.

The bridge must never return private-key bytes or a raw Keystore alias. Key handles must be unguessable, versioned, account/device-bound and unusable as cryptographic key material on their own. A missing, revoked or mismatched handle must fail closed rather than silently generating a replacement.

The X25519 shared secret is a short-lived DH result, not the private key. If the selected HPKE implementation returns that value to JavaScript, the custom provider must immediately pass it to the existing reviewed HPKE KDF, avoid logging or persistence, and wipe buffers. A fully native HPKE operation is preferable where a reviewed Android implementation can be composed. Do not write a bespoke HPKE implementation.

## Current implementation boundary

The codec and bridge interface are deliberately not imported by the active device-registration or MLS group-manager paths. The current web PWA must continue to use its existing byte-key provider. This prevents a web browser from accepting an Android handle it cannot resolve.

## Remaining proof gates

1. Implement and build a test-only Android Keystore bridge in an isolated POC project; do not generate or publish the product APK.
2. Verify Ed25519 signatures against the exact current Worker device-registration payload.
3. Verify X25519 KeyAgreement on physical devices and record KeyMint security level/attestation; never label software-backed keys as hardware-backed.
4. Implement a custom `ts-mls` signature and HPKE provider that understands the handle format. Prove `generateKeyPair`, `importPrivateKey`, `exportPrivateKey`, `deriveKeyPair`, HPKE seal/open and the full `PrivateKeyPackage` encode/encrypt/restart/decode/re-resolve path.
5. Prove that the handle for the signing key remains valid when `ts-mls` copies it into `ClientState.signaturePrivateKey`.
6. Run Android-to-web and web-to-Android MLS interoperability tests; test revoke, recovery and missing-handle behaviour.
7. Do not accept the adapter for release while any long-lived private Ed25519/X25519 key is exported to JavaScript or stored as plaintext.

## Source pinned for the investigation

- `ts-mls@2.0.0`: https://github.com/LukaJCB/ts-mls/tree/v2.0.0
- `PrivateKeyPackage` fields and codecs: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/keyPackage.ts
- `ClientState.signaturePrivateKey` and codec: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/clientState.ts
- HPKE provider interface: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/crypto/hpke.ts
- HPKE wrapper and `deriveKeyPair`: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/crypto/implementation/hpke.ts


## Signature-only POC: current implementation checkpoint

`src/client/mls-native-signature-provider.ts` wraps the pinned `ts-mls` default provider for the one current SKY Ed25519 ciphersuite and replaces only the signature primitive. Key generation returns the opaque handle bytes as `SignatureKeyPair.signKey`; signing decodes the handle and calls the bridge; verification remains the standard Ed25519 verifier. Unsupported ciphersuites and non-handle private-key input fail closed.

The fake bridge tests keep a non-exportable WebCrypto Ed25519 `CryptoKey` behind a test-only map and enforce account/device scope on every signature. Tests exercise signing of a real `ts-mls` KeyPackage, copying the handle into `ClientState.signaturePrivateKey`, encrypting/restoring the state via the existing vault, and signing again after restore.

This is deliberately **signature-only**: the default HPKE implementation still handles X25519 private keys as bytes. The fake bridge reports software backing and is not evidence of Android Keystore hardware support. No active web/production path imports this provider.


## Signature-only POC: current implementation checkpoint

`src/client/mls-native-signature-provider.ts` wraps the pinned `ts-mls` default provider for the one current SKY Ed25519 ciphersuite and replaces only the signature primitive. Key generation returns the opaque handle bytes as `SignatureKeyPair.signKey`; signing decodes the handle and calls the bridge; verification remains the standard Ed25519 verifier. Unsupported ciphersuites and non-handle private-key input fail closed.

The fake bridge tests keep a non-exportable WebCrypto Ed25519 `CryptoKey` behind a test-only map and enforce account/device scope on every signature. Tests exercise signing of a real `ts-mls` KeyPackage, copying the handle into `ClientState.signaturePrivateKey`, encrypting/restoring the state via the existing vault, and signing again after restore.

This is deliberately **signature-only**: the default HPKE implementation still handles X25519 private keys as bytes. The fake bridge reports software backing and is not evidence of Android Keystore hardware support. No active web/production path imports this provider.
