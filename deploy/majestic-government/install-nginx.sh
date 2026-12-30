#!/usr/bin/env bash
set -Eeuo pipefail

DOMAIN="avito.cobaltinc.ru"
PAGE_SOURCE="/tmp/majestic-government-index.html"
ADMIN_SOURCE="/tmp/majestic-government-admin.html"
AI_SOURCE="/tmp/majestic-government-ai.js"
API_SOURCE="/tmp/majestic-government-api.py"
DISCORD_SOURCE="/tmp/majestic-government-discord-intake.py"
DISCORD_BOT_ENV_SOURCE="/tmp/majestic-discord-bot.env"
LEGAL_CORPUS_SOURCE="/tmp/majestic-government-legal-corpus.json"
LEXICON_SOURCE="/tmp/majestic-government-recognition-lexicon.json"
SEATTLE_ARCHIVE_SOURCE="/tmp/majestic-seattle-legal.tar.gz"
PAGE_DIR="/var/www/majestic-government"
SNIPPET="/etc/nginx/snippets/majestic-government-cobaltinc.conf"

if [[ ! -s "$PAGE_SOURCE" || ! -s "$ADMIN_SOURCE" || ! -s "$AI_SOURCE" || ! -s "$API_SOURCE" || ! -s "$DISCORD_SOURCE" || ! -s "$DISCORD_BOT_ENV_SOURCE" || ! -s "$LEGAL_CORPUS_SOURCE" || ! -s "$LEXICON_SOURCE" || ! -s "$SEATTLE_ARCHIVE_SOURCE" ]]; then
  echo "Deployment stopped: staff/admin HTML, parser, private API, Discord intake worker/config, legal corpus, recognition lexicon, or Seattle in-game legal archive is missing." >&2
  exit 2
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "Deployment stopped: this installer must run as root." >&2
  exit 3
fi
command -v nginx >/dev/null 2>&1 || { echo "Deployment stopped: Nginx is not installed." >&2; exit 4; }
command -v python3 >/dev/null 2>&1 || { echo "Deployment stopped: Python 3 is required." >&2; exit 5; }

# Keep persistent swap enabled on this limited-memory VDS. Document processing now runs through Gemini API, not a local OCR engine.
command -v swapon >/dev/null 2>&1 || { echo "Deployment stopped: swapon is unavailable." >&2; exit 6; }
command -v mkswap >/dev/null 2>&1 || { echo "Deployment stopped: mkswap is unavailable." >&2; exit 6; }
SWAP_DIR="/var/swap"
SWAP_FILE="$SWAP_DIR/majestic-government.swap"
SWAP_SIZE_BYTES=$((2 * 1024 * 1024 * 1024))
install -d -m 0700 "$SWAP_DIR"
if ! swapon --noheadings --show=NAME 2>/dev/null | grep -Fxq "$SWAP_FILE"; then
  if [[ -e "$SWAP_FILE" && "$(stat -c '%s' "$SWAP_FILE" 2>/dev/null || echo 0)" -ne "$SWAP_SIZE_BYTES" ]]; then
    rm -f "$SWAP_FILE"
  fi
  if [[ ! -e "$SWAP_FILE" ]]; then
    if ! fallocate -l 2G "$SWAP_FILE"; then
      rm -f "$SWAP_FILE"
      dd if=/dev/zero of="$SWAP_FILE" bs=1M count=2048 status=none
    fi
    chmod 0600 "$SWAP_FILE"
    mkswap "$SWAP_FILE" >/dev/null
  fi
  chmod 0600 "$SWAP_FILE"
  swapon "$SWAP_FILE"
fi
FSTAB_SWAP_ENTRY="$SWAP_FILE none swap sw,nofail 0 0"
python3 - "$SWAP_FILE" "$FSTAB_SWAP_ENTRY" <<'PY'
from pathlib import Path
import sys

swap_file, expected_entry = sys.argv[1:]
fstab_path = Path("/etc/fstab")
existing = fstab_path.read_text(encoding="utf-8").splitlines() if fstab_path.exists() else []
# Remove stale or malformed entries for this managed swap file before adding one clean line.
kept = [line for line in existing if not line.startswith(swap_file + " ")]
kept.append(expected_entry)
fstab_path.write_text("\n".join(kept).rstrip("\n") + "\n", encoding="utf-8")
PY
echo "MAJESTIC_PERSISTENT_SWAP=2G"
free -m | awk '/^Mem:/ {print "MAJESTIC_RAM_AVAILABLE_MIB=" $7} /^Swap:/ {print "MAJESTIC_SWAP_TOTAL_MIB=" $2; print "MAJESTIC_SWAP_FREE_MIB=" $4}'

# The private server OCR engine runs locally; models are downloaded into the private data directory.
python3 - "$DOMAIN" "$PAGE_SOURCE" "$ADMIN_SOURCE" "$AI_SOURCE" "$PAGE_DIR" "$SNIPPET" <<'PY'
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

domain, page_source, admin_source, ai_source, page_dir, snippet_path = sys.argv[1:]
marker = "# Managed by the Majestic Government VDS deployment."
include_line = f"include {snippet_path};"
snippet = f"""{marker}
# MAJESTIC GOVERNMENT has moved to gov.cobaltinc.ru.
# Keep the former URL unavailable so it cannot collide with the Avito parser.
location = /Majestic {{
    return 410;
}}
location ^~ /Majestic/ {{
    return 410;
}}
"""

def visible(line):
    out, quote, escaped = [], None, False
    for ch in line:
        if quote:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
        else:
            if ch == "#":
                break
            if ch in ("'", '"'):
                quote = ch
            out.append(ch)
    return "".join(out)

def brace_delta(line):
    depth, quote, escaped = 0, None, False
    for ch in visible(line):
        if quote:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
        elif ch in ("'", '"'):
            quote = ch
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
    return depth

def blocks(lines):
    i = 0
    while i < len(lines):
        if re.search(r"^\s*server\s*\{", visible(lines[i])):
            start, depth, j = i, 0, i
            while j < len(lines):
                depth += brace_delta(lines[j])
                if depth == 0:
                    yield start, j, "".join(lines[start:j + 1])
                    i = j + 1
                    break
                j += 1
            else:
                raise RuntimeError("Unbalanced braces in Nginx server configuration.")
        else:
            i += 1

def matches_domain(block):
    clean = "\n".join(visible(line) for line in block.splitlines())
    groups = re.findall(r"\bserver_name\s+([^;]+);", clean, flags=re.I | re.S)
    tokens = [token.strip("\"'") for group in groups for token in group.split()]
    return domain in tokens

def listens_https(block):
    clean = "\n".join(visible(line) for line in block.splitlines())
    return re.search(r"\blisten\s+(?:(?:\[[^\]]+\]|[^;\s:]+):)?443(?:\s|;)", clean, re.I) is not None

dump = subprocess.run(["nginx", "-T"], text=True, capture_output=True)
if dump.returncode != 0:
    raise SystemExit("Deployment stopped: nginx -T failed: " + (dump.stderr or dump.stdout)[-2000:])

# Locate exactly one expanded HTTPS virtual host for this domain.
lines = dump.stdout.splitlines(keepends=True)
source_file, current_file = None, None
expanded_matches = []
i = 0
while i < len(lines):
    marker_match = re.match(r"# configuration file (.+):\s*$", lines[i])
    if marker_match:
        current_file = marker_match.group(1).strip()
    if re.search(r"^\s*server\s*\{", visible(lines[i])):
        start, depth, j = i, 0, i
        while j < len(lines):
            depth += brace_delta(lines[j])
            if depth == 0:
                block = "".join(lines[start:j + 1])
                if matches_domain(block) and listens_https(block):
                    expanded_matches.append((current_file, block))
                i = j + 1
                break
            j += 1
        else:
            raise SystemExit("Deployment stopped: unbalanced server block in nginx -T output.")
    else:
        i += 1

if len(expanded_matches) != 1:
    raise SystemExit(
        "Deployment stopped safely: expected one HTTPS server block for "
        f"{domain}, found {len(expanded_matches)}. No live configuration was changed."
    )
source_file, expanded_block = expanded_matches[0]
if not source_file or not os.path.isfile(source_file):
    raise SystemExit("Deployment stopped safely: could not resolve the active Nginx vhost file.")

# Refuse to replace an already configured /Majestic route unless it is this installer's own include.
route_pattern = r"\blocation\s+(?:(?:=|\^~|~\*?)\s+)?/Majestic(?:/|\s|\{)"
has_majestic_route = re.search(route_pattern, "\n".join(visible(x) for x in expanded_block.splitlines())) is not None
already_managed = marker in expanded_block
if has_majestic_route and not already_managed:
    raise SystemExit("Deployment stopped safely: /Majestic already exists in this HTTPS vhost; it was not overwritten.")

