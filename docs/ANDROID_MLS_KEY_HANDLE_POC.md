# Android MLS device-key POC contract

**Status:** The standalone native AndroidKeyStore POC has passed generate/sign and force-stop/relaunch restore on one physical Samsung Galaxy S24 FE; full-device-reboot restore is user-reported for the standalone harness. The isolated Capacitor WebView → Kotlin → AndroidKeyStore POC build #54 has now also passed on-device Generate and Restore (same handle prefix after app relaunch), based on user-reported results. Product client integration, actual Worker registration, and Android↔browser MLS interoperability remain incomplete.  
**Date:** 8 December 2026.

## Scope of the first Android native-key integration

The POC targets one long-lived key only: the Ed25519 device identity signing key registered with the SKY Worker.

That key signs the domain-separated device-registration challenge and is reused by the MLS client as its credential signing key. It is the persistent device identity key with a clear benefit from non-exportable Android Keystore storage.

MLS X25519/HPKE keys are intentionally **not** turned into native handles in this first integration:

- `PrivateKeyPackage.initPrivateKey` and `hpkePrivateKey` are one-time KeyPackage private material. The current ts-mls package serializes them and the SKY vault encrypts the serialized package using the account master key.
- `ts-mls@2.0.0` derives multiple transient X25519 key pairs from MLS tree/epoch secrets via `deriveKeyPair(ikm)` and serializes private-path key material as part of ClientState. These are group/epoch secrets, not the long-lived device identity key.
- The generic HPKE `generateKeyPair` method is also used for transient sender encapsulation. A blanket native-Keystore override would mix one-time persisted KeyPackage generation with temporary HPKE operations and could create unmanaged Keystore aliases.
- Therefore the current Android POC leaves the pinned HPKE provider and MLS ciphersuite unchanged. HPKE private state remains protected at rest by the existing account-master-key encrypted vault and is available in process memory only when needed by MLS.

A future native X25519 KEM can be reconsidered only with a precise lifecycle design covering generation, deterministic MLS derivation, sender encapsulation, deletion and restart. It is not a prerequisite for the current Android device-identity POC.

## Opaque device-key handle format

`src/client/mls-native-key-handles.ts` defines a fixed-width, versioned 39-byte token:

| Offset | Length | Meaning |
|---|---:|---|
| 0 | 6 | `SKYKH` magic plus format version 1 |
| 6 | 1 | Purpose code 1: Ed25519 device signing |
| 7 | 32 | Random native handle ID |

The handle is not a private key and not a KeyStore alias. The Kotlin bridge maps the random ID to its internal Android Keystore alias and checks the account/device binding for every operation. Unknown purpose/version codes, raw private-key bytes, all-zero IDs and non-canonical IDs fail closed.

## Encrypted device record compatibility

The outer AES-GCM `EncryptedEnvelope` remains version 1.

Inside that envelope:
- Existing plaintext device-key record v1 remains unchanged and readable for software Ed25519 keys (32 or 48 private-key bytes).
- New plaintext record v2 uses `keyFormat: "native-handle"` and stores the 39-byte opaque handle plus the public key and account/device IDs.
- The decrypted record format is used to choose the provider. Legacy software records continue to use the standard ts-mls provider. A native-handle record requires the native bridge.
- The normal browser/PWA manager rejects a native-handle record. It never feeds the handle bytes to WebCrypto as if they were a private key.
- New Android device registrations prefer native handles. A failed/missing native handle never silently generates a replacement identity.

## Current code and test boundary

- `createNativeDeviceRegistrationManager` uses the scoped native Ed25519 signature provider after the device ID is known.
- The current client challenge/register sequence is tested against `verifyDeviceRegistration`, which verifies the same `SKY-DEVICE-REGISTRATION-v1` payload used by the Worker.
- The test fake stores a non-exportable WebCrypto Ed25519 key behind an in-memory handle map and intentionally reports `securityLevel: "software"`. It is only a deterministic bridge fixture, not evidence that Android Keystore or hardware backing works.
- The native provider is only used when explicitly created; the existing browser device-registration manager remains software-only and fails closed on native handles.

## Remaining proof gates

