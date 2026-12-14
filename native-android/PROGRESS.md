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
| 3 Diagnostics/state model | PARTIAL | Typed network/crypto error codes; no complete user-visible diagnostics UI yet. |
| 4 Secure local storage | PARTIAL | AndroidKeyStore AES-GCM vault and encrypted local values; Room schema/database not yet implemented. |
| 5 Device identity | PARTIAL | Native AndroidKeyStore device signer and request proof; live device registration interop remains unverified. |
| 6 OPAQUE auth | PARTIAL/BLOCKED | Rust/JNI protocol implementation builds; deployed server interop not tested. Independent OPAQUE server public-key pin is not yet available in trusted build configuration, so auth must remain disabled. |
| 7 Recovery/profile | PARTIAL | Native BIP-39 phrase/seed derivation; account key envelopes and recovery-signature interop remain to be verified. |
| 8 Contacts | PARTIAL | Runtime READ_CONTACTS permission and native phonebook reader/display in Contacts tab; names and phone numbers remain local. Phone-number account discovery/sync is not implemented. | No functional screens or live requests yet. |
| 9 E2EE one-to-one messages | NOT STARTED | Requires native MLS interoperability and device registration. |
| 10 Reliable chat | NOT STARTED | Durable outbox/inbox, receipts and drafts not wired. |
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

### Local phonebook access

- Android manifest declares `READ_CONTACTS`; the permission is requested only when the user opens Contacts and chooses **Разрешить доступ к контактам**.
- Native code reads contact display names and saved phone numbers through `ContactsContract.CommonDataKinds.Phone`.
- Entries are grouped by contact and duplicate phone rows are removed. A manual refresh is available.
- The address book is not uploaded, hashed, cached on a server, or written into SKY account storage. No `READ_PHONE_NUMBERS` permission is requested because that permission is for the handset's own subscription number, not address-book entries.
- Discovering which saved phone numbers belong to SKY accounts requires a separate privacy-preserving server protocol and user-visible sync control; the current profile route accepts public SKY IDs, not phonebook numbers.
