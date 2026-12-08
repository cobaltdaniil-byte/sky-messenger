# Client architecture decision: Web PWA + Android application shell

**Date:** 7 December 2026  
**Status:** Preferred direction selected; native cryptography proof-of-concept is a mandatory gate before implementation is frozen.  
**Scope:** Client packaging and platform integration only. This record does not authorize an APK release, production deployment, or a change to the MLS ciphersuite.

## 1. Product and repository constraints

The agreed first distribution targets are:

- **Web:** the existing installable PWA, served from the official HTTPS site.
- **Android:** a signed APK distributed directly through GitHub Releases.
- **iPhone:** the PWA installed from Safari to the Home Screen. A native iOS application and App Store distribution are not part of the first release.

The repository already contains a working Vite/TypeScript browser client. The build outputs `dist/`; the Worker serves those static assets and the same API is used by the browser client. The UI is currently plain TypeScript/DOM rather than Flutter, React, or Ionic. The project does not currently contain Capacitor, Flutter, or an Android project.

The web product must be validated in an isolated test environment before an Android package is prepared. An APK is a distribution target, not a substitute for proving the actual messaging product.

## 2. Preferred direction

**Keep the existing Vite/TypeScript PWA as the shared web client. Prefer the current Capacitor major (official documentation is v9 as of 7 December 2026) as the Android packaging and native-bridge layer, conditional on the security proof-of-concept in section 5. Re-check the current major and its toolchain immediately before starting the Android POC.**

This direction avoids rewriting an existing client in Dart solely to produce an Android APK. Capacitor documents support for existing web applications without requiring Ionic, and provides an Android runtime plus plugin interfaces for native APIs. Platform-specific functionality can be implemented in Kotlin through local custom plugins where an official plugin is not sufficient.

The intended shape is:

1. One shared TypeScript client and one shared Worker API.
2. The normal browser/PWA runtime for web and iPhone.
3. A Capacitor Android shell that packages the built web assets locally.
4. A narrow, explicitly reviewed Kotlin bridge for Android-only capabilities.
5. A platform adapter in TypeScript so browser and Android implementations are selected explicitly rather than mixed throughout application code.

The Android shell must load the versioned assets bundled into the APK. It must not depend on loading the application's executable JavaScript from a remote website at runtime. API traffic still goes to the approved HTTPS Worker endpoint.

## 3. Why not start with a Flutter rewrite

Flutter remains a possible alternative, but it is not the preferred first move:

- The existing client is Vite/TypeScript and the iPhone target is a PWA, not a Flutter iOS application.
- A Flutter UI would require rebuilding the current screens and reimplementing or bridging existing TypeScript application flows.
- That creates a second client implementation before the existing web client has completed real-user validation.
- Flutter's platform channels are capable of calling Kotlin/Swift, but do not by themselves resolve the MLS key-storage problem.

A native Kotlin UI rewrite is also deferred. It may become necessary if the cryptographic proof-of-concept shows that the current TypeScript MLS client cannot safely use Android's native key facilities. That decision must be based on a measured compatibility failure, not preference alone.

## 4. Security findings that affect the decision

The current web implementation has a specific key lifecycle that must be accounted for:

- The account master key is a non-extractable WebCrypto `CryptoKey` held in the client runtime.
- The device signing-key record is stored in IndexedDB as an AES-GCM envelope protected by the account master key.
- Device registration decrypts the signing private-key bytes locally and passes them to the MLS ciphersuite signature implementation.
- MLS private state and KeyPackages are kept in the existing encrypted client vault; they are not safe to move to an arbitrary native or web store without preserving the current account/group binding and restore rules.

This is appropriate browser-side envelope protection, but it does **not** prove that the private key is hardware-backed by Android Keystore. A WebCrypto key inside Android WebView must not be described as equivalent to a native non-exportable Keystore key.