1. Implement a local Kotlin Android Keystore plugin for Ed25519 key generation, signing, inspection, deletion and durable handle mapping. **Source, isolated Capacitor APK build, and physical-device Generate/Restore bridge execution on Samsung S24 FE are complete**. Physical Delete/missing-handle fail-closed behaviour remains to be checked.
2. On representative physical devices, record the actual KeyMint security level/attestation. Never describe a software-backed key as hardware-backed. Devices without the agreed protection level must show an explicit reduced-protection state or fail closed.
3. Physical Samsung Galaxy S24 FE persistence after both force-stop/relaunch and full device reboot has passed, based on the user's on-device report. Restore returned SUCCESS with the same saved identity, signature verification, `trusted-environment` / hardware-backed status, private-key bytes exported: NO, and rejection of a different account scope. Missing/revoked handle, logout and re-registration cases remain to be tested. No silent identity replacement.
4. The minimal Capacitor local-asset shell and isolated WebView bridge POC have been built successfully in `android-poc/`. Physical-device WebView lifecycle and operation checks remain to be run.
5. Run full Android-to-web and web-to-Android MLS interoperability with the existing ciphersuite and standard HPKE provider. **Node-level signature-provider interoperability is now covered** by `test/mls-two-device-handshake.test.mjs` and PR CI #739: a software-backed fake native-handle participant and a browser participant exchanged KeyPackage, Commit/Welcome and bidirectional application messages. This does not complete the physical Android↔browser gate.
6. Confirm that encrypted device-key record v1 continues to restore on browsers and that v2 is accepted only by the native provider.
7. Do not generate the product APK until the web PWA is validated and the Android key-storage POC passes.

## Automated fail-closed and MLS provider interoperability checkpoint — 8 December 2026

- Test-only commit `62d8ab8c0a515a206c7de1db620e518e8c31ac96` adds a missing-native-handle recovery test to `test/mls-native-device-registration.test.mjs`. After the fake native key is deleted, restoring from the encrypted device record rejects with `native_key_handle_missing_or_wrong_scope`; it does not silently generate a replacement identity, sign again or submit another device-registration request. PR CI #738 (`48077552078`) passed **214/214 tests**.
- Test-only commit `6154ec8aaf4550f8c02033383f0e5a7c44ee2536` adds `native Ed25519 handle and browser software device interoperate through MLS Welcome and bidirectional messages` to `test/mls-two-device-handshake.test.mjs`. The test uses the current `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519` ciphersuite, keeps the standard HPKE provider unchanged, and verifies KeyPackage creation, Commit/targeted Welcome, browser join, and application messages in both directions. PR CI #739 (`48078262057`) passed **215/215 tests**.
- The native-side bridge is an in-memory WebCrypto test fixture and deliberately reports `securityLevel: software` and `hardwareBacked: false`. This is evidence for Node-level provider/protocol compatibility only. It is not physical AndroidKeyStore/Capacitor verification, Android hardware attestation, a Worker registration from Android, or proof of a real Android↔browser product deployment.
- Physical Delete/missing-handle fail-closed behaviour on the existing isolated APK and physical Android↔browser MLS interoperability remain open. Product device-registration integration is also not wired to the native provider and remains a separate security-sensitive change.

## Strict Delete/missing-handle proof and APK #55 — 8 December 2026

- The isolated WebView POC Delete action was strengthened in commit `a707823c4ebea430cf9c764fbdcbbd7a43d5f5df`. After `bridge.delete()`, it now requires both `bridge.sign()` and `bridge.inspect()` to reject with the exact Capacitor native error code `native_key_handle_missing_or_unavailable`. Success, generic errors, wrong-scope errors and any other code fail the proof. The test-only localStorage record is removed only after both expected failures.
- Android POC build #55 (`48080124773`) passed Node 24 asset preparation, JDK 21, Android SDK 37.0, Gradle 9.8.2, Kotlin compilation and `:app:assembleDebug`. Artifact `sky-android-keystore-poc-debug-apk`, ID `16176766808`, archive size 3,808,826 bytes, ZIP SHA-256 `d0df3ffeb6bba0742206e7b583728acfedf58cbae7a685cad0a31ac917276e98`, expiry 22 December 2026 14:23:10 UTC.
- PR CI #741 (`48080139043`) on the same source SHA passed **215/215 tests**; Node missing-handle test `ok 150` and native-provider/browser MLS interop test `ok 195` passed. Full local Worker+D1, OPAQUE, MLS and Chromium PWA E2E also passed.
- **Physical Delete test has not yet been executed or reported by the owner.** Install/update the isolated POC #55 on Samsung Galaxy S24 FE, create/save a test identity, press Delete, and copy diagnostics. Success requires exact error code and both sign/inspect rejection fields. A generic failure is not a pass.
- This artifact is an isolated debug POC only. It does not connect to Worker, does not alter production account keys, and is not the product APK. Physical Android↔browser MLS interoperability and separately approved product integration remain open.

## Signing-certificate compatibility and side-by-side Delete Proof APK #56 — 8 December 2026

