# Native Android implementation progress

**Canonical branch:** `fix/android-chat-delivery-apk-2026-12-13`  
**Scope:** standalone Kotlin Android only. The legacy installed package and all browser/server/production components remain untouched.

## Current truth

The native shell builds and signs with the reserved application ID and existing signer. Native OPAQUE JNI compiles for Android arm64. The app has an AndroidKeyStore-backed encrypted local vault, strict HTTPS/session-cookie transport, OPAQUE pin verifier, and BIP-39 recovery phrase support with official vectors. A maintained Maven Central WebRTC Android AAR (150.7871.10) is now included, with a native audio PeerConnection engine, SDP/ICE callbacks, microphone control and DTLS-SRTP media transport. This is a media-engine integration milestone, not a completed authenticated call flow.

No end-to-end live registration/login, MLS session, real chat delivery, or audio call is complete yet. The app must not be installed over 1.4.4 or distributed.

## 23-step plan status

| Stage | Status | Notes |
|---:|---|---|
| 1 Scope and freeze | DONE | Boundaries are recorded in PRODUCT_PLAN.md. |
| 2 Native foundation | PARTIAL | Compose app shell and reproducible Gradle/NDK build. |
| 3 Diagnostics/state model | PARTIAL | Chat screen now shows a copyable MLS diagnostic report with operation, status, conversation, processed/ACK counts and error code. Broader diagnostics remain incomplete. |
| 4 Secure local storage | PARTIAL | AndroidKeyStore AES-GCM vault and encrypted local values; Room schema/database not yet implemented. |
| 5 Device identity | PARTIAL | Native AndroidKeyStore device signer and request proof; live device registration interop remains unverified. |
| 6 OPAQUE auth | PARTIAL/BLOCKED | Rust/JNI protocol implementation builds; deployed server interop not tested. Independent OPAQUE server public-key pin is not yet available in trusted build configuration, so auth must remain disabled. |
| 7 Recovery/profile | PARTIAL | Native BIP-39 phrase/seed derivation; account key envelopes and recovery-signature interop remain to be verified. |
| 8 Contacts | PARTIAL | Runtime READ_CONTACTS, E.164 normalization, Contacts UI and authenticated private discovery API are implemented. The API matches only server-keyed digests and filters to opted-in accounts with verified phone ownership. SMS ownership verification is still blocked until an SMS provider is configured. |
| 9 E2EE one-to-one messages | PARTIAL | The native app now bundles the shared MLS engine and has paths for Welcome intake, inbox sync, encrypted history restoration, send queue and outbox flush. These paths are not yet proven by a live two-account/two-device acceptance test. |
| 10 Reliable chat | PARTIAL | Durable encrypted MLS outbox/inbox and the shared signed delivery transport are called by the native engine. The native chat now gates Send on MLS readiness, reconnects live events with bounded backoff, and keeps WebSocket sessions alive with 30-second pings. Receipt presentation and live-device validation remain. |
| 11 Attachments/voice notes | NOT STARTED | No transfer pipeline yet. |
| 12 One-to-one audio calls | BLOCKED | Existing signalling can relay WebRTC, but end-to-end media identity/fingerprint binding is not proven. |
| 13 Real-device core QA | NOT STARTED | Do not test by replacing the installed 1.4.4 app. |
| 14 MLS group foundation | NOT STARTED | RFC 9420 engine/interoperability evaluation required. |
| 15 Secure groups | NOT STARTED | Depends on MLS. |
| 16 Channels | NOT STARTED | Requires service contract validation. |
| 17 Bots | NOT STARTED | Requires compatible bot API/runtime. |
| 18 Video/group calls | NOT STARTED | Requires call E2EE and service review. |
| 19 Stories | NOT STARTED | |
| 20 Push/multi-device | PARTIAL | Android notification permission + private call/message channels; incoming call event hook and message notification API. FCM/server delivery while app is killed is not configured. |
| 21 Daily-use features | NOT STARTED | |
| 22 Security/migration audit | NOT STARTED | |
| 23 Release candidate | NOT STARTED | Final step only, explicit approval required. |