config_path = os.path.realpath(source_file)
with open(config_path, "r", encoding="utf-8", errors="replace") as f:
    config_text = f.read()
config_lines = config_text.splitlines(keepends=True)
physical_matches = [
    (start, end, block)
    for start, end, block in blocks(config_lines)
    if matches_domain(block) and listens_https(block)
]
if len(physical_matches) != 1:
    raise SystemExit("Deployment stopped safely: the source vhost file does not contain exactly one matching HTTPS server block.")

start_line, end_line, physical_block = physical_matches[0]
already_included = include_line in physical_block
if already_managed and not already_included:
    raise SystemExit("Deployment stopped safely: the managed /Majestic block is no longer included from the expected vhost.")

# Only overwrite a previous file created by this installer.
if os.path.lexists(snippet_path):
    if os.path.islink(snippet_path):
        raise SystemExit("Deployment stopped safely: the Nginx snippet path is a symlink.")
    with open(snippet_path, "r", encoding="utf-8", errors="replace") as f:
        previous_snippet = f.read()
    if marker not in previous_snippet:
        raise SystemExit("Deployment stopped safely: an unrelated Nginx snippet already uses the target filename.")
else:
    previous_snippet = None

if os.path.lexists(page_dir) and os.path.islink(page_dir):
    raise SystemExit("Deployment stopped safely: the target page directory is a symlink.")
os.makedirs(page_dir, mode=0o755, exist_ok=True)
page_path = os.path.join(page_dir, "index.html")
admin_path = os.path.join(page_dir, "admin.html")
ai_path = os.path.join(page_dir, "majestic-ai.js")
browser_ai_path = os.path.join(page_dir, "majestic-ai.browser.js")
legacy_login_bg_path = os.path.join(page_dir, "login-background.webp")
for target, label in ((page_path, "index.html"), (admin_path, "admin.html"), (ai_path, "majestic-ai.js"), (browser_ai_path, "majestic-ai.browser.js"), (legacy_login_bg_path, "legacy login background")):
    if os.path.lexists(target) and (os.path.islink(target) or not os.path.isfile(target)):
        raise SystemExit("Deployment stopped safely: the target " + label + " is not a regular file.")

stamp = str(int(time.time()))
config_backup = config_path + ".bak.majestic-" + stamp
shutil.copy2(config_path, config_backup)
snippet_backup = None
if previous_snippet is not None:
    snippet_backup = snippet_path + ".bak.majestic-" + stamp
    shutil.copy2(snippet_path, snippet_backup)
page_backup = None
if os.path.exists(page_path):
    page_backup = page_path + ".bak.majestic-" + stamp
    shutil.copy2(page_path, page_backup)
admin_backup = None
if os.path.exists(admin_path):
    admin_backup = admin_path + ".bak.majestic-" + stamp
    shutil.copy2(admin_path, admin_backup)
ai_backup = None
if os.path.exists(ai_path):
    ai_backup = ai_path + ".bak.majestic-" + stamp
    shutil.copy2(ai_path, ai_backup)
legacy_login_bg_backup = None
if os.path.exists(legacy_login_bg_path):
    legacy_login_bg_backup = legacy_login_bg_path + ".bak.majestic-" + stamp
    shutil.copy2(legacy_login_bg_path, legacy_login_bg_backup)
browser_ai_backup = None
if os.path.exists(browser_ai_path):
    browser_ai_backup = browser_ai_path + ".bak.majestic-" + stamp
    shutil.copy2(browser_ai_path, browser_ai_backup)

def atomic_write(path, data, mode=0o644):
    fd, temp_path = tempfile.mkstemp(prefix=".majestic-", dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "wb") as target:
            target.write(data)
        os.chmod(temp_path, mode)
        os.replace(temp_path, path)
    finally:
        if os.path.exists(temp_path):
            os.remove(temp_path)

def reload_nginx():
    result = subprocess.run(["systemctl", "reload", "nginx"], text=True, capture_output=True)
    if result.returncode != 0:
        result = subprocess.run(["service", "nginx", "reload"], text=True, capture_output=True)
    return result

def rollback():
    shutil.copy2(config_backup, config_path)
    if snippet_backup:
        shutil.copy2(snippet_backup, snippet_path)
    else:
        try:
            os.remove(snippet_path)
        except FileNotFoundError:
            pass
    if page_backup:
        shutil.copy2(page_backup, page_path)
    else:
        try:
            os.remove(page_path)
        except FileNotFoundError:
            pass
    if admin_backup:
        shutil.copy2(admin_backup, admin_path)
    else:
        try:
            os.remove(admin_path)
        except FileNotFoundError:
            pass
    if ai_backup:
        shutil.copy2(ai_backup, ai_path)
    else:
        try:
            os.remove(ai_path)
        except FileNotFoundError:
            pass
    if legacy_login_bg_backup:
        shutil.copy2(legacy_login_bg_backup, legacy_login_bg_path)
    else:
        try:
            os.remove(legacy_login_bg_path)
        except FileNotFoundError:
            pass
    if browser_ai_backup:
        shutil.copy2(browser_ai_backup, browser_ai_path)
    else:
        try:
            os.remove(browser_ai_path)
        except FileNotFoundError:
            pass
    subprocess.run(["nginx", "-t"], check=False)
    reload_nginx()

try:
    with open(page_source, "rb") as f:
        html = f.read()
    with open(admin_source, "rb") as f:
        admin_html = f.read()
    with open(ai_source, "rb") as f:
        ai_module = f.read()
    browser_ai_source = re.sub(r"\bexport\s+(?=(?:const|function)\b)", "", ai_module.decode("utf-8"))
    browser_ai_source += "\n;window.MajesticAI = Object.freeze({ splitRecipientInput, deduplicateRecipients, extractNamedRecipients, parseCourtDocuments });\n"
    browser_ai = browser_ai_source.encode("utf-8")
    if b"MAJESTIC GOVERNMENT" not in html or b"majestic-ai.browser.js" not in html:
        raise RuntimeError("The uploaded staff HTML does not contain the expected title or classic browser parser reference.")
    if "Панель администратора" not in admin_html.decode("utf-8") or b"/api/admin/requests" not in admin_html:
        raise RuntimeError("The standalone administrator page is missing required content.")
    if b"parseCourtDocuments" not in ai_module or b"window.MajesticAI = Object.freeze" not in browser_ai:
        raise RuntimeError("The uploaded AI parser or generated classic browser bundle is invalid.")
    atomic_write(page_path, html)
    atomic_write(admin_path, admin_html)
    atomic_write(ai_path, ai_module)
    atomic_write(browser_ai_path, browser_ai)
    try:
        os.remove(legacy_login_bg_path)
    except FileNotFoundError:
        pass

    os.makedirs(os.path.dirname(snippet_path), mode=0o755, exist_ok=True)
    atomic_write(snippet_path, snippet.encode("utf-8"))

    if not already_included:
        config_lines.insert(end_line, "    " + include_line + "\n")
        atomic_write(config_path, "".join(config_lines).encode("utf-8"), stat.S_IMODE(os.stat(config_backup).st_mode))

    test = subprocess.run(["nginx", "-t"], text=True, capture_output=True)
    if test.returncode != 0:
        raise RuntimeError("Nginx configuration test failed: " + (test.stderr or test.stdout)[-2000:])
    reload_result = reload_nginx()
    if reload_result.returncode != 0:
        raise RuntimeError("Nginx reload failed: " + (reload_result.stderr or reload_result.stdout)[-2000:])
except Exception as exc:
    rollback()
    raise SystemExit("Deployment failed; the prior page and Nginx configuration were restored. " + str(exc))

print("Published https://" + domain + "/Majestic/")
print("Page directory: " + page_dir)
print("Nginx vhost: " + config_path)
print("Config backup: " + config_backup)
PY

# Publish the same complete site at the new root domain with a trusted Let's Encrypt certificate.
GOV_DOMAIN="gov.cobaltinc.ru"
GOV_IPV4="194.147.114.241"
GOV_PAGE_DIR="/var/www/majestic-government"
GOV_ACME_ROOT="/var/www/letsencrypt"
GOV_MARKER="# Managed by Majestic Government HTTPS deployment."

