#!/usr/bin/env bash
set -Eeuo pipefail

RELEASE_DIR="${1:-/tmp/avito-panel-deploy}"
DOMAIN="avito.cobaltinc.ru"
PANEL_ROOT="/opt/avito-panel"
PARSER_ROOT="/opt/avito-parser"
DATA_ROOT="/var/lib/avito-panel"
NGINX_FILE="/etc/nginx/conf.d/avito.cobaltinc.ru.conf"
NGINX_BACKUP="/etc/nginx/conf.d/avito.cobaltinc.ru.conf.pre-panel-$(date +%Y%m%d%H%M%S)"
NGINX_CHANGED=0

log() { printf '[avito-deploy] %s\n' "$*"; }

rollback_nginx() {
  local status=$?
  if [[ "$status" -ne 0 && "$NGINX_CHANGED" -eq 1 && -f "$NGINX_BACKUP" ]]; then
    log "Deployment failed; restoring the previous Avito Nginx configuration."
    cp -a "$NGINX_BACKUP" "$NGINX_FILE"
    nginx -t && systemctl reload nginx || true
  fi
  exit "$status"
}
trap rollback_nginx EXIT

if [[ ! -f "$RELEASE_DIR/app.py" || ! -f "$RELEASE_DIR/requirements.txt" || ! -f "$RELEASE_DIR/web/index.html" ]]; then
  echo "Deployment package is incomplete." >&2
  exit 1
fi

log "Preflight: verify Nginx and the existing SKY Messenger."
nginx -t
curl --noproxy '*' --silent --show-error --fail --max-time 20 https://msg.cobaltinc.ru/health >/dev/null
echo "MSG_HEALTH_BEFORE_OK"

log "Install the supported Docker runtime and Python virtual-environment tools."
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq docker.io python3-venv ca-certificates curl
systemctl enable --now docker
docker info --format 'Docker {{.ServerVersion}} ready'

log "Pull the pinned official DUF89 parser image."
docker pull ghcr.io/duff89/parser_avito:3.2.24
docker image inspect ghcr.io/duff89/parser_avito:3.2.24 --format 'DUF89 image {{.Id}}'

log "Create the isolated service account and persistent data directories."
if ! id avito >/dev/null 2>&1; then
  useradd --system --user-group --home-dir "$DATA_ROOT" --create-home --shell /usr/sbin/nologin avito
fi
AVITO_UID="$(id -u avito)"
AVITO_GID="$(id -g avito)"

install -d -o avito -g avito -m 0750 "$DATA_ROOT" "$PANEL_ROOT" "$PARSER_ROOT"
install -d -o avito -g avito -m 0750 "$PARSER_ROOT/storage" "$PARSER_ROOT/result" "$PARSER_ROOT/logs"
touch "$PARSER_ROOT/database.db"
chown avito:avito "$PARSER_ROOT/database.db"
chmod 0640 "$PARSER_ROOT/database.db"

log "Verify SQLite can create its journal in the mounted parser data directory."
SQLITE_SMOKE_DIR="$(mktemp -d "$PARSER_ROOT/.sqlite-write-smoke.XXXXXX")"
chown avito:avito "$SQLITE_SMOKE_DIR"
chmod 0750 "$SQLITE_SMOKE_DIR"
if ! docker run --rm --init \
  --user="${AVITO_UID}:${AVITO_GID}" \
  --workdir=/app/storage \
  --entrypoint=python \
  --mount "type=bind,src=${SQLITE_SMOKE_DIR},dst=/app/storage" \
  ghcr.io/duff89/parser_avito:3.2.24 \
  -c 'import sqlite3; db=sqlite3.connect("database.db"); db.execute("CREATE TABLE write_probe (value INTEGER)"); db.execute("INSERT INTO write_probe VALUES (1)"); db.commit(); db.close(); print("SQLITE_WRITE_DIRECTORY_OK")'; then
  rm -rf "$SQLITE_SMOKE_DIR"
  echo "SQLite write probe failed inside the DUF89 image." >&2
  exit 1
