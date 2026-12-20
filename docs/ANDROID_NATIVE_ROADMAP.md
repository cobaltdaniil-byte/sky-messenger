# SKY Messenger — Native Android roadmap (23 stages)

**Scope:** only the native Android application in branch \`native/android-kotlin-foundation-2026-12-14\`.
Do not modify Web/PWA, desktop, VDS, server, API contracts, database schema, production, DNS, or secrets.

## Architecture decision — 17 December 2026

The owner selected Telegram-style Cloud Chats for ordinary SKY messaging instead of requiring a new MLS device handshake for each chat. The native app uses the deployed VDS cloud-message API: Android encrypts each message with a fresh AES-256-GCM key and wraps that key for the VDS with RSA-OAEP/SHA-256; HTTPS protects the client/server connection; PostgreSQL stores the encrypted envelope; the VDS decrypts for multi-device history synchronization. This is NOT end-to-end encryption because the server holds the private key and can read message content for synchronization. Do not label Cloud Chats as E2EE or Secret Chats.

Existing Android SQLCipher/OpenMLS files, identity records, AndroidKeyStore aliases, and legacy messages are retained. The native app has no normal-flow MLS store initializer; only an already-existing local history store may be opened read-only. New Cloud Chats never publish KeyPackages or require Welcome/Commit. A failed or absent local-history read never deletes or resets that store.

The Web/PWA code, VDS backend, PostgreSQL schema/data, DNS, production, and main branch are outside this native branch. The VDS cloud API is deployed separately on feature/vds-node-migration. Native source integration still requires a successful native CI run and a Samsung Galaxy S24 FE smoke test. No APK is being built before the final device/upgrade gates; stage 23 remains last.

The final signed APK is stage 23. Intermediate CI debug compilation is only a validation check; it is not a release APK or user delivery.

## Stages

1. **Repository and API audit** — inspect Android architecture, existing VDS contracts, identity, signing, CI and data-preservation rules. Status: complete (source audit; live API feature status still needs read-only verification).
2. **Native visual foundation** — premium SKY palette, fixed bottom navigation, top actions, responsive native layout. Status: implemented; CI pending.
3. **Themes and settings shell** — light/dark/SKY themes persisted locally; Telegram-inspired settings categories. Status: implemented; individual advanced controls remain to be wired.
4. **Native session login and restore** — use existing OPAQUE login, protected session store, current-account restore. Status: implemented; CI pending.
5. **Native OPAQUE registration** — existing start/finish API, encrypted profile and key envelopes, 12-word recovery phrase, verification of words 3/5/11 before account creation. Status: implemented; CI pending; no live registration request sent.
6. **Device identity lifecycle** — register current device using existing Android Keystore identity, verify session persistence, manage device sessions without deleting aliases. Status: native API client + settings UI implemented; CI and Samsung device validation pending.
7. **Contacts and user search** — load contacts, search by public ID, profile cards and contact requests using existing endpoints. Status: implemented in native UI and API client; CI passed on commit `b1073b0aa2703c6b3a4a08c0d78a7daa16c1149b`; real account/device validation pending.
8. **Direct conversation creation** — open account-owned direct conversations through the deployed VDS API; preserve contact and block rules. Status: native screen now opens cloud-message history; CI and Samsung device validation pending.
9. **Legacy local-history compatibility** — keep the old SQLCipher store and registered device identity intact for historical data. New Cloud Chats never initialize or mutate this store. Status: strict existing-file SQLCipher `READ_ONLY` reader and local-history merge implemented; no `ensureReady()`, schema creation/migration, or file creation on this path. Exact-source CI and device restore validation pending.
10. **Legacy AndroidKeyStore identity preservation** — retain existing signing aliases and identity metadata without requiring them for ordinary Cloud Chats. Status: no identity/alias changes; the unused new-store initializer was removed; physical-device compatibility validation pending.
11. **Legacy KeyPackage lifecycle** — no new KeyPackages are published for Cloud Chats. Existing packages and server records are retained; new KeyPackage/Welcome/Commit operations are out of scope for ordinary messages.
12. **Cloud group conversations** — open account-owned groups through the same HTTPS cloud-chat flow; send/receive messages without Welcome/Commit. Status: native direct and existing group Cloud Chat paths implemented; group create, invite, member list, admin, removal and metadata UI now use the existing VDS contracts; CI/device validation pending.
13. **Native cloud-message encryption** — AES-256-GCM per-message data key + RSA-OAEP/SHA-256 VDS public key; verify key ID and bind ciphertext to conversation/message/sender via AAD. Status: implemented with HTTPS; the VDS can decrypt for account synchronization, so this is not E2EE. Exact-source native CI pending.
14. **Chat history and receipts** — load server history, mark read and display delivery/read counts; retain old local SQLCipher history read-only when present. Status: history pagination (50-message pages using the existing `before` timestamp cursor), read/delivery receipts, live invalidation refresh and reconnect reconciliation are implemented in Kotlin; exact-source CI and Samsung device regression pending.
15. **Groups and group administration** — group metadata, invites, membership and permissions through existing API. Status: native create/join/invite/member/admin/remove/edit UI implemented; group message author names and verified `✓` markers are loaded from the existing members API; CI and two-account device validation pending.
16. **Files, photos, video and voice messages** — media upload/download, previews and limits. Status: blocked pending an owner-approved server/API capability: the inspected VDS messaging contract currently exposes encrypted text-message send/history only; no established attachment upload/download or voice-message routes were found. Do not add a fake client UI or invent endpoints.
17. **Push notifications** — Android notification channels, unread badges, secure notification payloads and tap routing. Status: Kotlin FCM service, token registration, generic data-only notifications and tap routing implemented; Firebase app configuration and real two-device delivery test pending.
18. **Security and device settings** — PIN/biometric lock, active sessions, blocked users, privacy controls. Status: current-device registration, active-device list/revocation, blocked-contact list/unblock and navigation from privacy settings implemented; PIN and biometric app lock remain pending.
19. **Call protocol verification** — verify the actual VDS ICE/signaling endpoints read-only; do not infer support from Web UI code alone. Status: native client is wired to the existing authenticated VDS signaling WebSocket and ICE configuration; live call smoke test pending. No server/API changes in this branch.
20. **Native audio/video calls** — integrate Android WebRTC only after stage 19 confirms a compatible existing signaling service. Status: native WebRTC audio/video call manager, permissions, local/remote preview, mute, speaker/earpiece switching, camera, hardware echo/noise suppression where supported, encrypted local call history and teardown UI implemented; two-device test pending.
21. **Stories and bots** — implement only where the existing API supports them; otherwise document the server dependency and do not fake it. Status: native Stories and BotFather/personal/public bot UI and client repositories exist, but corresponding routes were not found in the inspected VDS source branch and the deployed authenticated API could not be verified from this environment. Keep the stage open; do not claim these features work until their VDS contracts are confirmed.
22. **Device regression and upgrade validation** — test on Samsung Galaxy S24 FE, install over existing APK, preserve account/data/Keystore aliases, exercise all supported flows. Status: pending.
23. **Final signed APK** — release build, verify signature/version/update compatibility, publish APK and release report. Status: not started; must remain the last stage.

## Current checkpoint

- Current implementation commits are recorded in \`docs/WORK_LOG.md\`.
- Contacts checkpoint: `b1073b0aa2703c6b3a4a08c0d78a7daa16c1149b`; CI run `49558460664` passed all checks without APK packaging. Current MLS store implementation checkpoint: `23ad4286b070940f923855d20382c5dcd76415d4`; CI pending.
- CI run for that code checkpoint: \`49544036027\`; do not mark stages 2–5 validated until it completes successfully.
- Do not merge to \`main\` or change production without explicit approval.


- Latest signer compatibility correction: normal SQLCipher bootstrap no longer creates or restores the separate Rust Ed25519 signer. Commits `0556010cbcadc155e725ba8e99d727246d4505f0` and `161840f32e23a7eb96bd17d85aad0ae6e2551dde`; details in WORK_LOG. Stage 10 remains incomplete until JNI signer integration and end-to-end cryptographic tests pass.

- Latest source checkpoint for KeyPackage builder/JNI/Kotlin wiring: `4e3c99cbfa057bbce8f9a3d38871f589b50ff2ed`; latest docs checkpoint: `7feebc78b5de53d368273ff9ddebeddf7a020df2`. Awaiting a non-cancelled CI run before marking code validated.

- Latest source fix: `9f7fd7aa7a0ca8bae8fcc75cde8ad75893f07b00` (imports the OpenMlsCrypto trait required by the OpenMLS ciphersuite capability check). CI run `49620790710` passed all 12 steps: Rust OpenMLS/SQLCipher tests, OPAQUE Rust + Android ARM64 JNI compile, read-only pinned VDS OPAQUE public-key retrieval, native-only dependency check, envelope compatibility tests, and Kotlin source compilation. No APK was packaged.
- Stage 10 status: source compilation and current automated tests pass; device-level AndroidKeyStore callback signing and KeyPackage private-bundle persistence still require isolated end-to-end validation. No live KeyPackage has been generated or published. Work log: `b62cde363837e1a71764a0d8aa3ccd7213f44a6c`.

- Additional native hardening: Rust MLS device UUID validation now matches the server's RFC 4122 version/variant checks, with positive and negative tests; source commit `c7551d3416603d355911c01f0200dc5bfa3e8f0b`. A fresh CI run must verify this small follow-up.

- Latest UUID-parity CI run `49622616019` passed all 12 substantive steps. Added isolated KeyPackage signature and private-bundle persistence coverage in code commit `3c03b18bd5dae2a11bcd7ea93fa867673d81655c`; test CI pending. See WORK_LOG for exact boundaries and safety guarantees.


- Complete isolated KeyPackage round-trip test is now in code commit `c02de099655a12c1a36ead5082b0cdcb239a5c90` (the preceding `3c03b18` commit only introduced signer injection). CI run `49624689511` / 159 is in progress. The test uses only an ephemeral test signer and temporary SQLCipher database; it validates the public signature and confirms the stored private bundle remains available after reopen. No live account or VDS publish path is involved.

- Test CI run `49624689511` failed at Rust test compilation: OpenMLS 0.9 requires a generic sized signer and the TLS Deserialize import must use OpenMLS's re-export. Both compile issues were corrected in `e5bb79a16fc87af7b224424c9f7873e1f0c8bb20`; fresh CI validation is pending. No runtime test or live data was touched by the failed run.

- CI run `49625373069` exposed one test-only OpenMLS API mismatch: compare `SignaturePublicKey.as_slice()` rather than the wrapper directly to bytes. Fixed in `5664a144a6f8104c6afc17121c81042396d9fc98`; fresh CI pending. No runtime or live-account behavior affected.


## Latest verified checkpoint — 2026-12-15

- Branch HEAD: `a927c880e483854f73a8680b6ae36fbabe959d22` (documentation checkpoint; source tested at parent code commit `5664a144a6f8104c6afc17121c81042396d9fc98`).
- GitHub Actions run `49626388085`, job `152835241119`: **success**, all 12 substantive steps completed. In particular, the isolated OpenMLS KeyPackage round-trip test passed, including signature validation and private HPKE bundle persistence after SQLCipher reopen.
- Stage 10 is **CI-verified but not device-complete**: actual AndroidKeyStore callback signing on the Samsung device remains outstanding. Stage 11 publish/claim remains gated; no live KeyPackage was generated or published.
- This run compiled native Android sources only; no APK packaging, no main merge, no Web/PWA/desktop/server/VDS/database/production changes.


- **Current validation correction — 2026-12-15:** CI run `49629742854` on commit `ac7139b0825c5a37e94fb1ca8ba7b4576600e2dc` failed in the first Rust MLS test step at `key_package.rs:119`: `RustCrypto` has no `crypto()` method. Fixed by passing `&RustCrypto` directly to `KeyPackageIn::validate`. Source fix commit: `eb1908cd23d7e6b29988147ab71b96cf02de8c2e`. This correction is **not yet CI-verified**; do not treat run 49629742854 as success. The previous successful isolated round-trip run `49626388085` still applies only to its exact earlier code SHA. Stage 10/11 remain incomplete pending a fresh native CI run and AndroidKeyStore callback verification.



## Current checkpoint — 2026-12-15 (MLS signer callback hardening)

- Stage 10 of 23. The native OpenMLS KeyPackage builder and isolated SQLCipher private-bundle round-trip test are implemented. The previous fully successful CI run `49626388085` validates its exact tested code SHA only; a later Rust validation correction has not yet completed a fresh successful run.
- Hardened the AndroidKeyStore signing callback in commit `07c36678b4d494e0a97120e9aa1807d4e8c0c783`: before every signature it now verifies that the persisted device UUID is unchanged and that the current scoped AndroidKeyStore public key still matches the expected registered key. The private key remains non-exportable.
- GitHub Actions run `49638243903` was observed for workflow-comment commit `0f92dde0eb09a2239f57a2f21c43352206819390`; its OpenMLS/SQLCipher test step passed, but the run had not yet reached later steps at the last inspection. New push-triggered run `49638963161` for the callback hardening commit is pending; no success claim until it completes.
- No live KeyPackage has been generated or published. Do not enable publish/claim until CI and isolated AndroidKeyStore callback tests pass. No APK, no main merge, no Web/PWA/desktop/server/VDS/database/production changes.



- **Stage 10 update — 2026-12-15:** native CI run `49638963161` passed all 12 substantive steps for the AndroidKeyStore signer callback revalidation change. The callback now rechecks the persisted device UUID and registered public key before each signature. Added six isolated JVM tests in commit `8646cb404e08fa37670d9ded5d6d337e6d26a88c`; that newest test commit is not yet CI-verified. Stage 10 remains open until the new tests pass and actual disposable-device AndroidKeyStore signing is exercised. Stage 11 publish/claim remains gated. APK stays at stage 23.



- **CI gate for callback JVM tests:** run `49641770564` is still in progress. At the latest check, OpenMLS/SQLCipher tests had passed and OPAQUE Rust + ARM64 JNI compilation was running after successful toolchain setup. The six tests are committed but not yet verified by CI. Do not advance Stage 10 or begin Stage 11 publishing until this run completes successfully.


- **2026-12-16 callback test correction:** CI run `49641770564` failed only in `wipesTemporaryPublicKeyBytesAfterComparison`. The test reused the same mutable public-key byte array for two callback reads; production correctly wiped it after the first comparison, so the second read returned zeros. Fixed the test to provide a fresh buffer per read and assert both buffers are wiped. Test fix commit: `9af16823c691e32e383057c12afaa4d3b1f84554`. New CI run `49730116812` is queued/in progress for this exact SHA. Stage 10 remains open until the complete run passes and disposable-device AndroidKeyStore signing is verified. Stage 11 publish/claim remains gated; APK remains stage 23.

## Latest verified checkpoint — 2026-12-16 (callback JVM tests)

- Code/test commit: `9af16823c691e32e383057c12afaa4d3b1f84554`.
- GitHub Actions run `49730116812`, job `153193969573`: **success**; all 12 substantive steps completed, including OpenMLS/SQLCipher tests, OPAQUE Rust + ARM64 JNI build, read-only retrieval of the pinned VDS public key, native-only dependency guard, JVM unit tests and Android source compilation.
- The six signer-callback JVM tests now pass, including identity/key revalidation, rejection of changed or missing identity/key, early payload rejection, and wiping temporary public-key buffers.
- Stage 10 remains **not device-complete**: signing through a real AndroidKeyStore key on a disposable Android device/emulator has not yet been exercised. Do not use or mutate the user's live identity/aliases for this test.
- Stage 11 publish/list/claim remains gated. The native KeyPackage and repository code are present, but no live KeyPackage has been generated or published; publishing to a live account requires explicit user approval after isolated validation.
- No APK was packaged. No PR was opened, no merge/deployment occurred, and no Web/PWA/desktop/server/VDS/database/production changes were made.

## Priority correction — functional chat is the immediate target (2026-12-16)

The user-facing deliverable is a working native Android conversation, not a long sequence of infrastructure-only checkpoints. Stages 12–14 (MLS group lifecycle, application-message encryption/decryption, and conversation history/receipts) are now the active implementation priority. Stage 10's disposable AndroidKeyStore device check remains required, but must not block isolated MLS group/message engine work. Stage 11 live KeyPackage publication remains gated; no live account KeyPackage may be published without explicit approval.

### First verified implementation increment

- Added an isolated two-member OpenMLS application-message round-trip test in `android-app/native-mls/src/storage.rs`.
- Test-only Alice and Bob each use a separate temporary SQLCipher database and ephemeral software signer. It creates a group, adds Bob through a Welcome, encrypts an application message with Alice, processes/decrypts it with Bob, and compares the recovered bytes. It removes only the two temporary test databases.
- Source commit: `645942d8b28140fb20a5a16359450e68ac23b86f`.
- CI run `49734645625` was observed for this exact commit and is currently in progress. Do not mark the test passed until the run completes successfully.
- This is an engine-level test only; it does not yet wire Android UI send/receive, JNI group lifecycle, or live VDS delivery. No live identity, KeyPackage publication, APK, server/VDS/database/production, Web/PWA/desktop, PR, or main-branch change.
- Next: use the test result to build the native group lifecycle and application-message JNI boundary, then connect it to the existing authenticated MLS delivery transport and the native conversation screen. Keep the existing Web messenger untouched.

## Current checkpoint — 2026-12-16 (native MLS chat path implementation)

- Active priority remains a working native Android conversation. The code now contains an OpenMLS group engine (`group.rs`) for create/add-member, Welcome join, application-message encryption and authenticated decryption, all using the existing SQLCipher store and AndroidKeyStore signing callback.
- JNI and Kotlin wrappers are in place for group lifecycle and application messages. Conversation-to-GroupId bindings are stored immutably in the account/device SQLCipher database.
- A native conversation repository now connects claimed recipient KeyPackages and the existing authenticated MLS delivery transport. The native conversation UI has an actual text composer and displays only successfully decrypted MLS messages; sending encrypts before transport. No plaintext fallback.
- Source checkpoint: `924d7debb6447a4f03ebd24ada5abfb6c081cf28`; GitHub Actions run `49736711470` is still running at this checkpoint. Treat the result as pending until complete.
- Important constraints: this first direct-chat path requires an already-published recipient KeyPackage. Publishing the current device's live KeyPackage remains disabled and requires explicit user approval. Incoming proposal/Commit processing and multi-member group changes remain unfinished. Encrypted local chat-history persistence/restore is the next functional block.
- Stage 10 device-specific AndroidKeyStore test remains open but does not block isolated MLS work. Stage 11 live publish remains gated. APK packaging is still final Stage 23.
- No Web/PWA/desktop, server/VDS/database/production, main branch, live account, live AndroidKeyStore alias, PR, deployment or APK changes.


### Follow-up compile correction — 2026-12-16

- Fixed the missing `OpenMlsCrypto` trait import and removed unused imports in `group.rs` after CI identified the compile error.
- Fix commit: `57dfa14ef04a5027a4e35df3fa532f4b9206af52`.
- CI run `49743918830`: OpenMLS/SQLCipher test step passed; OPAQUE Rust tests and ARM64 JNI compilation are in progress. VDS read-only and Kotlin source compilation remain pending. No APK packaging.
- The next functional increment remains SQLCipher-backed local message history and restore, followed by safe MLS control-message processing. Do not publish a live KeyPackage or modify production/server state.


### 2026-12-16 progress — local history implementation

- [x] Add SQLCipher-backed native conversation-message table with bounded message size and history page.
- [x] Idempotent insert and conflicting client-message-ID detection.
- [x] JNI save/load bridge with bounded SKYH1 framing and temporary-buffer zeroization.
- [x] Kotlin manager and strict history-frame decoder.
- [x] Save outgoing text only after transport acceptance.
- [x] Save incoming text only after successful MLS decryption and before acknowledgement.
- [x] Restore up to 500 chronological messages from SQLCipher when opening a conversation.
- [ ] Run native CI against the new history commits and fix any failures.
- [ ] Add end-to-end app-level restart/history tests on Android.
- [ ] Continue with incoming MLS Proposal/Commit processing; unsupported control packets remain unacknowledged.
- Note: the passing CI run `49743918830` is for the earlier exact head `57dfa14...`, not the later history commits. Do not treat it as validation of this block. APK packaging remains Stage 23.


## 17 December 2026 — Native CI test-runtime fix

Run 50144608408 passed Rust/OpenMLS, OPAQUE, both JNI architectures, pinned VDS public-key read, and native-only WebView/Capacitor guard. Four Cloud Chat crypto JVM tests failed because Android's host-test org.json is a stub. Added test-only org.json:json:20261213; this dependency is not included in the APK runtime. Await exact-HEAD CI before marking Kotlin validation complete. No APK, device state, user identity, Web/PWA, backend or production changes.

## 18 December 2026 — Home actions

The native messenger header search and plus actions now call the existing SKY ID profile lookup and direct-conversation API, respectively. New chat refreshes the account conversation list and opens the resulting conversation. No server/API change.
## 18 December 2026 — Live native synchronization

The existing authenticated native WebSocket now routes message.created, conversation.changed, receipt.updated and stories.changed invalidation events to MainActivity while retaining call.* handling. Chat content is refreshed through the authenticated HTTPS API; no message text is sent over the live event socket. Drafts remain intact during refresh.
## 18 December 2026 — Live reconnect reconciliation

The native live WebSocket reconnect path now triggers REST reconciliation for conversations and stories, with contacts/bots refreshed when their tabs are active and the selected chat refreshed without discarding the draft.
## 18 December 2026 — Native profile avatar

The account screen now uses the existing authenticated self-profile/avatar endpoints to show and upload/delete the account JPEG avatar. The image is re-encoded and bounded to 256 KiB on device. Display-name editing is not exposed because the existing API has no update route; no backend changes were made.

## Release identity correction — 18 December 2026

- The installable native release must retain `applicationId = com.sky.messenger.app`; the `.icetest4` application ID is reserved for debug-only builds.
- Release CI now retrieves the persistent signing identity from the verified VDS signing directory and checks certificate fingerprint `A948F626852518EA0371D0C77B9B4257E9D5A37B349627D4AE4B7BA7A9A6A187`. It must fail closed if that exact key is unavailable or mismatched; never create a new key.
- Native release version is set to `2.0.5 (1005)` to supersede the previously reported installed build `1004`.
- Stage 23 remains incomplete until the exact-source signed APK build succeeds, its package/certificate/version checks pass, and an install-over-existing-app test confirms account, chats, files and existing local data remain available.


## Дополнительная контрольная точка — 20 декабря 2026 г. (исправления плеера и статусов)

- Предыдущая нативная контрольная сборка: SKY Messenger **2.1.4 / Build 1019** (commit `37c92a834d009eb82b8ac2bb88df8519e7249758`). Следующая корректирующая версия — **2.1.5 / Build 1020**.
- По сообщению владельца уменьшен размер круглой Play/Pause-кнопки и самих пиктограмм в голосовом сообщении. В нативной истории двойная галочка прочтения теперь выделяется акцентным синим цветом отдельно от серого времени; статус чтения берётся из существующего `read_count`.
- По отдельному запросу владельца исправляется браузерный seek: Blob URL голосового сообщения теперь привязан к неизменяемому `deliveryId`, переживает повторную отрисовку истории и отзывается только после удаления сообщения из видимой истории или закрытия страницы. Добавлен регрессионный тест стабильности/очистки URL.
- Изменения не требуют новых серверных маршрутов, миграций, изменения базы, VDS, DNS, production или подписи приложения. APK 2.1.5 считается готовым только после успешной нативной CI-сборки и проверки подписи; физическая проверка на Samsung остаётся отдельным обязательным шагом.


- Дополнительная правка receipt sync в версии **2.1.5 / Build 1020**: при объединении истории после прокрутки к старым сообщениям свежая страница API теперь имеет приоритет над уже показанной копией того же сообщения. Это сохраняет актуальные `delivered_count/read_count` вместо устаревших значений. При подгрузке старой страницы, наоборот, текущая история остаётся приоритетной для возможных пересечений.
