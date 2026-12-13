# SKY Android application

> **FROZEN — DO NOT MODIFY OR REBUILD.** SKY 1.4.4 is the last legacy Capacitor/WebView artifact. Keep the existing installation and its data intact. No further source changes, APK builds, packaging or distribution are allowed from this project.

The new native Android product is developed separately under `native-android/`. Its rules are maintained in [docs/ANDROID_NATIVE_MIGRATION.md](../docs/ANDROID_NATIVE_MIGRATION.md).

## Existing hybrid runtime (kept only during migration)

- Application ID is assembled as `com.sky.messenger.app.multi` (base ID plus the existing debug suffix).
- `MainActivity` currently extends Capacitor `BridgeActivity`.
- The APK build compiles the Vite/TypeScript frontend and copies its HTML, JavaScript, CSS and static assets into the APK's Capacitor asset directory.
- Kotlin modules currently provide AndroidKeyStore-backed device signing and native audio routing, while the main interface and client orchestration remain in the WebView.

This legacy runtime is frozen as-is. Do not use it as the foundation for new development. Do not launch another build from it.

## Product direction: native Android first, QR-paired web later

Android is the primary application and is being rebuilt as a standalone Kotlin app. The later web client will be a separate browser application; a user will pair it by scanning a short-lived QR code with the Android app and explicitly approving a new web device session. The QR will not contain passwords, recovery phrases, session cookies or private keys.

Do not build the Android UI inside a WebView. Do not change the existing web/PWA client as part of the Android migration. QR pairing is a later milestone after the native account, device identity, MLS and messaging flows are validated.

## Native migration requirements

- Native Kotlin UI, navigation, lifecycle, local persistence and Android integrations.
- Native OPAQUE authentication that remains wire-compatible with the existing SKY server.
- Native MLS that interoperates with the current RFC 9420/ts-mls implementation and uses the existing registered device identity for KeyPackage attestation.
- Native API/WebSocket transport using AndroidKeyStore signatures.
- Verified, lossless migration of the current installed user's account material, MLS state, history and queued drafts.
- Stable application ID and persistent signing certificate for in-place upgrades.

Do not switch the launcher activity, uninstall the existing app, clear application data, delete keys, reset MLS state, or publish an intermediate WebView APK as the native deliverable.

## Build

The legacy APK workflow now refuses rebuilds. The 1.4.4 artifact is preserved; native builds must come from the separate `native-android/` project and its own workflow.