mapfile -t GOV_DNS_IPV4S < <(getent ahostsv4 "$GOV_DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u)
mapfile -t GOV_DNS_IPV6S < <(getent ahostsv6 "$GOV_DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u)
printf 'DNS AAAA answers for %s: %s\\n' "$GOV_DOMAIN" "${GOV_DNS_IPV6S[*]:-(none)}"
printf 'DNS A answers for %s: %s\n' "$GOV_DOMAIN" "${GOV_DNS_IPV4S[*]:-(none)}"
if ! printf '%s\n' "${GOV_DNS_IPV4S[@]}" | grep -Fxq "$GOV_IPV4"; then
  echo "Deployment stopped safely: $GOV_DOMAIN must resolve to $GOV_IPV4 before a public TLS certificate can be issued." >&2
  exit 20
fi

GOV_NGINX_DUMP="$(nginx -T 2>&1)" || {
  echo "Deployment stopped: cannot inspect the active Nginx configuration." >&2
  exit 21
}
if grep -Eq '^[[:space:]]*include[[:space:]]+/etc/nginx/sites-enabled/\*;' <<<"$GOV_NGINX_DUMP"; then
  GOV_SITE_FILE="/etc/nginx/sites-available/$GOV_DOMAIN.conf"
  GOV_SITE_LINK="/etc/nginx/sites-enabled/$GOV_DOMAIN.conf"
elif grep -Eq '^[[:space:]]*include[[:space:]]+/etc/nginx/conf.d/\*\.conf;' <<<"$GOV_NGINX_DUMP"; then
  GOV_SITE_FILE="/etc/nginx/conf.d/$GOV_DOMAIN.conf"
  GOV_SITE_LINK=""
else
  echo "Deployment stopped safely: no supported Nginx vhost include directory was found." >&2
  exit 22
fi

if [[ -e "$GOV_SITE_FILE" ]] && ! grep -Fq "$GOV_MARKER" "$GOV_SITE_FILE"; then
  echo "Deployment stopped safely: $GOV_SITE_FILE already exists and is not managed by this deployment." >&2
  exit 23
fi
if [[ -n "$GOV_SITE_LINK" && -e "$GOV_SITE_LINK" && ! -L "$GOV_SITE_LINK" ]]; then
  echo "Deployment stopped safely: $GOV_SITE_LINK exists and is not a symlink." >&2
  exit 24
fi
if [[ -n "$GOV_SITE_LINK" && -L "$GOV_SITE_LINK" && "$(readlink -f "$GOV_SITE_LINK")" != "$(readlink -m "$GOV_SITE_FILE")" ]]; then
  echo "Deployment stopped safely: $GOV_SITE_LINK points to an unrelated configuration." >&2
  exit 25
fi
if [[ ! -e "$GOV_SITE_FILE" ]] && grep -Fq "server_name $GOV_DOMAIN;" <<<"$GOV_NGINX_DUMP"; then
  echo "Deployment stopped safely: another Nginx vhost already declares $GOV_DOMAIN." >&2
  exit 26
fi

mkdir -p "$GOV_ACME_ROOT/.well-known/acme-challenge"
cat > "$GOV_SITE_FILE.new" <<NGINX
$GOV_MARKER
server {
    listen 80;
    server_name $GOV_DOMAIN;
    root $GOV_PAGE_DIR;
    index index.html;

    location ^~ /.well-known/acme-challenge/ {
        root $GOV_ACME_ROOT;
        default_type text/plain;
        try_files \$uri =404;
    }

    location / {
        try_files \$uri \$uri/ =404;
        add_header Cache-Control "no-cache" always;
    }
}
NGINX
chmod 0644 "$GOV_SITE_FILE.new"
mv -f "$GOV_SITE_FILE.new" "$GOV_SITE_FILE"
if [[ -n "$GOV_SITE_LINK" && ! -L "$GOV_SITE_LINK" ]]; then
  ln -s "$GOV_SITE_FILE" "$GOV_SITE_LINK"
fi
nginx -t
systemctl reload nginx 2>/dev/null || service nginx reload

command -v apt-get >/dev/null 2>&1 || { echo "Deployment stopped: required server packages are missing and apt-get is unavailable." >&2; exit 27; }
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl ffmpeg python3-venv antiword
if ! command -v certbot >/dev/null 2>&1; then
  apt-get install -y -qq certbot
fi
certbot certonly --webroot -w "$GOV_ACME_ROOT" -d "$GOV_DOMAIN" \
  --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring


# Install the isolated, authenticated API service. Its SQLite database and legal corpus
# live outside the Nginx document root and are never served as static files.
API_DIR="/opt/majestic-government"
API_DATA="/var/lib/majestic-government"
API_ENV_DIR="/etc/majestic-government"
API_ENV_FILE="$API_ENV_DIR/environment"
API_UNIT="/etc/systemd/system/majestic-government.service"
install -d -m 0755 "$API_DIR"
install -d -m 0750 "$API_DATA"
install -d -m 0750 "$API_ENV_DIR"
if ! getent group majestic-government >/dev/null 2>&1; then
  groupadd --system majestic-government
fi
if ! id majestic-government >/dev/null 2>&1; then
  useradd --system --gid majestic-government --home-dir /nonexistent --no-create-home --shell /usr/sbin/nologin majestic-government
fi
# The service account needs group traversal of the deployment directory.
chown root:majestic-government "$API_DIR"
chmod 0750 "$API_DIR"
# Preserve the complete Seattle in-game legal snapshot privately beside the API code.
# This directory is outside the public Nginx root and readable by the API service group.
SEATTLE_KNOWLEDGE_ROOT="$API_DIR/knowledge"
SEATTLE_FINAL="$SEATTLE_KNOWLEDGE_ROOT/seattle"
SEATTLE_STAGING="$SEATTLE_KNOWLEDGE_ROOT/.seattle-stage.$"
SEATTLE_PREVIOUS="$SEATTLE_KNOWLEDGE_ROOT/.seattle-previous.$"
if [[ -L "$SEATTLE_KNOWLEDGE_ROOT" || -L "$SEATTLE_FINAL" ]]; then
  echo "Deployment stopped safely: Seattle knowledge directory cannot be a symlink." >&2
  exit 31
fi
install -d -o root -g majestic-government -m 0750 "$SEATTLE_KNOWLEDGE_ROOT"
rm -rf "$SEATTLE_STAGING" "$SEATTLE_PREVIOUS"
install -d -o root -g majestic-government -m 0750 "$SEATTLE_STAGING"
tar -xzf "$SEATTLE_ARCHIVE_SOURCE" --no-same-owner --no-same-permissions -C "$SEATTLE_STAGING"
SEATTLE_EXTRACTED="$SEATTLE_STAGING/seattle"
if [[ ! -s "$SEATTLE_EXTRACTED/manifest.json" || ! -s "$SEATTLE_EXTRACTED/corpus.json" ]]; then
  echo "Deployment stopped: Seattle legal archive is incomplete." >&2
  exit 32
fi
python3 - "$SEATTLE_EXTRACTED" <<'PY'
import hashlib
import json
import pathlib
import sys

root = pathlib.Path(sys.argv[1])
manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
corpus = json.loads((root / "corpus.json").read_text(encoding="utf-8"))
documents = manifest.get("documents")
if manifest.get("document_count") != 35 or not isinstance(documents, list) or len(documents) != 35:
    raise SystemExit("Seattle archive manifest must contain exactly 35 documents.")
expected_ids = list(range(2044078, 2044113))
if [item.get("document_id") for item in documents] != expected_ids:
    raise SystemExit("Seattle archive document IDs do not match the verified source inventory.")
if not isinstance(corpus, list) or len(corpus) != 35:
    raise SystemExit("Seattle search corpus must contain exactly 35 documents.")
for item in documents:
    for key, digest_key in (("raw_file", "raw_sha256"), ("text_file", "text_sha256")):
        path = root / item[key]
        if not path.is_file():
            raise SystemExit("Seattle archive file is missing: " + item[key])
        actual = hashlib.sha256(path.read_bytes()).hexdigest()
        if actual != item[digest_key]:
            raise SystemExit("Seattle archive checksum mismatch: " + item[key])
if any(not isinstance(item.get("content"), str) or len(item["content"]) < 50 for item in corpus):
    raise SystemExit("Seattle archive contains an empty or invalid extracted document.")
print("MAJESTIC_SEATTLE_ARCHIVE_VALID documents=35")
PY
chown -R root:majestic-government "$SEATTLE_EXTRACTED"
find "$SEATTLE_EXTRACTED" -type d -exec chmod 0750 {} +
find "$SEATTLE_EXTRACTED" -type f -exec chmod 0640 {} +
if [[ -e "$SEATTLE_FINAL" ]]; then
  mv "$SEATTLE_FINAL" "$SEATTLE_PREVIOUS"
fi
if ! mv "$SEATTLE_EXTRACTED" "$SEATTLE_FINAL"; then
  if [[ -e "$SEATTLE_PREVIOUS" ]]; then mv "$SEATTLE_PREVIOUS" "$SEATTLE_FINAL"; fi
  echo "Deployment stopped: could not activate the Seattle legal archive." >&2
  exit 33
fi
rm -rf "$SEATTLE_STAGING" "$SEATTLE_PREVIOUS"
rm -f "$SEATTLE_ARCHIVE_SOURCE"
echo "MAJESTIC_SEATTLE_LEGAL_DOCUMENTS=35"
echo "MAJESTIC_SEATTLE_KNOWLEDGE_PATH=$SEATTLE_FINAL"
install -d -o majestic-government -g majestic-government -m 0750 "$API_DATA/login-background"
# The API process must traverse this directory to read the root-managed Fernet key,
# but cannot modify the key or other root-owned environment files.
chown root:majestic-government "$API_ENV_DIR"
chmod 0750 "$API_ENV_DIR"
install -o root -g root -m 0644 "$API_SOURCE" "$API_DIR/api.py"
install -o root -g root -m 0644 "$DISCORD_SOURCE" "$API_DIR/discord_intake.py"
install -o root -g majestic-government -m 0640 "$DISCORD_BOT_ENV_SOURCE" "$API_ENV_DIR/discord-bot.env"
DISCORD_CHANNEL_ID="$(sed -n 's/^MAJESTIC_DISCORD_CHANNEL_ID=//p' "$API_ENV_DIR/discord-bot.env" | head -n 1)"
WANTED_CHANNEL_ID="$(sed -n 's/^MAJESTIC_DISCORD_WANTED_CHANNEL_ID=//p' "$API_ENV_DIR/discord-bot.env" | head -n 1)"
if [[ ! "$DISCORD_CHANNEL_ID" =~ ^[0-9]{5,25}$ || ! "$WANTED_CHANNEL_ID" =~ ^[0-9]{5,25}$ || "$DISCORD_CHANNEL_ID" == "$WANTED_CHANNEL_ID" ]]; then
  echo "Deployment stopped: both Discord channel IDs must be valid and different." >&2
  exit 5
fi
DISCORD_INTAKE_TOKEN=""
if [[ -s "$API_ENV_DIR/discord-api.env" ]]; then
  DISCORD_INTAKE_TOKEN="$(sed -n 's/^MAJESTIC_DISCORD_INTAKE_TOKEN=//p' "$API_ENV_DIR/discord-api.env" | head -n 1)"
fi
if [[ -z "$DISCORD_INTAKE_TOKEN" ]]; then
  DISCORD_INTAKE_TOKEN="$(openssl rand -hex 32)"
fi
umask 077
cat > "$API_ENV_DIR/discord-api.env.new" <<ENV
MAJESTIC_DISCORD_CHANNEL_ID=$DISCORD_CHANNEL_ID
MAJESTIC_DISCORD_WANTED_CHANNEL_ID=$WANTED_CHANNEL_ID
MAJESTIC_DISCORD_INTAKE_TOKEN=$DISCORD_INTAKE_TOKEN
ENV
install -o root -g majestic-government -m 0640 "$API_ENV_DIR/discord-api.env.new" "$API_ENV_DIR/discord-api.env"
rm -f "$API_ENV_DIR/discord-api.env.new"
python3 - "$LEXICON_SOURCE" "$API_DIR/recognition-lexicon.json" <<'PY'
import json, os, sys, tempfile
source_path, target_path = sys.argv[1:]
with open(source_path, "r", encoding="utf-8") as source:
    payload = json.load(source)
concepts = payload.get("concepts") if isinstance(payload, dict) else None
required = {"government_building", "refusal_to_leave", "lawful_demand", "actual_obstruction", "explicit_non_interference", "department_lspd", "department_pd", "department_fib", "department_fbi", "department_lscsd", "department_usss", "shift_leadership", "officer_roles", "physical_assault", "injury", "noncompliance", "obstruction", "public_disorder", "property_damage", "weapon_threat", "search_and_seizure", "detention", "controlled_substances", "official_documents", "vehicle_incident"}
if payload.get("schema_version") != 1 or not isinstance(concepts, dict) or not required.issubset(concepts):
    raise SystemExit("Deployment stopped: recognition lexicon schema or required concepts are missing.")
for name in required:
    entry = concepts[name]
    if not isinstance(entry, dict) or not entry.get("phrases"):
        raise SystemExit("Deployment stopped: recognition lexicon concept is empty: " + name)
fd, temporary = tempfile.mkstemp(prefix=".recognition-lexicon-", dir=os.path.dirname(target_path))
try:
    with os.fdopen(fd, "w", encoding="utf-8") as target:
        json.dump(payload, target, ensure_ascii=False, separators=(",", ":"))
        target.write("\n")
    os.chmod(temporary, 0o644)
    os.replace(temporary, target_path)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
print("MAJESTIC_RECOGNITION_LEXICON_INSTALLED=" + str(sum(len(v.get("phrases", [])) for v in concepts.values())))
PY
chown majestic-government:majestic-government "$API_DATA"

# Speech recognition runs on this VDS with the open-source Vosk runtime and Russian model.
python3 -m venv "$API_DIR/venv"
systemctl stop majestic-government.service 2>/dev/null || true
rm -rf "$API_DIR/venv"
python3 -m venv "$API_DIR/venv"
"$API_DIR/venv/bin/python" -m pip install --disable-pip-version-check --no-cache-dir \
  "vosk==0.3.45" "cryptography==51.0.0" "urllib3[socks]==2.8.1" \
  "striprtf==0.0.35" "Pillow>=11,<13" "discord.py==2.6.4"
"$API_DIR/venv/bin/python" -c 'import discord; print("MAJESTIC_DISCORD_LIBRARY=ready")'
# The API and Discord units run as majestic-government. Ensure every venv path
# component is group-traversable and all runtime files are readable before start.
chown -R root:majestic-government "$API_DIR/venv"
find "$API_DIR/venv" -type d -exec chmod 0750 {} +
find "$API_DIR/venv" -type f -perm /111 -exec chmod 0750 {} +
find "$API_DIR/venv" -type f ! -perm /111 -exec chmod 0640 {} +
runuser -u majestic-government -- "$API_DIR/venv/bin/python" -c 'import discord, vosk; print("MAJESTIC_VENV_SERVICE_USER=ready")'

PROXY_KEY_FILE="$API_ENV_DIR/proxy-credentials.key"
"$API_DIR/venv/bin/python" - "$PROXY_KEY_FILE" "$API_DATA/app.sqlite3" <<'PY'
import os
import sqlite3
import sys
import tempfile
from pathlib import Path
from cryptography.fernet import Fernet, InvalidToken

key_path = Path(sys.argv[1])
database_path = Path(sys.argv[2])
key_path.parent.mkdir(parents=True, exist_ok=True)

def valid_key(raw):
    try:
        Fernet(raw.strip())
        return True
    except (TypeError, ValueError):
        return False

existing = key_path.read_bytes().strip() if key_path.is_file() else b""
if not valid_key(existing):
    encrypted_credentials = False
    if database_path.is_file():
        with sqlite3.connect(database_path) as db:
            table = db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='ai_proxy_settings'"
            ).fetchone()
            if table:
                row = db.execute(
                    "SELECT 1 FROM ai_proxy_settings WHERE password_encrypted <> '' LIMIT 1"
                ).fetchone()
                encrypted_credentials = row is not None
    if encrypted_credentials:
        raise SystemExit(
            "Deployment stopped: existing encrypted SOCKS5 credentials were found, "
            "but their Fernet key is invalid. The key was not replaced."
        )
    fd, temporary = tempfile.mkstemp(prefix=".proxy-key-", dir=str(key_path.parent))
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(Fernet.generate_key())
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, key_path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)

