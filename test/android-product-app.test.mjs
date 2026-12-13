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
const styles = read("../src/client/styles.css");
const diagnostics = read("../src/client/messaging-diagnostics.ts");
const prepare = read("../android-app/scripts/prepare-web-assets.mjs");
const workflow = read("../.github/workflows/android-product-apk.yml");

test("SKY Android is an installable launcher application with separate package identity", () => {
  const androidBuild = read("../android-app/app/build.gradle.kts");
  assert.match(androidBuild, /applicationId = "com\.sky\.messenger\.app"/);
  assert.match(androidBuild, /applicationIdSuffix = "\.multi"/);
  assert.match(androidBuild, /versionCode = skyBuildNumber/);
  assert.match(androidBuild, /release \{[\s\S]*signingConfig = signingConfigs\.getByName\("release"\)/);
  assert.match(androidBuild, /appLabel"] = "SKY MESSENGER"/);
  assert.match(workflow, /Provision or retrieve the persistent Android release signing key/);
  assert.match(workflow, /SKY_RELEASE_STORE_FILE/);
  assert.match(workflow, /SKY_RELEASE_STORE_PASSWORD/);
  assert.match(workflow, /EXPECTED_CERT_SHA256/);
  assert.match(workflow, /APK_SIGNER=.*apksigner/);
  assert.match(workflow, /verify --verbose --print-certs/);
  assert.match(workflow, /assembleRelease/);
  assert.match(workflow, /app-release\.apk/);
  assert.doesNotMatch(workflow, /SKY_ANDROID_KEYSTORE_B64/);
  assert.doesNotMatch(workflow, /assembleDebug/);
  assert.match(manifest, /android:name="android\.intent\.action\.MAIN"/);
  assert.match(manifest, /android:name="android\.intent\.category\.LAUNCHER"/);
  assert.match(manifest, /android:windowSoftInputMode="adjustResize"/);
});

test("Android settings present the owner profile and seven separate premium sections", () => {
  for (const section of ["account", "chats", "privacy", "notifications", "data", "device", "language"]) {
    assert.match(main, new RegExp('data-settings-tab="' + section + '"'));
    assert.match(main, new RegExp('data-settings-panel="' + section + '"'));
  }
  assert.match(main, /settings-profile-hero/);
  assert.match(main, /id="profile-avatar-preview"/);
  assert.match(main, /id="settings-profile-id"/);
  assert.match(main, /settings-avatar-camera/);
  assert.doesNotMatch(main, /id="settings-account-phone"/);
  assert.doesNotMatch(main, /id="settings-account-phone-detail"/);
  assert.match(main, /settings-more-menu/);
  assert.match(main, /id="logout-button"/);
  assert.match(main, /Notification\.requestPermission\(\)/);
});

test("settings opens on the settings home and avatar rendering preserves the camera affordance", () => {
  const accountStart = main.indexOf("function showAccount(");
  const accountEnd = main.indexOf("\n\n\nfunction formatRuntimeBytes", accountStart);
  assert.ok(accountStart >= 0 && accountEnd > accountStart);
  const showAccount = main.slice(accountStart, accountEnd);
  assert.match(showAccount, /showSettingsTab\("home"\)/);
  assert.doesNotMatch(showAccount, /showSettingsTab\("account"\)/);

  const avatarStart = main.indexOf("function renderAvatarImage(");
  const avatarEnd = main.indexOf("\nasync function refreshOwnAvatarDisplay", avatarStart);
  assert.ok(avatarStart >= 0 && avatarEnd > avatarStart);
  const renderer = main.slice(avatarStart, avatarEnd);
  assert.match(renderer, /settings-avatar-camera/);
  assert.match(renderer, /insertBefore/);
});

test("chat list and message history have dedicated touch scrolling in Android WebView", () => {
  assert.match(styles, /#conversation-list\s*\{[^}]*overflow-y:\s*auto/s);
  assert.match(styles, /#conversation-list\s*\{[^}]*touch-action:\s*pan-y/s);
  assert.match(styles, /#message-history\s*\{[^}]*overflow-y:\s*auto/s);
  assert.match(styles, /#message-history\s*\{[^}]*-webkit-overflow-scrolling:\s*touch/s);
});

test("MLS outbox delivery is gated on local state and rejoins before resuming drafts", () => {
  assert.match(main, /loadMlsConversationGroup\(manager, conversationId\)/);
  assert.match(main, /send\.outbox_retry_skipped_no_local_state/);
  assert.match(main, /shouldAttemptMlsOutboxRetry\(/);
  assert.match(main, /acceptedWelcomeAny/);
  assert.match(main, /send\.pending_draft_auto_resume/);
});

test("Android diagnostic journal records interface taps, form submits and message lifecycle", () => {
  assert.match(main, /from "\.\/messaging-diagnostics\.js"/);
  assert.match(diagnostics, /export function listMessagingDiagnostics\(/);
  assert.match(main, /class="mls-error-console" id="mls-error-console"/);
  assert.match(main, /id="mls-error-console-events" role="log"/);
  assert.match(main, /mlsErrorConsoleEvents\.replaceChildren\(fragment\)/);
  assert.match(main, /entry\.level === "error" \|\| entry\.level === "warning"/);
  assert.match(diagnostics, /document\.addEventListener\("click"/);
  assert.match(diagnostics, /document\.addEventListener\("submit"/);
  assert.match(diagnostics, /ui\.tap\./);
  assert.match(diagnostics, /ui\.form_submit\./);
  assert.match(diagnostics, /messaging-diagnostics\.v1/);
  assert.match(diagnostics, /saveMessagingDiagnosticReport/);
  assert.match(diagnostics, /copyMessagingDiagnosticReport/);
  assert.match(diagnostics, /message text|текст сообщений|Содержимое сообщений/iu);
  assert.match(diagnostics, /navigator\.onLine/);
});

test("device inventory folds revoked history and does not rescan every revoked device on refresh", () => {
  assert.match(main, /Отключённые устройства \(/);
  assert.match(main, /Активных устройств:/);
  const start = main.indexOf("async function refreshDeviceManagement(): Promise<void> {");
  const end = main.indexOf("async function revokeManagedDevice", start);
  assert.ok(start >= 0 && end > start);
  const refresh = main.slice(start, end);
  assert.match(refresh, /await attemptManagedDeviceMlsCleanup\(device\.id\)/);
  assert.match(refresh, /cleanupReports\.reduce/);
  assert.doesNotMatch(refresh, /automaticChecks\.join/);
  assert.match(main, /На этом устройстве нет локальных копий MLS-групп/);
  assert.match(main, /describeManagedDeviceMlsCleanup/);
});

test("message diagnostics use Russian labels rather than raw localization keys", () => {
  assert.match(main, /Ожидание защищённого подключения/);
  assert.match(main, /Ошибка сообщения/);
  assert.doesNotMatch(main, /"ui\\.message_waiting"/);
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
  assert.match(main, /mlsMessageSend\?\.addEventListener\("click", triggerMlsMessageSend\)/);
  assert.match(main, /mlsMessageForm\?\.addEventListener\("submit", triggerMlsMessageSend\)/);
  const invitationBusyStart = main.indexOf("if (isMlsInvitationBusy(conversationId) && activeMlsJoined) {");
  const invitationBusyEnd = main.indexOf("if (pendingMlsDraftSendConversationId === conversationId)", invitationBusyStart);
  assert.ok(invitationBusyStart >= 0 && invitationBusyEnd > invitationBusyStart);
  const invitationBusySend = main.slice(invitationBusyStart, invitationBusyEnd);
  assert.match(invitationBusySend, /persistPendingMlsDraft\(conversationId, text\)/);
  assert.match(invitationBusySend, /pendingMlsDraftSendConversationId = conversationId/);
  const invitationReleasedAt = main.indexOf("setMlsInvitationBusy(conversationId, false);");
  const invitationDraftResumeAt = main.indexOf("schedulePendingMlsDraftAutoResume(conversationId)", invitationReleasedAt);
  assert.ok(invitationReleasedAt >= 0 && invitationDraftResumeAt > invitationReleasedAt,
    "queued message drafts must resume after the MLS invitation lock is released");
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
  assert.match(runtime, /Capacitor\.getPlatform\(\) === "android"/);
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