- APK #54 (artifact `16164445555`, package `com.sky.messenger.keystorepoc.bridge`) and APK #55 (artifact `16176766808`, same package ID) were downloaded and their APK v2 signing certificates compared. Certificate SHA-256 values differ: #54 `3d2e87b70b28bf76712b257233c2f959d286325f82fbbfa9a3d33d951b851dbe`, #55 `ffed96a83c991c92c404ec9b9f7d0a85580a047722cb0b5e6bb5e63a12f95f9c`. Therefore #55 cannot be installed as an in-place update over #54. Do not uninstall #54 to install #55 if its app data and test identity must be preserved.
- A side-by-side proof app was created in commit `6289e78414c5ff0d9410bfaae9c160dacf1c82da`: application ID `com.sky.messenger.keystorepoc.deleteproof`, app label **SKY Delete Proof**, version `0.1.0`. It has its own package UID, localStorage and AndroidKeyStore namespace. Leave #54 installed; install this package separately and generate a fresh test identity inside SKY Delete Proof before deletion.
- Build #56 (`48081800642`) completed **SUCCESS**: Gradle `:app:assembleDebug`, Kotlin compilation and artifact upload all passed. Artifact ID `16176433054`, size 3,808,838 bytes, SHA-256 `62700974a131b2ab9e46f8e99948bc84a143faf94fa721c7a25258d1ea45be7f`, expires 22 December 2026 14:31:25 UTC.
- PR CI #743 (`48081818097`) on the same source commit passed **215/215 tests**, 0 failures; Node fail-closed and provider interoperability tests, Worker+D1 and Chromium PWA E2E passed.
- **Physical Delete test has not yet been executed or reported by the owner.** Install SKY Delete Proof alongside #54, create/save a new identity within it, press **3. Delete test identity**, then **Copy diagnostics**. A pass requires sign and inspect both rejected with `native_key_handle_missing_or_unavailable` and the saved local handle removed.

## Pinned source facts

- `ts-mls@2.0.0` PrivateKeyPackage fields and generation: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/keyPackage.ts
- `ts-mls@2.0.0` ClientState private path and signature key: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/clientState.ts and https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/privateKeyPath.ts
- MLS HPKE derivation in the current package: https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/createMessage.ts and https://github.com/LukaJCB/ts-mls/blob/v2.0.0/src/createCommit.ts
- Android Keystore/KeyMint: https://source.android.com/docs/security/features/keystore
- Capacitor native plugins: https://capacitorjs.com/docs/plugins


## Standalone Kotlin AndroidKeyStore harness — source checkpoint

A standalone, non-product Android POC is maintained under `android-poc/`. It is not the `android/` product project and does not change the production web path. The current isolated test APK includes the Capacitor 9 runtime and a Kotlin native plugin solely to exercise the JavaScript-to-AndroidKeyStore bridge. The manifest includes the Internet permission required by Capacitor's local WebView runtime, but the bundled test page sends no HTTP/Worker requests and cleartext traffic is disabled.

- SkyDeviceSigningKeyStore.kt implements Ed25519 generate/sign/verify/public-key/inspect/delete around the AndroidKeyStore provider. It uses the Android CTS-compatible EC + ECGenParameterSpec("ed25519") + DIGEST_NONE flow, then reloads the private key by alias before returning the handle.
- The alias is derived locally from account ID, device ID and the random 32-byte handle ID. The alias and private-key bytes are not returned; only the 39-byte opaque handle and public key cross the TypeScript/native contract.
- KeyInfo is obtained from the AndroidKeyStore KeyFactory and maps only TRUSTED_ENVIRONMENT or STRONGBOX to hardware-backed. Software/unknown levels are reported as not hardware-backed.
- `NativeMlsKeyHandleCodec.kt` implements the exact 39-byte `SKYKH` + version + purpose + 32-byte-ID encoding used by `src/client/mls-native-key-handles.ts`. The earlier standalone harness persisted that handle and passed the physical-device generation/restore checks. The current Capacitor shell stores only the opaque handle and public key in test-only WebView `localStorage`; the product path must use the encrypted device record in IndexedDB.
- `SkyNativeMlsKeyPlugin.kt` is registered as `SkyNativeMlsKey` and exports `generateKeyPair`, `sign`, `inspect` and `delete`. It delegates to `SkyDeviceSigningKeyStore`; only JSON-safe handle/public/signature/message/KeyInfo data crosses the WebView boundary. It does not expose a native alias or private-key bytes.
- The local WebView page invokes the Kotlin plugin through Capacitor 9.1.1 and the TypeScript `createCapacitorNativeMlsKeyBridge` adapter. It verifies native signatures through WebView WebCrypto and tests account scope plus deletion. The test page performs no HTTP/Worker calls. Build-time assets are bundled into the APK, not loaded from a remote web site.
- `.github/workflows/android-keystore-poc.yml` builds on changes inside `android-poc/**`, the Android workflow, or `src/client/capacitor-mls-key-bridge.ts` on `feature/account-registration`, and retains `workflow_dispatch`. It uses Node 24, JDK 21, Android SDK 37.0 / Build Tools 37.0.0, Gradle 9.8.2 and AGP 9.4.1. A successful run uploads the isolated debug APK as a 14-day artifact; ordinary root PWA changes do not start an Android build.

