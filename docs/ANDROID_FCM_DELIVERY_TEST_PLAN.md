# SKY Android FCM and delivery verification plan (VDS)

## Owner configuration

- Create/select the Firebase project and register Android package `com.sky.messenger.app.multi`.
- Add Android build Variables `SKY_FIREBASE_APP_ID`, `SKY_FIREBASE_API_KEY`, `SKY_FIREBASE_PROJECT_ID`, `SKY_FIREBASE_SENDER_ID`.
- Add VDS Actions Secrets `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_EMAIL`, `FCM_SERVICE_ACCOUNT_PRIVATE_KEY`.
- Run the VDS schema/deploy workflow after PostgreSQL CI is green.

Never share service-account JSON, private keys or encryption secrets in chat.

## Two-device test

1. Install the same signed native APK build on two Android devices with two different SKY accounts.
2. Open the receiving app while online. Confirm the FCM registration token is saved against its active registered device.
3. Put the receiver app into the background without using Force stop.
4. Send a message from a client that already supports working encrypted-message sending.
5. Confirm the sender has one grey check after SKY stores the encrypted message.
6. Confirm the receiver sees a generic notification. FCM data must contain only `type`, `conversationId` and `messageId`; never plaintext or an MLS envelope.
7. The receiver posts an authenticated ACK to `POST /api/v1/conversations/:conversationId/messages/:messageId/delivered`. The server receipt and live event should make the sender show two grey checks.
8. Tap the notification; SKY should open the intended conversation.
9. Do not expect two blue checks from the current native APK. It still cannot decrypt and visibly display MLS messages, so it deliberately does not mark ciphertext as read.

## Negative cases

- Receiver offline: one grey check remains until the device reconnects and confirms delivery.
- Notifications denied: no system notification; server receipts remain separate.
- Duplicate FCM delivery: the receipt ACK is idempotent.
- Token rotation: the new FCM token is re-registered. Session restoration retries if rotation occurs while logged out.
- Device revocation: database trigger removes its token.
- Android Force stop: Android suppresses delivery until the app is launched again.
- Missing secret: VDS health reports `pushNotificationsConfigured: false`; ordinary login and message storage must still work.
- Privacy: FCM contains message identifiers only, never message text, recipient phone number or encrypted envelope.

## Release gate

CI checks source, PostgreSQL migration conversion, test receipts, AES-GCM, service-account JWT, FCM payload privacy, Android package identity and APK signing. Real FCM delivery still requires Firebase owner configuration and two physical devices.