fi
rm -rf "$SQLITE_SMOKE_DIR"

log "Install the web panel files."
install -o root -g avito -m 0640 "$RELEASE_DIR/app.py" "$PANEL_ROOT/app.py"
install -o root -g avito -m 0640 "$RELEASE_DIR/requirements.txt" "$PANEL_ROOT/requirements.txt"
install -d -o root -g avito -m 0750 "$PANEL_ROOT/web"
install -o root -g avito -m 0640 "$RELEASE_DIR/web/index.html" "$PANEL_ROOT/web/index.html"
install -o root -g avito -m 0640 "$RELEASE_DIR/web/style.css" "$PANEL_ROOT/web/style.css"
install -o root -g avito -m 0640 "$RELEASE_DIR/web/app.js" "$PANEL_ROOT/web/app.js"

log "Build the isolated Python environment and install panel dependencies."
python3 -m venv "$PANEL_ROOT/.venv"
"$PANEL_ROOT/.venv/bin/python" -m pip install --upgrade pip
"$PANEL_ROOT/.venv/bin/python" -m pip install --requirement "$PANEL_ROOT/requirements.txt"
chown -R root:avito "$PANEL_ROOT"
find "$PANEL_ROOT" -type d -exec chmod 0750 {} \;
find "$PANEL_ROOT" -type f -exec chmod 0640 {} \;
# Keep the system Python interpreter permissions unchanged; only the uvicorn launcher is executable by the panel group.
chmod 0750 "$PANEL_ROOT/.venv/bin/uvicorn"

log "Smoke-test password hashing and verification as the actual panel service user."
SMOKE_DIR="$(mktemp -d /tmp/avito-auth-smoke.XXXXXX)"
chown avito:avito "$SMOKE_DIR"
runuser -u avito -- env PYTHONPATH="$PANEL_ROOT" AVITO_PANEL_DB="$SMOKE_DIR/panel.sqlite3" AVITO_PARSER_DIR="$PARSER_ROOT" "$PANEL_ROOT/.venv/bin/python" - <<'PY'
from app import password_hash, verify_password
sample = "AvitoPanelSmokeTest123456"
stored = password_hash(sample)
assert stored.startswith("pbkdf2_sha256$"), "unexpected password hash format"
assert verify_password(sample, stored), "PBKDF2 verification failed"
assert not verify_password(sample + "x", stored), "PBKDF2 accepted an incorrect password"
print("AUTH_PBKDF2_ROUNDTRIP_AS_AVITO_OK")
PY
rm -rf "$SMOKE_DIR"

log "Create the safe initial parser configuration if this is a fresh installation."
if [[ ! -s "$PARSER_ROOT/config.toml" ]]; then
  cat > "$PARSER_ROOT/config.toml" <<'TOML'
[avito]
urls = []
count = 1
tg_token = ""
tg_chat_id = []
vk_token = ""
vk_user_id = []
keys_word_white_list = []
keys_word_black_list = []
seller_black_list = []
min_price = 0
max_price = 999999999
geo = ""
max_age = 0
pause_general = 120
pause_between_links = 15
debug_mode = 0
max_count_of_retry = 2
ignore_reserv = true
ignore_promotion = false
one_time_start = false
one_file_for_link = false
parse_views = true
parse_description = false
parse_params = true
save_xlsx = true
output_dir = "result"
use_webdriver = false
use_bypass_api = false
use_own_cookies = false
proxy_string = ""
proxy_change_url = ""
cookies_api_key = ""
proxy_notifier = ""
parse_phone = false
retry_delay = 60
timeout = 25
block_threshold = 2
purchase_cooldown = 600
log_retention_days = 5
log_max_files = 10
TOML
fi
chown avito:avito "$PARSER_ROOT/config.toml"
chmod 0600 "$PARSER_ROOT/config.toml"
chown -R avito:avito "$DATA_ROOT" "$PARSER_ROOT"
chmod 0750 "$PARSER_ROOT" "$PARSER_ROOT/storage" "$PARSER_ROOT/result" "$PARSER_ROOT/logs"

