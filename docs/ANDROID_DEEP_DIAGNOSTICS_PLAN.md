# SKY Android deep diagnostics — implementation plan

Scope: the installable Android APK only. Do not change the browser/PWA product, desktop product, VDS/production services, or server behavior.

Base: `release/android-premium-2.0.3-2026-12-14`.
Working branch: `diagnostics/android-deep-logs-2026-12-14`.

## Required behavior

1. A native Android diagnostic store independent of MLS and the WebView, persisting structured events across app restarts and offline periods.
2. A bounded, rotating event log with timestamps, monotonic elapsed time, sequence number, severity, category, event name, safe metadata, and correlation ID.
3. Global JavaScript error and unhandled-rejection capture, plus Android lifecycle/network transitions.
4. Android-only fetch instrumentation for MLS/API requests: method, safe path (no query), duration, HTTP status, response error code, retry metadata when available. Never record request/response bodies, cookies, authorization headers, message text, recovery phrases, PINs, keys, or tokens.
5. Explicit MLS lifecycle events for direct-device rejoin and Welcome: local group-state presence, device/session readiness, invitation stage, KeyPackage lookup/claim/publish outcomes, join request outcome, delivery polling counts/cursors (cursor redacted), Welcome receive/process/ack outcomes, Commit/epoch transitions, decrypt counts, and precise error name/code/message/stack. No cryptographic material or plaintext.
6. Delivery pipeline events: message creation, MLS encryption, packet enqueue/send, server response, polling, decrypt, persistence, delivery acknowledgement. Correlate with random per-operation IDs; message IDs may be hashed/redacted.
7. A native diagnostic screen inside Android settings with status counters, recent events, copy/export full JSON report, and clear action with confirmation. Hide it completely outside the native Android APK.
8. Tests for redaction, bounded persistence, export format, event sequencing, and Android-only activation.
9. Build and inspect the APK workflow artifact; preserve applicationId, existing release signing identity, and in-place update behavior. Do not install/clear app data or alter release/VDS.
10. Deliver the APK only after CI and artifact/signature/package checks pass. User tests by installing over the existing app; logs must remain available if MLS fails.

## Progress

- [x] Created isolated working branch from the current Android release branch.
- [x] Native persistent diagnostic store and Capacitor bridge.
- [x] Android-only JavaScript diagnostic client and safe global/network capture.
- [ ] Instrument MLS direct-device Welcome/rejoin and message delivery lifecycle.
- [x] Add Android Settings diagnostics panel and native Android share-sheet JSON export.
- [x] Add automated coverage; GitHub Actions typecheck/tests currently running.
- [x] Build APK, verify package identity/version, verify the existing release signature, and verify SHA-256.
- [x] Publish APK artifact for real-device update testing.

## Safety and compatibility invariants

- No changes to server code, migrations, VDS, production deployment, browser/PWA, or desktop behavior.
- Do not change the release application ID or signing key.
- Do not clear or migrate user data destructively.
- Logging must never contain plaintext messages, auth secrets, private keys, recovery phrase words, PINs, cookies, or bearer tokens.
- Native log storage is private to the app and export is initiated only by the user.

## Verified APK

- Version: `2.0.4` (versionCode `204`).
- Workflow run: `49351043275` (success).
- Build commit: `34be81d2872b15a040f66ba69996177ccecf9783`.
- Artifact: `sky-messenger-android-release-apk`.
- APK SHA-256: `1d6338ae9f955fbc4067833e0c06f3bf9ade1f2b4d2687639017edbedc196b54`.
- Package identity and original release signing certificate were verified by the workflow.
