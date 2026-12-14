import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const config = JSON.parse(read("../android-app/app/src/main/assets/capacitor.config.json"));
const manifest = read("../android-app/app/src/main/AndroidManifest.xml");
const activity = read("../android-app/app/src/main/kotlin/com/sky/messenger/android/MainActivity.kt");
const audioPlugin = read("../android-app/app/src/main/kotlin/com/sky/messenger/android/SkyAudioRoutePlugin.kt");
const diagnosticsPlugin = read("../android-app/app/src/main/kotlin/com/sky/messenger/android/SkyDiagnosticsPlugin.kt");
const diagnosticsClient = read("../src/client/android-diagnostics.ts");
const mlsService = read("../src/client/mls-conversation-service.ts");
const mlsGroupManager = read("../src/client/mls-group-manager.ts");
const keyPlugin = read("../android-app/app/src/main/kotlin/com/sky/messenger/android/SkyNativeMlsKeyPlugin.kt");
const runtime = read("../src/client/android-native-runtime.ts");
const registration = read("../src/client/device-registration.ts");
const main = read("../src/client/main.ts");
const prepare = read("../android-app/scripts/prepare-web-assets.mjs");
const workflow = read("../.github/workflows/android-product-apk.yml");

test("SKY Android is an installable launcher application with separate package identity", () => {
  assert.match(read("../android-app/app/build.gradle.kts"), /applicationId = "com\.sky\.messenger\.app"/);
  assert.match(read("../android-app/app/build.gradle.kts"), /applicationIdSuffix = "\.icetest4"/);
  assert.match(read("../android-app/app/build.gradle.kts"), /appLabel"] = "SKY MESSENGER TEST 4"/);
  assert.match(manifest, /android:name="android\.intent\.action\.MAIN"/);
  assert.match(manifest, /android:name="android\.intent\.category\.LAUNCHER"/);
  assert.match(manifest, /android:windowSoftInputMode="adjustResize"/);
});

test("direct and group chat MLS failures are visible and pending drafts are encrypted on-device", () => {
  assert.match(main, /MLS_DIRECT_SYNC_FAILED/);
  assert.match(main, /MLS_GROUP_SYNC_FAILED/);
  assert.match(main, /MLS_DIRECT_DEVICE_JOIN/);
  assert.match(main, /MLS_GROUP_DEVICE_JOIN/);
  assert.match(main, /MLS_DIRECT_LOCAL_STATE_MISSING/);
  assert.match(main, /savePendingMessageDraft/);
  assert.match(main, /loadPendingMessageDraft/);
  assert.match(main, /ЧЕРНОВИК ЗАШИФРОВАННО СОХРАНЁН НА ЭТОМ УСТРОЙСТВЕ/);
  assert.match(main, /mlsMessageForm\?\.requestSubmit\(\)/);
});


test("APK carries local client assets and keeps same-origin SKY API without remote server.url", () => {
  assert.equal(config.appId, "com.sky.messenger.app");
  assert.equal(config.server.hostname, "msg.cobaltinc.ru");
  assert.equal(config.server.androidScheme, "https");
  assert.equal(config.server.html5mode, false);
  assert.equal(Object.hasOwn(config.server, "url"), false);
  assert.match(prepare, /await cp\(distDir, publicDir/);
  assert.match(prepare, /ANDROID_LOCAL_ASSETS_READY/);
  assert.match(workflow, /prepare-web-assets\.mjs/);
  assert.match(workflow, /npm test/);
});

test("native Android shell disables PWA service worker and install prompt only in the APK", () => {
  assert.match(runtime, /Capacitor\.isNativePlatform\(\)/);
  assert.match(runtime, /__SKY_NATIVE_ANDROID_APP__/);
  assert.match(main, /const isSkyNativeAndroidApp = Boolean\(/);
  assert.match(main, /if \(!isSkyNativeAndroidApp && "serviceWorker" in navigator/);
  assert.match(main, /if \(isSkyNativeAndroidApp\) return;/);
  assert.match(registration, /androidNativeMlsKeyBridge/);
});

test("deep diagnostic UI and MLS hooks are compiled only into the Android APK", () => {
  assert.match(main, /VITE_SKY_ANDROID_DIAGNOSTICS/);
  assert.match(main, /android-diagnostics\.js/);
  assert.match(main, /android-diagnostics-panel/);
  assert.match(workflow, /VITE_SKY_ANDROID_DIAGNOSTICS: "1"/);
  assert.match(workflow, /diagnostics\/android-deep-logs-2026-12-14/);
  assert.match(mlsService, /welcome_queue_poll_started/);
  assert.match(mlsService, /welcome_queue_poll_failed/);
  assert.match(mlsService, /welcome_processing_failed/);
  assert.match(mlsService, /sibling_device_key_package_missing/);
  assert.match(mlsGroupManager, /runtime_initialized/);
});

test("APK registers AndroidKeyStore signing and real communication audio routing", () => {
  assert.match(activity, /registerPlugin\(SkyNativeMlsKeyPlugin::class\.java\)/);
  assert.match(activity, /registerPlugin\(SkyAudioRoutePlugin::class\.java\)/);
  assert.match(activity, /registerPlugin\(SkyDiagnosticsPlugin::class\.java\)/);
  assert.match(diagnosticsPlugin, /@CapacitorPlugin\(name = "SkyDiagnostics"\)/);
  assert.match(diagnosticsPlugin, /filesDir/);
  assert.match(diagnosticsPlugin, /maxFileBytes/);
  assert.match(diagnosticsPlugin, /eventSequence/);
  assert.match(diagnosticsPlugin, /getReport/);
  assert.match(diagnosticsPlugin, /clearReport/);
  assert.match(diagnosticsPlugin, /exportReport/);
  assert.match(diagnosticsPlugin, /FileProvider/);
  assert.match(manifest, /androidx\.core\.content\.FileProvider/);
  assert.match(diagnosticsClient, /Capacitor\.getPlatform\(\) === "android"/);
  assert.match(diagnosticsClient, /unhandledrejection/);
  assert.match(diagnosticsClient, /request_started/);
  assert.match(diagnosticsClient, /response_received/);
  assert.doesNotMatch(diagnosticsClient, /request\.body|headers:/i);
  assert.match(diagnosticsClient, /redactSensitiveText/);

  assert.match(keyPlugin, /@CapacitorPlugin\(name = "SkyNativeMlsKey"\)/);
  assert.match(audioPlugin, /@CapacitorPlugin\(name = "SkyAudioRoute"\)/);
  assert.match(audioPlugin, /setCommunicationDevice\(target\)/);
  assert.match(audioPlugin, /clearCommunicationDevice\(\)/);
  assert.match(manifest, /android\.permission\.RECORD_AUDIO/);
  assert.match(manifest, /android\.permission\.CAMERA/);
  assert.match(manifest, /android\.permission\.MODIFY_AUDIO_SETTINGS/);
  assert.match(manifest, /android\.permission\.ACCESS_NETWORK_STATE/);
  assert.match(manifest, /android\.permission\.CHANGE_NETWORK_STATE/);
  assert.match(manifest, /android\.permission\.WAKE_LOCK/);
});


test("Android release build retrieves the VDS OPAQUE pin over verified SSH and embeds the exact pin", () => {
  const pinStep = workflow.indexOf("Load the pinned OPAQUE server public key from the verified VDS");
  const buildStep = workflow.indexOf("Build the production SKY client");
  assert.ok(pinStep >= 0 && buildStep > pinStep, "the VDS pin must be loaded before Vite builds the client");
  assert.match(workflow, /EXPECTED_FP="SHA256:sG4dfliscD4wYsKKOiLoxX\+yXFb3tFgM7xTFPRtC9X8"/);
  assert.match(workflow, /OPAQUE_SERVER_PUBLIC_KEY_B64/);
  assert.match(workflow, /VITE_OPAQUE_SERVER_PUBLIC_KEY=/);
  assert.match(prepare, /The Android build is missing the VDS OPAQUE server public-key pin/);
  assert.match(prepare, /does not contain the exact VDS OPAQUE server public-key pin/);
  assert.match(prepare, /OPAQUE_SERVER_PUBLIC_KEY_PINNED=true/);
});


test("premium mobile navigation and styling are bundled only into the native APK", () => {
  const nativeUi = read("../android-app/native-ui.css");
  const browserHtml = read("../index.html");
  assert.doesNotMatch(browserHtml, /android-native\.css/);
  assert.match(prepare, /native-ui\.css/);
  assert.match(prepare, /android-native\.css/);
  assert.match(prepare, /data-sky-native-ui/);
  assert.match(nativeUi, /data-main-nav="chats"/);
  assert.match(nativeUi, /data-main-nav="calls"/);
  assert.match(nativeUi, /data-main-nav="contacts"/);
  assert.match(nativeUi, /data-main-nav="profile"/);
  assert.match(nativeUi, /message-placeholder\.is-mine/);
});


test("SKY Android 2.0.4 is an in-place release update signed with the original VDS certificate", () => {
  const gradle = read("../android-app/app/build.gradle.kts");
  assert.match(gradle, /applicationId = "com\.sky\.messenger\.app"/);
  assert.match(gradle, /versionCode = 204/);
  assert.match(gradle, /versionName = "2\.0\.4"/);
  assert.match(gradle, /create\("release"\)/);
  assert.match(gradle, /signingConfig = signingConfigs\.getByName\("release"\)/);
  assert.match(gradle, /applicationIdSuffix = "\.icetest4"/);
  assert.match(workflow, /Retrieve the existing persistent Android release signing key from VDS/);
  assert.match(workflow, /REMOTE_KEY="\$REMOTE_DIR\/sky-release\.jks"/);
  assert.match(workflow, /sky-release\.env/);
  assert.match(workflow, /refusing to generate a replacement/i);
  assert.match(workflow, /EXPECTED_CERT_SHA256="A948F626852518EA0371D0C77B9B4257E9D5A37B349627D4AE4B7BA7A9A6A187"/);
  assert.match(workflow, /assembleRelease/);
  assert.match(workflow, /APK signature matches the persistent VDS signing identity/);
  assert.match(workflow, /VERSION_CODE" == "204"/);
  assert.match(workflow, /PACKAGE_VERSION" == "2\.0\.4"/);
  assert.match(workflow, /app-release\.apk/);
});