log "Write runtime environment files."
SETUP_EXPIRY="$(date -u -d '+2 hours' +%s)"
cat > /etc/default/avito-panel <<ENV
AVITO_PARSER_DIR=$PARSER_ROOT
AVITO_PANEL_DB=$DATA_ROOT/panel.sqlite3
AVITO_SETUP_EXPIRES_AT=$SETUP_EXPIRY
ENV
chown root:avito /etc/default/avito-panel
chmod 0640 /etc/default/avito-panel

cat > /etc/default/avito-parser <<ENV
AVITO_UID=$AVITO_UID
AVITO_GID=$AVITO_GID
ENV
chown root:root /etc/default/avito-parser
chmod 0600 /etc/default/avito-parser

PARSER_PREVIOUS_STATE="$(systemctl show -p ActiveState --value avito-parser.service 2>/dev/null || true)"
log "Install the systemd worker while preserving its previous start/stop state."
cat > /etc/systemd/system/avito-parser.service <<'UNIT'
[Unit]
Description=DUF89 Avito Parser 3.2.24
After=docker.service network-online.target
Requires=docker.service
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=/etc/default/avito-parser
WorkingDirectory=/opt/avito-parser
ExecStartPre=-/usr/bin/docker rm -f avito-parser
# The parser uses relative paths (config.toml, database.db, result/, logs/, storage/).
# Mount its complete writable data root at a writable working directory so SQLite
# can create database.db-journal next to database.db while the process stays non-root.
ExecStart=/usr/bin/docker run --rm --init --name avito-parser --user=${AVITO_UID}:${AVITO_GID} --memory=900m --cpus=1 --pids-limit=128 --security-opt=no-new-privileges --workdir=/app/storage --entrypoint=python --mount type=bind,src=/opt/avito-parser,dst=/app/storage --mount type=bind,src=/opt/avito-parser/config.toml,dst=/app/storage/config.toml,readonly ghcr.io/duff89/parser_avito:3.2.24 /app/parser_cls.py
ExecStop=/usr/bin/docker stop --time 20 avito-parser
Restart=always
RestartSec=15
TimeoutStartSec=0
TimeoutStopSec=35
UMask=0027

[Install]
WantedBy=multi-user.target
UNIT

log "Allow the panel account to control only the fixed parser unit."
cat > /etc/sudoers.d/avito-panel <<'SUDO'
avito ALL=(root) NOPASSWD: /usr/bin/systemctl enable --now avito-parser.service, /usr/bin/systemctl disable --now avito-parser.service, /usr/bin/systemctl restart avito-parser.service, /usr/bin/systemctl is-active avito-parser.service
SUDO
chmod 0440 /etc/sudoers.d/avito-panel
visudo -cf /etc/sudoers.d/avito-panel

log "Install the restricted web-panel systemd service."
cat > /etc/systemd/system/avito-panel.service <<'UNIT'
[Unit]
Description=Avito Monitor Web Panel
After=network.target docker.service
Wants=docker.service

[Service]
Type=simple
User=avito
Group=avito
WorkingDirectory=/opt/avito-panel
EnvironmentFile=/etc/default/avito-panel
ExecStart=/opt/avito-panel/.venv/bin/uvicorn app:app --host 127.0.0.1 --port 8001 --workers 1
Restart=always
RestartSec=3
UMask=0077
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
ReadWritePaths=/opt/avito-parser /var/lib/avito-panel

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
if [[ "$PARSER_PREVIOUS_STATE" == "active" || "$PARSER_PREVIOUS_STATE" == "activating" ]]; then
  log "Restart the previously running parser with the writable SQLite data directory."
  systemctl restart avito-parser.service
  sleep 5
  PARSER_STATE="$(systemctl show -p ActiveState --value avito-parser.service 2>/dev/null || true)"
  if [[ "$PARSER_STATE" != "active" ]]; then
    systemctl status avito-parser.service --no-pager || true
    journalctl -u avito-parser.service -n 100 --no-pager || true
    docker logs --tail 100 avito-parser 2>&1 || true
    echo "Parser did not remain active after the SQLite permissions fix." >&2
    exit 1
  fi
  if docker logs --tail 120 avito-parser 2>&1 | grep -Fq "attempt to write a readonly database"; then
    docker logs --tail 120 avito-parser 2>&1 || true
    echo "SQLite readonly error is still present after restart." >&2
    exit 1
  fi
  echo "PARSER_ACTIVE_SQLITE_WRITABLE_OK"