## Known dependencies and blockers

- `SKY_OPAQUE_SERVER_PUBLIC_KEY` is a public pin injected from a trusted GitHub Actions repository variable. It is currently unset in source; never trust the key returned by the same API response and never use TOFU.
- The deployed VDS auth configuration is outside this phase. Do not retrieve it, rotate it, or change it.
- The maintained WebRTC Android SDK is available from Maven Central and has been added to the native project. DTLS-SRTP protects media transport. The server forwards SDP/ICE, but peer media fingerprints are not yet bound to stable device identities; do not claim server-resistant call E2EE. Native signalling must also satisfy the server's authenticated session + registered-device requirement before a call can start.
- Native MLS must interoperate with the deployed RFC 9420 `ts-mls` suite and its device-bound Basic Credential, KeyPackage attestation, Welcome/Commit and encrypted persistent state. Never simulate a joined group or clear live server package state.

## Android notifications (December 14, 2026)

- Added separate Android notification channels: **Входящие звонки** (high importance) and **Новые сообщения**.
- Android 13+ requests `POST_NOTIFICATIONS`; no `READ_CONTACTS`, `READ_PHONE_NUMBERS`, or address-book synchronization was added.
- Incoming `call.ringing` and terminal `call.ended` events can create/clear a native call notification through `SkyNativeNotificationCenter`.
- `showNewMessage(conversationId, messageId, senderDisplayName, preview)` is the notification entry point after a message is authenticated and decrypted. The native message receive/decrypt pipeline is not implemented yet, so message notifications are not yet triggered by live messages.
- Notifications use private lock-screen visibility and a redacted public version.
- **Background/terminated delivery remains blocked:** Firebase Cloud Messaging client registration and trusted server-side push dispatch are not configured. A notification channel alone cannot receive events while Android has stopped the app process. Do not claim reliable push delivery until device token registration, server dispatch, and real-device background tests pass.


### Native message receipt state and FCM client (December 14, 2026)

- Added `SkyMessageStatusReducer`: `SENDING` → `SENT` after server acceptance (one grey check), `DELIVERED` only after a recipient-device receipt (two grey checks), and `READ` only after an explicit read receipt (two blue checks). A read receipt implies delivery; stale events cannot downgrade a stronger state. A push notification by itself is **not** a delivery receipt.
- Added unit tests for the status transitions, including direct read, duplicate/out-of-order receipts, send failure and retry.
- Added Firebase Messaging using BoM 35.3.0 / Messaging 26.0.3. Initialization is optional and reads the public Android client configuration from GitHub Actions variables: `SKY_FIREBASE_APP_ID`, `SKY_FIREBASE_API_KEY`, `SKY_FIREBASE_PROJECT_ID`, and `SKY_FIREBASE_SENDER_ID`. Empty values leave FCM disabled while keeping the APK buildable.
- Added a native Firebase messaging service. It accepts only data-only `type=message` wake-up payloads with bounded conversation/message identifiers and shows a generic **SKY — Новое сообщение** notification. It never trusts a push payload for plaintext, and the notification tap targets the conversation.
- Added a native token provider to obtain the current FCM registration token without logging or exposing it. It is not uploaded yet: the authenticated server registration endpoint and trusted server-side FCM dispatch are deliberately outside the native-only change scope.
- The native message receive/decrypt pipeline is still absent. The native chat shell now reads server counters, but it does not mark ciphertext as read until MLS can decrypt and show the actual message. Push acknowledgement is separate and device-bound.

### Native phonebook and private account discovery (December 14, 2026)

