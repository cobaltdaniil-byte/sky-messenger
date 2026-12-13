# SKY Android application

> **Migration status:** the 1.4.4 APK is a hybrid Capacitor/WebView client. It is not the fully native Android product requested for RuStore. Do not submit the current APK as the final native app.

The Android-only migration plan and release gates are maintained in [docs/ANDROID_NATIVE_MIGRATION.md](../docs/ANDROID_NATIVE_MIGRATION.md).

## Existing hybrid runtime (kept only during migration)

- Application ID is assembled as `com.sky.messenger.app.multi` (base ID plus the existing debug suffix).
- `MainActivity` currently extends Capacitor `BridgeActivity`.
- The APK build compiles the Vite/TypeScript frontend and copies its HTML, JavaScript, CSS and static assets into the APK's Capacitor asset directory.
- Kotlin modules currently provide AndroidKeyStore-backed device signing and native audio routing, while the main interface and client orchestration remain in the WebView.

This runtime is retained temporarily so the current installed app is not replaced by an incomplete native client. It must not be described as a fully native implementation.

## Native migration requirements

- Native Kotlin UI, navigation, lifecycle, local persistence and Android integrations.
- Native OPAQUE authentication that remains wire-compatible with the existing SKY server.
- Native MLS that interoperates with the current RFC 9420/ts-mls implementation and uses the existing registered device identity for KeyPackage attestation.
- Native API/WebSocket transport using AndroidKeyStore signatures.
- Verified, lossless migration of the current installed user's account material, MLS state, history and queued drafts.
- Stable application ID and persistent signing certificate for in-place upgrades.

Do not switch the launcher activity, uninstall the existing app, clear application data, delete keys, reset MLS state, or publish an intermediate WebView APK as the native deliverable.

## Build

The existing workflow still builds the legacy hybrid APK until the native migration gates are complete. A successful legacy APK build is not evidence that the native migration is complete.
