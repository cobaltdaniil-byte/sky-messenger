import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const manifest = read("../android-app/app/src/main/AndroidManifest.xml");
const gradle = read("../android-app/app/build.gradle.kts");
const application = read("../android-app/app/src/main/kotlin/com/sky/messenger/android/SkyApplication.kt");
const activity = read("../android-app/app/src/main/kotlin/com/sky/messenger/android/MainActivity.kt");
const service = read("../android-app/app/src/main/kotlin/com/sky/messenger/android/SkyFirebaseMessagingService.kt");
const plugin = read("../android-app/app/src/main/kotlin/com/sky/messenger/android/SkyFirebasePushPlugin.kt");
const runtime = read("../src/client/android-native-runtime.ts");
const client = read("../src/client/main.ts");
const backend = read("../src/push.ts");
const workflow = read("../.github/workflows/android-product-apk.yml");

test("native Android APK initializes the Firebase Messaging SDK from the Firebase project settings", () => {
  assert.match(gradle, /com\.google\.firebase:firebase-bom:35\.3\.0/);
  assert.match(gradle, /com\.google\.firebase:firebase-messaging/);
  assert.match(gradle, /SKY_FIREBASE_APP_ID/);
  assert.match(gradle, /SKY_FIREBASE_API_KEY/);
  assert.match(gradle, /SKY_FIREBASE_PROJECT_ID/);
  assert.match(gradle, /SKY_FIREBASE_SENDER_ID/);
  assert.match(application, /FirebaseApp\.initializeApp\(this, options\)/);
  assert.match(application, /createMessageNotificationChannel/);
  assert.match(manifest, /android:name="\.SkyApplication"/);
});

test("Android manifest and service receive data-only FCM and display a generic system notification", () => {
  assert.match(manifest, /android\.permission\.POST_NOTIFICATIONS/);
  assert.match(manifest, /android:name="\.SkyFirebaseMessagingService"/);
  assert.match(manifest, /com\.google\.firebase\.MESSAGING_EVENT/);
  assert.match(service, /class SkyFirebaseMessagingService : FirebaseMessagingService\(\)/);
  assert.match(service, /data\["type"\] != "message"/);
  assert.match(service, /data\["conversationId"\]/);
  assert.match(service, /data\["messageId"\]/);
  assert.match(service, /Новое сообщение/);
  assert.match(service, /EXTRA_CONVERSATION_ID/);
  assert.doesNotMatch(service, /data\["text"\]|message\.notification\?\.body/);
});

test("native token is synced only after device authentication and refreshed when FCM rotates it", () => {
  assert.match(activity, /registerPlugin\(SkyFirebasePushPlugin::class\.java\)/);
  assert.match(plugin, /fun getToken\(call: PluginCall\)/);
  assert.match(plugin, /requestPermissionForAlias\("notifications"/);
  assert.match(runtime, /registerPlugin<NativeSkyFirebasePushPlugin>\("SkyFirebasePush"\)/);
  assert.match(client, /syncAndroidPushToken\(\)/);
  assert.match(client, /fetch\("\/api\/v1\/devices\/push-token"/);
  assert.match(client, /addListener\("tokenReceived"/);
  assert.match(client, /nativePushTokenSyncedDeviceId = session\.deviceId/);
});

test("notification tap restores the intended conversation through the native bridge", () => {
  assert.match(plugin, /getLaunchNotification/);
  assert.match(plugin, /notificationOpened/);
  assert.match(activity, /dispatchNotificationOpened\(conversationId\)/);
  assert.match(client, /addListener\("notificationOpened"/);
  assert.match(client, /getLaunchNotification\(\)/);
  assert.match(client, /openNotifiedConversation\(launch\.conversationId\)/);
});

test("VDS push uses data-only identifiers and APK CI requires the four public Firebase variables", () => {
  assert.match(backend, /data:\s*\{ type: "message", conversationId, messageId \}/);
  assert.doesNotMatch(backend, /notification:\s*\{[^}]*body:/);
  assert.match(workflow, /vars\.SKY_FIREBASE_APP_ID/);
  assert.match(workflow, /vars\.SKY_FIREBASE_API_KEY/);
  assert.match(workflow, /vars\.SKY_FIREBASE_PROJECT_ID/);
  assert.match(workflow, /vars\.SKY_FIREBASE_SENDER_ID/);
  assert.match(workflow, /Validate Firebase Android client configuration/);
});
