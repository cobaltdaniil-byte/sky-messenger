# SKY Native Android — product specification and 23-step delivery plan

**Product decision:** SKY is a standalone, native Android messenger. It starts as an Android application, not as a website wrapped in an APK. The product goal is the familiar breadth and convenience of Telegram, with mandatory end-to-end encryption and without Telegram Stars.

**Current status:** native Kotlin/Jetpack Compose project shell and signing/request-proof tests compile successfully. No real messenger flow is complete yet. The current native screen is scaffolding only.

## 1. Non-negotiable project boundaries

- Implement new Android product code only in `native-android/**`.
- The old SKY 1.4.4 Capacitor/WebView app in `android-app/**` is frozen. Do not edit, rebuild, repackage, install over, or distribute it.
- Do not change the browser/PWA or desktop clients, `src/**`, API server, database schema, Workers, VDS, production deployment, DNS or secrets in this Android phase.
- Do not create another branch or merge into `main`. Work on the canonical branch `fix/android-chat-delivery-apk-2026-12-13`.
- Do not uninstall the existing app, clear its data, delete AndroidKeyStore keys, reset MLS groups, or discard messages/drafts.
- Keep the reserved application ID `com.sky.messenger.app.multi` and the existing persistent signing certificate. A new APK must not be installed over 1.4.4 until all release gates and lossless migration tests pass.
- Reuse existing server contracts only where they are actually compatible. Do not fake a successful send, delivery receipt, MLS join, bot response, or call when the required server contract is absent. Record missing server functionality as a blocker; server changes require a separate explicit decision.

## 2. Product vision

SKY should feel immediately familiar to a Telegram user while remaining its own product and visual identity. It is a fast, polished messenger with private conversations, groups, channels, bots, voice/video communication and the everyday convenience features users expect.

### Main navigation and appearance

- Russian-first interface, light and calm white / sky-blue visual system, clear typography, generous spacing and native Android interactions.
- Main conversation areas: **Общие**, **Группы**, **Боты**. Unread count is visible as a small red badge on the chat entry point.
- Dedicated Calls area and accessible Settings; profile and search are reachable without clutter.
- Chat list supports search, unread state, pinned chats, mute state, drafts, archive and optional folders.
- Native Android back navigation, keyboard, share sheet, media picker, permission prompts, accessibility, dark theme and adaptive layouts.
- No copied Telegram logos, names or proprietary artwork; reproduce familiar interaction patterns, not Telegram branding.

### Private conversations

- One-to-one text messages with immediate local composition, reliable send queue and clear sending/sent/delivered/read/failed states.
- Replies, forwards, edits, deletion for self/everyone where the protocol permits, reactions, pins, mentions, copy, message links and in-chat search.
- Typing/presence indicators and read receipts controlled by privacy settings.
- Photos, videos, documents, files, contacts and location sharing, with previews and download controls.
- Voice messages with record, pause, cancel, playback speed and background playback.
- Drafts survive app restarts and temporary network loss. Failed sends can be retried without creating duplicate messages.
- Per-chat notification and media settings.

### Groups and channels

- Private/public groups, invite links, member list, admins and moderators, granular permissions, bans/restrictions, slow mode, pinned posts, mentions, reactions, polls and topics/threads.
- Group membership changes must be cryptographically reflected in the MLS epoch. Removed members must not decrypt future group messages.
- Channels support one-to-many publishing, admin roles, scheduled posts, reactions, view counters where the service contract supports them, and optional linked discussion groups.
- Do not display a member as securely joined until the corresponding MLS KeyPackage/Welcome/Commit flow has actually completed.

### Bots

- Bot directory/search, bot profile, start/stop, commands, command menu, inline keyboards, callback buttons and bot-to-user conversations.
- Bot permissions and clear disclosure that a bot is an automated account, not a human.
- A bot must not be able to read a private conversation unless the user explicitly sends content to it or adds it to a group with clear permissions.
- Bot hosting/runtime and server-side callbacks are dependent on an existing compatible service contract. The Android app must not pretend it can host remote bots by itself.

### Voice and video communication

**First call milestone:** ordinary one-to-one audio calls, integrated directly into a private chat and contact profile.

- Outgoing call, incoming call screen/notification, ringing, connecting, active, reconnecting, ended, declined, busy and missed-call states.
- Mute, speaker, Bluetooth headset/audio route, call duration, signal quality, hang-up and return-to-chat controls.
- Network change recovery and clear error messages; no endless “connecting” state.
- Call history with direction, date, duration and missed-call status.
- Later: one-to-one video, group audio/video rooms, screen sharing, picture-in-picture and call links, subject to service support and security review.
- One-to-one media must use end-to-end protected WebRTC transport. TURN relays may forward encrypted packets but must not receive media decryption keys. Group-call E2EE requires a reviewed group media-key design (for example MLS-derived keys with an authenticated media frame layer); do not claim E2EE merely because a call uses WebRTC.

