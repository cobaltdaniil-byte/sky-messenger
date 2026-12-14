# SKY Android application

This is the installable Android client for SKY, not a PWA shortcut.

## App contents

- Application ID: `com.sky.messenger.app`; minimum Android API 33.
- The APK contains the exact production client built from this repository. HTML, JavaScript, CSS, icons and static assets are stored inside the APK; starting the app does not download the website's JavaScript.
- The local app content uses the HTTPS origin `https://msg.cobaltinc.ru`. Existing same-origin `/api` requests, authentication cookies and the WebSocket keep using the SKY server.
- The native Kotlin `SkyNativeMlsKey` plugin keeps the device-signing private key in AndroidKeyStore. Only the opaque key handle, public key and signatures cross the WebView bridge.
- The native Kotlin `SkyAudioRoute` plugin switches calls between the earpiece and the loudspeaker.
- The native Kotlin `SkyDiagnostics` plugin stores a private, rotating JSONL journal independently of WebView and MLS; Android settings can export the full report.
- Camera and microphone permissions support the existing WebRTC voice/video calls.
- The website PWA install prompt and service-worker registration are disabled inside the Android application. The website/iPhone PWA code path remains unchanged.

The UI is bundled locally; internet access is still required for account authentication, messaging, MLS synchronization, call signaling and other server-backed functions.

## Build

From the repository root:

```bash
npm install --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
npm run build
node android-app/scripts/prepare-web-assets.mjs
```

With JDK 21, Android SDK 37 / Build Tools 37.0.0, and Gradle 9.8.2:

```bash
gradle --no-daemon -p android-app :app:assembleDebug
```

APK output:

`android-app/app/build/outputs/apk/debug/app-debug.apk`

GitHub Actions uploads the artifact `sky-messenger-android-apk` for 14 days.

The initial artifact is debug-signed for device testing. A stable update/release signature needs a persistent keystore managed outside the repository; no signing key is committed to source control.


## Signed in-place Android updates

- Release identity is `com.sky.messenger.app`; debug builds retain the separate `.icetest4` suffix.
- Android release version is currently `2.0.4` (versionCode `204`).
- The release workflow retrieves the existing `sky-release.jks` and its protected settings from `/etc/sky-messenger/android-signing/` on the verified VDS. The signing key is not stored in the repository or on the user's PC.
- The workflow verifies the certificate fingerprint against the previous signed SKY release and fails closed if that original key is missing. It must never generate a replacement signing key for an update build.
- The release APK includes `android-native.css`; the browser/PWA source HTML does not load it.
- Output artifact: `sky-messenger-android-release-apk`, with SHA-256 checksum.
