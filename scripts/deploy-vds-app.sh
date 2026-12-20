#!/usr/bin/env bash
set -Eeuo pipefail

# Deployment source is pinned by the VDS workflow to the exact pushed commit SHA.

APP_DIR="/opt/sky-messenger/vds-migration"
DB_ENV="/etc/sky-messenger/database.env"
AUTH_ENV="/etc/sky-messenger/auth.env"
TURN_ENV="/etc/sky-messenger/turn.env"
MESSAGE_ENV="/etc/sky-messenger/message.env"
DOMAIN="msg.cobaltinc.ru"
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

OWNER_STATE="$(runuser -u postgres -- psql -d sky_messenger -Atc "SELECT owner_claimed FROM system_state WHERE id = 1;")"
[[ "$OWNER_STATE" == "0" || "$OWNER_STATE" == "1" ]] || fail "The SKY system state row is missing or invalid."

# Deployments are updates, not reinstalls: keep accounts, chats, admin roles,
# sessions and all PostgreSQL rows intact after the first real user registers.
printf '[vds] Existing PostgreSQL data will be preserved; deployment will not reset, truncate or import accounts.\\n'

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
node "$APP_DIR/scripts/provision-vds-message-crypto.mjs"
[[ -s "$MESSAGE_ENV" ]] || fail "VDS message encryption key file was not created."
chown root:skyapp "$MESSAGE_ENV"
chmod 0640 "$MESSAGE_ENV"
[[ "$(stat -c '%a' "$MESSAGE_ENV")" == "640" ]] || fail "message.env must have mode 0640."
[[ "$(stat -c '%U:%G' "$MESSAGE_ENV")" == "root:skyapp" ]] || fail "message.env must be owned by root:skyapp."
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


# Provision a persistent private TURN REST secret. Do not rotate it on every deploy:
# coturn and the authenticated API must use the exact same value.
if [[ ! -s "$TURN_ENV" ]]; then
  TURN_SECRET="$(node --input-type=module -e 'import { randomBytes } from "node:crypto"; process.stdout.write(randomBytes(32).toString("hex"))')"
  umask 077
  printf 'TURN_SHARED_SECRET=%s\nTURN_PUBLIC_IP=%s\n' "$TURN_SECRET" "$EXPECTED_IPV4" > "$TURN_ENV"