### Other expected messenger features

- Stories/status updates with audience controls and expiration.
- Contact discovery by explicit address-book permission; manual search by unique SKY ID; phone number is private by default.
- Profile photo, display name, bio, unique ID, verification marker and account privacy controls.
- Block/report, last-seen visibility, online visibility, read receipt and call permissions.
- Notification controls, notification previews privacy, quiet/mute periods and Android push delivery.
- Message search, chat archive, pinned chats, folders, unread filters, storage management and media auto-download controls.
- Multi-device sessions, device list, session revoke, security alerts and recovery.
- Local app lock by PIN/biometric where available.
- Accessibility, localization, dark theme and battery/data-conscious background behavior.

**Explicit exclusion:** Telegram Stars and any Stars-dependent feature. Do not add a Stars balance, Stars purchase, Stars payments or a Stars economy.

## 3. Mandatory security model

Encryption is foundational, not a later feature toggle.

1. **Private message content:** end-to-end encrypted on the sender device and decrypted only on authorized recipient devices. The server relays/stores ciphertext, not message plaintext or content keys.
2. **Attachments:** encrypt files before upload; encrypt filenames/metadata that are not required for routing; authenticate chunks and verify integrity on download.
3. **Groups:** use a reviewed RFC 9420 MLS implementation with durable group state, epoch tracking, KeyPackage lifecycle, Welcome/Commit processing and membership removal semantics.
4. **Authentication:** native OPAQUE implementation interoperable with the existing server's exact suite and serialization. Never send the account password to a normal login endpoint or store it on disk.
5. **Device identity:** keep signing private keys non-exportable in AndroidKeyStore where supported. Bind signed requests and cryptographic device identity to a stable device record.
6. **Recovery:** recovery phrase/key flow must be independently tested. Never upload or log the plaintext recovery phrase or private account keys.
7. **Local data:** encrypt sensitive local database fields and attachment files. Protect encryption keys with AndroidKeyStore. Do not write plaintext messages, tokens, passwords or key material to logs, crash reports or analytics.
8. **Transport:** HTTPS only; reject cleartext traffic; validate host/certificate configuration and request signatures according to the existing contract.
9. **Calls:** signaling is authenticated and protected. Media encryption and key ownership are documented separately for one-to-one and group calls.
10. **Transparency:** distinguish message encryption from metadata privacy. The service may still observe account identifiers, routing, timestamps, delivery state, IP/network data and approximate traffic sizes.

No feature is considered secure merely because a lock icon is shown. Cryptographic interop tests, negative tests and protocol review are release requirements.

## 4. Native app architecture

- **UI:** Kotlin + Jetpack Compose, Material 3 components with a SKY design system.
- **Presentation:** single-activity navigation, ViewModels, lifecycle-aware state, unidirectional UI state and explicit loading/empty/error states.
- **Domain:** repositories and use cases for identity, contacts, conversations, groups, attachments, calls, notifications and settings.
- **Local persistence:** Room database and encrypted file storage; durable outbox/inbox, drafts, pagination, tombstones and sync cursors.
- **Keys and cryptography:** AndroidKeyStore device signer; native OPAQUE boundary; RFC 9420 MLS engine; vetted AEAD/key derivation; no home-grown cryptography.
- **Network:** typed HTTPS API client, authenticated WebSocket/realtime channel where supported, bounded retries, idempotency keys and offline-safe queues.
- **Background work:** WorkManager for durable sync/upload/download work; Android push notifications for incoming events; foreground service only where Android requires it for an active call.
- **Audio/video:** native Android audio focus/routing and a maintained WebRTC implementation after signaling and E2EE compatibility are established.
- **Diagnostics:** user-visible actionable errors for failed sends, auth, MLS and calls; redact secrets and message content from technical logs.

Keep modules separable: app, core/model, core/network, core/storage, core/crypto, feature/auth, feature/chats, feature/contacts, feature/calls, feature/groups, feature/bots, feature/settings. The first implementation may keep a small number of Gradle modules, but the boundaries must remain explicit.

## 5. Delivery plan — 23 ordered steps

The first usable vertical slice is private messaging plus one-to-one audio calls. Groups, bots, video and the broader Telegram-like feature set follow on top of the same stable native foundation.