- Android manifest declares `READ_CONTACTS`; permission is requested only when the user opens Contacts and approves access.
- Native code reads contact names and saved numbers through `ContactsContract.CommonDataKinds.Phone`, groups rows, removes duplicate numbers, and normalizes valid entries to E.164 with libphonenumber.
- Contacts tab includes **Найти пользователей SKY**. A deliberate tap sends up to 250 normalized numbers over HTTPS for one-time matching. The address book is not saved by the API or stored in account data; no raw numbers are bound to SQL statements or logged.
- Added authenticated endpoints: `GET/POST /api/v1/contacts/phone`, `POST /api/v1/contacts/phone/remove`, and `POST /api/v1/contacts/match`. Matching is account/device authenticated, rate limited, excludes blocked/disabled/admin accounts and returns only public SKY ID/name plus the phone number the requesting device submitted.
- Database migration `0035_private_phone_discovery.sql` stores only a 43-character HMAC digest using the server-side `AUTH_INDEX_SECRET`, with explicit opt-in and unique digest constraints.
- **Security gate:** an unverified number must never be indexed or discoverable. Match SQL requires `phone_ownership_verified_at IS NOT NULL`; the enable endpoint returns `phone_ownership_verification_required` and does not persist the number until SMS verification exists. No SMS provider or verification flow is configured yet, so discovery matching currently returns no unverified accounts. Do not claim this is live until SMS verification, migration, server rollout and native two-account tests pass.


### Native delivery receipts and server-side FCM (December 14, 2026)

- Existing server receipt counters are reused. After a recipient device acknowledges delivery or a client marks a visible message read, the server publishes `receipt.updated` to the sender so an active client can refresh `delivered_count` / `read_count`.
- New encrypted messages trigger a best-effort FCM HTTP v1 data-only wake-up to registered Android devices belonging to recipient accounts. Message plaintext and the encrypted envelope are never included in the FCM payload.
- Added authenticated `POST /api/v1/devices/push-token` and `POST /api/v1/devices/push-token/remove`. Registration requires the session to be bound to the exact active registered device. The recipient FCM callback uses `POST /api/v1/conversations/:conversationId/messages/:messageId/delivered` to acknowledge receipt from that registered device.
- Migration `0036_device_push_tokens.sql` stores only AES-256-GCM ciphertext and a random 96-bit IV, bound to account/device associated data. Device revocation deletes the FCM registration.
- Native Android signs in, obtains the current FCM token, registers it against the current device and re-registers after token rotation. Logout attempts to remove the token before closing the session.
- Required Worker settings are `PUSH_TOKEN_ENCRYPTION_KEY`, `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_EMAIL`, and `FCM_SERVICE_ACCOUNT_PRIVATE_KEY`.
- Firebase setup is documented in `native-android/FIREBASE_SETUP.md`. No project credentials have been fabricated or committed. No production deployment or D1 migration has been performed.
- FCM is only the wake-up transport. After the Android FCM service receives the hint, it sends a separate authenticated device-bound delivery acknowledgement; only that server receipt creates the second grey check. If the acknowledgement cannot reach the server, opening the conversation reconciles receipt state. Read is still recorded when the user opens the chat.


### Native notification navigation and read-state safety (December 14, 2026)

- Tapping a message notification now routes to the specific validated conversation UUID and opens that conversation after the native session is available. Call notifications do not enter the message route.
- The current native screen still displays encrypted message records, not decrypted text. It therefore deliberately does **not** call the read endpoint simply because the conversation was opened. Two blue checks from the native app must wait until MLS decryption and visible presentation are implemented. The server read API remains available for that future step.


### Native Compose luxury and messaging reliability work (December 14, 2026)

