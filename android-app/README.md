# SKY Android application

The Android client is being migrated to a fully native Kotlin application.

## Native target

- Application ID remains `com.sky.messenger.app`.
- Minimum Android API: 33. Target/compile SDK: 37.
- Native Android Activity and Android platform APIs; no WebView, Capacitor bridge, or bundled PWA runtime.
- Existing Android Keystore device-signing implementation and opaque MLS key-handle codec remain in Kotlin.
- Network requests are made by a native HTTPS client with Android's platform TLS validation.
- Release signing remains tied to the existing protected SKY signing certificate. A replacement key must never be generated for an in-place update.

## Current migration status

The native launcher and server health check are the first foundation step only. It is **not yet a usable messenger**. OPAQUE registration/login, encrypted local storage, MLS state and message processing, native chat screens, calls, and notifications still require migration and interoperability testing.

Do not distribute this foundation build as an update to the user's installed messenger. Do not increment the release version or build a release APK until the native authentication and MLS paths and the data migration path have passed their acceptance tests.

## Build

With JDK 21, Android SDK 37 / Build Tools 37.0.0, and Gradle 9.8.2:

```bash
gradle --no-daemon -p android-app :app:assembleDebug
```

Debug builds retain the separate `.icetest4` application ID suffix. Release builds must continue to use the original protected signing identity and a versionCode higher than the installed release.

## Migration plan

See `docs/NATIVE_ANDROID_MIGRATION.md` for the staged Kotlin migration and release gates.
