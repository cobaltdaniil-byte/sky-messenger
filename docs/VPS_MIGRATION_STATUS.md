# SKY VDS migration checkpoint

Date: 2026-12-10
Branch: `ops/vps-admin-fix`
Base code branch: `feature/account-registration`
Production status: unchanged; no merge or production deployment was performed.

## Confirmed access

- Hosting provider: Hosting Russia.
- VDS hostname: `240073.msk.web.highserver.ru`.
- The domain resolved successfully from GitHub Actions.
- The domain's SSH ED25519 fingerprint was compared with the fingerprint shown in the Hosting Russia control panel and matched exactly:
  `SHA256:sG4dfliscD4wYsKKOiLoxX+yXFb3tFgM7xTFPRtC9X8`.
- GitHub Actions authenticated to the VDS through this domain as `root` using the existing Actions secret.
- The VDS reported hostname `240073`; this confirms the domain points to the already prepared server.
- Read-only domain verification workflow succeeded: GitHub Actions run `48600100818`.
- Root SSH access remained functional after enabling the firewall.

## VDS hardware and operating system

- Ubuntu Server 26.04.1 LTS.
- 1 vCPU.
- 1.9 GiB RAM; no swap was present during inspection.
- 28 GiB root filesystem.

## Installed and verified

- PostgreSQL 18.7; systemd service active.
- PostgreSQL listens only on `127.0.0.1:5432` and `[::1]:5432`.
- Fail2ban service active.
- unattended-upgrades service active.
- UFW enabled with incoming default deny and outgoing default allow.
- UFW permits the configured SSH port plus TCP 80 and 443; TCP 5432 is not opened externally.
- SSH public-key authentication is enabled; password authentication remains enabled.
- `skyapp` system account and `/opt/sky-messenger` directory created.
- PostgreSQL role and empty database `sky_messenger` created.
- Random database credential is stored only on the server in `/etc/sky-messenger/database.env`, owned by root with group `skyapp`, mode `0640`.

## Important incomplete item

- The `skyadmin` Linux account was created and added to the sudo group.
- Its password setup did not pass the subsequent SSH login test. Do not rely on `skyadmin` access yet.
- An automated password-repair workflow was not created; no password reset was performed.
- Root SSH access was deliberately left enabled. Do not disable it until a separate administrator login is verified.
- No persistent SSH private key has been installed or saved as a GitHub Actions secret.
- The root password Actions secret has not been deleted.

## Application/database migration boundary

The current SKY code is a Cloudflare Worker using the D1 prepared-statement API and a Durable Object binding for live WebSocket events. PostgreSQL on the VDS is a prepared, empty target only.

No SQLite/D1 migrations were applied to PostgreSQL. The current migrations and SQL must be deliberately ported and tested; the Durable Object/WebSocket lifecycle also needs a VDS-compatible implementation. No production Worker, production D1 database, DNS, or Cloudflare configuration was changed.

## Application validation checkpoint

- Current `feature/account-registration` head at inspection: `8afccad998ba95f4f50d53aeaa8e5fa85a99ce7d`.
- Latest CI run inspected: `48591777888` (failed).
- Unit tests passed: 257/257.
- Targeted local Chromium PWA E2E passed.
- Three-user Chromium PWA E2E failed in the same-device group re-invitation scenario: after the invitee published a fresh KeyPackage and the creator claimed it, the pending invitation remained `waiting_for_key_package` instead of advancing to `waiting_for_welcome_ack`.
- This group invitation flow must be diagnosed and fixed; the security-sensitive test must not be disabled or weakened before deployment.

## Next steps

1. Diagnose and fix the same-device MLS group re-invitation flow on the feature branch; rerun the full CI.
2. Design and implement the VDS Node server adapter for PostgreSQL and persistent WebSocket delivery. Do not copy the Cloudflare Worker source to the VDS unchanged.
3. Port the D1 schema/migrations and SQL deliberately; validate clean install, upgrade, backup, and restore.
4. Keep PostgreSQL local-only; keep the VDS staging service isolated while the app adapter is tested.
5. Keep existing Cloudflare production service unchanged until staging parity and end-to-end checks pass.
6. Resolve and verify a non-root administrator login and provision a persistent SSH key before considering disabling root/password SSH login.
