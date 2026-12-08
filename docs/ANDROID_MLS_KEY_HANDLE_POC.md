# Android MLS device-key POC contract

**Status:** The standalone native AndroidKeyStore POC has passed generate/sign, force-stop/relaunch restore, and full-device-reboot restore checks on one physical Samsung Galaxy S24 FE, based on user-reported on-device results. Product Capacitor integration and full Android/MLS interoperability remain incomplete.  
**Date:** 8 December 2026.

## Scope of the first Android native-key integration

The POC targets one long-lived key only: the Ed25519 device identity signing key registered with the SKY Worker.

That key signs the domain-separated device-registration challenge and is reused by the MLS client as its credential signing key. It is the persistent device identity key with a clear benefit from non-exportable Android Keystore storage.

MLS X25519/HPKE keys are intentionally **not** turned into native handles in this first integration:

- `PrivateKeyPackage.initPrivateKey` and `hpkePrivateKey` are one-time KeyPackage private material. The current ts-mls package serializes them and the SKY vault encrypts the serialized package using the account master key.
- `ts-mls@2.0.0` derives multiple transient X25519 key pairs from MLS tree/epoch secrets via `deriveKeyPair(ikm)` and serializes private-path key material as part of ClientState. These are group/epoch secrets, not the long-lived device identity key.
- The generic HPKE `generateKeyPair` method is also used for transient sender encapsulation. A blanket native-Keystore override would mix one-time persisted KeyPackage generation with temporary HPKE operations and could create unmanaged Keystore aliases.
- Therefore the current Android POC leaves the pinned HPKE provider and MLS ciphersuite unchanged. HPKE private state remains protected at rest by the existing account-master-key encrypted vault and is available in process memory only when needed by MLS.

A future native X25519 KEM can be reconsidered only with a precise lifecycle design covering generation, deterministic MLS derivation, sender encapsulation, deletion and restart. It is not a prerequisite for the current Android device-identity POC.

## Opaque device-key handle format

`src/client/mls-native-key-handles.ts` defines a fixed-width, versioned 39-byte token:

| Offset | Length | Meaning |
|---|---:|---|
| 0 | 6 | `SKYKH` magic plus format version 1 |
| 6 | 1 | Purpose code 1: Ed25519 device signing |
| 7 | 32 | Random native handle ID |

The handle is not a private key and not a KeyStore alias. The Kotlin bridge maps the random ID to its internal Android Keystore alias and checks the account/device binding for every operation. Unknown purpose/version codes, raw private-key bytes, all-zero IDs and non-canonical IDs fail closed.

## Encrypted device record compatibility

The outer AES-GCM `EncryptedEnvelope` remains version 1.

Inside that envelope:
- Existing plaintext device-key record v1 remains unchanged and readable for software Ed25519 keys (32 or 48 private-key bytes).
- New plaintext record v2 uses `keyFormat: "native-handle"` and stores the 39-byte opaque handle plus the public key and account/device IDs.
- The decrypted record format is used to choose the provider. Legacy software records continue to use the standard ts-mls provider. A native-handle record requires the native bridge.
- The normal browser/PWA manager rejects a native-handle record. It never feeds the handle bytes to WebCrypto as if they were a private key.
- New Android device registrations prefer native handles. A failed/missing native handle never silently generates a replacement identity.

## Current code and test boundary

- `createNativeDeviceRegistrationManager` uses the scoped native Ed25519 signature provider after the device ID is known.
- The current client challenge/register sequence is tested against `verifyDeviceRegistration`, which verifies the same `SKY-DEVICE-REGISTRATION-v1` payload used by the Worker.
- The test fake stores a non-exportable WebCrypto Ed25519 key behind an in-memory handle map and intentionally reports `securityLevel: "software"`. It is only a deterministic bridge fixture, not evidence that Android Keystore or hardware backing works.
- The native provider is only used when explicitly created; the existing browser device-registration manager remains software-only and fails closed on native handles.

## Remaining proof gates

1. Implement a local Kotlin Android Keystore plugin for Ed25519 key generation, signing, inspection, deletion and durable handle mapping.
2. On representative physical devices, record the actual KeyMint security level/attestation. Never describe a software-backed key as hardware-backed. Devices without the agreed protection level must show an explicit reduced-protection state or fail closed.
3. Physical Samsung Galaxy S24 FE persistence after both force-stop/relaunch and full device reboot has passed, based on the user's on-device report. Restore returned SUCCESS with the same saved identity, signature verification, `trusted-environment` / hardware-backed status, private-key bytes exported: NO, and rejection of a different account scope. Missing/revoked handle, logout and re-registration cases remain to be tested. No silent identity replacement.
4. Build the Capacitor local-asset shell only in the isolated POC after the web client has completed its own test journey.
5. Run full Android-to-web and web-to-Android MLS interoperability with the existing ciphersuite and standard HPKE provider.
6. Confirm that encrypted device-key record v1 continues to restore on browsers and that v2 is accepted only by the native provider.
7. Do not generate the product APK until the web PWA is validated and the Android key-storage POC passes.

## Pinned source facts

- `ts-mls@2.0.0` PrivateKeyPackage fields and generation: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/keyPackage.ts
- `ts-mls@2.0.0` ClientState private path and signature key: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/clientState.ts and https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/privateKeyPath.ts
- MLS HPKE derivation in the current package: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/createMessage.ts and https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/createCommit.ts
- Android Keystore/KeyMint: https://source.android.com/docs/security/features/keystore
- Capacitor native plugins: https://capacitorjs.com/docs/plugins


## Standalone Kotlin AndroidKeyStore harness — source checkpoint

