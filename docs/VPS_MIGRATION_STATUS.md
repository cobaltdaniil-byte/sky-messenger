# SKY VDS migration checkpoint

Date: 2026-12-10
Branch: `ops/vps-admin-fix`
Base code branch: `feature/account-registration`
Production status: unchanged; no merge or deployment was performed.

## Confirmed access

- Hosting provider: Hosting Russia.
- Provider-panel SSH ED25519 fingerprint was compared with the fingerprint returned to GitHub Actions and matched exactly:
  `SHA256:sG4dfliscD4wYsKKOiLoxX+yXFb3tFgM7xTFPRtC9X8`.
- GitHub Actions authenticated to the VDS over SSH as `root` using the existing Actions secret.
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
- Root SSH access was deliberately left enabled. Do not disable it until a separate administrator login is verified.
- No persistent SSH private key has been installed or saved as a GitHub Actions secret.
- The root password Actions secret has not been deleted.

## Application/database migration boundary

The current SKY code is a Cloudflare Worker using the D1 prepared-statement API and a Durable Object binding for live WebSocket events. PostgreSQL on the VDS is a prepared, empty target only.

No SQLite/D1 migrations were applied to PostgreSQL. The current migrations and SQL must be deliberately ported and tested; the Durable Object/WebSocket lifecycle also needs a VDS-compatible implementation. No production Worker, production D1 database, DNS, or Cloudflare configuration was changed.

## Next steps

1. Correct and verify a non-root administrator login; provision a persistent SSH key and only then consider disabling root/password login.
2. Keep PostgreSQL local-only; create application schema only after the D1-to-PostgreSQL port is designed and tested.
3. Build the Node-compatible SKY server adapter for PostgreSQL and persistent WebSocket delivery.
4. Add backup/restore and service monitoring before moving any real account or message data.
5. Keep existing Cloudflare production service unchanged until staging parity and end-to-end checks pass.