Android's Keystore system can keep key material outside the application process and can bind keys to secure hardware where the device supports it. Android's KeyMint documentation and platform issue tracker describe Curve25519 support for Ed25519 signatures and X25519 agreement on Android 13+; hardware backing depends on the device's KeyMint implementation. Device/API compatibility and alias retrieval behavior must be tested on actual target hardware. Merely seeing an Android API level is not proof of hardware-backed storage.

There is also a concrete integration boundary in the exact `ts-mls@2.0.0` release pinned by this repository:

- `ts-mls` provides a replaceable `CryptoProvider`; the provider can supply custom signature and HPKE implementations without changing the MLS wire ciphersuite.
- The `Signature` interface accepts its signing key as `Uint8Array`. The current `ActiveDeviceSession` holds the registered Ed25519 private-key bytes, and device registration passes those bytes to the ciphersuite signature implementation.
- The `Hpke` interface exposes `CryptoKey` values for private/public keys, but also has `exportPrivateKey(): Promise<Uint8Array>` and `importPrivateKey(Uint8Array)`.
- Crucially, `PrivateKeyPackage` has three serialized byte fields: `initPrivateKey`, `hpkePrivateKey`, and `signaturePrivateKey`. `generateKeyPackageWithKey` exports the two HPKE private keys into byte arrays and places the device signing key into the third field. The package encoder serializes all three; the existing vault encrypts the serialized package at rest. On restore, those bytes are decoded for active MLS operations.
- Therefore, a native signing adapter alone does not prove that the entire MLS device-key lifecycle is hardware-backed. A custom provider would need a defined and authenticated way to serialize/re-resolve native key handles for both signature and HPKE operations, preserve them across process death, and fail closed when a handle is missing or revoked. A handle must never be treated as raw key bytes.
- The account master key and group state have separate lifecycles. This decision does not claim that every transient group secret is stored in hardware; any residual runtime/at-rest exposure must be documented and threat-modelled explicitly.

A possible design is a local Kotlin plugin that owns Android Keystore aliases and offers narrowly scoped operations. A custom `ts-mls` `CryptoProvider` could translate authenticated opaque handles into native signing/key-agreement operations while retaining the existing MLS ciphersuite. This is only a hypothesis. The provider interfaces, key-package serialization, alias lifecycle, HPKE KEM behaviour and restart/restore paths must be proven together; no hand-written replacement for HPKE is allowed.

**Do not change the existing MLS ciphersuite or weaken key protection just to make a wrapper work.** Any protocol or ciphersuite change requires a separate compatibility and security review.

## 5. Mandatory Android proof-of-concept before adopting Capacitor for release

The proof-of-concept must be small, isolated, and must not change the production client or its wire protocol.

### 5.1. Package the current web build

- Build the existing Vite client and load its bundled `dist/` assets in a Capacitor Android shell.
- Verify login shell rendering, navigation, deep links/permissions as applicable, viewport/keyboard behavior, app resume and offline launch.
- Confirm API requests go only to the configured HTTPS test Worker.
- Confirm no remote executable application code is loaded into the WebView.
- Confirm Content Security Policy and asset paths still work.

### 5.2. Prove native key operations

On real Android devices, not only an emulator:

- Generate the long-lived Ed25519 device identity key through Android Keystore where supported.
- Record the actual KeyMint security level/attestation for the Ed25519 key. Hardware backing is device/KeyMint-dependent; do not infer it from Android API level.
- Test the Ed25519 generated-key alias retrieval path on the real Android versions in scope. The Android issue tracker notes that a generated-key alias retrieval bug fix is rolling out with Android 17; verify actual devices rather than assuming all API 33+ builds behave identically.
- Keep the pinned ts-mls X25519/HPKE provider unchanged for KeyPackage and tree/epoch-derived keys; persist its private state only in the existing account-master-key encrypted vault. Do not route generic ephemeral HPKE key generation into persistent Keystore aliases.
- Verify that Ed25519 private-key bytes and raw native KeyStore aliases never return to JavaScript, IndexedDB, logs or API requests. Only an opaque account/device-bound handle may be stored inside the encrypted device record.
- Verify handle persistence across process death and reboot, plus correct logout, account recovery, device revocation and application reinstall behaviour. Missing/revoked handles must fail closed; the app must not silently create a replacement identity.

