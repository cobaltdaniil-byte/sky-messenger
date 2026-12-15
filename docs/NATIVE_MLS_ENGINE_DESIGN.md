# Native Android MLS engine design

Status: implementation plan, not an interoperability claim. Scope is the Kotlin-native Android application only. The existing VDS backend, PostgreSQL database, Web client, and production configuration remain unchanged.

## Protocol compatibility target

The current SKY TypeScript client pins `ts-mls@2.0.0` and uses the ciphersuite:

`MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519` (MLS ciphersuite 0x0001).

The native engine candidate is OpenMLS 0.9.0 with `openmls_traits` 0.6.0 and `openmls_rust_crypto` 0.6.0. OpenMLS documents this exact RFC 9420 ciphersuite and an Android arm64 build target. Upstream describes Android as built in CI but not upstream-tested, so SKY must run its own arm64 build and interoperability suite before using it. Do not treat matching ciphersuite names as proof of wire interoperability.

## Identity and signing

- Preserve the already registered account/device Ed25519 public key and its AndroidKeyStore non-exportable private key.
- Implement OpenMLS `Signer` in Rust as a JNI callback to a Kotlin signer object. Rust asks Kotlin to sign each MLS signature input; no private key bytes are exported into Rust or stored in the MLS database.
- MLS BasicCredential identity must match the existing TypeScript JSON contract exactly: `version`, `accountPublicId`, `deviceId`, `signingKeyFingerprint`. The KeyPackage leaf signature public key must equal the registered device signing public key.
- The receiver must validate the BasicCredential through the existing remote AuthenticationService contract before trusting a sender or displaying its content.

## Durable encrypted state

- Use `openmls_sqlite_storage` 0.3.0 with a self-describing JSON serde codec, and OpenMLS 0.9.0 storage APIs.
- Use rusqlite 0.37 with SQLCipher enabled (`bundled-sqlcipher-vendored-openssl` feature unified with the storage provider dependency). Set the SQLCipher key before any schema/query access.
- Derive a per-account, per-device database key from the existing account master key using HKDF-SHA-256 and a domain-separated context containing the account public ID and device UUID. Keep the master key and derived key in protected memory; the account master key remains AndroidKeyStore-backed. Pass the derived database key to JNI only for opening the encrypted store.
- Store under the app's no-backup private directory. Never silently delete, recreate, or reset a database when authentication/decryption fails. Treat a wrong key, malformed state, or schema error as a hard failure with the existing file preserved.
- Enable SQLCipher and SQLite secure deletion settings. OpenMLS storage delete operations must not leave recoverable plaintext copies in journal/WAL/temp files. Verify delete semantics and crash recovery before accepting this storage provider.

## MLS operations to implement

1. Generate and publish one-use KeyPackages; persist their private bundles locally and publish only public TLS wire bytes.
2. Parse/validate a remote KeyPackage against its registered-device credential and signature key.
3. Create Commit + Welcome for direct/group invitations; persist pending commits before enqueueing their wire messages.
4. Join from Welcome and process the accompanying Commit/GroupInfo using the exact current join contract.
5. Process incoming Proposal, Commit, Welcome, and Application messages; persist epoch/state changes atomically before acking transport deliveries.
6. Encrypt Application messages; persist outbox packet and idempotency ID before network send; retry the exact same bytes on transient failures.
7. Keep inbox/outbox, replay/duplicate handling, pending commits, epoch changes, and key-package lifecycle durable across process death and app restart.

## Mandatory acceptance tests

- RustCrypto/OpenMLS RFC 9420 unit tests for the pinned ciphersuite.
- Cross-engine tests against the current `ts-mls@2.0.0` implementation: KeyPackage parse, Welcome join, Commit processing, Application encrypt/decrypt in both directions, and exact TLS wire bytes.
- Device identity tests: credential JSON exact match, registered Ed25519 public key match, AndroidKeyStore signing callback, and fail-closed behavior if the alias/handle is unavailable.
- Durable state tests: close/reopen, restart between receive and ack, pending commit recovery, outbox idempotency, epoch continuity, SQLCipher wrong-key failure, and storage tamper detection.
- Do not connect this engine to chat UI or mark MLS complete until all tests pass. Do not build or install a release APK as part of these tests.