A standalone, non-product Android test app has been added under android-poc/. It is not the android/ product project, has no Capacitor dependency, has no Worker/network permission, and does not change the production web path.

- SkyDeviceSigningKeyStore.kt implements Ed25519 generate/sign/verify/public-key/inspect/delete around the AndroidKeyStore provider. It uses the Android CTS-compatible EC + ECGenParameterSpec("ed25519") + DIGEST_NONE flow, then reloads the private key by alias before returning the handle.
- The alias is derived locally from account ID, device ID and the random 32-byte handle ID. The alias and private-key bytes are not returned; only the 39-byte opaque handle and public key cross the TypeScript/native contract.
- KeyInfo is obtained from the AndroidKeyStore KeyFactory and maps only TRUSTED_ENVIRONMENT or STRONGBOX to hardware-backed. Software/unknown levels are reported as not hardware-backed.
- `NativeMlsKeyHandleCodec.kt` implements the exact 39-byte `SKYKH` + version + purpose + 32-byte-ID encoding used by `src/client/mls-native-key-handles.ts`; `MainActivity.kt` persists that encoded handle (not a custom ID-only representation) and checks encode/decode round-trip before exercising restart, wrong-account scope and delete/missing-handle behaviour. The codec was compiled with Kotlin/JVM and passed positive round-trip plus malformed magic, purpose, all-zero ID and length rejection checks. This is a focused codec check, not an Android Gradle build.
- `.github/workflows/android-keystore-poc.yml` is manually dispatched (`workflow_dispatch` only). It uses JDK 17, Android SDK 36, Gradle 9.6.0 and AGP 9.5.0 to run `assembleDebug`, then uploads the isolated debug APK as a 14-day Actions artifact. Pull-request updates do not trigger this Android build automatically; it does not publish a product APK.

**Verification status as of 8 December 2026:** the standalone Android debug APK build and artifact upload succeeded in Actions run #48 (`48034666170`) from feature commit `ad7d72a528008972b3dba256e3240c1e16d4f381`. Artifact ID `16156107825`, SHA-256 `4bd339931102dca656b9a054b5664c512b9fa551a861b8c248c5db00666a10b0`. On one physical Samsung Galaxy S24 FE (Android 17, as reported by the user), Generate returned SUCCESS with `trusted-environment`, `hardwareBacked=true`, local payload signature verification and private-key bytes exported `NO`. Restore returned the same SUCCESS after force-stop/relaunch and after a full device reboot. This proves the isolated native Keystore harness on that device; it does not prove a live Worker registration, Capacitor plugin integration, full Android/MLS interoperability or compatibility on other devices.


## Physical Samsung test evidence — 8 December 2026

- Fresh POC APK was built from feature commit `ad7d72a528008972b3dba256e3240c1e16d4f381`, Actions run #48 (`48034666170`), with Gradle compile and artifact upload successful.
- On Samsung Galaxy S24 FE (user-reported Android 17), Generate test identity returned SUCCESS, including alias reload and local device-registration payload signature verification. KeyInfo reported `trusted-environment`, `hardwareBacked=true`; the screen reported private-key bytes exported: NO.
- Restore was repeated after Force stop from Android Settings (not merely backgrounding). It returned the same SUCCESS result. The harness compares restored public key to the saved public key, performs a new local sign/verify operation, calls inspect for KeyInfo and confirms that a different account scope is rejected.
- This proves POC key/handle restoration after app process termination on this device. It does not prove persistence after a full device reboot, actual Worker network registration, or production app integration. Those remain open.


### Full-device-reboot restore evidence — 8 December 2026

- After the force-stop/relaunch restore passed, the user fully rebooted the Samsung Galaxy S24 FE and reran **Restore saved identity and sign**.
- User reports the result was again SUCCESS with the same values: handle/identity restored, Worker registration payload signature verified: YES, Wrong account scope rejected: YES, Security level: `trusted-environment`, Hardware-backed: `true`, Private-key bytes exported: `NO`.
- The current restore implementation reads the opaque handle and public key from test-only SharedPreferences, compares the restored public key to the saved public key, performs a new local registration-payload sign/verify, inspects KeyInfo and verifies that a different account scope is rejected. This evidence therefore covers the POC's alias/key restore after a full device reboot on this device.
- This is not a real Worker HTTP registration, production Capacitor plugin integration, Android product-app validation or proof across other device models.
- The user additionally reported the text `Content null`. It is not emitted by this POC's current MainActivity result formatter; source and meaning are unknown until its exact screen/location is identified.


## Capacitor TypeScript transport adapter checkpoint — 8 December 2026

- Added `src/client/capacitor-mls-key-bridge.ts`, an injected JSON transport adapter from the existing `NativeMlsKeyBridge` interface to the native plugin shape. It encodes bytes as canonical base64url strings and validates scope, handles, key/signature lengths and KeyInfo consistency.
- Added six focused tests. GitHub Actions CI #697 (`48039336632`) on feature commit `86c5dfe2d075bf21f76fd24c2658785001850131` passed **212/212 tests**, TypeScript, migration checks, Wrangler Worker dry-run, local Worker+D1 MLS/OPAQUE E2E and Chromium PWA E2E.
- This adapter is not yet a Capacitor plugin. There is still no Capacitor runtime in the root package, no Kotlin class annotated with `@CapacitorPlugin`, and no WebView JS-to-Kotlin call in the isolated POC. It has not been wired into the active PWA or real device-registration flow.
- Next: implement the Kotlin plugin and a local-only WebView test shell within `android-poc/`, keeping all Capacitor dependencies isolated from the root PWA until the shell/bridge/MLS proof gates are complete. No production APK, Worker registration or production deployment is authorized by this checkpoint.