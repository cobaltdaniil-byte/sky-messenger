# SKY native Android application

This is the **new, separate native Android project**. It is the only place where new Android product code is allowed.

## Non-negotiable boundaries

- The frozen SKY 1.4.4 Capacitor/WebView app in `android-app/` must not be modified, rebuilt or repackaged.
- Product screens, navigation, authentication and chat UI must remain native Kotlin/Jetpack Compose. Do not use Capacitor, React Native, Vite, the browser frontend or remote web assets. The MLS protocol engine currently runs from a locally bundled JavaScript build in an invisible internal Android WebView; it is not the product UI and does not load the browser app. Replacing this internal bridge with a fully native MLS engine remains a separate engineering milestone.
- No changes to the existing browser/PWA, desktop client, Workers, VDS, API server, database schema or production settings.
- Android is the primary product client. The later browser client is a separate product surface that must pair by short-lived QR authorization explicitly approved in Android.
- The current installed 1.4.4 app must remain installed and untouched while native work is incomplete.

## Android update identity

The future native release reserves the same Android application ID and existing persistent signing certificate as the installed app so that a verified release can update it in place. The initial native alpha has versionCode 1000, but **must not be installed over 1.4.4** until authentication, MLS, chat E2E and lossless user-data migration gates pass.

## Product plan

The full product specification, mandatory encryption rules, first chat-and-audio-call milestone, and 23-step delivery roadmap are in [PRODUCT_PLAN.md](PRODUCT_PLAN.md). This plan is the source of truth for native Android scope and acceptance criteria.

## Current implementation

- Standalone Kotlin Android Gradle project.
- Native Jetpack Compose launcher/activity and app navigation shell.
- AndroidKeyStore device-scoped Ed25519 signing implementation.
- Native request-proof generator using the same signed-request payload as SKY's existing device API contract.
- Native Rust/JNI OPAQUE client using the same Ristretto255 + TripleDH/Ristretto255/SHA-512 ciphersuite and memory-constrained Argon2id parameters as `@serenity-kit/opaque` 1.1.0.
- Native OkHttp HTTPS transport with redirects disabled, strict `__Host-sky_session` cookie policy and AndroidKeyStore-encrypted session persistence.
- Native adapter for the deployed status, registration, login, current-account and logout API contracts.
- Native MLS runtime adapter with Welcome intake, inbox/history synchronization, encrypted send queue, durable outbox flush and exact-packet retry after ambiguous delivery.
- Native Compose messenger screens with premium profile header/Sky ID, icon navigation, direct/group/bot filters, organized Settings, in-chat diagnostics and protected-sync retry.
- Constant-time verifier for the independently pinned OPAQUE server static public key.
- Unit tests for signed request proof compatibility and validation.

The native screen and local message pipeline are now implemented far enough to compile and pass current automated tests. The message path is still **not accepted as end-to-end complete** until two physical devices verify direct send/receive, Welcome/rejoin, decrypted history after restart and delivery/read receipts. Calls, full device management, settings persistence, push delivery and QR web pairing remain separate gates.

## Build

The dedicated workflow is [Build SKY native Android app](../.github/workflows/android-native-apk.yml). It runs Rust OPAQUE smoke tests, cross-compiles the JNI library for Android arm64-v8a with the Android NDK, runs Kotlin unit tests, checks the package ID and persistent signer, and verifies that the APK contains the native OPAQUE library but not the legacy WebView bundle.

The artifact is for engineering verification only. Do not distribute or install it as a user update until the migration gates are complete.
