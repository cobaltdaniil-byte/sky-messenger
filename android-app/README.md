# SKY Android — closed test application

This is an installable Android application, separate from the PWA shortcut.

- Application ID: `com.sky.messenger.app`; minimum Android API 33.
- The APK opens the SKY client from `https://msg.cobaltinc.ru` inside a Capacitor Android WebView. The loaded page stays on the same HTTPS origin as the service, preserving same-origin authentication cookies, API requests and the live WebSocket.
- The Android package registers the tested Kotlin AndroidKeyStore plugin (`SkyNativeMlsKey`) and native communication audio route plugin (`SkyAudioRoute`). The existing client uses native device signing only inside this Android application; normal browsers keep the software-key path.
- Internet access is required. This first phone-test build is not an offline client and is not a Play Store release.
- Microphone and camera permissions are declared for WebRTC calls. Android asks when the WebView requests media.
- The package has its own application ID and does not replace the earlier Keystore POC apps or their saved test identities.

Build: `.github/workflows/android-product-apk.yml`; artifact: `sky-messenger-android-test-apk`.
