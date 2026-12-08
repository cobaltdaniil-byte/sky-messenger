# SKY AndroidKeyStore POC

This is an isolated **native-key test harness**, not the SKY Messenger product app, not a Capacitor shell and not a release APK. It exercises only the persistent Ed25519 device-identity primitive behind the TypeScript `NativeMlsKeyBridge` contract.

## Build the local test app

Requirements:

- JDK 17
- Gradle 9.6.0
- Android SDK Platform 36 and Build Tools 36.0.0

Install the SDK packages, then build:

```bash
sdkmanager "platforms;android-36" "build-tools;36.0.0"
gradle -p android-poc :app:assembleDebug
```

The generated debug APK is under:

`android-poc/app/build/outputs/apk/debug/app-debug.apk`

The `Android Keystore POC` workflow builds when `.github/workflows/android-keystore-poc.yml` itself changes on `feature/account-registration` (and also supports `workflow_dispatch` when GitHub exposes the workflow from the default branch). Ordinary application/source changes do not trigger this APK build. A successful run uploads the APK as the 14-day Actions artifact `sky-android-keystore-poc-debug-apk`; download it from the run's **Artifacts** section. This is only a test build, not a product APK. Product APK signing and distribution remain the final product stage after web validation and closed web beta.

## Physical-device procedure

1. Download the `sky-android-keystore-poc-debug-apk` artifact from a successful Android Keystore POC workflow run, extract the ZIP, and install `app-debug.apk` on a physical Android 13+ device.
2. Tap **Generate test identity** once. The harness creates an Ed25519 key through the explicit `AndroidKeyStore` provider, then reloads the private key by alias and signs the exact domain-separated payload used by SKY device registration.
3. Confirm the result reports a valid signature and the actual KeyMint security level.
4. Force-stop the app, reopen it, and tap **Restore saved identity and sign**. The app reloads the same alias, compares the restored public key with the saved public key, signs a new challenge, and verifies that the handle is rejected under another account scope.
5. Reboot the device and repeat the restore test.
6. Record device model, Android version/build, security patch level, `securityLevel`, `hardwareBacked`, signature success and alias-retrieval success.
7. Tap **Delete saved test identity** and confirm the same handle can no longer be used.

The harness stores only the exact 39-byte `SKYKH` opaque handle encoding and public key in test-only SharedPreferences to simulate process restart. The product will store that ID inside the existing account-master-key AES-GCM device record. No private-key bytes or raw KeyStore alias are written to preferences or returned to the UI.

## Security behaviour

- Key generation explicitly targets `AndroidKeyStore`; there is no software provider fallback.
- The generator uses the Android CTS-compatible `EC` + `ECGenParameterSpec("ed25519")` + `DIGEST_NONE` flow.
- Every lookup derives the native alias from the account ID, device ID and random opaque handle ID. A handle used under another scope resolves to a different alias and fails closed.
- The generated private key is reloaded by alias before the handle is returned. Devices with a broken alias-retrieval path are rejected instead of persisting an unusable identity.
- Security status comes from `KeyInfo.getSecurityLevel()`. Only `TRUSTED_ENVIRONMENT` or `STRONGBOX` is reported as hardware-backed. Android API level alone is never used as evidence.
- Ed25519 keys are generated through the CTS-tested `KeyPairGenerator.EC` + `ECGenParameterSpec("ed25519")` route and Android's stored private-key object reports algorithm `EdDSA`. AndroidKeyStore does not publish a `KeyFactory.EdDSA` service. Newer releases may also publish `KeyFactory.ED25519`, but `KeyFactory.EC` remains available back to this POC's Android 13 minimum. AOSP's shared AndroidKeyStore KeyFactory SPI returns `KeyInfo` for any AndroidKeyStore asymmetric private key, irrespective of the selected factory's algorithm name; the POC uses `EC` for compatibility and never exports key material. Failure output includes a short exception-cause chain for diagnosis.
- The test app has no Internet permission and makes no Worker or production API calls.

## Compatibility gate

The Android issue tracker marked EdDSA/Curve25519 Android Keystore support fixed on 6 May 2026: Ed25519 signing and X25519 agreement are supported from Android 13; hardware backing depends on a device's KeyMint implementation (KeyMint v2+). The same status note records an Ed25519 generated-key alias retrieval bug whose fix is rolling out with Android 17. This POC deliberately tests that exact reload path and refuses to silently replace a missing identity.

A green Gradle build proves only that the Android source compiles. It does **not** prove KeyMint capability or physical-device behaviour. Test representative Android 13–17 physical devices; an emulator may report software-backed keys and is not hardware validation.

## Current boundary

This module contains no Capacitor dependency, product UI, push notifications, contacts, background work or product Worker API. It is the native primitive test required before wiring a reviewed Capacitor plugin into SKY. The production web/PWA path and active browser crypto provider remain unchanged.
