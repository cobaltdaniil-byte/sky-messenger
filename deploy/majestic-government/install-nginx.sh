#!/usr/bin/env bash
set -Eeuo pipefail

DOMAIN="avito.cobaltinc.ru"
PAGE_SOURCE="/tmp/majestic-government-index.html"
PAGE_DIR="/var/www/majestic-government"
SNIPPET="/etc/nginx/snippets/majestic-government-cobaltinc.conf"

if [[ ! -s "$PAGE_SOURCE" ]]; then
  echo "Deployment stopped: uploaded HTML file is missing." >&2
  exit 2
fi

if [[ "$(id -u)" -ne 0 ]]; then
  if ! command -v sudo >/dev/null 2>&1; then
    echo "Deployment stopped: this SSH user is not root and sudo is unavailable." >&2
    exit 3
  fi
  exec sudo -n bash "$0" "$@"
fi

if ! command -v nginx >/dev/null 2>&1; then
  echo "Deployment stopped: Nginx is not installed; no server configuration was changed." >&2
  exit 4
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "Deployment stopped: Python 3 is required for safe Nginx configuration parsing." >&2
  exit 5
fi

python3 - "$DOMAIN" "$PAGE_SOURCE" "$PAGE_DIR" "$SNIPPET" <<'PY'
import glob
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

domain, page_source, page_dir, snippet_path = sys.argv[1:]
marker = "# Managed by the Majestic Government VDS deployment."
include_line = f"include {snippet_path};"
snippet = f"""{marker}
location = /Majestic {{
    return 301 /Majestic/;
}}
location ^~ /Majestic/ {{
    alias {page_dir}/;
    index index.html;
    autoindex off;
    add_header Cache-Control "no-cache" always;
}}
"""

def visible(line):
    out = []
    quote = None
    escaped = False
    for ch in line:
        if quote:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\\\":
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
    code = visible(line)
    depth = 0
    quote = None
    escaped = False
    for ch in code:
        if quote:
            if escaped:
                escaped = False
            elif ch == "\\\\":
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

def server_blocks(text):
    lines = text.splitlines(keepends=True)
    i = 0
    while i < len(lines):
        if re.search(r"^\\s*server\\s*\\{", visible(lines[i])):
            start = i
            depth = 0
            j = i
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
    names = re.findall(r"\\bserver_name\\s+([^;]+);", block, flags=re.I | re.S)
    tokens = []
    for group in names:
        tokens.extend(x.strip("\\\"'") for x in group.split())
    return domain in tokens

def listens_https(block):
    return re.search(r"\\blisten\\s+(?:(?:\\[[^\\]]+\\]|[^;\\s:]+):)?443(?:\\s|;)", block, re.I) is not None

# Resolve the active Nginx vhost file containing the exact host and HTTPS listener.
search_dirs = ["/etc/nginx/sites-enabled", "/etc/nginx/conf.d", "/etc/nginx/sites-available"]
files = set()
for base in search_dirs:
    if os.path.isdir(base):
        for candidate in glob.glob(os.path.join(base, "*")):
            if os.path.isfile(candidate):
                files.add(os.path.realpath(candidate))
if os.path.isfile("/etc/nginx/nginx.conf"):
    files.add("/etc/nginx/nginx.conf")

matches = []
for filename in sorted(files):
    try:
        with open(filename, "r", encoding="utf-8", errors="replace") as f:
            contents = f.read()
    except OSError:
        continue
    for start, end, block in server_blocks(contents):
        if matches_domain(block) and listens_https(block):
            matches.append((filename, start, end, contents, block))

if len(matches) != 1:
    raise SystemExit(
        "Deployment stopped safely: expected exactly one HTTPS Nginx server block "
        f"for {domain}, found {len(matches)}. No Nginx configuration was changed."
    )

config_path, start_line, end_line, original_config, server_block = matches[0]
if include_line not in server_block:
    if re.search(r"\\blocation\\s+(?:(?:=|\\^~|~\\*?)\\s+)?/Majestic(?:/|\\s|\\{)", server_block):
        raise SystemExit(
            "Deployment stopped safely: this HTTPS server block already defines "
            "/Majestic. Existing route was left untouched."
        )