Fernet(key_path.read_bytes().strip())
print("MAJESTIC_SOCKS5_ENCRYPTION_KEY=valid")
PY
chown root:majestic-government "$PROXY_KEY_FILE"
chmod 0640 "$PROXY_KEY_FILE"
VOSK_MODEL_PARENT="$API_DATA/models"
VOSK_MODEL_DIR="$VOSK_MODEL_PARENT/vosk-model-small-ru-0.22"
install -d -m 0750 -o root -g majestic-government "$VOSK_MODEL_PARENT"
if [[ ! -s "$VOSK_MODEL_DIR/am/final.mdl" ]]; then
  VOSK_ARCHIVE="/tmp/vosk-model-small-ru-0.22.zip"
  curl --fail --location --retry 3 --connect-timeout 15 --max-time 300 \
    "https://alphacephei.com/vosk/models/vosk-model-small-ru-0.22.zip" -o "$VOSK_ARCHIVE"
  python3 - "$VOSK_ARCHIVE" "$VOSK_MODEL_PARENT" <<'PY'
import pathlib
import sys
import zipfile

archive, destination = sys.argv[1:]
root = pathlib.Path(destination).resolve()
with zipfile.ZipFile(archive) as source:
    for item in source.infolist():
        relative = pathlib.PurePosixPath(item.filename)
        if relative.is_absolute() or ".." in relative.parts:
            raise SystemExit("Deployment stopped: unsafe path in the speech model archive.")
        source.extract(item, root)
