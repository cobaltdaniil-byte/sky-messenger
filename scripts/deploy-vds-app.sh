#!/usr/bin/env bash
set -Eeuo pipefail

APP_DIR="/opt/sky-messenger/vds-migration"
DB_ENV="/etc/sky-messenger/database.env"
AUTH_ENV="/etc/sky-messenger/auth.env"
DOMAIN="240073.msk.web.highserver.ru"
EXPECTED_IPV4="194.147.114.241"
SERVICE_FILE="/etc/systemd/system/sky-messenger.service"
NGINX_SITE="/etc/nginx/sites-available/sky-messenger"

fail() {
  printf '[vds] ERROR: %s\n' "$1" >&2
  exit 1
}

node --check "$APP_DIR/scripts/provision-vds-auth.mjs"
bash -n "$APP_DIR/scripts/deploy-vds-app.sh"

[[ "${EUID}" -eq 0 ]] || fail "Run this deployment script as root."

# Prevent concurrent manual/CI deployments from mutating node_modules or the live service together.
exec 9>/run/lock/sky-messenger-deploy.lock
flock -n 9 || fail "Another SKY deployment is already running."
[[ "$PWD" == "$APP_DIR" ]] || fail "Unexpected checkout directory; refusing to deploy."
[[ -s "$DB_ENV" ]] || fail "The protected PostgreSQL environment file is missing."
[[ "$(stat -c '%a' "$DB_ENV")" == "640" ]] || fail "database.env must have mode 0640."
[[ "$(stat -c '%U:%G' "$DB_ENV")" == "root:skyapp" ]] || fail "database.env must be owned by root:skyapp."

set -a
. "$DB_ENV"
set +a
case "${DATABASE_URL:-}" in
  postgresql://sky_messenger:*@127.0.0.1:5432/sky_messenger) ;;
  *) fail "DATABASE_URL does not target the local sky_messenger database." ;;
esac

ACCOUNTS="$(runuser -u postgres -- psql -d sky_messenger -Atc "SELECT count(*) FROM accounts;")"
OWNER_CLAIMED="$(runuser -u postgres -- psql -d sky_messenger -Atc "SELECT owner_claimed FROM system_state WHERE id = 1;")"
[[ "$ACCOUNTS" == "0" ]] || fail "The VDS database is not fresh (accounts are present); refusing to overwrite or reset it."
[[ "$OWNER_CLAIMED" == "0" ]] || fail "The fresh database owner state is not unclaimed; refusing to alter it."

# Make sure all application tables are empty except the migration-owned system_state seed.
runuser -u postgres -- psql -d sky_messenger -v ON_ERROR_STOP=1 -At <<'SQL'
DO $$
DECLARE item record; row_count bigint;
BEGIN
  FOR item IN
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename NOT IN ('system_state', 'sky_schema_migrations', 'sky_data_imports')
  LOOP
    EXECUTE format('SELECT count(*) FROM %I', item.tablename) INTO row_count;
    IF row_count <> 0 THEN
      RAISE EXCEPTION 'Fresh VDS database contains rows in table %', item.tablename;
    END IF;
  END LOOP;
END $$;
SQL

printf '[vds] Clean PostgreSQL database confirmed; no user rows will be imported.\n'

# npm ci can fail while cleaning a stale or mixed-owner dependency tree.
# node_modules is generated output only; remove that directory, never source files or PostgreSQL data.
if [[ -L "$APP_DIR/node_modules" ]]; then
  fail "node_modules is a symlink; refusing to remove an unexpected path."
fi
rm -rf -- "$APP_DIR/node_modules"

# Install the complete lockfile dependency set because this release must build its own pinned PWA.
sudo -u skyapp -H -- bash -lc '
  set -euo pipefail
  cd /opt/sky-messenger/vds-migration
  npm ci --include=dev --no-audit --no-fund
  test -x node_modules/.bin/tsx
  test -x node_modules/.bin/vite
'

# Generate a new VDS-only OPAQUE identity once. The helper is deliberately idempotent and never prints values.
node "$APP_DIR/scripts/provision-vds-auth.mjs"
[[ -s "$AUTH_ENV" ]] || fail "VDS authentication file was not created."
[[ "$(stat -c '%a' "$AUTH_ENV")" == "640" ]] || fail "auth.env must have mode 0640."
[[ "$(stat -c '%U:%G' "$AUTH_ENV")" == "root:skyapp" ]] || fail "auth.env must be owned by root:skyapp."

# Apply migrations idempotently and compile the client with the public key for this exact OPAQUE server identity.
sudo -u skyapp -H -- bash -lc '
  set -euo pipefail
  cd /opt/sky-messenger/vds-migration
  set -a
  . /etc/sky-messenger/database.env
  . /etc/sky-messenger/auth.env
  set +a
  export VITE_OPAQUE_SERVER_PUBLIC_KEY="$(printf "%s" "$OPAQUE_SERVER_PUBLIC_KEY_B64" | base64 --decode)"
  test -n "$VITE_OPAQUE_SERVER_PUBLIC_KEY"
  npm run db:migrate:postgres
  npm run build
'

cat > "$SERVICE_FILE" <<'UNIT'
[Unit]
Description=SKY Messenger Node.js API and WebSocket service
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=skyapp
Group=skyapp
WorkingDirectory=/opt/sky-messenger/vds-migration
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=3000
Environment=AUTH_ENABLED=true
EnvironmentFile=/etc/sky-messenger/database.env
EnvironmentFile=/etc/sky-messenger/auth.env
ExecStart=/usr/bin/node --import tsx ./server/index.ts
Restart=on-failure
RestartSec=3
TimeoutStopSec=20
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/opt/sky-messenger/vds-migration

