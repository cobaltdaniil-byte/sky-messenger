# SKY Android delivery and notification verification plan

This plan is for the native Android APK and the existing SKY Worker contract. It does not require changes to the browser/PWA client.

## Required configuration

Before real-device testing, the owner must:

1. Create a Firebase project and register Android package `com.sky.messenger.app.multi`.
2. Add the four public Firebase Android values as GitHub Actions Variables:
   `SKY_FIREBASE_APP_ID`, `SKY_FIREBASE_API_KEY`, `SKY_FIREBASE_PROJECT_ID`, `SKY_FIREBASE_SENDER_ID`.
3. Configure Worker secrets:
   `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_EMAIL`, `FCM_SERVICE_ACCOUNT_PRIVATE_KEY`, `PUSH_TOKEN_ENCRYPTION_KEY`.
4. Apply D1 migration `0036_device_push_tokens.sql` and deploy the Worker code containing the FCM routes and sender.
5. Build the native APK with the Firebase variables present. Confirm Android notification permission is allowed on both test phones.

Never paste a Firebase service-account private key or the token-encryption key into chat or Git.

## Two-device test

Use two separate SKY accounts and two physical Android devices. Keep the receiver logged in and its device registration active.

1. Open SKY on the receiver once while online. The native app should retrieve its FCM registration token and register the token against the current registered device.
2. Put SKY in the background on the receiver, but do not use Android **Force stop**.
3. From the sender account, send an encrypted message using a client that already has working message sending. The current native Android chat shell does not yet have the MLS encrypt/send pipeline, so it cannot be used as the sender for a native-to-native test yet.
4. Confirm the sender first shows one grey check after server acceptance.
5. Confirm the receiver gets a generic **SKY — Новое сообщение** Android notification. The FCM payload must contain only `type`, `conversationId` and `messageId`; it must not contain plaintext or the MLS envelope.
6. The receiver's FCM service posts an authenticated, device-bound delivery acknowledgement. After the server accepts it, the sender should show two grey checks. Replayed acknowledgements must not add another receipt.
7. Tap the notification. SKY should open the specific conversation.
8. Two blue checks are **not a valid test yet** on the current native APK: the native MLS decryption and actual-message presentation pipeline is not implemented. The native shell intentionally does not mark ciphertext as read. Blue checks can currently only be tested from a client that already displays the decrypted message and sends the existing read receipt.

## Additional cases

- Receiver offline: one grey check remains until a device acknowledgement reaches SKY after reconnect.
- Notifications denied: the app cannot display the Android notification; verify the system permission and channel.
- Duplicate FCM delivery: the receipt endpoint is idempotent.
- Token rotation: the service posts the new token; login/session restore retries token registration if the rotation callback ran without an authenticated session.
- Logout/device revocation: the server removes the device token; revoking the device also cascades token cleanup.
- Android Force stop: Android suppresses delivery to a force-stopped app until the user launches it again; test background/terminated process separately from Force stop.
- Privacy: inspect FCM payloads and server logs; neither may contain message plaintext or the encrypted envelope.

## Release gate

The current green CI run validates code compilation, unit tests, API tests, migration schema, APK package identity, signing certificate and presence of the OPAQUE JNI library. It does not replace the two-physical-device FCM test or the missing native MLS encrypt/decrypt test.