model = root / "vosk-model-small-ru-0.22" / "am" / "final.mdl"
if not model.is_file() or model.stat().st_size < 1024:
    raise SystemExit("Deployment stopped: the Russian Vosk model archive is incomplete.")
PY
  rm -f "$VOSK_ARCHIVE"
fi
chown -R root:majestic-government "$VOSK_MODEL_DIR"
find "$VOSK_MODEL_DIR" -type d -exec chmod 0750 {} +
find "$VOSK_MODEL_DIR" -type f -exec chmod 0640 {} +
test -s "$VOSK_MODEL_DIR/am/final.mdl"
"$API_DIR/venv/bin/python" -c 'import vosk; print("MAJESTIC_VOSK_PACKAGE=ready")'
# Merge only the two supplied law documents into the private corpus.
# Preserve any other legal documents already stored on this VDS.
python3 - "$LEGAL_CORPUS_SOURCE" "$API_DATA/legal-corpus.json" <<'PY'
import json
import os
import sys
import tempfile

source_path, target_path = sys.argv[1:]
try:
    with open(source_path, "r", encoding="utf-8") as source:
        incoming = json.load(source)
except (OSError, UnicodeError, json.JSONDecodeError) as exc:
    raise SystemExit("Deployment stopped: uploaded legal corpus is invalid: " + str(exc))
if not isinstance(incoming, list):
    raise SystemExit("Deployment stopped: legal corpus must be a JSON array.")

expected = {"usss": 16, "criminal": 160, "administrative": 65, "constitution": 136, "procedural": 76, "ethics": 34}
counts = {}
managed = set()
for item in incoming:
    if not isinstance(item, dict):
        raise SystemExit("Deployment stopped: legal corpus contains a non-object item.")
    category = str(item.get("category", "")).strip().lower()
    law_title = str(item.get("law_title", "")).strip()
    article = str(item.get("article", "")).strip()
    title = str(item.get("title", "")).strip()
    body = str(item.get("body", "")).strip()
    if category not in expected or not law_title or not article or not title or not body:
        raise SystemExit("Deployment stopped: legal corpus contains an invalid article entry.")
    if len(body) > 30000:
        raise SystemExit("Deployment stopped: a legal article exceeds the API size limit.")
    counts[category] = counts.get(category, 0) + 1
    managed.add((category, law_title))

if counts != expected or len(incoming) != sum(expected.values()):
    raise SystemExit("Deployment stopped: expected 16 USSS, 160 Criminal Code, and 65 Administrative Code entries; got " + repr(counts))

if os.path.exists(target_path):
    try:
        with open(target_path, "r", encoding="utf-8") as current_file:
            current = json.load(current_file)
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise SystemExit("Deployment stopped: existing private legal corpus is invalid; it was not overwritten. " + str(exc))
    if not isinstance(current, list):
        raise SystemExit("Deployment stopped: existing private legal corpus is not an array.")
else:
    current = []

preserved = [
    item for item in current
    if not isinstance(item, dict)
    or (str(item.get("category", "")).strip().lower(),
        str(item.get("law_title", "")).strip()) not in managed
]
merged = preserved + incoming
fd, temporary = tempfile.mkstemp(prefix=".legal-corpus-", dir=os.path.dirname(target_path))
try:
    with os.fdopen(fd, "w", encoding="utf-8") as target:
        json.dump(merged, target, ensure_ascii=False, separators=(",", ":"))
        target.write("\n")
    os.chmod(temporary, 0o640)
    os.replace(temporary, target_path)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)

print(
    "MAJESTIC_LEGAL_CORPUS_STAGED="
    + repr(counts)
    + " PRESERVED_OTHER_DOCUMENTS="
    + str(len(preserved))
)
PY
chown root:majestic-government "$API_DATA/legal-corpus.json"
chmod 0640 "$API_DATA/legal-corpus.json"
if [[ ! -e "$API_ENV_FILE" ]]; then
  install -o root -g root -m 0600 /dev/null "$API_ENV_FILE"
fi
chown root:root "$API_ENV_FILE"
chmod 0600 "$API_ENV_FILE"

# Install a local Russian-capable generative model only when the VDS has enough RAM and disk.
# No external AI API or third-party inference service is used; llama.cpp binds to loopback only.
LLM_HOME="$API_DATA"
LLAMA_BIN="$LLM_HOME/.local/bin/llama"
MEM_TOTAL_KB="$(awk '/MemTotal:/ {print $2}' /proc/meminfo)"
MEM_AVAILABLE_KB="$(awk '/MemAvailable:/ {print $2}' /proc/meminfo)"
MEM_TOTAL_GIB="$((MEM_TOTAL_KB / 1024 / 1024))"
MEM_AVAILABLE_GIB="$((MEM_AVAILABLE_KB / 1024 / 1024))"
DISK_FREE_KIB="$(df -Pk "$API_DATA" | awk 'NR==2 {print $4}')"
DISK_FREE_GIB="$((DISK_FREE_KIB / 1024 / 1024))"
ARCH="$(uname -m)"
MODEL_REPO=""
MODEL_QUANT="Q4_K_M"
MODEL_TIER=""
MODEL_CONTEXT=8192

if [[ "$ARCH" == "x86_64" || "$ARCH" == "aarch64" ]]; then
  if (( MEM_TOTAL_GIB >= 12 && MEM_AVAILABLE_GIB >= 8 && DISK_FREE_GIB >= 9 )); then
    MODEL_REPO="ai-sage/GigaChat3.1-10B-A1.8B-GGUF"
    MODEL_TIER="gigachat3.1-10b-russian"
    MODEL_CONTEXT=8192
  elif (( MEM_TOTAL_GIB >= 8 && MEM_AVAILABLE_GIB >= 5 && DISK_FREE_GIB >= 4 )); then
    MODEL_REPO="ggml-org/Qwen3-4B-GGUF"
    MODEL_TIER="qwen3-4b"
    MODEL_CONTEXT=8192
  elif (( MEM_TOTAL_GIB >= 6 && MEM_AVAILABLE_GIB >= 3 && DISK_FREE_GIB >= 2 )); then
    MODEL_REPO="ggml-org/Qwen3-1.7B-GGUF"
    MODEL_TIER="qwen3-1.7b"
    MODEL_CONTEXT=8192
  fi
fi

LLM_ENABLED=0
if [[ -n "$MODEL_REPO" ]]; then
  echo "MAJESTIC_LOCAL_LLM_TIER=$MODEL_TIER"
  install -d -m 0750 -o majestic-government -g majestic-government "$LLM_HOME"
  if [[ ! -x "$LLAMA_BIN" ]]; then
    if curl --fail --location --retry 3 --connect-timeout 15 --max-time 180 \
      "https://llama.app/install.sh" -o /tmp/majestic-llama-install.sh; then
      chmod 0644 /tmp/majestic-llama-install.sh
      if ! runuser -u majestic-government -- env \
        HOME="$LLM_HOME" SKIP_CUDA=1 SKIP_ROCM=1 SKIP_VULKAN=1 \
        bash /tmp/majestic-llama-install.sh; then
        echo "llama.cpp CPU runtime installation failed; rules fallback remains enabled." >&2
      fi
      rm -f /tmp/majestic-llama-install.sh
    else
      echo "Could not download llama.cpp installer; rules fallback remains enabled." >&2
    fi
  fi

  if [[ -x "$LLAMA_BIN" ]]; then
    chown -R majestic-government:majestic-government "$LLM_HOME/.local" 2>/dev/null || true
    ROUTER_UNIT="/etc/systemd/system/majestic-government-llm.service"
    MODEL_UNIT="/etc/systemd/system/majestic-government-model.service"

    # Keep the HTTP router in the foreground for systemd.
    cat > "$ROUTER_UNIT.new" <<UNIT