### 5.3. Prove MLS compatibility

Using the same ciphersuite and protocol as the current web implementation:

- Create and publish a KeyPackage from Android.
- Join an existing test group using the normal Commit/Welcome path.
- Exchange encrypted application messages between Android and the existing web PWA in both directions.
- Restart the Android app and verify its legitimate local MLS state can be restored.
- Verify device revocation and group membership changes.
- Verify there is no fallback to a different ciphersuite or weaker authentication when native key operations are unavailable.

The web and Android implementations must remain interoperable. The serialized private-key package must preserve a valid, device-bound key reference across restart without embedding raw native private-key material. The old device's native aliases must not be copied to a new device during account recovery; the new device receives a new identity and follows the separate MLS group rejoin flow.

### 5.4. Prove native platform integrations

After the cryptographic gate passes:

- Android push notifications via the official Capacitor plugin/FCM, with opaque/minimal payloads and no message plaintext.
- Camera and photo picking through platform APIs.
- Android Phone Number Hint through a small native adapter; manual entry remains the fallback.
- Local notifications, keyboard/status-bar behavior and secure app lifecycle.
- Background sync must use OS-supported, bounded work and push-triggered wakeups. Do not design around an always-running JavaScript process or promise immediate background execution.

## 6. Platform limits and product implications

The current official Capacitor documentation is **v9**. It lists Android API 26+ (Android 8+) support, Node.js 24+ and Android Studio 2026.1.4+ as current development requirements. The existing repository currently targets Node.js 22; do not silently upgrade the existing web CI/toolchain just to satisfy the future Android shell. When the Android POC begins, use a separately verified Node 24+/Android SDK toolchain or explicitly test and approve a coordinated repository-wide upgrade. Re-check the current Capacitor major, toolchain and Android target SDK immediately before implementation.

Capacitor's Android API 26+ minimum is only WebView/runtime compatibility. It is not the minimum secure Android version for this design: Curve25519 KeyMint support, hardware security level, Ed25519 alias behaviour and MLS provider compatibility must determine the actual supported device matrix. Some Android 13+ devices may only provide software-backed Curve25519.

The Capacitor Background Runner is bounded OS-scheduled work, not a persistent JavaScript process. The operating system and vendor battery policies control execution; recurring tasks are best-effort and must not be treated as real-time messaging transport. Real-time incoming activity must rely on push/OS facilities and recoverable synchronization when the app resumes.

Push provider payloads must not contain message bodies or cryptographic secrets. Camera, files, contacts and notification permissions must be requested only when the user invokes the corresponding feature and must be documented in the privacy model.

## 7. Go/no-go criteria

Capacitor becomes the selected Android shell only after all of the following are true:

1. Existing Vite assets run correctly when bundled locally in the APK.
2. Native Ed25519 device signing passes on representative physical devices with an explicitly reported KeyMint security level.
3. Device-key handles persist and restore without exporting the Ed25519 private key; legacy software-key records remain compatible.
4. Android and browser clients complete the same MLS interoperability scenarios using the unchanged pinned ciphersuite and HPKE provider.
5. App restart, key revocation, recovery and local-state handling are correct; missing handles fail closed.
6. CI can build and test the Android project reproducibly without introducing an unapproved paid service.

If any mandatory crypto/key-management condition fails, stop the APK work and compare a native Kotlin client with a shared Rust/OpenMLS core. Do not ship a WebView wrapper that silently falls back to weaker key storage.

## 8. Implementation boundary

Until the proof-of-concept passes:

- Do not add Capacitor dependencies or generate an `android/` project.
- Do not generate or publish an APK.
- Do not change the production Worker, D1, secrets, DNS or deploy configuration.
- Continue developing and validating the web client as the first real product target.
- Keep Android packaging as the final distribution stage, after web validation and closed web testing.

## 9. Technical references

