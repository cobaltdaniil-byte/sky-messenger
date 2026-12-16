# SKY Messenger — working browser messaging checkpoint

Date: 2026-12-14

## User-confirmed state

The user manually confirmed in this conversation that browser messaging is working again ("в браузере всё заработало"). Treat this as the known-good browser messaging checkpoint. Do not casually revert the device-registration recovery fix that made this possible.

## Runtime version

- Repository: `cobaltdaniil-byte/sky-messenger`
- Runtime branch: `feature/vds-node-migration`
- Deployed VDS source commit: `8df3fcc1dfdf90295b47eda57c0e8012011a01fb`
- VDS: `https://msg.cobaltinc.ru/`
- VDS deployment run: `49288211295` — success.
- The deployment verified PostgreSQL data preservation, 34 migrations, and authenticated TURN relay. It did not reset or import accounts.

A later commit, `47a61bc604207ba0525cab6d4cb0728216cc5e56`, only changes the APK workflow so that APK builds require explicit manual dispatch. It does not change the deployed app runtime.

## Fix associated with this checkpoint

Commit `8df3fcc1dfdf90295b47eda57c0e8012011a01fb` updates `src/client/device-registration.ts`:

- When an authenticated browser installation receives `device_revoked` for its locally stored device identity, it retires that local key record and makes one attempt to register a fresh device ID and signing key.
- The old server-side device record remains revoked.
- The account's other active installations and encrypted message history are not reset.
- A different key conflict is not silently replaced.

This resolved the observed mobile-browser error `device_revoked` / `MLS_DEVICE_NOT_READY`. The user then confirmed browser messaging works.

## Remaining verification

- The VDS deployment succeeded.
- Typecheck and the main PostgreSQL/migration test stages passed.
- The full three-user Chromium E2E workflow still failed at `first group create submission / simulated lost response`; it reported no API failures and no browser errors. Keep this as a separate group-creation E2E issue; do not describe the user's manually working browser messaging as broken because of that test.
- APK was not built or released. Android APK packaging remains a separate final step and must not be triggered automatically.
- No merge to `main` was performed.

## Regression guard for future work

Before changing device registration, sessions, or MLS delivery:

1. Preserve independent per-installation sessions.
2. Never clear browser storage, user accounts, existing encrypted history, or active device identities as a shortcut.
3. Keep revoked devices revoked; only create a new device identity after successful account authentication.
4. Preserve this browser-working checkpoint and verify browser direct messaging again after any relevant server/client change.