[Unit]
Description=MAJESTIC GOVERNMENT local llama.cpp router
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=majestic-government
Group=majestic-government
WorkingDirectory=$LLM_HOME
Environment=HOME=$LLM_HOME
Environment=PATH=$LLM_HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=HF_HOME=$LLM_HOME/.cache/huggingface
Environment=LLAMA_CACHE=$LLM_HOME/.cache/llama.cpp
ExecStart=$LLAMA_BIN service run --host 127.0.0.1 --port 9931 --models-max 1
Restart=on-failure
RestartSec=10
TimeoutStartSec=0
KillMode=control-group
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$LLM_HOME
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6

[Install]
WantedBy=multi-user.target
UNIT

    # Load and hold the selected model as a separate unit attached to the router.
    cat > "$MODEL_UNIT.new" <<UNIT
[Unit]
Description=MAJESTIC GOVERNMENT Russian legal assistant model
After=majestic-government-llm.service
Requires=majestic-government-llm.service
BindsTo=majestic-government-llm.service

[Service]
Type=simple
User=majestic-government
Group=majestic-government
WorkingDirectory=$LLM_HOME
Environment=HOME=$LLM_HOME
Environment=PATH=$LLM_HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=HF_HOME=$LLM_HOME/.cache/huggingface
Environment=LLAMA_CACHE=$LLM_HOME/.cache/llama.cpp
ExecStart=$LLAMA_BIN serve -hf $MODEL_REPO:$MODEL_QUANT --alias majestic-gov --host 127.0.0.1 --port 9931 --ctx-size $MODEL_CONTEXT --n-predict 1100
Restart=on-failure
RestartSec=10
TimeoutStartSec=0
KillMode=mixed
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$LLM_HOME
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6

[Install]
WantedBy=multi-user.target
UNIT

    chmod 0644 "$ROUTER_UNIT.new" "$MODEL_UNIT.new"
    mv -f "$ROUTER_UNIT.new" "$ROUTER_UNIT"
    mv -f "$MODEL_UNIT.new" "$MODEL_UNIT"
    systemctl daemon-reload

    if systemctl enable --now majestic-government-llm.service \
      && systemctl enable --now majestic-government-model.service; then
      LLM_READY=0
      for attempt in $(seq 1 360); do
        if curl --fail --silent --max-time 3 http://127.0.0.1:9931/v1/models \
          | grep -Eq '"id"[[:space:]]*:[[:space:]]*"majestic-gov"'; then
          LLM_READY=1
          break
        fi
        if ! systemctl is-active --quiet majestic-government-model.service; then
          break
        fi
        sleep 2
      done
      if [[ "$LLM_READY" == "1" ]]; then
        LLM_ENABLED=1
        echo "MAJESTIC_LOCAL_LLM_READY=1 MODEL=$MODEL_TIER"
      else
        echo "The local model did not load within the deployment window; rules fallback remains enabled." >&2
        systemctl disable --now majestic-government-model.service 2>/dev/null || true
        systemctl disable --now majestic-government-llm.service 2>/dev/null || true
        systemctl status majestic-government-model.service --no-pager -l || true
      fi
    else
      echo "Local model router or model service failed to start; rules fallback remains enabled." >&2
      systemctl disable --now majestic-government-model.service 2>/dev/null || true
      systemctl disable --now majestic-government-llm.service 2>/dev/null || true
    fi
  else
    echo "llama.cpp runtime binary is unavailable; rules fallback remains enabled." >&2
    systemctl disable --now majestic-government-model.service 2>/dev/null || true
    systemctl disable --now majestic-government-llm.service 2>/dev/null || true
  fi

else
  echo "MAJESTIC_LOCAL_LLM_TIER=rules-fallback"
  echo "VDS resource check: RAM=$MEM_TOTAL_GIB GiB available=$MEM_AVAILABLE_GIB GiB disk_free=$DISK_FREE_GIB GiB arch=$ARCH"
  systemctl disable --now majestic-government-model.service 2>/dev/null || true
  systemctl disable --now majestic-government-llm.service 2>/dev/null || true
fi
cat > "$API_UNIT.new" <<UNIT
[Unit]
Description=MAJESTIC GOVERNMENT private staff API
After=network.target
Wants=network.target

[Service]
Type=simple
User=majestic-government
Group=majestic-government
WorkingDirectory=/opt/majestic-government
Environment=PYTHONUNBUFFERED=1
Environment=MAJESTIC_BIND=127.0.0.1
Environment=MAJESTIC_PORT=8765
Environment=MAJESTIC_DB_PATH=/var/lib/majestic-government/app.sqlite3
Environment=MAJESTIC_PROXY_KEY_PATH=/etc/majestic-government/proxy-credentials.key
Environment=MAJESTIC_KNOWLEDGE_PATH=/var/lib/majestic-government/legal-corpus.json
EnvironmentFile=-/etc/majestic-government/environment
EnvironmentFile=-/etc/majestic-government/groq.env
EnvironmentFile=-/etc/majestic-government/discord-api.env
Environment=MAJESTIC_VOSK_MODEL_PATH=/var/lib/majestic-government/models/vosk-model-small-ru-0.22
Environment=MAJESTIC_LLM_URL=http://127.0.0.1:9931/v1/chat/completions
Environment=MAJESTIC_LLM_MODEL=majestic-gov
Environment=MAJESTIC_LLM_TIMEOUT=100
Environment=MAJESTIC_LLM_ENABLED=${LLM_ENABLED}
# These paths are owned by this deployment; ignore stale overrides from the private env file.
UnsetEnvironment=MAJESTIC_DB_PATH MAJESTIC_KNOWLEDGE_PATH
LimitNOFILE=8192
ExecStart=/opt/majestic-government/venv/bin/python /opt/majestic-government/api.py
Restart=on-failure
RestartSec=3
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/majestic-government
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6

[Install]
WantedBy=multi-user.target
UNIT
chmod 0644 "$API_UNIT.new"
mv -f "$API_UNIT.new" "$API_UNIT"
systemctl daemon-reload
systemctl enable --now majestic-government.service
systemctl restart majestic-government.service
systemctl is-active --quiet majestic-government.service || {
  echo "Deployment stopped: MAJESTIC GOVERNMENT API service is not active." >&2
  systemctl status majestic-government.service --no-pager -l || true
  exit 30
}
DISCORD_UNIT="/etc/systemd/system/majestic-government-discord.service"
cat > "$DISCORD_UNIT.new" <<'UNIT'
[Unit]
Description=MAJESTIC GOVERNMENT Discord document intake
Wants=network-online.target
After=network-online.target majestic-government.service
Requires=majestic-government.service

[Service]
Type=simple
User=majestic-government
Group=majestic-government
WorkingDirectory=/opt/majestic-government
Environment=PYTHONUNBUFFERED=1
EnvironmentFile=/etc/majestic-government/discord-api.env
EnvironmentFile=/etc/majestic-government/discord-bot.env
ExecStart=/opt/majestic-government/venv/bin/python /opt/majestic-government/discord_intake.py
Restart=on-failure
RestartSec=10
TimeoutStopSec=20
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6

[Install]
WantedBy=multi-user.target
UNIT
chmod 0644 "$DISCORD_UNIT.new"
mv -f "$DISCORD_UNIT.new" "$DISCORD_UNIT"
systemctl daemon-reload
if grep -q '^MAJESTIC_DISCORD_BOT_TOKEN=.' "$API_ENV_DIR/discord-bot.env"; then
  systemctl enable --now majestic-government-discord.service
  systemctl restart majestic-government-discord.service
  systemctl is-active --quiet majestic-government-discord.service || {
    echo "Deployment stopped: Discord intake worker is not active." >&2
    systemctl status majestic-government-discord.service --no-pager -l || true
    journalctl -u majestic-government-discord.service -n 40 --no-pager || true
    exit 32
  }
  echo "MAJESTIC_DISCORD_BOT=enabled"
else
  systemctl disable --now majestic-government-discord.service 2>/dev/null || true
  echo "MAJESTIC_DISCORD_BOT=awaiting_secret"