fi
[[ -s "$TURN_ENV" ]] || fail "TURN credential file was not created."
chown root:skyapp "$TURN_ENV"
chmod 0640 "$TURN_ENV"
set -a
. "$TURN_ENV"
set +a
TURN_UDP443_ENABLED="${TURN_UDP443_ENABLED:-0}"
[[ -n "${TURN_SHARED_SECRET:-}" && ${#TURN_SHARED_SECRET} -ge 32 ]] ||
  fail "TURN shared secret is missing or too short."
[[ "${TURN_PUBLIC_IP:-}" == "$EXPECTED_IPV4" ]] ||
  fail "TURN public IP does not match the VDS address.";

# Read-only diagnostic for the schema gate that controls the Groups tab.
# The client currently requires all three device-scoped group tables.
GROUP_SCHEMA_STATUS="$(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atc "
  SELECT current_schema() || '|' ||
         current_setting('search_path') || '|' ||
         COUNT(*)::text || '|' ||
         COALESCE(string_agg(table_name, ',' ORDER BY table_name), 'none')
  FROM information_schema.tables
  WHERE table_schema = current_schema()
    AND table_type = 'BASE TABLE'
    AND table_name IN (
      'conversation_groups',
      'conversation_group_devices',
      'conversation_group_pending_invites'
    );
")"
IFS='|' read -r GROUP_SCHEMA_NAME GROUP_SEARCH_PATH GROUP_SCHEMA_COUNT GROUP_SCHEMA_TABLES <<< "$GROUP_SCHEMA_STATUS"
printf '[vds] APP_DB_GROUP_SCHEMA=%s; search_path=%s; required tables visible=%s/3; tables=%s\n' \
  "$GROUP_SCHEMA_NAME" "$GROUP_SEARCH_PATH" "$GROUP_SCHEMA_COUNT" "$GROUP_SCHEMA_TABLES"

# Exercise the exact group-list SQL and PostgreSQL placeholder translator using
# a sentinel UUID that cannot match a real account. This query reads no user rows.
sudo -u skyapp -H -- bash -lc '
  set -euo pipefail
  cd /opt/sky-messenger/vds-migration
  set -a
  . /etc/sky-messenger/database.env
  set +a
  echo "[vds] MESSAGING_SQL_DIAGNOSTICS=enabled"
  node --import tsx ./scripts/diagnose-vds-group-list.mjs
'

# FCM credentials are optional and live in a separate protected file.
# Preserve existing credentials across ordinary application deployments.
PUSH_ENV="/etc/sky-messenger/push.env"
if [[ -f "$PUSH_ENV" ]]; then
  [[ "$(stat -c '%a' "$PUSH_ENV")" == "640" ]] || fail "push.env must have mode 0640."
  [[ "$(stat -c '%U:%G' "$PUSH_ENV")" == "root:skyapp" ]] || fail "push.env must be owned by root:skyapp."
fi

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
EnvironmentFile=/etc/sky-messenger/message.env
EnvironmentFile=/etc/sky-messenger/turn.env
EnvironmentFile=-/etc/sky-messenger/push.env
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

# Stories expire after 24 hours. Purge only expired story rows; FK cascades
# remove their audience, views and reactions without touching chats or accounts.
cat > /etc/systemd/system/sky-stories-cleanup.service <<'UNIT'
[Unit]
Description=SKY Messenger expired Stories cleanup
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=oneshot
User=skyapp
Group=skyapp
WorkingDirectory=/opt/sky-messenger/vds-migration
EnvironmentFile=/etc/sky-messenger/database.env
ExecStart=/usr/bin/node ./scripts/cleanup-expired-stories.mjs
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
UMask=0077

[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/sky-stories-cleanup.timer <<'TIMER'
[Unit]
Description=Run SKY Stories cleanup every 15 minutes

[Timer]
OnCalendar=*-*-* *:00/15:00
Persistent=true
Unit=sky-stories-cleanup.service

[Install]
WantedBy=timers.target
TIMER
chmod 0644 /etc/systemd/system/sky-stories-cleanup.service /etc/systemd/system/sky-stories-cleanup.timer
systemctl daemon-reload
systemctl enable --now sky-stories-cleanup.timer
systemctl is-active --quiet sky-stories-cleanup.timer || fail "Stories expiry cleanup timer is not active."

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

# unattended-upgrades may acquire apt's list lock between update and install.
# Retry only lock contention; fail immediately for package/network errors.
APT_INSTALL_LOG="$(mktemp)"
APT_INSTALL_OK=0
for attempt in $(seq 1 40); do
  if apt-get install -y -qq nginx certbot python3-certbot-nginx curl dnsutils coturn >"$APT_INSTALL_LOG" 2>&1; then
    cat "$APT_INSTALL_LOG"
    APT_INSTALL_OK=1
    break
  fi
  if grep -Eqi 'Could not get lock|Unable to lock directory|dpkg frontend is locked|is locked by another process' "$APT_INSTALL_LOG"; then
    printf '[vds] apt package database is busy (attempt %s/40); waiting for the system package task.\n' "$attempt"
    sleep 3
    continue
  fi
  cat "$APT_INSTALL_LOG" >&2
  rm -f "$APT_INSTALL_LOG"
  fail "Could not install required HTTPS and TURN packages."
done
if [[ "$APT_INSTALL_OK" != "1" ]]; then
  cat "$APT_INSTALL_LOG" >&2
  rm -f "$APT_INSTALL_LOG"
  fail "Timed out waiting for the system apt package lock."
fi
rm -f "$APT_INSTALL_LOG"

# Configure the TURN relay with short-lived HMAC credentials. Media remains DTLS-SRTP encrypted.
LOCAL_IPV4="$(ip -4 route get 1.1.1.1 | awk '{for (i=1; i<=NF; i++) if ($i == "src") {print $(i+1); exit}}')"
[[ "$LOCAL_IPV4" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
  fail "Cannot determine the VDS local IPv4 address for coturn."
if [[ "$LOCAL_IPV4" == "$EXPECTED_IPV4" ]]; then
  EXTERNAL_IP_LINE="external-ip=$EXPECTED_IPV4"
else
  EXTERNAL_IP_LINE="external-ip=$EXPECTED_IPV4/$LOCAL_IPV4"
fi
cat > /etc/turnserver.conf <<TURN
listening-port=3478
fingerprint
use-auth-secret
static-auth-secret=$TURN_SHARED_SECRET
realm=$DOMAIN
listening-ip=$LOCAL_IPV4
relay-ip=$LOCAL_IPV4
$EXTERNAL_IP_LINE
min-port=49160
max-port=49200
user-quota=4
total-quota=100
stale-nonce=600
no-cli
no-multicast-peers
no-tls
no-dtls
TURN
chmod 0600 /etc/turnserver.conf
chown root:root /etc/turnserver.conf
cat > /etc/default/coturn <<'COTURN'
TURNSERVER_ENABLED=1
COTURN
systemctl enable coturn >/dev/null
systemctl restart coturn
systemctl is-active --quiet coturn || {
  journalctl -u coturn -n 40 --no-pager || true
  fail "coturn did not start."
}
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q '^Status: active'; then
  ufw allow 3478/udp >/dev/null
  ufw allow 3478/tcp >/dev/null
  ufw allow 49160:49200/udp >/dev/null
  ufw allow 49160:49200/tcp >/dev/null
fi

# A separate UDP-only listener on port 443 provides a mobile-network fallback.
# Nginx keeps TCP/443 for HTTPS; the UDP socket does not compete with it.
# Some Ubuntu coturn package variants do not create the dedicated service account.
# Provision it explicitly so the tested UDP/443 fallback is not silently skipped.
if ! getent group turnserver >/dev/null 2>&1; then
  groupadd --system turnserver
fi
if ! id turnserver >/dev/null 2>&1; then
  useradd --system --gid turnserver --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin turnserver
fi
id turnserver >/dev/null 2>&1 || fail "Could not provision the unprivileged TURN service account."
UDP443_TURN_READY=0
if id turnserver >/dev/null 2>&1; then
  cat > /etc/turnserver-udp443.conf <<TURN443
listening-port=443
fingerprint
use-auth-secret
static-auth-secret=$TURN_SHARED_SECRET
realm=$DOMAIN
listening-ip=$LOCAL_IPV4
relay-ip=$LOCAL_IPV4
$EXTERNAL_IP_LINE
min-port=49201
max-port=49300
user-quota=4
total-quota=100
stale-nonce=600
no-tcp
no-tcp-relay
no-tls
no-dtls
no-cli
no-multicast-peers
no-software-attribute
log-file=syslog
TURN443
  chown root:turnserver /etc/turnserver-udp443.conf
  chmod 0640 /etc/turnserver-udp443.conf

  cat > /etc/systemd/system/sky-turn-udp443.service <<'UNIT'
[Unit]
Description=SKY Messenger UDP-only TURN listener on port 443
After=network.target coturn.service
Requires=coturn.service

[Service]
Type=simple
User=turnserver
Group=turnserver
RuntimeDirectory=turnserver-udp443
RuntimeDirectoryMode=0750
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
ExecStart=/usr/bin/turnserver -c /etc/turnserver-udp443.conf --pidfile=/run/turnserver-udp443/turnserver.pid
Restart=on-failure
RestartSec=2
PrivateTmp=yes
ProtectHome=yes
UMask=0007

[Install]
WantedBy=multi-user.target
UNIT
  chmod 0644 /etc/systemd/system/sky-turn-udp443.service
  systemctl daemon-reload
  if systemctl enable --now sky-turn-udp443.service &&
     systemctl restart sky-turn-udp443.service &&
     systemctl is-active --quiet sky-turn-udp443.service; then
    UDP443_TURN_READY=1
    if command -v ufw >/dev/null 2>&1 && ufw status | grep -q '^Status: active'; then
      ufw allow 443/udp >/dev/null
      ufw allow 49201:49300/udp >/dev/null
    fi
    echo "[vds] TURN_UDP443_LISTENER_READY relay_ports=49201-49300/udp"
  else
    TURN_UDP443_ENABLED=0
    echo "[vds] TURN_UDP443_LISTENER_FAILED; fallback remains disabled." >&2
    journalctl -u sky-turn-udp443.service -n 30 --no-pager || true
  fi
else
  TURN_UDP443_ENABLED=0
  echo "[vds] turnserver service account is unavailable; UDP/443 fallback remains disabled." >&2
fi
if ! ss -lun | grep -qE '(^|:)3478[[:space:]]'; then
  journalctl -u coturn -n 40 --no-pager || true
  fail "coturn is active but no UDP listener is visible on port 3478."
fi
printf '[vds] TURN_RELAY_READY public_ip=%s udp_port=3478 relay_ports=49160-49200/udp\n' "$EXPECTED_IPV4"

# Validate authenticated TURN allocation and actual relayed echo traffic, not
# only the public listener. This is diagnostic and must not interrupt an
# otherwise healthy application deployment if a host lacks the test utilities.
if command -v turnutils_uclient >/dev/null 2>&1 &&
   command -v turnutils_peer >/dev/null 2>&1; then
  if TURN_TEST_HOST="$LOCAL_IPV4" node "$APP_DIR/scripts/test-turn-allocation.mjs"; then
    echo "[vds] TURN_AUTHENTICATED_RELAY_TEST=passed"
  else
    TURN_UDP443_ENABLED=0
    echo "[vds] TURN_AUTHENTICATED_RELAY_TEST=failed; UDP/443 fallback remains disabled." >&2
  fi
else
  TURN_UDP443_ENABLED=0
  echo "[vds] TURN_AUTHENTICATED_RELAY_TEST=skipped; coturn test utilities are not installed." >&2
fi

# Preserve a previously externally verified route on ordinary app deploys,
# but disable it whenever the listener or local authenticated relay test fails.
if [[ "$UDP443_TURN_READY" != "1" ]]; then
  TURN_UDP443_ENABLED=0
fi
if [[ "$TURN_UDP443_ENABLED" == "1" ]]; then
  if grep -q '^TURN_UDP443_ENABLED=' "$TURN_ENV"; then
    sed -i 's/^TURN_UDP443_ENABLED=.*/TURN_UDP443_ENABLED=1/' "$TURN_ENV"
  else
    printf '\nTURN_UDP443_ENABLED=1\n' >> "$TURN_ENV"
  fi
else
  if grep -q '^TURN_UDP443_ENABLED=' "$TURN_ENV"; then
    sed -i 's/^TURN_UDP443_ENABLED=.*/TURN_UDP443_ENABLED=0/' "$TURN_ENV"
  else
    printf '\nTURN_UDP443_ENABLED=0\n' >> "$TURN_ENV"
  fi
fi
chown root:skyapp "$TURN_ENV"
chmod 0640 "$TURN_ENV"
systemctl restart sky-messenger
for attempt in $(seq 1 20); do
  if curl --silent --show-error --fail http://127.0.0.1:3000/health >/dev/null; then
    break
  fi
  sleep 1
done
curl --silent --show-error --fail http://127.0.0.1:3000/health >/dev/null ||
  fail "SKY API did not recover after applying TURN route settings."

DNS_IPV4="$( { dig +time=3 +tries=1 @1.1.1.1 +short "$DOMAIN" A; dig +time=3 +tries=1 @8.8.8.8 +short "$DOMAIN" A; } | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | sort -u || true)"
if ! grep -Fxq "$EXPECTED_IPV4" <<< "$DNS_IPV4"; then
  printf '[vds] Node app is running locally, but public DNS does not point %s to %s.\n' "$DOMAIN" "$EXPECTED_IPV4" >&2
  printf '[vds] Public DNS answers: %s\n' "${DNS_IPV4:-none}" >&2
  fail "HTTPS is not configured because public DNS does not point to this VDS."
fi

# Temporary HTTP-only vhost is used solely for the initial ACME HTTP-01 challenge.
cat > "$NGINX_SITE" <<'NGINX'
server {
    listen 80;
    listen [::]:80;
    server_name msg.cobaltinc.ru;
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

if [[ ! -s "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" || ! -s "/etc/letsencrypt/live/$DOMAIN/privkey.pem" ]]; then
  certbot certonly --nginx --non-interactive --agree-tos --register-unsafely-without-email -d "$DOMAIN"
else
  certbot renew --cert-name "$DOMAIN" --quiet
fi
[[ -s "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]] || fail "Let's Encrypt fullchain certificate is missing."
[[ -s "/etc/letsencrypt/live/$DOMAIN/privkey.pem" ]] || fail "Let's Encrypt private key is missing."

# Always restore the complete HTTPS vhost after certbot renew. Do not rely on
# certbot renew to recreate Nginx SSL listeners after this file is replaced.
cat > "$NGINX_SITE" <<'NGINX'
server {
    listen 80;
    listen [::]:80;
    server_name msg.cobaltinc.ru;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name msg.cobaltinc.ru;

    ssl_certificate /etc/letsencrypt/live/msg.cobaltinc.ru/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/msg.cobaltinc.ru/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_timeout 1d;
    ssl_session_cache shared:SKYSSL:10m;
    ssl_session_tickets off;

    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
NGINX
nginx -t
systemctl reload nginx

install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/reload-sky-nginx.sh <<'HOOK'
#!/usr/bin/env bash
set -euo pipefail
systemctl reload nginx
HOOK
chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/reload-sky-nginx.sh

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

# Verify the dove is a real vector response, not an embedded low-resolution PNG.
DOVE_CONTENT_TYPE="$(curl --silent --show-error --fail --output /dev/null --write-out '%{content_type}' "https://$DOMAIN/sky-send-dove-v16.svg")"
[[ "$DOVE_CONTENT_TYPE" == "image/svg+xml" ]] || fail "The SKY dove is not served as image/svg+xml."
DOVE_BODY="$(curl --silent --show-error --fail "https://$DOMAIN/sky-send-dove-v16.svg")"
[[ "$DOVE_BODY" == *"<svg"* && "$DOVE_BODY" == *"<path"* && "$DOVE_BODY" != *"data:image"* ]] ||
  fail "The SKY dove response is incomplete or still embeds a bitmap."

# Verify stable public resources do not carry the one-year immutable policy.
for STATIC_PATH in "/" "/sw.js" "/manifest.webmanifest" "/sky-send-dove-v16.svg"; do
  CACHE_CONTROL="$(curl --silent --show-error --fail --dump-header - --output /dev/null "https://$DOMAIN$STATIC_PATH" |
    awk 'tolower($1) == "cache-control:" && !found { $1=""; sub(/^[[:space:]]+/, ""); value=$0; gsub(sprintf("%c", 13), "", value); found=1 } END { if (found) print value }')"
  [[ "$CACHE_CONTROL" == "no-cache, must-revalidate" ]] || {
    printf '[vds] Unexpected Cache-Control on %s: %s\n' "$STATIC_PATH" "$CACHE_CONTROL" >&2
    fail "Stable PWA resource is not revalidated."
  }
done

printf '[vds] STATIC_CACHE_POLICY_OK\n'
printf '[vds] DEPLOYMENT_OK https://%s/\n' "$DOMAIN"
BUILD_COMMIT="$(git -c safe.directory="$APP_DIR" -C "$APP_DIR" rev-parse --short HEAD)"
printf '[vds] Build commit: %s\n' "$BUILD_COMMIT"
printf '[vds] Database: PostgreSQL data preserved; no D1 snapshot imported.\n'
