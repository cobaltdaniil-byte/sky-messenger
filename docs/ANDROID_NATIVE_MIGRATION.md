# SKY Android native migration

**Hard freeze:** SKY 1.4.4 is the last legacy Capacitor/WebView artifact. It is frozen and must not be modified, rebuilt, repackaged, updated or distributed again. The existing APK artifact and the user's installed copy remain untouched. All new Android development takes place in the separate `native-android/` project.

This migration replaces the Android client UI and application runtime with a native Kotlin Android application. The browser/PWA client is a separate product surface and must not be changed as part of this work.

## Scope lock

- New product code may be added only under `native-android/**`.
- Treat the entire legacy `android-app/**` tree as frozen. Do not edit or rebuild it.
- Treat the existing browser/PWA sources (`src/**`, `package.json`, lockfiles), desktop client, backend, database schema, Workers, VDS and production configuration as frozen and out of scope.
- Do not modify the browser/PWA frontend, desktop client, Worker, VDS, production server, database schema, server routes, DNS or secrets.
- Preserve the installed package identity `com.sky.messenger.app.multi` and the existing persistent APK signing certificate.
- Do not uninstall the current app, clear app data, replace device identity, delete AndroidKeyStore aliases, reset MLS groups, or discard queued drafts during migration.
- Do not publish an intermediate WebView build as the native deliverable.
- Do not install or offer a native replacement APK until the native release gates and lossless user-data migration are verified. The current 1.4.4 installation must remain available and unchanged during development.
- The legacy APK workflow is disabled for automatic pushes and refuses manual rebuilds.
- Do not switch the launch activity until native authentication, identity, chats and MLS flows have passed interop tests and a migration path for existing local data has been verified.

## Frozen legacy application (do not change)

- `android-app/**` and the existing 1.4.4 APK are frozen. No further source edits, rebuilds or repackaging are permitted for the legacy app.
- `.github/workflows/android-product-apk.yml` has been converted into a guard workflow that refuses to rebuild the legacy WebView package.
- The user may keep 1.4.4 installed. Do not ask them to uninstall it, clear its storage or test another legacy build.

## Current state (verified in source)

- `MainActivity` extends Capacitor `BridgeActivity`.
- The APK build compiles the TypeScript/Vite client, copies `dist/**` into `android-app/app/src/main/assets/public`, then loads those assets in the Capacitor WebView.
- Android already contains Kotlin code for an account/device-scoped, non-exportable Ed25519 key in AndroidKeyStore and native audio routing. Those features do not make the main app UI native.
- The APK therefore is a hybrid application, not a fully native Android client.

## Product architecture decision: Android first, web later

The first product deliverable is the standalone native Android messenger. The web client is a later, separate client that pairs with an already authenticated Android account through a QR code, following the Telegram Web device-linking model.

The intended user flow is:

1. The user opens SKY Web on a desktop browser; it displays a short-lived pairing QR code.
2. In the native Android app, the user opens **Устройства → Подключить устройство** and scans the QR code.
3. Android shows the requested device/session details and asks the user to approve or reject the pairing.
4. After approval, the server issues a separate web-device session bound to that browser/device. It must not copy the Android session cookie or device private key.
5. The web client receives only the account/device permissions and encrypted data required for its own authorized session. MLS device membership and Welcome/Commit synchronization are completed through the established secure protocol, never by copying plaintext secrets from Android.
6. The user can review and revoke that web session from native **Устройства** settings.

Pairing requirements: one-time nonce, short expiry, server-side consumed state, explicit confirmation on Android, HTTPS-only transport, replay protection, device/session metadata, revocation, and no password or recovery phrase in the QR payload. The QR must contain an opaque, short-lived pairing token only.

**Sequencing:** native Android is built and validated first. Web QR pairing and the separate web client are explicitly later work. Do not modify the existing browser/PWA implementation while implementing the native Android client.

## New project boundary