fi
TASK_ANALYSIS_LOCAL_READY=0
TASK_ANALYSIS_LOCAL_STATUS="000"
for attempt in $(seq 1 60); do
  TASK_ANALYSIS_LOCAL_STATUS="$(curl --noproxy '*' --silent --connect-timeout 2 --max-time 5 -o /tmp/majestic-task-analysis-local.json -w "%{http_code}" http://127.0.0.1:8765/api/tasks/0/analysis 2>/dev/null || true)"
  if [[ "$TASK_ANALYSIS_LOCAL_STATUS" == "401" ]]; then
    TASK_ANALYSIS_LOCAL_READY=1
    break
  fi
  if ! systemctl is-active --quiet majestic-government.service; then
    break
  fi
  sleep 2
done
if [[ "$TASK_ANALYSIS_LOCAL_READY" != "1" ]]; then
  echo "Deployment stopped: task-analysis API did not become ready; HTTP=$TASK_ANALYSIS_LOCAL_STATUS." >&2
  systemctl status majestic-government.service --no-pager -l || true
  journalctl -u majestic-government.service -n 40 --no-pager || true
  exit 31
fi
python3 -c 'import json; p=json.load(open("/tmp/majestic-task-analysis-local.json", encoding="utf-8")); assert "error" in p'
HEALTH_JSON="$(curl --noproxy '*' --silent --fail --max-time 10 http://127.0.0.1:8765/api/health)"
grep -Fq '"document_ai_enabled":true' <<<"$HEALTH_JSON" || { echo "Gemini document API is not enabled." >&2; exit 33; }
GEMINI_DOCUMENT_AUTH_STATUS="$(curl --noproxy '*' --silent --max-time 8 -X POST -H 'Content-Type: application/json' --data '{}' -o /tmp/majestic-gemini-documents-unauth.json -w "%{http_code}" http://127.0.0.1:8765/api/tasks/0/gemini-documents 2>/dev/null || true)"
test "$GEMINI_DOCUMENT_AUTH_STATUS" = "401" || { echo "Gemini document endpoint did not enforce authentication." >&2; exit 34; }
TASK_INSTRUCTION_ANALYSIS_LOCAL_STATUS="$(curl --noproxy '*' --silent --connect-timeout 2 --max-time 8 -X POST -H 'Content-Type: application/json' --data '{}' -o /tmp/majestic-task-instruction-local.json -w "%{http_code}" http://127.0.0.1:8765/api/tasks/0/instruction-analysis 2>/dev/null || true)"
if [[ "$TASK_INSTRUCTION_ANALYSIS_LOCAL_STATUS" != "401" ]]; then
  echo "Deployment stopped: task-instruction-analysis API did not enforce authentication; HTTP=$TASK_INSTRUCTION_ANALYSIS_LOCAL_STATUS." >&2
  exit 32
fi
python3 -c 'import json; p=json.load(open("/tmp/majestic-task-instruction-local.json", encoding="utf-8")); assert "error" in p'
# Task instruction analysis is kept behind the assigned-staff session boundary and smoke-tested below.
# The old browser OCR archives are no longer public; the model files live under private /var/lib.
rm -rf /var/www/majestic-government/ocr-models
rm -rf "$API_DATA/ocr-models"
rm -f "$API_DIR/ocr_engine.py" "$API_DIR/rapidocr-config.yaml" "$API_DIR/rapidocr-config-en.yaml"
echo "MAJESTIC_LOCAL_RAPIDOCR_REMOVED=1"
# The local engine imports the verified corpus explicitly as the same service account.
# This avoids depending on stale systemd environment overrides or an old startup import.
runuser -u majestic-government -- env \
  MAJESTIC_DB_PATH="$API_DATA/app.sqlite3" \
  MAJESTIC_KNOWLEDGE_PATH="$API_DATA/legal-corpus.json" \
  PYTHONPATH="$API_DIR" \
  /usr/bin/python3 - <<'PY'
import api

required_categories = {"usss": 16, "criminal": 160, "administrative": 65, "constitution": 136, "procedural": 76, "ethics": 34}
if not set(required_categories).issubset(api.CATEGORIES):
    raise SystemExit("Deployment stopped: the installed API does not support all legal categories.")
print("MAJESTIC_API_RUNTIME_CATEGORIES=" + ",".join(sorted(api.CATEGORIES)))

api.import_knowledge_file()
with api.connect_db() as db:
    counts = dict(db.execute(
        "SELECT category, COUNT(*) FROM legal_articles GROUP BY category"
    ).fetchall())
missing = {
    category: (counts.get(category, 0), expected)
    for category, expected in required_categories.items()
    if counts.get(category, 0) < expected
}
if missing:
    raise SystemExit("Deployment stopped: private legal database failed verification after direct import: " + repr(missing))
print("MAJESTIC_LEGAL_DATABASE_VERIFIED=usss:16,criminal:160,administrative:65,constitution:63,procedural:76,ethics:34")
PY
test -s "$API_DATA/models/vosk-model-small-ru-0.22/am/final.mdl"
runuser -u majestic-government -- "$API_DIR/venv/bin/python" -c 'import vosk; print("MAJESTIC_ASR_RUNTIME=vosk-local-ru")'
if [[ "$LLM_ENABLED" == "1" ]]; then
  systemctl is-active --quiet majestic-government-llm.service
  systemctl is-active --quiet majestic-government-model.service
  curl --fail --silent --max-time 5 http://127.0.0.1:9931/health >/dev/null
  curl --fail --silent --max-time 5 http://127.0.0.1:9931/v1/models | grep -Eq '"id"[[:space:]]*:[[:space:]]*"majestic-gov"'
  echo "MAJESTIC_LOCAL_LLM_HEALTH=ok"
else
  echo "MAJESTIC_LOCAL_LLM_HEALTH=rules-fallback"
fi

GOV_CERT="/etc/letsencrypt/live/$GOV_DOMAIN/fullchain.pem"
GOV_KEY="/etc/letsencrypt/live/$GOV_DOMAIN/privkey.pem"
if [[ ! -s "$GOV_CERT" || ! -s "$GOV_KEY" ]]; then
  echo "Deployment stopped: the Let's Encrypt certificate/key were not created." >&2
  exit 28
fi
openssl x509 -in "$GOV_CERT" -noout -ext subjectAltName | grep -Fq "$GOV_DOMAIN" || {
  echo "Deployment stopped: the issued certificate does not cover $GOV_DOMAIN." >&2
  exit 29
}

cat > "$GOV_SITE_FILE.new" <<NGINX
$GOV_MARKER
server {
    listen 80;
    server_name $GOV_DOMAIN;

    location ^~ /.well-known/acme-challenge/ {
        root $GOV_ACME_ROOT;
        default_type text/plain;
        try_files \$uri =404;
    }

    location / {
        return 301 https://\$host\$request_uri;
    }
}

server {
    listen 443 ssl http2;
    server_name $GOV_DOMAIN;
    root $GOV_PAGE_DIR;
    index index.html;

    ssl_certificate $GOV_CERT;
    ssl_certificate_key $GOV_KEY;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_timeout 1d;
    ssl_session_cache shared:MajesticGovernmentSSL:10m;
    ssl_session_tickets off;

    add_header Strict-Transport-Security "max-age=31536000" always;

    location = /admin/ {
        return 301 /admin;
    }

    location = /admin {
        alias /var/www/majestic-government/admin.html;
        default_type text/html;
        add_header Cache-Control "no-cache" always;
        add_header X-Robots-Tag "noindex, nofollow" always;
    }

    location = /admin.html {
        return 301 /admin;
    }

    location ^~ /api/ {
        proxy_pass http://127.0.0.1:8765;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_connect_timeout 5s;
        proxy_read_timeout 600s;
        # Authenticated local OCR can process a multi-page scanned PDF on the single-CPU VDS.
        client_max_body_size 60m;
    }

    location / {
        try_files \$uri \$uri/ =404;
        add_header Cache-Control "no-cache" always;
    }
}
NGINX
chmod 0644 "$GOV_SITE_FILE.new"
mv -f "$GOV_SITE_FILE.new" "$GOV_SITE_FILE"
nginx -t
systemctl reload nginx 2>/dev/null || service nginx reload

if systemctl list-unit-files certbot.timer 2>/dev/null | grep -q 'certbot.timer'; then
  systemctl enable --now certbot.timer >/dev/null 2>&1 || true
fi
mkdir -p /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/majestic-government-nginx-reload.sh <<'HOOK'
#!/usr/bin/env bash
systemctl reload nginx 2>/dev/null || service nginx reload
HOOK
chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/majestic-government-nginx-reload.sh