| # | Stage | Definition of done |
|---:|---|---|
| 1 | Freeze scope and product contract | This document is authoritative; only `native-android/**` changes in this phase. |
| 2 | Native project foundation | Reproducible Gradle build, Compose theme, navigation, app lifecycle, package/signing checks. |
| 3 | Native diagnostics and state model | Consistent error model, redacted logs, loading/offline/empty states, no false success UI. |
| 4 | Secure local storage | Encrypted Room/file storage, AndroidKeyStore key wrapping, migrations and backup policy tested. |
| 5 | Device identity | Stable AndroidKeyStore signing identity, signed-request interoperability and key-unavailable recovery behavior. |
| 6 | OPAQUE registration and login | Native registration/login interoperate byte-for-byte with the existing server; cookie/session persistence and logout work. |
| 7 | Account recovery and profile | Recovery phrase verification, encrypted key envelopes, profile and unique SKY ID without exposing phone by default. |
| 8 | Contacts and discovery | Permission-based address-book matching, manual SKY ID search, block/report basics. |
| 9 | One-to-one encrypted messaging | Two real test accounts can exchange E2EE text; sender/recipient decrypt correctly; server stores ciphertext only. |
| 10 | Reliable chat behavior | Outbox/inbox, offline retry, idempotency, delivery/read state, replies, edits/deletes, reactions, pins, drafts and chat search. |
| 11 | Encrypted attachments and voice messages | Photo/video/document/file and voice-note encryption, upload/resume/download/integrity verified. |
| 12 | One-to-one audio calls | Real incoming/outgoing call, protected media, mute/speaker/Bluetooth, call lifecycle, missed calls and network recovery. |
| 13 | Core-slice QA on real Android devices | Chat + audio call stress tests, process death, background/foreground, poor network, permissions and battery behavior. |
| 14 | MLS group foundation | Interoperable MLS state persistence, first-device bootstrap, KeyPackage lifecycle, Welcome/Commit and epoch recovery. |
| 15 | Secure group chats | Multi-member E2EE, membership changes/removal, roles, permissions, invite links, topics and moderation. |
| 16 | Channels | Private/public channel UX, publishing roles, scheduled posts and linked discussions supported by real service contracts. |
| 17 | Bots | Bot discovery, commands, keyboards, callbacks and bot isolation; requires compatible bot service/runtime. |
| 18 | Video and group communication | One-to-one video and group audio/video; E2EE media-key design verified; PiP and screen share where supported. |
| 19 | Stories and social features | Stories/status, audience lists, expiry, reactions and view/privacy controls. |
| 20 | Notifications and multi-device management | Incoming push, privacy-safe previews, device/session list, revoke and multi-device cryptographic sync. |
| 21 | Telegram-like daily-use features | Folders, archive, pinned chats, advanced search, themes, storage controls, polls, scheduled messages and settings completeness. |
| 22 | Security, compatibility and migration audit | Interop vectors, penetration review, database migration, legacy-data read-only migration, update/signing and no-data-loss tests. |
| 23 | Native release candidate and user update | Only after all prior gates pass: signed APK, package/certificate match, upgrade-over-1.4.4 test on a preserved test copy, then explicit user-approved release. |

## 6. First implementation target: chat + audio call

Do not start by implementing a large set of empty tabs. Build one complete journey end to end:

1. Launch native SKY and restore a valid session, or show native registration/login.
2. Open the chat list and search/select a contact by SKY ID.
3. Open a one-to-one chat and see real persisted messages.
4. Compose and send encrypted text; show sending, sent, delivered, read or actionable failure state.
5. Reply, react, edit/delete according to server policy, and retain drafts across restart.
6. Start an audio call from the chat; show incoming call on the other account/device.
7. Talk with mute, speaker and Bluetooth controls; handle network switch and call end.
8. Return to the same chat with call history and messages intact.
9. Repeat after process kill, device restart and temporary network loss.

A demo with hard-coded contacts/messages, local-only fake delivery, simulated call screens, plaintext fallback or bypassed MLS/OPAQUE does not meet this target.

## 7. Definition of complete and release gates

A feature is complete only when its UI, data, server contract, cryptographic behavior, failure handling and tests are all present. A build passing compilation is necessary but does not mean the messenger works.

Before any native APK is offered for installation over 1.4.4:
- OPAQUE registration/login/recovery interoperate with the currently deployed server.
- Two independent accounts exchange E2EE messages and encrypted files.
- MLS group flows pass first-device and multi-device tests, including member removal.
- One-to-one audio calling works on real devices across Wi-Fi/mobile networks and audio routes.
- Local data, drafts, account identity and cryptographic state survive restart and app update.
- Legacy data migration is tested read-only first and proven lossless.
- Package ID and persistent signer match the currently installed app.
- No plaintext secrets or message content appear in logs, backups or server payloads.
- User explicitly approves installation/replacement.

Until then, the current 1.4.4 installation remains untouched, and engineering alpha artifacts are not user updates.
