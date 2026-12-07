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

**Keep the existing Vite/TypeScript PWA as the shared web client. Prefer Capacitor 8 as the Android packaging and native-bridge layer, conditional on the security proof-of-concept in section 5.**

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

There is also a concrete integration consideration in the current MLS library:

- The repository pins `ts-mls@2.0.0`.
- `ts-mls` provides a replaceable `CryptoProvider` and allows custom ciphersuite primitives, including signatures and HPKE.
- Its signature interface accepts signing-key bytes (`Uint8Array`), while its HPKE interface uses private/public `CryptoKey` objects. The default signature implementation imports or consumes private bytes in the JavaScript runtime.
- Therefore, adding a generic "secure storage" plugin is not enough. The Android design needs a native-key-aware crypto adapter, or a different reviewed crypto implementation, so MLS operations can use Keystore-held keys without exporting raw private key material into JavaScript.

Potential implementation: a local Kotlin plugin manages native Keystore key aliases and offers narrowly scoped operations (generate, sign, X25519 agreement/HPKE operations, delete, inspect hardware backing). A custom `ts-mls` provider may use opaque, non-secret handles to refer to native keys. This is only a hypothesis until a working end-to-end proof exists; do not encode aliases as if they were private-key bytes or rely on unsafe casts without type and lifecycle tests.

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

- Generate Ed25519 and X25519 device keys through Android Keystore where supported.
- Record whether each key is hardware-backed; fail closed or show an explicit reduced-protection state when the agreed security level is unavailable.
- Sign and verify the exact domain-separated device-registration payload used by the current Worker.
- Exercise X25519/HPKE operations required by the current MLS ciphersuite.
- Verify that private-key bytes are never returned to JavaScript, written to IndexedDB, emitted to logs, or included in API requests.
- Verify key alias persistence across process death, application restart and device reboot, plus correct behavior after logout, account recovery, device revocation and application reinstall.
- Verify that a missing/revoked key handle fails closed and cannot silently create a replacement device identity.

### 5.3. Prove MLS compatibility

Using the same ciphersuite and protocol as the current web implementation:

- Create and publish a KeyPackage from Android.
- Join an existing test group using the normal Commit/Welcome path.
- Exchange encrypted application messages between Android and the existing web PWA in both directions.
- Restart the Android app and verify its legitimate local MLS state can be restored.
- Verify device revocation and group membership changes.
- Verify there is no fallback to a different ciphersuite or weaker authentication when native key operations are unavailable.

The web and Android implementations must remain interoperable. A private-key handle must not be mistaken for an exportable raw key when serializing state.

### 5.4. Prove native platform integrations

After the cryptographic gate passes:

- Android push notifications via the official Capacitor plugin/FCM, with opaque/minimal payloads and no message plaintext.
- Camera and photo picking through platform APIs.
- Android Phone Number Hint through a small native adapter; manual entry remains the fallback.
- Local notifications, keyboard/status-bar behavior and secure app lifecycle.
- Background sync must use OS-supported, bounded work and push-triggered wakeups. Do not design around an always-running JavaScript process or promise immediate background execution.

## 6. Platform limits and product implications

Capacitor 8 officially lists Android 7+ support, but its minimum supported OS is not the same as the minimum level at which a device provides the required hardware-backed Curve25519 behavior. The final Android support matrix must be determined by the Keystore/MLS proof, not by the wrapper's minimum API level.

Capacitor's Background Runner documents bounded Android execution and a minimum repeating interval of 15 minutes; the operating system and vendor battery policies remain in control. This is not a continuous background service. Real-time incoming activity must rely on push/OS facilities and recoverable synchronization when the app resumes.

Push provider payloads must not contain message bodies or cryptographic secrets. Camera, files, contacts and notification permissions must be requested only when the user invokes the corresponding feature and must be documented in the privacy model.

## 7. Go/no-go criteria

Capacitor becomes the selected Android shell only after all of the following are true:

1. Existing Vite assets run correctly when bundled locally in the APK.
2. Native Ed25519 and X25519 operations pass on representative physical devices.
3. The MLS crypto adapter works without exporting raw private keys or weakening the protocol.
4. Android and browser clients complete the same MLS interoperability scenarios.
5. App restart, key revocation, recovery and local-state handling are correct.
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

- Capacitor Android: https://capacitorjs.com/docs/android
- Capacitor FAQ (official platforms and existing web-app support): https://capacitorjs.com/docs/v8/getting-started/faqs
- Capacitor plugins and custom native code: https://capacitorjs.com/docs/plugins and https://capacitorjs.com/docs/v8/android/custom-code
- Capacitor push notifications: https://capacitorjs.com/docs/v8/apis/push-notifications
- Capacitor background runner and limits: https://capacitorjs.com/docs/v8/apis/background-runner
- Android Keystore: https://developer.android.com/privacy-and-security/keystore
- Android hardware-backed KeyMint: https://source.android.com/docs/security/features/keystore
- Android Curve25519/Ed25519 KeyStore support status: https://issuetracker.google.com/issues/356158095
- ts-mls custom crypto provider: https://github.com/LukaJCB/ts-mls/blob/main/docs/17-custom-crypto-provider.md
- ts-mls signature and HPKE interfaces: https://github.com/LukaJCB/ts-mls/blob/main/src/crypto/signature.ts and https://github.com/LukaJCB/ts-mls/blob/main/src/crypto/hpke.ts
