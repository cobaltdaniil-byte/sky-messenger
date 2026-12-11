#!/usr/bin/env bash
set -Eeuo pipefail

echo "[sky-migration] Disabled: a clean SKY installation was selected."
echo "[sky-migration] The archived Cloudflare account data will not be imported."
exit 1


APP_DIR="/opt/sky-messenger/vds-migration"
APP_COMMIT="ca28b8f896cc057829589a407afeeb679083f517"
DUMP_FILE="/opt/sky-messenger/private-migration-inbox/sky-messenger-d1-export.sql"
DB_ENV="/etc/sky-messenger/database.env"
EXPECTED_SHA="09829830e683421077a041068aec012bc76f93c667ff70fcbb9f2375c5863ce0"
EXPECTED_BYTES="342106"
BACKUP_DIR="/opt/sky-messenger/private-migration-inbox"

fail() {
  printf '[sky-migration] ERROR: %s\n' "$1" >&2
  exit 1
}

[[ "\${EUID}" -eq 0 ]] || fail "Open the VNC console as root before running this script."
[[ -d "$APP_DIR/.git" ]] || fail "The prepared Sky Messenger checkout is missing."
[[ -s "$DUMP_FILE" ]] || fail "The verified D1 export file is missing."
[[ -s "$DB_ENV" ]] || fail "The protected PostgreSQL environment file is missing."
[[ "$(stat -c '%s' "$DUMP_FILE")" == "$EXPECTED_BYTES" ]] || fail "D1 export file size does not match the verified snapshot."
[[ "$(stat -c '%a:%U:%G' "$DUMP_FILE")" == "640:root:skyapp" ]] || fail "D1 export file permissions or ownership are unexpected."
[[ "$(stat -c '%a:%U:%G' "$DB_ENV")" == "640:root:skyapp" ]] || fail "Database environment file permissions or ownership are unexpected."

ACTUAL_SHA="$(sha256sum "$DUMP_FILE" | awk '{print $1}')"
[[ "$ACTUAL_SHA" == "$EXPECTED_SHA" ]] || fail "D1 export SHA-256 does not match the verified snapshot."
printf '[sky-migration] Source dump SHA-256 verified.\n'

node -e 'if (Number(process.versions.node.split(".")[0]) < 22) process.exit(1);'
command -v python3 >/dev/null || fail "Python 3 is required to read the D1 SQL export."
command -v git >/dev/null || fail "Git is required to update the migration checkout."
command -v sudo >/dev/null || fail "sudo is required to run the importer as skyapp."
command -v pg_dump >/dev/null || fail "PostgreSQL pg_dump is not installed."

# Verify that this is the expected local-only PostgreSQL database without printing credentials.
set -a
. "$DB_ENV"
set +a
case "\${DATABASE_URL:-}" in
  postgresql://sky_messenger:*@127.0.0.1:5432/sky_messenger) ;;
  *) fail "DATABASE_URL does not identify the expected local sky_messenger database." ;;
esac
unset DATABASE_URL

# Save the current target database before the import attempt.
BACKUP_FILE="$BACKUP_DIR/sky-messenger-before-d1-import-$(date -u +%Y%m%dT%H%M%SZ).dump"
sudo -u postgres pg_dump --format=custom --dbname=sky_messenger > "$BACKUP_FILE"
chown root:skyapp "$BACKUP_FILE"
chmod 0640 "$BACKUP_FILE"
printf '[sky-migration] Pre-import PostgreSQL backup saved: %s\n' "$BACKUP_FILE"

# Pin the application checkout to the exact, CI-tested importer commit.
sudo -u skyapp -H git -C "$APP_DIR" fetch --depth=1 origin "$APP_COMMIT"
sudo -u skyapp -H git -C "$APP_DIR" checkout --force --detach "$APP_COMMIT"
sudo -u skyapp -H git -C "$APP_DIR" reset --hard "$APP_COMMIT"

sudo -u skyapp -H bash -lc '
  set -euo pipefail
  cd /opt/sky-messenger/vds-migration
  npm install --omit=dev --ignore-scripts --no-audit --no-fund
'

# Run the full schema/type/empty-database preflight. This mode rolls back and writes no application rows.
sudo -u skyapp -H bash -lc '
  set -euo pipefail
  set -a
  . /etc/sky-messenger/database.env
  set +a
  export D1_EXPORT_FILE=/opt/sky-messenger/private-migration-inbox/sky-messenger-d1-export.sql
  export D1_IMPORT_EXPECTED_SHA256=09829830e683421077a041068aec012bc76f93c667ff70fcbb9f2375c5863ce0
  export D1_IMPORT_DRY_RUN=1
  cd /opt/sky-messenger/vds-migration
  npm run db:import:d1
'

# Import all source rows in one PostgreSQL transaction; any constraint or verification error rolls back.
sudo -u skyapp -H bash -lc '
  set -euo pipefail
  set -a
  . /etc/sky-messenger/database.env
  set +a
  export D1_EXPORT_FILE=/opt/sky-messenger/private-migration-inbox/sky-messenger-d1-export.sql
  export D1_IMPORT_EXPECTED_SHA256=09829830e683421077a041068aec012bc76f93c667ff70fcbb9f2375c5863ce0
  unset D1_IMPORT_DRY_RUN
  cd /opt/sky-messenger/vds-migration
  npm run db:import:d1
'

# Return aggregate verification only. No account data, keys or message contents are printed.
sudo -u postgres psql -d sky_messenger -v ON_ERROR_STOP=1 -At <<'SQL'
SELECT 'ACCOUNTS=' || count(*) FROM accounts;
SELECT 'DEVICES=' || count(*) FROM account_devices;
SELECT 'MESSAGES=' || count(*) FROM encrypted_messages;
SELECT 'MLS_KEY_PACKAGES=' || count(*) FROM mls_key_packages;
SELECT 'MLS_DELIVERIES=' || count(*) FROM mls_deliveries;
SELECT 'OWNER_CLAIMED=' || owner_claimed FROM system_state WHERE id = 1;
SELECT 'IMPORTED_ROWS=' || total_rows::text
  FROM sky_data_imports WHERE import_key = 'cloudflare-d1-preview-db';
SELECT 'IMPORTED_SHA256=' || source_sha256
  FROM sky_data_imports WHERE import_key = 'cloudflare-d1-preview-db';
SQL

printf '[sky-migration] D1 import completed. The Cloudflare source database was not changed.\n'