- Work remains limited to `native-android/**` on `fix/android-chat-delivery-apk-2026-12-13`. The legacy Capacitor/WebView product module is frozen and is not the native app build target. No browser/PWA, desktop, VDS, API, database or production files were changed in this phase.
- Added a premium native Compose theme (deep navy, champagne accents, restrained sky-blue highlights, soft warm-grey surfaces, rounded cards), profile header with account name, Sky ID and verified marker, and icon-based bottom navigation.
- Reorganized Settings into Account, Privacy & Security, Application, Data & Support. Profile/Sky ID copy and Android notification settings perform real actions. Device/session management, chat preferences and storage management are clearly marked as not yet wired instead of displaying fake controls.
- Preserved the existing phone-discovery privacy screen under Settings → Privacy; SMS ownership verification remains a server-side prerequisite and is not bypassed.
- Added native chat filters: direct conversations, groups and bots. Direct/group filters use actual API conversation types. Bots displays an honest not-yet-connected state.
- Live chat WebSocket now reconnects after close/failure with bounded exponential backoff and refreshes the conversation list/open chat after reconnect. OkHttp sends 30-second ping frames.
- The internal MLS runtime now has a 25-second bundled-engine page-load timeout and a 45-second bridge-operation timeout, preventing an indefinite spinner when the engine fails to load or respond.
- Send is enabled only when the current conversation's MLS sync has returned `ready`; UI language no longer controls authorization to send.
- Native authentication screen received the same premium brand direction.
- The native APK build and unit test workflow is being checked against these changes. CI success proves compilation/tests only; it does not prove message delivery on a physical Samsung device.
- **Still not approved for installation over the existing app or release.** Required next acceptance: install only after identity/migration gate, sign in, open a direct chat, send both directions between two real accounts/devices, verify decrypted history after app restart, confirm delivery/read receipts, then repeat for a group without bypassing MLS Welcome.


### Native Compose luxury, send reliability and CI checkpoint (December 14, 2026)

- Latest native branch commit before this log update: `6105dd2f13e7d1d8a29c4f8b5739bc46a81a20ff`.
- Native Compose UI updated with the SKY premium theme, profile header (name, Sky ID and verified marker), icon navigation, organized settings, direct/group/bot filters and improved secure-message cards.
- The auth screen now uses the same native brand theme. Settings expose real profile copy and Android notification settings; unfinished device/session, chat-preference and storage actions are explicitly identified rather than faked.
- The chat UI enables Send only when MLS reports `ready`. An explicit retry action is available when a device Welcome/secure join is still pending.
- A failed/ambiguous delivery keeps the exact encrypted packet in the durable MLS outbox. The retry action flushes that packet without creating a duplicate message. The normal composer is blocked while that conversation has a pending outbox retry.
- MLS runtime page loading and bridge calls are bounded by 25-second and 45-second timeouts respectively.
- Live events use bounded reconnect backoff and 30-second WebSocket ping frames.
- **Automated native build passed:** GitHub Actions run `49303447858`, commit `6105dd2f13e7d1d8a29c4f8b5739bc46a81a20ff`, conclusion `success`. API tests, native MLS engine typecheck/bundle, Rust OPAQUE tests (7/7), Kotlin compilation/unit tests, native package/signer/JNI checks all passed.
- Engineering-only artifact: `sky-native-android-alpha`, artifact ID `16759099552`, expiry `2026-12-21T14:04:33Z`. The built package is `com.sky.messenger.app.multi`, version `2.0.2`, versionCode `1005`; the pinned existing native signing certificate was verified. The APK contains the OPAQUE JNI library and excludes the legacy WebView frontend.
- **Not a user release and not cleared for in-place installation yet.** The artifact is engineering verification only. Physical two-device acceptance (direct send/receive, MLS Welcome/rejoin, history restore after app restart and receipt behavior) and lossless user-data migration remain release gates. Do not uninstall or clear any currently installed app/data.


### Native chat lifecycle correction and final CI verification (December 14, 2026)