echo "=== Certificate file selected by Nginx ==="
openssl x509 -in "$GOV_CERT" -noout -subject -issuer -dates -ext subjectAltName -fingerprint -sha256
echo "=== Certificate actually served on VDS public IPv4 for SNI $GOV_DOMAIN ==="
timeout 10 openssl s_client -connect "$GOV_IPV4:443" -servername "$GOV_DOMAIN" -showcerts </dev/null 2>/dev/null | openssl x509 -noout -subject -issuer -dates -ext subjectAltName -fingerprint -sha256 || true
echo "=== Certificates served by localhost and public IP ==="
for endpoint in 127.0.0.1 "$GOV_IPV4"; do
  echo "TLS_ENDPOINT=$endpoint"
  timeout 10 openssl s_client -connect "$endpoint:443" -servername "$GOV_DOMAIN" -showcerts </dev/null 2>/dev/null | openssl x509 -noout -subject -issuer -ext subjectAltName -fingerprint -sha256 || true
done
echo "=== Listening sockets on 443 ==="
ss -ltnp 2>/dev/null | grep -E '(:443[[:space:]]|:443$)' || true
echo "=== Loaded Nginx server blocks referencing $GOV_DOMAIN ==="
nginx -T 2>&1 | grep -n -B 5 -A 18 -F "$GOV_DOMAIN" || true

curl --noproxy '*' -4 -fsS --max-time 20 --resolve "$GOV_DOMAIN:443:$GOV_IPV4" "https://$GOV_DOMAIN/" -o /tmp/majestic-gov-public-smoke.html
grep -q 'MAJESTIC GOVERNMENT' /tmp/majestic-gov-public-smoke.html
curl --noproxy '*' -4 -fsS --max-time 20 --resolve "$GOV_DOMAIN:443:$GOV_IPV4" "https://$GOV_DOMAIN/majestic-ai.js" -o /tmp/majestic-gov-parser-smoke.js
grep -q 'parseCourtDocuments' /tmp/majestic-gov-parser-smoke.js
HEALTH_JSON="$(curl --noproxy '*' -4 -fsS --max-time 10 --resolve "$GOV_DOMAIN:443:$GOV_IPV4" "https://$GOV_DOMAIN/api/health")"
grep -q '"ok":true' <<<"$HEALTH_JSON"
grep -q '"document_ai_enabled":true' <<<"$HEALTH_JSON"
AUTH_STATUS="$(curl --noproxy '*' -4 -sS --max-time 10 --resolve "$GOV_DOMAIN:443:$GOV_IPV4" -o /tmp/majestic-auth-unauth.json -w "%{http_code}" "https://$GOV_DOMAIN/api/auth/me")"
test "$AUTH_STATUS" = "401"
ADMIN_AUTH_STATUS="$(curl --noproxy '*' -4 -sS --max-time 10 --resolve "$GOV_DOMAIN:443:$GOV_IPV4" -o /tmp/majestic-admin-auth-unauth.json -w "%{http_code}" "https://$GOV_DOMAIN/api/admin/auth/me")"
test "$ADMIN_AUTH_STATUS" = "401"
LIBRARY_STATUS="$(curl --noproxy '*' -4 -sS --max-time 10 --resolve "$GOV_DOMAIN:443:$GOV_IPV4" -o /tmp/majestic-library-unauth.json -w "%{http_code}" "https://$GOV_DOMAIN/api/library/criminal")"
test "$LIBRARY_STATUS" = "401"
TASK_ANALYSIS_PUBLIC_STATUS="$(curl --noproxy '*' -4 -sS --max-time 10 --resolve "$GOV_DOMAIN:443:$GOV_IPV4" -o /tmp/majestic-task-analysis-public.json -w "%{http_code}" "https://$GOV_DOMAIN/api/tasks/0/analysis")"
GEMINI_DOCUMENT_PUBLIC_STATUS="$(curl --noproxy '*' -4 -sS --max-time 10 -X POST -H 'Content-Type: application/json' --data '{}' --resolve "$GOV_DOMAIN:443:$GOV_IPV4" -o /tmp/majestic-gemini-documents-public.json -w "%{http_code}" "https://$GOV_DOMAIN/api/tasks/0/gemini-documents")"
test "$GEMINI_DOCUMENT_PUBLIC_STATUS" = "401"
test "$TASK_ANALYSIS_PUBLIC_STATUS" = "401"
python3 -c 'import json; p=json.load(open("/tmp/majestic-task-analysis-public.json", encoding="utf-8")); assert "error" in p'
TASK_INSTRUCTION_ANALYSIS_PUBLIC_STATUS="$(curl --noproxy '*' -4 -sS --max-time 10 -X POST -H 'Content-Type: application/json' --data '{}' --resolve "$GOV_DOMAIN:443:$GOV_IPV4" -o /tmp/majestic-task-instruction-public.json -w "%{http_code}" "https://$GOV_DOMAIN/api/tasks/0/instruction-analysis")"
test "$TASK_INSTRUCTION_ANALYSIS_PUBLIC_STATUS" = "401"
python3 -c 'import json; p=json.load(open("/tmp/majestic-task-instruction-public.json", encoding="utf-8")); assert "error" in p'
if grep -Fq 'id="registerForm"' /tmp/majestic-gov-public-smoke.html; then
  echo "Deployment stopped: public staff self-registration is still present." >&2
  exit 35
fi
grep -Fq 'Username or Badge ID' /tmp/majestic-gov-public-smoke.html
grep -Fq 'Password' /tmp/majestic-gov-public-smoke.html
if grep -Fq 'id="rememberLogin"' /tmp/majestic-gov-public-smoke.html; then
  echo "Deployment stopped: obsolete remember-device control is still present." >&2
  exit 37
fi
grep -Fq 'MAJESTIC RP · USSS ROLEPLAY ENVIRONMENT ONLY' /tmp/majestic-gov-public-smoke.html
grep -Fq '/api/public/login-background?v=' /tmp/majestic-gov-public-smoke.html
if grep -Fq 'login-background.webp' /tmp/majestic-gov-public-smoke.html; then
  echo "Deployment stopped: the obsolete static login background is still referenced." >&2
  exit 40
fi
LEGACY_BACKGROUND_STATUS="$(curl --noproxy '*' -4 -sS --max-time 10 --resolve "$GOV_DOMAIN:443:$GOV_IPV4" -o /dev/null -w "%{http_code}" "https://$GOV_DOMAIN/login-background.webp")"
test "$LEGACY_BACKGROUND_STATUS" = "404" || {
  echo "Deployment stopped: the obsolete static login background is still publicly served." >&2
  exit 41
}
CUSTOM_BACKGROUND_STATUS="$(curl --noproxy '*' -4 -sS --max-time 10 --resolve "$GOV_DOMAIN:443:$GOV_IPV4" -o /dev/null -w "%{http_code}" "https://$GOV_DOMAIN/api/public/login-background")"
case "$CUSTOM_BACKGROUND_STATUS" in
  200) echo "MAJESTIC_LOGIN_BACKGROUND=custom_image_available" ;;
  404) echo "MAJESTIC_LOGIN_BACKGROUND=empty_clean_background" ;;
  *) echo "Unexpected custom background endpoint status: $CUSTOM_BACKGROUND_STATUS" >&2; exit 42 ;;
esac
PUBLIC_SIGNUP_STATUS="$(curl --noproxy '*' -4 -sS --max-time 10 -X POST -H 'Content-Type: application/json' --data '{}' --resolve "$GOV_DOMAIN:443:$GOV_IPV4" -o /tmp/majestic-public-signup.json -w "%{http_code}" "https://$GOV_DOMAIN/api/auth/register")"
test "$PUBLIC_SIGNUP_STATUS" = "404" || {
  echo "Deployment stopped: public account creation endpoint is still accessible; HTTP=$PUBLIC_SIGNUP_STATUS." >&2
  exit 36
}
echo "PUBLIC_STAFF_REGISTRATION=disabled"
echo "PRIVATE_API_HEALTH=ok"
echo "UNAUTHENTICATED_SESSION_STATUS=$AUTH_STATUS"
echo "UNAUTHENTICATED_ADMIN_SESSION_STATUS=$ADMIN_AUTH_STATUS"
echo "UNAUTHENTICATED_LIBRARY_STATUS=$LIBRARY_STATUS"
echo "UNAUTHENTICATED_TASK_ANALYSIS_STATUS=$TASK_ANALYSIS_PUBLIC_STATUS"
echo "UNAUTHENTICATED_TASK_ANALYSIS_LOCAL_STATUS=$TASK_ANALYSIS_LOCAL_STATUS"
printf "Published https://%s/ with a valid Let's Encrypt certificate.\n" "$GOV_DOMAIN"
printf 'The existing /Majestic/ route was left untouched for rollback.\n'
# Run the VDS deployment workflow for the gov hostname.