The new product is a separate Android Studio/Gradle project under `native-android/`. It must not depend on Capacitor, React Native, WebView, Vite, the browser bundle or web-origin runtime code. Use Kotlin and native Android APIs for the app UI and lifecycle. The package ID and signing certificate are reserved to remain compatible with the user's existing installation (`com.sky.messenger.app.multi` and the verified persistent signer), so a future native release can replace 1.4.4 as an in-place update only after migration is proven. Until then, do not install it over the legacy app.

## Target architecture

1. **Native presentation:** Kotlin Android activities, fragments or Jetpack Compose screens; native navigation, lifecycle, accessibility, keyboard handling, notifications and Android permissions. No WebView as the primary app UI.
2. **Native application layer:** repositories, ViewModels/use-cases, structured error reporting, background synchronization and durable local storage.
3. **Native authentication:** OPAQUE client implemented through the audited `opaque-ke` Rust implementation with an Android JNI/UniFFI boundary. It must use the same protocol suite and wire formats as the existing server; no password-only REST shortcut.
4. **Native MLS:** RFC 9420 implementation with byte-level interoperability against the existing SKY `ts-mls` client. Keep the existing device identity, KeyPackage attestation, Welcome, Commit, replay protection and encrypted state semantics. Do not select a library until its signing model can use the existing non-exportable AndroidKeyStore identity without weakening server validation.
5. **Native transport:** HTTPS API and WebSocket clients using the existing server contract. Server changes are out of scope. Device-signed request proofs must be generated by Kotlin using the existing account/device-scoped AndroidKeyStore key.
6. **Native persistence and migration:** encrypt MLS state, KeyPackage bundles, account envelopes, recovery material and queued drafts at rest. Design a read-only, one-time import from the frozen 1.4.4 app data during a future in-place update; do not edit the legacy app to add an export feature. Never reset or silently replace identity/key material.
7. **Native calling and media:** Android-native audio routing, microphone/camera lifecycle, foreground call handling, push notifications and call UI.
8. **Later web client:** separate browser application paired through an explicit QR-based device authorization flow; it must never be embedded back into Android as a WebView.

## Verified native foundation added

- `NativeDeviceIdentitySigner` exposes only public key and signature operations over the existing AndroidKeyStore key. It does not export private-key bytes.
- `NativeDeviceRequestSigner` creates the same `SKY-DEVICE-REQUEST-v1` signed request payload as `src/device-identity.ts`, so native Kotlin API services can authenticate without a JavaScript bridge.

These classes were committed before the hard freeze and remain part of the frozen legacy tree. Treat them as reference material only; copy/reimplement only what is needed under `native-android/`. Do not modify the legacy tree.

## Migration gates

| Gate | Required evidence before proceeding |
| --- | --- |
| Native build base | Android Kotlin code builds; existing package ID and signing certificate are unchanged. |
| Native device identity | Generate/restore/sign/verify through AndroidKeyStore; signed request proof matches the existing server contract. |
| Authentication | Registration, login, logout and recovery work using native OPAQUE; server-side interoperability tests pass. |
| MLS identity | KeyPackage signature and device attestation are accepted by the existing server using the same registered device identity. |
| MLS interoperability | Kotlin client joins and exchanges KeyPackages, Welcome, Commit and application messages with the existing `ts-mls` implementation. |
| Conversations | Personal and group chat history, delivery, retries, drafts, receipts, membership and device-rejoin flows pass end-to-end tests. |
| Android integration | Notifications, Android lifecycle, camera/microphone, voice/video calls and settings work natively. |
| Data migration | Existing installed user's account, device key handle, MLS state, history and queued drafts are preserved after upgrade. |
| Store release | Release-signed APK is non-debuggable, has stable package identity, store metadata, privacy policy and all required UGC moderation/report/block controls. Run a full RuStore pre-submission checklist. |
| Later web pairing | A distinct web client pairs only by short-lived QR approval from Android, with independent session/device identity, revocation and replay protection. |

**Release rule:** an APK build succeeding is not proof of a native client. The native app is not ready for RuStore or replacement of the current installed app until all applicable gates pass. No code change in `android-app/**` or the legacy web client is part of this migration.