# Also check active, expanded Nginx config for a route declared in another include.
expanded = subprocess.run(["nginx", "-T"], text=True, capture_output=True)
if expanded.returncode != 0:
    raise SystemExit("Deployment stopped: nginx -T could not read the active configuration.")
current_file = ""
for line in expanded.stdout.splitlines():
    m = re.match(r"# configuration file (.+):$", line)
    if m:
        current_file = os.path.realpath(m.group(1))
        continue
    code = visible(line)
    if re.search(r"\\blocation\\s+(?:(?:=|\\^~|~\\*?)\\s+)?/Majestic(?:/|\\s|\\{)", code):
        if current_file != os.path.realpath(snippet_path):
            raise SystemExit(
                "Deployment stopped safely: an existing /Majestic Nginx location was found "
                f"in {current_file or 'the active configuration'}. It was not overwritten."
            )

# Never overwrite an unrelated file at the chosen snippet path.
if os.path.exists(snippet_path):
    with open(snippet_path, "r", encoding="utf-8", errors="replace") as f:
        prior_snippet = f.read()
    if marker not in prior_snippet:
        raise SystemExit(
            f"Deployment stopped safely: {snippet_path} already exists and is not managed by this deployment."
        )
else:
    prior_snippet = None

# Prepare rollback copies before touching the live site.
stamp = str(int(time.time()))
config_backup = config_path + ".bak.majestic-" + stamp
shutil.copy2(config_path, config_backup)
snippet_backup = None
if prior_snippet is not None:
    snippet_backup = snippet_path + ".bak.majestic-" + stamp
    shutil.copy2(snippet_path, snippet_backup)

page_path = os.path.join(page_dir, "index.html")
os.makedirs(page_dir, mode=0o755, exist_ok=True)
page_backup = None
if os.path.exists(page_path):
    page_backup = page_path + ".bak.majestic-" + stamp
    shutil.copy2(page_path, page_backup)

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
    subprocess.run(["nginx", "-t"], check=False)
    subprocess.run(["systemctl", "reload", "nginx"], check=False)

try:
    # Install the page atomically.
    fd, page_tmp = tempfile.mkstemp(prefix=".index.html.", dir=page_dir)
    os.close(fd)
    shutil.copyfile(page_source, page_tmp)
    os.chmod(page_tmp, 0o644)
    os.replace(page_tmp, page_path)

    os.makedirs(os.path.dirname(snippet_path), mode=0o755, exist_ok=True)
    fd, snippet_tmp = tempfile.mkstemp(prefix=".majestic-location.", dir=os.path.dirname(snippet_path))
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(snippet)
    os.chmod(snippet_tmp, 0o644)
    os.replace(snippet_tmp, snippet_path)

    if include_line not in server_block:
        lines = original_config.splitlines(keepends=True)
        indent = "    "
        lines.insert(end_line, indent + include_line + "\\n")
        fd, config_tmp = tempfile.mkstemp(prefix=".nginx-vhost.", dir=os.path.dirname(config_path))
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.writelines(lines)
        os.chmod(config_tmp, stat.S_IMODE(os.stat(config_path).st_mode))
        shutil.copystat(config_path, config_tmp, follow_symlinks=True)
        os.replace(config_tmp, config_path)

    test = subprocess.run(["nginx", "-t"], text=True, capture_output=True)
    if test.returncode != 0:
        raise RuntimeError("Nginx configuration test failed: " + (test.stderr or test.stdout)[-2500:])

    reload_result = subprocess.run(["systemctl", "reload", "nginx"], text=True, capture_output=True)
    if reload_result.returncode != 0:
        reload_result = subprocess.run(["service", "nginx", "reload"], text=True, capture_output=True)
    if reload_result.returncode != 0:
        raise RuntimeError("Nginx reload failed: " + (reload_result.stderr or reload_result.stdout)[-2500:])

except Exception as exc:
    rollback()
    raise SystemExit(f"Deployment failed; the previous page and Nginx config were restored. Details: {exc}")

print(f"Published https://{domain}/Majestic/")
print(f"Static files: {page_dir}")
print(f"Nginx vhost: {config_path}")
print(f"Backup: {config_backup}")
PY
