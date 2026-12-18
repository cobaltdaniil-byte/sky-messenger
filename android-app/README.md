# SKY Android application

The Android client is being migrated to a fully native Kotlin application.

## Native target

- Application ID remains `com.sky.messenger.app`.
- Minimum Android API: 33. Target/compile SDK: 37.
- Native Android Activity and Android platform APIs; no WebView, Capacitor bridge, or bundled PWA runtime.
- Existing Android Keystore identity, SQLCipher files and legacy MLS history are preserved for read-only compatibility only. Normal Cloud Chats do not initialize MLS storage, publish KeyPackages, or wait for Welcome/Commit.
- Network requests are made by a native HTTPS client with Android's platform TLS validation.
- Release signing remains tied to the existing protected SKY signing certificate. A replacement key must never be generated for an in-place update.

## Current migration status — 18 December 2026

The native Kotlin application now has an implemented Cloud Chat path for existing direct and group conversations:

- Loads cloud-message encryption configuration from the deployed SKY VDS.
- Encrypts each message before the request using AES-256-GCM and wraps the data key for the VDS with RSA-OAEP/SHA-256.
- Sends only the encrypted envelope through the authenticated HTTPS API.
- Loads server-synchronized history and read/delivery receipt counts.
- Reads old authenticated local SQLCipher history only when the legacy database already exists; it does not initialize, reset or delete that store as part of opening a cloud conversation.

Cloud Chats are not end-to-end encrypted: the VDS owns the RSA private key and decrypts message content for synchronization between devices. The app must not describe this as E2EE or a Secret Chat.

This source integration is not yet validated on the Samsung Galaxy S24 FE. Current native CI must complete successfully before the new path is considered compile/test verified. Native group creation and membership management, stories, bots, live invalidation updates, push-notification registration, and WebRTC call UI now exist in Kotlin. CI compilation and live two-device/device validation are still required; FCM also requires the registered Firebase project configuration.

Do not distribute this build as an update to the user's installed messenger. Do not create a release APK until CI, physical-device smoke tests and in-place signature/data-preservation checks have passed. The signed release APK remains stage 23 and must remain the last step.


## Build

With JDK 21, Android SDK 37 / Build Tools 37.0.0, and Gradle 9.8.2:

```bash
gradle --no-daemon -p android-app :app:assembleDebug
```

Debug builds retain the separate `.icetest4` application ID suffix. Release builds must continue to use the original protected signing identity and a versionCode higher than the installed release.

## Migration plan

See `docs/NATIVE_ANDROID_MIGRATION.md` for the staged Kotlin migration and release gates.
