# SKY Android application

This is the installable Android client for SKY, not a PWA shortcut.

## App contents

- Application ID: `com.sky.messenger.app`; minimum Android API 33.
- The APK contains the exact production client built from this repository. HTML, JavaScript, CSS, icons and static assets are stored inside the APK; starting the app does not download the website's JavaScript.
- The local app content uses the HTTPS origin `https://msg.cobaltinc.ru`. Existing same-origin `/api` requests, authentication cookies and the WebSocket keep using the SKY server.
- The native Kotlin `SkyNativeMlsKey` plugin keeps the device-signing private key in AndroidKeyStore. Only the opaque key handle, public key and signatures cross the WebView bridge.
- The native Kotlin `SkyAudioRoute` plugin switches calls between the earpiece and the loudspeaker.
- Firebase Cloud Messaging is initialized natively from the four public `SKY_FIREBASE_*` GitHub Actions Variables. The native service receives data-only message pushes, displays Android system notifications, and opens the intended chat when tapped. FCM tokens are registered through the authenticated VDS API and stored encrypted per device.
- Android 13+ system notification permission is requested from Settings → Notifications. Firebase client values are not secrets; the service-account private key remains on the VDS only.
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

For a local FCM-enabled build, export `SKY_FIREBASE_APP_ID`, `SKY_FIREBASE_API_KEY`, `SKY_FIREBASE_PROJECT_ID` and `SKY_FIREBASE_SENDER_ID` from Firebase Project settings. With JDK 21, Android SDK 37 / Build Tools 37.0.0, and Gradle 9.8.2:

```bash
gradle --no-daemon -p android-app :app:assembleDebug
```

APK output:

`android-app/app/build/outputs/apk/debug/app-debug.apk`

GitHub Actions uploads the artifact `sky-messenger-android-apk` for 14 days.

The initial artifact is debug-signed for device testing. A stable update/release signature needs a persistent keystore managed outside the repository; no signing key is committed to source control.