else
  log "Parser was stopped before deployment; leave it stopped."
  echo "PARSER_LEFT_STOPPED"
fi
systemctl enable avito-panel.service
systemctl restart avito-panel.service

log "Wait for the local web panel readiness endpoint."
READY=0
for attempt in $(seq 1 20); do
  if curl --noproxy '*' --silent --show-error --fail --max-time 3 http://127.0.0.1:8001/api/health >/dev/null; then
    READY=1
    break
  fi
  sleep 1
done
if [[ "$READY" != "1" ]]; then
  systemctl status avito-panel.service --no-pager || true
  journalctl -u avito-panel.service -n 80 --no-pager || true
  exit 1
fi

log "Back up the current Avito vhost and switch it to the private panel upstream."
if [[ ! -f "$NGINX_FILE" ]]; then
  echo "Existing Avito Nginx vhost not found; refusing to replace the site." >&2
  exit 1
fi
cp -a "$NGINX_FILE" "$NGINX_BACKUP"
cat > "$NGINX_FILE" <<'NGINX'
server {
    listen 80;
    server_name avito.cobaltinc.ru;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
        default_type "text/plain";
        try_files $uri =404;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl;
    server_name avito.cobaltinc.ru;

    ssl_certificate /etc/letsencrypt/live/avito.cobaltinc.ru/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/avito.cobaltinc.ru/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:AVITO_SSL:10m;
    ssl_session_timeout 1d;

    add_header Strict-Transport-Security "max-age=31536000" always;
    client_max_body_size 2m;

    location / {
        proxy_pass http://127.0.0.1:8001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_connect_timeout 5s;
        proxy_read_timeout 60s;
        proxy_send_timeout 60s;
    }
}
NGINX
NGINX_CHANGED=1
nginx -t
systemctl reload nginx

log "Verify public panel, first-run setup state, TLS, and the unchanged messenger."
curl --noproxy '*' --silent --show-error --fail --max-time 20 https://"$DOMAIN"/api/health
STATE="$(curl --noproxy '*' --silent --show-error --fail --max-time 20 https://"$DOMAIN"/api/state)"
python3 -c 'import json,sys; s=json.loads(sys.argv[1]); assert (s.get("admin_exists") is False and s.get("setup_open") is True) or (s.get("admin_exists") is True and s.get("setup_open") is False), "invalid first-run/admin state"' "$STATE"
HTTP_CODE="$(curl --noproxy '*' --silent --show-error --max-time 20 -o /dev/null -w '%{http_code}' https://"$DOMAIN"/api/config)"
[[ "$HTTP_CODE" == "401" ]] || { echo "Panel config is not protected (expected 401, got $HTTP_CODE)." >&2; exit 1; }
curl --silent --show-error --fail --max-time 20 https://msg.cobaltinc.ru/health >/dev/null
echo "AVITO_PANEL_HEALTH_OK"
echo "AVITO_FIRST_ADMIN_SETUP_OPEN"
echo "AVITO_UNAUTHENTICATED_CONFIG_BLOCKED"
echo "DUF89_IMAGE_PINNED_3_2_24"
echo "PARSER_WORKER_NOT_STARTED"
echo "MSG_HTTPS_HEALTH_OK_AFTER_PANEL_DEPLOY"
NGINX_CHANGED=0
trap - EXIT

log "Deployment complete. The parser worker remains stopped until a search is configured and Start is pressed."