**Verification status as of 8 December 2026:** (1) the standalone native-key test APK run #48 (`48034666170`) was installed on one physical Samsung Galaxy S24 FE (user-reported Android 17). Generate reported `trusted-environment`, `hardwareBacked=true`, local signature verification and private-key bytes exported `NO`; Restore passed after force-stop/relaunch and after a full device reboot. (2) The new isolated Capacitor bridge APK run #51 (`48042300541`) built and uploaded successfully from feature commit `816d713514f7d9b5752c3287a7b462dcd4295b33`. Artifact ID `16159536839`, ZIP digest `sha256:169fea46ae3da9ee80559796a71cad6d2186d8d1fa7ffb1fa182dc46edf873ea`; extracted APK size 10,398,644 bytes, SHA-256 `8733a019f1772c203f6c4e842b7d453e00085c40a1fa004250982b9ebc1ea929`. Gradle Kotlin compilation, APK packaging and artifact upload passed. CI #700 (`48042311507`) on the same commit passed **212/212 tests**, TypeScript, migrations, Wrangler dry-run, local Worker+D1 MLS/OPAQUE E2E and Chromium PWA E2E. The new Capacitor WebView APK has not yet been installed or exercised on a physical device; actual Worker HTTP registration, Android↔PWA MLS interoperability and product integration remain unverified.


## Physical Samsung test evidence — 8 December 2026

- Fresh POC APK was built from feature commit `ad7d72a528008972b3dba256e3240c1e16d4f381`, Actions run #48 (`48034666170`), with Gradle compile and artifact upload successful.
- On Samsung Galaxy S24 FE (user-reported Android 17), Generate test identity returned SUCCESS, including alias reload and local device-registration payload signature verification. KeyInfo reported `trusted-environment`, `hardwareBacked=true`; the screen reported private-key bytes exported: NO.
- Restore was repeated after Force stop from Android Settings (not merely backgrounding). It returned the same SUCCESS result. The harness compares restored public key to the saved public key, performs a new local sign/verify operation, calls inspect for KeyInfo and confirms that a different account scope is rejected.
- This proves POC key/handle restoration after app process termination on this device. It does not prove persistence after a full device reboot, actual Worker network registration, or production app integration. Those remain open.


### Full-device-reboot restore evidence — 8 December 2026

- After the force-stop/relaunch restore passed, the user fully rebooted the Samsung Galaxy S24 FE and reran **Restore saved identity and sign**.
- User reports the result was again SUCCESS with the same values: handle/identity restored, Worker registration payload signature verified: YES, Wrong account scope rejected: YES, Security level: `trusted-environment`, Hardware-backed: `true`, Private-key bytes exported: `NO`.
- The current restore implementation reads the opaque handle and public key from test-only SharedPreferences, compares the restored public key to the saved public key, performs a new local registration-payload sign/verify, inspects KeyInfo and verifies that a different account scope is rejected. This evidence therefore covers the POC's alias/key restore after a full device reboot on this device.
- This is not a real Worker HTTP registration, production Capacitor plugin integration, Android product-app validation or proof across other device models.
- The user additionally reported the text `Content null`. It is not emitted by this POC's current MainActivity result formatter; source and meaning are unknown until its exact screen/location is identified.


## Capacitor TypeScript transport adapter checkpoint — 8 December 2026

