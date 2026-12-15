# SKY Messenger — Native Android roadmap (23 stages)

**Scope:** only the native Android application in branch \`native/android-kotlin-foundation-2026-12-14\`.
Do not modify Web/PWA, desktop, VDS, server, API contracts, database schema, production, DNS, or secrets.
The final signed APK is stage 23. Intermediate CI debug compilation is only a validation check; it is not a release APK or user delivery.

## Stages

1. **Repository and API audit** — inspect Android architecture, existing VDS contracts, identity, signing, CI and data-preservation rules. Status: complete (source audit; live API feature status still needs read-only verification).
2. **Native visual foundation** — premium SKY palette, fixed bottom navigation, top actions, responsive native layout. Status: implemented; CI pending.
3. **Themes and settings shell** — light/dark/SKY themes persisted locally; Telegram-inspired settings categories. Status: implemented; individual advanced controls remain to be wired.
4. **Native session login and restore** — use existing OPAQUE login, protected session store, current-account restore. Status: implemented; CI pending.
5. **Native OPAQUE registration** — existing start/finish API, encrypted profile and key envelopes, 12-word recovery phrase, verification of words 3/5/11 before account creation. Status: implemented; CI pending; no live registration request sent.
6. **Device identity lifecycle** — register current device using existing Android Keystore identity, verify session persistence, manage device sessions without deleting aliases. Status: native API client + settings UI implemented; CI and Samsung device validation pending.
7. **Contacts and user search** — load contacts, search by public ID, profile cards and contact requests using existing endpoints. Status: implemented in native UI and API client; CI passed on commit `b1073b0aa2703c6b3a4a08c0d78a7daa16c1149b`; real account/device validation pending.
8. **Direct conversation creation** — open existing direct conversations through current API; preserve contact and block rules. Status: native conversation screen and encrypted-history fetch implemented; CI and Samsung device validation pending. Message plaintext remains hidden until native MLS decrypt is ready.
9. **Safe native MLS store initialization** — create only when absent, use SQLCipher and account/device-derived key, never overwrite existing stores. Status: native Rust JNI + Android manager + settings action implemented; CI run `49563216056` passed all 12 steps (OpenMLS/SQLCipher, OPAQUE Rust + ARM64 JNI, VDS read-only public key retrieval, native-only dependency guard, Kotlin tests and Android source compilation); Samsung device validation pending.
10. **OpenMLS signing identity** — integrate device-scoped signing identity and persistent MLS credential handling. Status: compatibility correction in progress. Added an OpenMLS `Signer` adapter backed by a Kotlin callback to the existing AndroidKeyStore device key; the callback re-reads the scoped opaque handle and checks the registered public key. Removed the incompatible standalone Rust signer from the normal app storage bootstrap and corrected the UI so database readiness is not misreported as signing readiness. Commits `f2935e88e20509562f004f13e3bc78081a41c953`, `32078650e668ea643e616ab1ac329257596202a4`, `e847526fcd653132ee1842d4ad617f4301f094b7`, `0556010cbcadc155e725ba8e99d727246d4505f0`, `161840f32e23a7eb96bd17d85aad0ae6e2551dde`. CI run `49605658137` is still in progress for the adapter foundation. JNI invocation, retirement of the legacy signer implementation, exact device-identity credential, KeyPackage generation/storage, and signature verification remain incomplete. Physical device validation pending.
11. **MLS KeyPackage lifecycle** — generate, publish, fetch, validate and rotate packages using existing endpoints. Status: existing authenticated VDS repository for publish/list/claim is present in native Kotlin. Native OpenMLS generation must wait until stage 10 uses the registered AndroidKeyStore signer; the credential identity must match the existing `{version, accountPublicId, deviceId, signingKeyFingerprint}` contract. No package has been generated or published.
12. **MLS group creation and joining** — create groups, process Welcome, maintain epochs and membership. Status: pending.
13. **MLS message encryption/decryption** — real application messages only; no plaintext or fake message path. Status: pending.
14. **Chat history and receipts** — load/decrypt history, send/read/delivery receipts and live updates. Status: pending.
15. **Groups and group administration** — group metadata, invites, membership and permissions through existing API. Status: pending.
16. **Files, photos, video and voice messages** — encrypted media flow, upload/download, previews and limits. Status: pending.
17. **Push notifications** — Android notification channels, unread badges, secure notification payloads and tap routing. Status: pending.
18. **Security and device settings** — PIN/biometric lock, active sessions, blocked users, privacy controls. Status: settings shell exists; functional controls pending.
19. **Call protocol verification** — verify the actual VDS ICE/signaling endpoints read-only; do not infer support from Web UI code alone. Status: pending; current branch server source does not expose a complete call signaling route.
20. **Native audio/video calls** — integrate Android WebRTC only after stage 19 confirms a compatible existing signaling service. Status: pending.
21. **Stories and bots** — implement only where the existing API supports them; otherwise document the server dependency and do not fake it. Status: pending.
22. **Device regression and upgrade validation** — test on Samsung Galaxy S24 FE, install over existing APK, preserve account/data/Keystore aliases, exercise all supported flows. Status: pending.
23. **Final signed APK** — release build, verify signature/version/update compatibility, publish APK and release report. Status: not started; must remain the last stage.

## Current checkpoint

- Current implementation commits are recorded in \`docs/WORK_LOG.md\`.
- Contacts checkpoint: `b1073b0aa2703c6b3a4a08c0d78a7daa16c1149b`; CI run `49558460664` passed all checks without APK packaging. Current MLS store implementation checkpoint: `23ad4286b070940f923855d20382c5dcd76415d4`; CI pending.
- CI run for that code checkpoint: \`49544036027\`; do not mark stages 2–5 validated until it completes successfully.
- Do not merge to \`main\` or change production without explicit approval.


- Latest signer compatibility correction: normal SQLCipher bootstrap no longer creates or restores the separate Rust Ed25519 signer. Commits `0556010cbcadc155e725ba8e99d727246d4505f0` and `161840f32e23a7eb96bd17d85aad0ae6e2551dde`; details in WORK_LOG. Stage 10 remains incomplete until JNI signer integration and end-to-end cryptographic tests pass.