[Install]
WantedBy=multi-user.target
UNIT
chmod 0644 "$SERVICE_FILE"
systemctl daemon-reload
systemctl enable --now sky-messenger
systemctl restart sky-messenger

for attempt in $(seq 1 30); do
  if curl --silent --show-error --fail http://127.0.0.1:3000/health >/dev/null; then
    break
  fi
  sleep 1
done
curl --silent --show-error --fail http://127.0.0.1:3000/health >/dev/null || {
  systemctl --no-pager --full status sky-messenger || true
  journalctl -u sky-messenger -n 40 --no-pager || true
  fail "Node API health check failed."
}

STATUS_JSON="$(curl --silent --show-error --fail http://127.0.0.1:3000/api/v1/status)"
printf '%s' "$STATUS_JSON" | node --input-type=module -e '
  let body = "";
  for await (const chunk of process.stdin) body += chunk;
  const status = JSON.parse(body);
  if (status.authenticationConfigured !== true ||
      status.features?.registration !== true ||
      status.features?.authentication !== true) {
    process.stderr.write("[vds] OPAQUE registration/login are not enabled; refusing to publish the app.\n");
    process.exit(1);
  }
  process.stdout.write("[vds] New OPAQUE authentication is configured; registration and login are enabled.\n");
'

# Publish only through HTTPS. Query public recursive resolvers directly because /etc/hosts
# may map the server's own hostname to 127.0.1.1 and override getent's answer.
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq nginx certbot python3-certbot-nginx curl dnsutils
DNS_IPV4="$( { dig +time=3 +tries=1 @1.1.1.1 +short "$DOMAIN" A; dig +time=3 +tries=1 @8.8.8.8 +short "$DOMAIN" A; } | grep -E '^[0-9]+(\\.[0-9]+){3}cat > "$NGINX_SITE" <<'NGINX'
server {
    listen 80;
    listen [::]:80;
    server_name 240073.msk.web.highserver.ru;

    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
NGINX
ln -sfn "$NGINX_SITE" /etc/nginx/sites-enabled/sky-messenger
nginx -t
systemctl enable --now nginx
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q '^Status: active'; then
  ufw allow 'Nginx Full' >/dev/null
fi

if [[ -s "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]]; then
  certbot renew --cert-name "$DOMAIN" --quiet
else
  certbot --nginx --non-interactive --agree-tos --register-unsafely-without-email --redirect -d "$DOMAIN"
fi
systemctl reload nginx

curl --silent --show-error --fail "https://$DOMAIN/health" >/dev/null
HTTPS_STATUS="$(curl --silent --show-error --fail "https://$DOMAIN/api/v1/status")"
printf '%s' "$HTTPS_STATUS" | node --input-type=module -e '
  let body = "";
  for await (const chunk of process.stdin) body += chunk;
  const status = JSON.parse(body);
  if (status.authenticationConfigured !== true ||
      status.features?.registration !== true ||
      status.features?.authentication !== true) process.exit(1);
'
curl --silent --show-error --fail "https://$DOMAIN/" >/dev/null

printf '[vds] DEPLOYMENT_OK https://%s/\n' "$DOMAIN"
printf '[vds] Build commit: %s\n' "$(git rev-parse --short HEAD)"
printf '[vds] Database: fresh PostgreSQL; imported accounts=0; old D1 archive was not touched.\n'
 | sort -u || true)"
if ! grep -Fxq "$EXPECTED_IPV4" <<< "$DNS_IPV4"; then
  printf '[vds] Node app is running locally, but public DNS does not point %s to %s.\\n' "$DOMAIN" "$EXPECTED_IPV4" >&2
  printf '[vds] Public DNS answers: %s\\n' "${DNS_IPV4:-none}" >&2
  fail "HTTPS is not configured because public DNS does not point to this VDS."
fi

cat > "$NGINX_SITE" <<'NGINX'
server {
    listen 80;
    listen [::]:80;
    server_name 240073.msk.web.highserver.ru;

    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
NGINX
ln -sfn "$NGINX_SITE" /etc/nginx/sites-enabled/sky-messenger
nginx -t
systemctl enable --now nginx
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q '^Status: active'; then
  ufw allow 'Nginx Full' >/dev/null
fi

if [[ -s "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]]; then
  certbot renew --cert-name "$DOMAIN" --quiet
else
  certbot --nginx --non-interactive --agree-tos --register-unsafely-without-email --redirect -d "$DOMAIN"
fi
systemctl reload nginx

curl --silent --show-error --fail "https://$DOMAIN/health" >/dev/null
HTTPS_STATUS="$(curl --silent --show-error --fail "https://$DOMAIN/api/v1/status")"
printf '%s' "$HTTPS_STATUS" | node --input-type=module -e '
  let body = "";
  for await (const chunk of process.stdin) body += chunk;
  const status = JSON.parse(body);
  if (status.authenticationConfigured !== true ||
      status.features?.registration !== true ||
      status.features?.authentication !== true) process.exit(1);
'
curl --silent --show-error --fail "https://$DOMAIN/" >/dev/null

printf '[vds] DEPLOYMENT_OK https://%s/\n' "$DOMAIN"
printf '[vds] Build commit: %s\n' "$(git rev-parse --short HEAD)"
printf '[vds] Database: fresh PostgreSQL; imported accounts=0; old D1 archive was not touched.\n'
