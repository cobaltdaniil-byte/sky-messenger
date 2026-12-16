# SKY Android Keystore POC

This remains an isolated native-key proof of concept, not the SKY Messenger product APK.

## Preserve the existing POC identity

The earlier Capacitor bridge APK #54 uses package ID `com.sky.messenger.keystorepoc.bridge`. The later artifact #55 was built on a different ephemeral GitHub runner and has a different debug signing certificate, so Android cannot install #55 as an in-place update over #54. **Do not uninstall POC #54 or try to install artifact #55 over it** if its saved test identity must be preserved.

The strict Delete proof build uses a fresh package ID, `com.sky.messenger.keystorepoc.deleteproof`, and launcher label **SKY Delete Proof**. It installs alongside POC #54, without replacing its package data or AndroidKeyStore UID. Generate a fresh test identity inside SKY Delete Proof before running the Delete test; this proof exercises the same scoped Kotlin AndroidKeyStore implementation and exact error-code contract but uses a new, isolated test identity.

## Build the Capacitor WebView POC

Requirements:

- Node.js 24+
- JDK 21
- Android SDK Platform 37 and Build Tools 37.0.0
- Gradle 9.8.2

From the repository root:

```bash
cd android-poc
npm install --ignore-scripts --no-audit --no-fund
rm -rf www
mkdir -p www/capacitor-core app/src/main/assets/public
cp -R web/. www/
cp -R node_modules/@capacitor/core/dist/. www/capacitor-core/
npm run build:web-types
rm -rf app/src/main/assets/public
mkdir -p app/src/main/assets/public
cp -R www/. app/src/main/assets/public/
gradle --no-daemon :app:assembleDebug
```

The generated APK is `app/build/outputs/apk/debug/app-debug.apk`.

GitHub Actions runs this build when a file inside `android-poc/`, the Android workflow, or the TypeScript Capacitor bridge adapter changes on `feature/account-registration`. It also retains `workflow_dispatch`. Ordinary application/PWA changes do not trigger this Android build. The resulting 14-day artifact is `sky-android-keystore-poc-debug-apk`.

## What the WebView POC exercises

The local HTML/JavaScript is bundled into Android assets; it does not load executable application code from a remote site and makes no HTTP/Worker requests.

The page imports the compiled TypeScript `createCapacitorNativeMlsKeyBridge` adapter and the locally bundled Capacitor core runtime, then calls the registered Kotlin plugin `SkyNativeMlsKey`.

- Generate creates a native Ed25519 AndroidKeyStore identity, stores only the opaque handle and public key in test-only WebView `localStorage`, signs a domain-separated device-registration challenge through the plugin, and verifies the signature in WebView WebCrypto.
- Restore reloads that saved handle, performs another native signature and verifies it in WebView, inspects the actual KeyInfo security level, and checks that another account scope is rejected.
- Delete removes the exact account/device-scoped AndroidKeyStore alias, then requires both a follow-up native `sign()` and `inspect()` to reject with the exact code `native_key_handle_missing_or_unavailable`. Any successful call or unrelated error fails the check; only after both expected failures does it remove the test-only `localStorage` record.

The test-only WebView storage contains no private-key bytes or native KeyStore aliases. The product path must continue to store the opaque handle inside the existing account-master-key encrypted device record in IndexedDB.

## Physical Delete/missing-handle verification

Use the isolated Capacitor POC APK on the Samsung Galaxy S24 FE after a test identity has been generated and saved. Press **3. Delete test identity**. A valid SUCCESS report must include:

- `Native sign rejected after deletion: YES`
- `Native inspect rejected after deletion: YES`
- `Expected native error code: native_key_handle_missing_or_unavailable`
- `Saved opaque handle removed: YES`

The WebView test clears its local test record only after both native calls reject with the exact missing-handle code. A generic exception, wrong-scope failure or successful sign/inspect is a failed proof; use **Copy diagnostics** and do not treat it as successful deletion. This flow is local-only and sends no Worker/HTTP request.

## Current proof boundary

- Physical Samsung Galaxy S24 FE generation and restore after force-stop plus full-device reboot have passed in the earlier standalone native harness, as reported by the user.
- This Capacitor WebView build is the next bridge-integration test. It does not by itself prove a live Worker registration, Android↔PWA MLS KeyPackage/Commit/Welcome interoperability, or product release readiness.
- The root PWA package, active browser device manager, production Worker/D1, secrets, DNS and `main` are not modified by this isolated POC.
- Do not create the product APK until the ROADMAP web preparation, full web validation, security/reliability review and closed web testing gates are complete.