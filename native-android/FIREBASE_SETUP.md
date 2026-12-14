# Firebase Cloud Messaging setup for SKY Android

This project uses Firebase Messaging directly from the native Kotlin app. It does not require Google Play Store distribution, but the phone must have compatible Google Play services for FCM.

## 1. Create the Firebase project

1. Open https://console.firebase.google.com/ and create a Firebase project for SKY.
2. In Project settings → General → Your apps, add an Android app with this exact package name:
   `com.sky.messenger.app.multi`
3. Enable Firebase Cloud Messaging for the project.
4. Record the Firebase **App ID**, **API key**, **Project ID**, and **Cloud Messaging sender ID**.

The Android build uses manual `FirebaseOptions`, so do not add a `google-services.json` file to the repository.

## 2. Add public Android client configuration to GitHub

In repository Settings → Secrets and variables → Actions → Variables, add:

- `SKY_FIREBASE_APP_ID` — Firebase Android App ID.
- `SKY_FIREBASE_API_KEY` — Firebase API key shown in Project settings (public client configuration, not a service-account credential).
- `SKY_FIREBASE_PROJECT_ID` — Firebase project ID.
- `SKY_FIREBASE_SENDER_ID` — Cloud Messaging sender ID / project number.

These values are injected only into the native Android build. Do not put a service-account JSON file or private key in the repository.

## 3. Prepare the Worker secrets

In Google Cloud Console → IAM & Admin → Service Accounts, use a service account with the **Firebase Cloud Messaging API Admin** role for this Firebase project. Generate a JSON private key and keep the downloaded file private.

Configure these values as Worker secrets (not source files and not Actions variables):

- `FCM_PROJECT_ID` — same Firebase project ID.
- `FCM_SERVICE_ACCOUNT_EMAIL` — service account `client_email`.
- `FCM_SERVICE_ACCOUNT_PRIVATE_KEY` — service account `private_key` PEM value, including BEGIN/END lines.
- `PUSH_TOKEN_ENCRYPTION_KEY` — a fresh 32-byte random key encoded as unpadded base64url. Generate it securely with:
  `openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'`

Never send the service-account JSON, private key, or encryption key in a chat message. Do not commit any of them to Git.

## 4. Apply and verify

1. Apply migration `0036_device_push_tokens.sql` to the Worker D1 database only after Worker secrets are configured.
2. Deploy the Worker version containing `/api/v1/devices/push-token` and FCM dispatch.
3. Build the Android APK with all four GitHub Actions Variables present.
4. Sign in on the Android app while online. The app registers the current FCM token against the already registered Android device.
5. Put the receiver app in the background and send a message from another account. The phone should show **SKY — Новое сообщение**. The notification contains no message plaintext.
6. Tap the notification to open the exact conversation. The native app currently shows encrypted records; it does not send a read receipt until MLS can decrypt and display the message. Once that path is implemented, opening and displaying the message will record read state.

A Firebase notification by itself is not a two-check delivery receipt. The server counts delivery when the recipient app fetches the stored message, and read when the user opens the conversation.

## Current limitation

Firebase Console project creation and Worker secret provisioning are owner-controlled steps. Source code is prepared, but push delivery cannot be live until those settings are completed and the Worker migration is applied.