- Fixed an MLS runtime lifetime bug in `MainActivity.kt`: changing the selected conversation previously disposed both the live WebSocket and the MLS runtime. The live WebSocket now restarts independently when the selected chat changes; the MLS runtime remains alive for the lifetime of the native chat screen and closes only when that screen/runtime is disposed.
- WebSocket callbacks do not start an MLS conversation refresh before the MLS runtime is ready.
- After sending, the user draft now clears based on the confirmed result of the durable MLS outbox flush, even when the subsequent inbox/history refresh has a separate pending status. A failed/ambiguous flush still keeps the draft and the exact encrypted packet for retry.
- Final native source commit for this verification: `fae91f422018ef3cb83b45b84fda03d282fddfa9`.
- **CI passed on retry:** run `49305968606`, attempt 2, conclusion `success`. The first attempt failed before Kotlin compilation because Maven Central returned HTTP 429 while Gradle resolved the Kotlin Compose plugin; the failed attempt was a dependency rate-limit, not a Kotlin source error.
- The successful retry passed native MLS TypeScript typecheck/bundle, Rust OPAQUE JNI build and tests, native Android/Kotlin compilation and unit tests, package/signature/JNI verification, and artifact upload.
- Engineering-only artifact: `sky-native-android-alpha`, ID `16762387303`, expires `2026-12-21T14:21:40Z`. The verified package identity is unchanged from the prior native alpha. The artifact is not a user release and remains blocked from in-place installation until live physical two-device chat acceptance and lossless user-data migration are proven.


### Native Android API target correction and OPAQUE investigation (December 14, 2026)

- Correction: the previous note incorrectly treated Cloudflare Worker as the intended native backend. The user's deployment target for native Android is the owned VDS, reached at `https://msg.cobaltinc.ru`. Do not point the native client at Cloudflare unless the user explicitly changes the target.
- Restored `native-android/app/build.gradle.kts` default API origin and the API-origin unit test to `https://msg.cobaltinc.ru`.
- Restored the native APK workflow's read-only, SSH-host-fingerprint-verified retrieval of the OPAQUE public pin from the VDS auth configuration at `/etc/sky-messenger/auth.env`. The workflow verifies the public pin against the server setup; it does not deploy or mutate the VDS.
- Native workflow package/version target remains `com.sky.messenger.app.multi`, versionName `2.0.2`, versionCode `1006`, with persistent signing identity.
- Commits restoring VDS target: `2b94c05dcabe913e046442b08ebfd7193d1fb4a9` (Gradle), `fc532c9ef04c548f89e46244af3d84e30508f44f` (API-origin test), `3193ee4356e6b4c76c3f4c4f9f23e264d06d0eb9` (native APK workflow).
- GitHub Actions run `49330425545` is the current native build against the VDS. Its completion and artifact are not yet confirmed.
- The previous engineering APK already targeted the VDS and the user reported `opaque_credentials_invalid`. Therefore VDS/Cloudflare origin mismatch is not established as the cause of the failed native login. The OPAQUE wire flow, account lookup and cross-implementation compatibility remain under investigation. Do not label the login issue fixed until the native client completes login against the existing account.
- No VDS settings, services, database records, browser/PWA files, or main branch changes were made by this correction.


### Native direct-chat handshake parity with browser (December 14, 2026)

- Native conversation metadata now includes the server's created_by_public_id and other_public_id fields, so Android can distinguish the direct-chat creator from the invited account just as the browser client does.
- Native MLS direct sync now preserves the existing same-account Welcome path, treats an already-pending invite as serialized work (not as a first-device flow), and lets only the conversation-creating account initiate the initial peer KeyPackage -> Commit + Welcome exchange when the server reports no same-account source.
- The initial invitation is flushed from the durable MLS outbox before Android reports the chat ready. Existing local group state also retries its exact persisted outbox safely on sync. Non-creator devices wait for the peer Welcome; the native client does not create a competing MLS group.
- Added regression checks for creator/peer metadata, first-device peer invitation, and the distinction between an existing pending invite and a missing source.
- The first validation attempt passed 14/15 targeted tests; the remaining failure was a regression-test matcher expecting a comparison instead of the actual status assignment. Corrected the test expectation; the native bundle and Kotlin build have not yet run.


### Increment native Android update code (December 14, 2026)

- The first successful handshake-fix build used versionCode 1006, matching the prior native alpha. It must not be used as an in-place update over that APK.
- Raised both the Gradle build and APK verification version-code inputs to 1007 so Android accepts the fixed APK as an update while retaining package ID and signing certificate.
- The 1006 artifact remains archived for CI evidence only; use the 1007 artifact after its signature and package verification pass.
