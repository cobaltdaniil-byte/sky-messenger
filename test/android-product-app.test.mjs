import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const config = JSON.parse(read("../android-app/app/src/main/assets/capacitor.config.json"));
const manifest = read("../android-app/app/src/main/AndroidManifest.xml");
const activity = read("../android-app/app/src/main/kotlin/com/sky/messenger/android/MainActivity.kt");
const audioPlugin = read("../android-app/app/src/main/kotlin/com/sky/messenger/android/SkyAudioRoutePlugin.kt");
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

test("APK registers AndroidKeyStore signing and real communication audio routing", () => {
  assert.match(activity, /registerPlugin\(SkyNativeMlsKeyPlugin::class\.java\)/);
  assert.match(activity, /registerPlugin\(SkyAudioRoutePlugin::class\.java\)/);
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

test("Android APK recovers direct and group MLS Welcome when live invalidations are missed", () => {
  const backgroundDirect = main.slice(
    main.indexOf("function queueBackgroundDirectDeviceInvitation("),
    main.indexOf("function queueAllBackgroundDirectDeviceInvitations("),
  );
  assert.match(backgroundDirect, /if \(!pendingDevicePackage\) \{[\s\S]*?isSkyNativeAndroidApp[\s\S]*?scheduleBackgroundGroupInvitationRetry\(conversationId, 30_000\)/u);

  const activePackages = main.slice(
    main.indexOf("async function refreshAvailableMlsKeyPackages()"),
    main.indexOf("async function publishActiveMlsKeyPackage()"),
  );
  assert.match(activePackages, /else if \(isSkyNativeAndroidApp\) \{[\s\S]*?scheduleMlsConversationSyncRetry\(conversation\.conversation_uuid\)/u);
  assert.match(activePackages, /isSkyNativeAndroidApp && pendingInvite\.deviceRejoin === true/u);

  const setup = main.slice(
    main.indexOf("async function runAutomaticMlsConversationSetup("),
    main.indexOf("function conversationInitials("),
  );
  assert.match(setup, /isSkyNativeAndroidApp[\s\S]*?activeGroupPendingRejoin[\s\S]*?scheduleMlsConversationSyncRetry\(conversationId\)/u);
  assert.match(setup, /activeGroupMembersResult\?\.pendingInvite\?\.deviceRejoin === true[\s\S]*?refreshAvailableMlsKeyPackages\(\)/u);
});
