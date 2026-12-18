# Firebase Cloud Messaging setup for SKY Android + VDS

The native APK uses Firebase Cloud Messaging (FCM) for background wake-up notifications. The VDS Node.js API uses Firebase HTTP v1 to send data-only messages. No message plaintext or MLS envelope is sent through Firebase.

Android Gradle application ID: `com.sky.messenger.app`. The current CI test APK adds the existing `.icetest4` debug suffix; do not change the base application ID when enabling FCM.

## 1. Firebase project

1. Open https://console.firebase.google.com/ while signed into the Google account that owns the project.
2. Create a Firebase project for SKY (or select an existing dedicated SKY Firebase project).
3. In Project settings → General → Your apps, add an Android app registered for `com.sky.messenger.app` (the base `applicationId` in `android-app/app/build.gradle.kts`).
4. Enable Firebase Cloud Messaging.
5. Record the Android App ID, API key, Project ID and Cloud Messaging sender ID.
6. In Project settings → Service accounts, open Google Cloud Console and create a service account for the sender. Give it the **Firebase Cloud Messaging API Admin** role in this Firebase project and generate a JSON key. Keep the downloaded JSON private.

Google requires an authenticated project owner to create the Firebase project and service account. The VPS cannot create a Firebase project in your Google account by itself.

## 2. Android build variables in GitHub

Open repository Settings → Secrets and variables → Actions → Variables and add:

- `SKY_FIREBASE_APP_ID` — Firebase Android App ID.
- `SKY_FIREBASE_API_KEY` — Firebase Android API key.
- `SKY_FIREBASE_PROJECT_ID` — Firebase project ID.
- `SKY_FIREBASE_SENDER_ID` — Cloud Messaging sender ID / project number.

These are public Android client configuration values, not the service-account private key. The APK workflow injects these four public values into the native `FirebaseOptions`; no `google-services.json` or private service-account key is embedded in the repository. The Android APK workflow now runs from `feature/web-bots-2026-12-17` as well as `feature/vds-node-migration` and fails fast if any of the four variables are absent.

## 3. VDS service credentials in GitHub

Open Settings → Secrets and variables → Actions → Secrets and add:

- `FCM_PROJECT_ID` — the same Firebase project ID.
- `FCM_SERVICE_ACCOUNT_EMAIL` — the service account's `client_email`.
- `FCM_SERVICE_ACCOUNT_PRIVATE_KEY` — the complete PEM `private_key` value from the downloaded JSON.

Do not paste the JSON, private key or any secret into chat or commit them to Git.

The VDS deployment workflow reuses the already pinned SSH connection. When these three secrets are present, it installs `/etc/sky-messenger/push.env` with root ownership and mode `0640`. It generates `PUSH_TOKEN_ENCRYPTION_KEY` on the VPS once, then preserves that key across later deployments. Secret values are never printed in workflow logs.

## 4. Deploy the VDS backend

After the VDS FCM changes pass PostgreSQL CI and are merged into `feature/vds-node-migration`, run the **Apply PostgreSQL schema to VDS** GitHub Actions workflow on that branch.

The workflow creates a protected PostgreSQL backup, applies migration `0034_device_push_tokens.sql` idempotently, installs FCM credentials if all three secrets are configured, deploys the Node API and verifies HTTPS health.

The health response exposes only `pushNotificationsConfigured: true/false`, never secrets.

## 5. Rebuild the native APK

After adding the four GitHub Actions Variables, the native APK build initializes Firebase Messaging in the Android `Application`, requests Android 13+ notification permission from Settings → Notifications, and registers the current FCM token after device authentication/session restore. Token rotation is re-registered. The token is sent to the authenticated VDS API and stored AES-GCM encrypted against that device. The native messaging service displays a generic `SKY — Новое сообщение` notification and opens the addressed conversation when tapped.

## 6. Two-device verification

1. Open SKY on the receiver device once while online and verify its current FCM token is registered.
2. Put SKY in the background (do not use Android Force stop).
3. Send an encrypted message from a client that already has working message sending.
4. The sender should show one grey check after server acceptance.
5. The receiver should show a generic **SKY — Новое сообщение** notification.
6. The receiver FCM service posts a device-bound acknowledgement to the VDS. Only then should the sender show two grey checks.
7. Tap the notification and check that the correct conversation opens.
8. Two blue checks from the current native APK are not yet a valid test: native MLS decryption and visible message presentation are still incomplete. The native shell intentionally does not mark encrypted records as read.

FCM acceptance by Google is not counted as delivery. The sender's second grey check depends on the authenticated device acknowledgement stored by SKY.
