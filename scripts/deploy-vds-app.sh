#!/usr/bin/env bash
set -Eeuo pipefail

# Deployment source is pinned by the VDS workflow to the exact pushed commit SHA.

APP_DIR="/opt/sky-messenger/vds-migration"
DB_ENV="/etc/sky-messenger/database.env"
AUTH_ENV="/etc/sky-messenger/auth.env"
VOICE_ENV="/etc/sky-messenger/voice.env"
VOICE_SECRET_FILE="/etc/sky-messenger/voice-turn.secret"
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
[[ "$(stat -c '%a' "$AUTH_ENV")" == "640" ]] || fail "auth.env must have mode 0640."
[[ "$(stat -c '%U:%G' "$AUTH_ENV")" == "root:skyapp" ]] || fail "auth.env must be owned by root:skyapp."

# TURN REST uses one persistent host-only secret shared by coturn and the API.
# Generate it once; later deployments reuse it without changing active call credentials.
if [[ ! -s "$VOICE_SECRET_FILE" ]]; then
  openssl rand -hex 32 > "$VOICE_SECRET_FILE"
  chown root:root "$VOICE_SECRET_FILE"
  chmod 0600 "$VOICE_SECRET_FILE"
fi
VOICE_TURN_SECRET="$(cat "$VOICE_SECRET_FILE")"
[[ "$VOICE_TURN_SECRET" =~ ^[0-9a-f]{64}$ ]] || fail "The protected TURN secret is invalid."
VOICE_TURN_SECRET_B64="$(printf '%s' "$VOICE_TURN_SECRET" | base64 -w0)"
cat > "$VOICE_ENV" <<VOICEENV
VOICE_STUN_URLS=stun:$DOMAIN:3478
VOICE_TURN_URLS=turn:$DOMAIN:3478?transport=udp,turn:$DOMAIN:3478?transport=tcp,turns:$DOMAIN:5349?transport=tcp
VOICE_TURN_SECRET_B64=$VOICE_TURN_SECRET_B64
VOICEENV
chown root:skyapp "$VOICE_ENV"
chmod 0640 "$VOICE_ENV"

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
EnvironmentFile=/etc/sky-messenger/voice.env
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
apt-get install -y -qq nginx certbot python3-certbot-nginx curl dnsutils coturn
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

# Configure coturn with the same host-only secret used by the API. The TURN
# username/credential returned to each browser is short-lived (15 minutes).
TURN_LOCAL_IPV4="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \\([^ ]*\\).*/\\1/p' | head -n 1)"
if [[ -n "$TURN_LOCAL_IPV4" && "$TURN_LOCAL_IPV4" != "$EXPECTED_IPV4" ]]; then
  TURN_EXTERNAL_IP="$EXPECTED_IPV4/$TURN_LOCAL_IPV4"
else
  TURN_EXTERNAL_IP="$EXPECTED_IPV4"
fi
install -d -o root -g root -m 0755 /etc/turnserver
cat > /etc/turnserver.conf <<TURNCONF
listening-port=3478
tls-listening-port=5349
realm=$DOMAIN
server-name=$DOMAIN
fingerprint
use-auth-secret
static-auth-secret=$VOICE_TURN_SECRET
external-ip=$TURN_EXTERNAL_IP
min-port=49152
max-port=49252
cert=/etc/letsencrypt/live/$DOMAIN/fullchain.pem
pkey=/etc/letsencrypt/live/$DOMAIN/privkey.pem
no-cli
no-loopback-peers
no-multicast-peers
TURNCONF
chown root:turnserver /etc/turnserver.conf
chmod 0640 /etc/turnserver.conf
id turnserver >/dev/null 2>&1 || fail "coturn did not create its service account."
adduser turnserver ssl-cert >/dev/null 2>&1 || true
if [[ -f /etc/default/coturn ]]; then
  if grep -q '^TURNSERVER_ENABLED=' /etc/default/coturn; then
    sed -i 's/^TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn
  else
    printf '\\nTURNSERVER_ENABLED=1\\n' >> /etc/default/coturn
  fi
else
  printf 'TURNSERVER_ENABLED=1\\n' > /etc/default/coturn
fi
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q '^Status: active'; then
  ufw allow 3478/udp >/dev/null
  ufw allow 3478/tcp >/dev/null
  ufw allow 5349/tcp >/dev/null
  ufw allow 49152:49252/udp >/dev/null
fi
systemctl enable --now coturn
systemctl restart coturn
systemctl is-active --quiet coturn || fail "coturn did not become active."
ss -H -luntp | grep -Eq ':(3478|5349)([[:space:]]|$)' || fail "coturn listener ports are not open."
TURN_TLS_SUBJECT="$(printf '\\n' | timeout 10 openssl s_client -connect 127.0.0.1:5349 -servername "$DOMAIN" 2>/dev/null | openssl x509 -noout -subject 2>/dev/null || true)"
[[ -n "$TURN_TLS_SUBJECT" ]] || fail "coturn TLS listener did not present its certificate."
printf '[vds] TURN_RELAY_READY domain=%s udp=3478 tcp=3478 tls=5349 relay=49152-49252/udp\\n' "$DOMAIN"
systemctl restart sky-messenger
curl --silent --show-error --fail http://127.0.0.1:3000/health >/dev/null || fail "Node API health failed after TURN configuration."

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
systemctl try-restart coturn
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
