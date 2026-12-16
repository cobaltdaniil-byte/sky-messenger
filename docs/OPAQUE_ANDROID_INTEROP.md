# SKY native Android OPAQUE interoperability contract

## Current server/client contract

The existing account server and browser client use `@serenity-kit/opaque@1.1.0`. The client adapter is `src/client/opaque-client.ts`; the server implementation is `src/auth/opaque-runtime.ts` and the OPAQUE handlers in `src/auth/handlers.ts`.

The published 1.1.0 source tag resolves to upstream commit `ca1cb22f03b9e456159ce367e2975124f87f5ad8`. Its Rust implementation uses:

- `opaque-ke = 4.0.0` with the `argon2` feature;
- OPRF/group: Ristretto255;
- key exchange: TripleDH over Ristretto255 with SHA-512;
- KSF: Argon2id, version 0x13;
- SKY's explicit `memory-constrained` KSF parameters: 3 iterations, 65,536 KiB memory, parallelism 4;
- URL-safe Base64 without padding for serialized protocol values.

This protocol configuration is a compatibility requirement, not a suggestion. The native implementation must not silently switch to another suite, KSF, protocol version, identifier binding, or serialization.

## Native implementation direction

Implement a small Rust `cdylib`/JNI module compiled for Android ABIs and call it from Kotlin. Use the exact `opaque-ke 4.0.0` dependency and the same suite/KSF configuration as the pinned upstream 1.1.0 implementation. Keep the application, screens, navigation, HTTP transport, session handling, storage and Android system integration in Kotlin. Rust is only the cryptographic protocol engine.

Do not use the current `serenity-kit/react-native-opaque` package directly: its checked-in Cargo manifest pins `opaque-ke = 3.0.0-pre.4`, whereas SKY's pinned JavaScript client uses `opaque-ke = 4.0.0`. A framework wrapper and a different protocol dependency are both unnecessary for a Kotlin application.

The native API must provide only the operations needed by SKY:

1. start registration -> opaque client state + registration request;
2. finish registration -> registration record + export key + server static public key;
3. start login -> opaque client state + login request;
4. finish login -> finish request + session key + export key + server static public key, or a generic authentication failure.

Use bounded inputs and outputs, canonical Base64URL decoding, explicit error codes, zeroization where supported, and no password logging. Do not expose server-side OPAQUE operations in the Android library.

## Required server interoperability tests

Before connecting the screens to native OPAQUE, an automated test must execute both directions against the existing TypeScript OPAQUE server functions:

- Kotlin native registration start -> existing server registration response -> Kotlin native registration finish -> existing registration finish endpoint.
- Kotlin native login start -> existing server login response -> Kotlin native login finish -> existing server login finish.
- Check that the OPAQUE session keys match on client and server for a successful login.
- Check that registration and subsequent login produce the same export key, then prove that the existing password-key envelope opens to the same account master key.
- Check rejection when the pinned server public key differs, when a message/state is malformed, and when the password is wrong.
- Run the same interop vectors for arm64-v8a on Android API 37; emulator x86_64 may be added for CI.

The native client must preserve the server's existing login/registration HTTP contracts and session cookie behavior. Store any native session cookie only in an Android-protected store; do not copy it into WebView, browser storage, logs or plaintext preferences.

## Data compatibility after OPAQUE

After successful native OPAQUE login, the account master key must remain byte-compatible with the existing encrypted envelopes. The Kotlin crypto layer must implement the exact current envelope contract:

- 32-byte random account master key;
- OPAQUE export key decoded from canonical Base64URL;
- BIP-39 English 12-word recovery phrase -> standard BIP-39 seed;
- independent password-key and recovery-key AES-256-GCM envelopes;
- HKDF-SHA-256, 16-byte salt, 12-byte nonce, 128-bit GCM tag;
- exact AAD strings from `src/client/key-envelopes.ts`, including purpose and optional account/record binding.

Do not create a new server account format or alter existing data to simplify Android migration. Verify cross-runtime encryption/decryption with fixtures produced by the current browser implementation before enabling native account screens.

## Release gate

OPAQUE JNI compilation alone is not enough. Native login is accepted only after the end-to-end server interoperability and envelope compatibility tests pass. No APK should be released to the user until this, MLS compatibility, and the in-place data migration path are verified.