- Added `src/client/capacitor-mls-key-bridge.ts`, an injected JSON transport adapter from the existing `NativeMlsKeyBridge` interface to the native plugin shape. It encodes bytes as canonical base64url strings and validates scope, handles, key/signature lengths and KeyInfo consistency.
- Added six focused tests. GitHub Actions CI #697 (`48039336632`) on feature commit `86c5dfe2d075bf21f76fd24c2658785001850131` passed **212/212 tests**, TypeScript, migration checks, Wrangler Worker dry-run, local Worker+D1 MLS/OPAQUE E2E and Chromium PWA E2E.
- This adapter is not yet a Capacitor plugin. There is still no Capacitor runtime in the root package, no Kotlin class annotated with `@CapacitorPlugin`, and no WebView JS-to-Kotlin call in the isolated POC. It has not been wired into the active PWA or real device-registration flow.
- Next: implement the Kotlin plugin and a local-only WebView test shell within `android-poc/`, keeping all Capacitor dependencies isolated from the root PWA until the shell/bridge/MLS proof gates are complete. No production APK, Worker registration or production deployment is authorized by this checkpoint.

## Capacitor WebView-to-Kotlin bridge APK build — 8 December 2026

- The isolated `android-poc/` app now includes Capacitor 9.1.1, a locally bundled WebView test page, and the native Kotlin `SkyNativeMlsKeyPlugin` exposing generate/sign/inspect/delete. The page uses the existing TypeScript JSON adapter and verifies native Ed25519 signatures inside WebView WebCrypto.
- Build workflow #51 (`48042300541`) passed from feature commit `816d713514f7d9b5752c3287a7b462dcd4295b33`; Gradle Kotlin compile and `assembleDebug` succeeded. Artifact `16159536839`, digest `sha256:169fea46ae3da9ee80559796a71cad6d2186d8d1fa7ffb1fa182dc46edf873ea`. The APK contains `assets/public/index.html`, `main.js`, `capacitor-core/index.js` and the compiled `js/capacitor-mls-key-bridge.js`.
- The new bridge APK has a separate package ID `com.sky.messenger.keystorepoc.bridge` so it can be installed alongside the earlier standalone APK without replacing its app data.
- CI #700 (`48042311507`) on the same source commit passed 212/212 Node tests and all current TypeScript, migration, Worker dry-run, local Worker+D1 and Chromium PWA checks.
- Next: install this new APK on the Samsung S24 FE and exercise Generate/Restore/Delete through the real JavaScript→Capacitor→Kotlin→AndroidKeyStore path. This build success is not yet proof that the WebView bridge works on device. No actual Worker request, product APK, PWA wiring, production deployment or main-branch change was made.

## Capacitor bridge physical-device evidence — 8 December 2026

- Isolated APK POC #54 was built from feature commit `8c0b1279065faaa3dbbbd52221c435efe66fea8e`; Android Keystore Actions run #54 (`48051519667`) completed SUCCESS and uploaded artifact `16164445555`. Project CI #703 (`48051528138`) also completed SUCCESS.
- The user had previously seen the same JavaScript message because the older app was still installed: Android had not actually updated it. After uninstalling the older app and installing POC #54 cleanly, **Generate test identity returned SUCCESS**.
- After closing/reopening the app, **Restore saved identity and sign returned SUCCESS with the same handle prefix**. The user additionally reported the phone-side test was successful. Treat the exact full-device-reboot scope as user-reported only where explicitly confirmed; do not infer a Worker request from the POC result.
- POC #54 runs the real locally bundled JavaScript → Capacitor → Kotlin plugin → AndroidKeyStore path, signs locally, verifies the signature in WebView, inspects KeyInfo, and checks account-scope rejection. It makes no HTTP/Worker registration request.
- Still open: physical Delete + missing-handle fail-closed scenario; wiring the native bridge into the real product device-registration / encrypted device-record v2 path; browser↔Android MLS KeyPackage/Commit/Welcome and bidirectional application-message interoperability; product shell lifecycle and release gates.
- APK #54 is the last Android POC build for this milestone. Do not issue additional APK builds for ordinary PWA, Worker, CSS or messaging changes. Continue with browser and local Worker+D1 tests; only consider another Android build when native product integration is complete and there is a specific phone-side proof gate.



## Owner-reported physical Android Delete proof — 8 December 2026

- The owner supplied the completed result for isolated test Build ID `SKY-ANDROID-POC-54`: **SUCCESS**. The exact account/device-scoped native alias was deleted; native `sign` after deletion was rejected; native `inspect` after deletion was rejected; the expected native error was exactly `native_key_handle_missing_or_unavailable`; and the saved opaque handle was removed.
- This closes the physical Delete/missing-handle proof for the specific isolated POC run reported by the owner. It does not imply product device-registration integration, a Worker HTTP registration, production key handling, or physical Android↔browser MLS interoperability.
- Keep this owner-reported Build ID distinct from Android APK/Actions runs #54–#56 and their artifact IDs. In particular, this record does not claim that APK #56 artifact `16176433054` was installed or used for this test.