- Capacitor v9 overview: https://capacitorjs.com/docs
- Capacitor Android support and local Android runtime: https://capacitorjs.com/docs/android
- Capacitor v9 environment requirements (Node.js and Android Studio): https://capacitorjs.com/docs/getting-started/environment-setup
- Capacitor custom/native plugins (Java/Kotlin bridge): https://capacitorjs.com/docs/plugins
- Capacitor push notifications: https://capacitorjs.com/docs/apis/push-notifications
- Capacitor background runner: https://capacitorjs.com/docs/apis/background-runner
- Android Keystore and KeyMint security: https://source.android.com/docs/security/features/keystore
- Android KeyMint feature/security-level description: https://source.android.com/docs/security/features/keystore/features
- Android Curve25519 Ed25519/X25519 support and alias-retrieval note (tracker issue 356158095, update 6 May 2026): https://issuetracker.google.com/issues/356158095
- Exact `ts-mls@2.0.0` custom crypto provider: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/docs/17-custom-crypto-provider.md
- Exact `ts-mls@2.0.0` signature and HPKE interfaces: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/crypto/signature.ts and https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/crypto/hpke.ts
- Exact `ts-mls@2.0.0` PrivateKeyPackage representation and codec: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/keyPackage.ts
- Android Keystore: https://developer.android.com/privacy-and-security/keystore
- Android hardware-backed KeyMint: https://source.android.com/docs/security/features/keystore
- Android Curve25519/Ed25519 KeyStore support status: https://issuetracker.google.com/issues/356158095
- ts-mls custom crypto provider: https://github.com/LukaJCB/ts-mls/blob/main/docs/17-custom-crypto-provider.md
- ts-mls signature and HPKE interfaces: https://github.com/LukaJCB/ts-mls/blob/main/src/crypto/signature.ts and https://github.com/LukaJCB/ts-mls/blob/main/src/crypto/hpke.ts


## 10. Follow-on POC checkpoint

The isolated Keystore generate/sign/inspect/delete implementation, exact 39-byte handle codec, encrypted device-record v2 and fake-bridge `ts-mls@2.0.0` provider/vault round-trip tests are in place. The Samsung S24 FE has passed physical-device native key generation plus restore after force-stop and full device reboot, with the KeyInfo level reported as `trusted-environment` / hardware-backed.

The TypeScript JSON transport adapter, Kotlin `@CapacitorPlugin` and local-asset Capacitor WebView shell are now implemented inside `android-poc/`. The isolated Capacitor APK compiled and uploaded successfully in Actions run #51 (`48042300541`); project CI #700 (`48042311507`) passed 212/212 tests and the current PWA/Worker E2E suite. Capacitor dependencies remain confined to `android-poc/`; the root PWA runtime was not changed.

Next: install the new side-by-side bridge APK on the Samsung S24 FE and verify real JS-to-Kotlin generate/sign/inspect/delete, WebView signature verification, wrong-account rejection, force-stop restore and reboot restore. After that, wire the native adapter into Android device registration through the encrypted device-record v2 path and test Android↔PWA MLS KeyPackage/Commit/Welcome and bidirectional encrypted messaging. Keep the normal browser/PWA path unchanged. Do not create or distribute the product APK before the roadmap's web-validation and closed-testing gates.


## 10. Refined native-key scope

The initial Android POC was narrowed after reviewing the exact `ts-mls@2.0.0` call graph. Only the persistent Ed25519 device identity key is currently targeted for Android Keystore handles. The MLS HPKE/X25519 provider remains unchanged: `deriveKeyPair(ikm)` is used for transient tree/epoch keys and generic `generateKeyPair()` also serves temporary encapsulation. A blanket Keystore override would incorrectly turn transient HPKE operations into persistent aliases. These MLS secrets remain protected at rest by the account-master-key encrypted vault.

The concrete v2 encrypted device-record schema and native registration manager are described in `docs/ANDROID_MLS_KEY_HANDLE_POC.md`. This still requires the actual Kotlin bridge and physical-device KeyMint validation; the fake bridge is not hardware evidence.
