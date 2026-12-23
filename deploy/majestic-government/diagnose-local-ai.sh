#!/usr/bin/env bash
set -Eeuo pipefail

echo "MAJESTIC_VDS_AI_DIAGNOSTICS_BEGIN=1"
printf 'MAJESTIC_VDS_ARCH=%s\n' "$(uname -m)"
printf 'MAJESTIC_VDS_CPU_CORES=%s\n' "$(getconf _NPROCESSORS_ONLN 2>/dev/null || nproc 2>/dev/null || echo unknown)"
awk '/MemTotal:/ {printf "MAJESTIC_VDS_RAM_TOTAL_MIB=%d\n", $2/1024} /MemAvailable:/ {printf "MAJESTIC_VDS_RAM_AVAILABLE_MIB=%d\n", $2/1024} /SwapTotal:/ {printf "MAJESTIC_VDS_SWAP_TOTAL_MIB=%d\n", $2/1024} /SwapFree:/ {printf "MAJESTIC_VDS_SWAP_FREE_MIB=%d\n", $2/1024}' /proc/meminfo
if [[ -d /var/lib/majestic-government ]]; then
  df -Pk /var/lib/majestic-government | awk 'NR==2 {printf "MAJESTIC_VDS_DATA_DISK_FREE_MIB=%d\n", $4/1024}'
  du -sh /var/lib/majestic-government 2>/dev/null | awk '{print "MAJESTIC_VDS_APP_DATA_SIZE=" $1}' || true
else
  df -Pk / | awk 'NR==2 {printf "MAJESTIC_VDS_DATA_DISK_FREE_MIB=%d\n", $4/1024}'
fi

if command -v lscpu >/dev/null 2>&1; then
  lscpu | awk -F: '/Model name:/ {gsub(/^[ \t]+/, "", $2); print "MAJESTIC_VDS_CPU_MODEL=" $2; exit}'
fi
if compgen -G '/dev/nvidia*' >/dev/null || compgen -G '/dev/dri/render*' >/dev/null; then
  echo "MAJESTIC_VDS_GPU_DEVICE=present"
  if command -v nvidia-smi >/dev/null 2>&1; then
    nvidia-smi --query-gpu=name,memory.total,memory.free --format=csv,noheader 2>/dev/null | sed 's/^/MAJESTIC_VDS_GPU_INFO=/'
  fi
  if [[ -d /dev/dri ]]; then
    find /dev/dri -maxdepth 1 -type c -printf 'MAJESTIC_VDS_GPU_NODE=%f\\n' 2>/dev/null | head -8 || true
  fi
else
  echo "MAJESTIC_VDS_GPU_DEVICE=not-detected"
fi
if command -v lspci >/dev/null 2>&1; then
  lspci -nn 2>/dev/null | grep -Ei 'VGA compatible controller|3D controller|Display controller' | head -4 | sed 's/^/MAJESTIC_VDS_DISPLAY_ADAPTER=/'
fi

echo "MAJESTIC_VDS_AI_SERVICES_BEGIN"
if command -v systemctl >/dev/null 2>&1; then
  systemctl list-units --all --type=service --no-legend 2>/dev/null \
    | awk '{print $1 " " $3}' \
    | grep -Ei 'ollama|llama|vllm|local-ai|text-generation|lm-studio|kobold|jan|open-webui|majestic-government-(llm|model)' \
    || echo "MAJESTIC_VDS_AI_SERVICES=none-matched"
fi
echo "MAJESTIC_VDS_AI_SERVICES_END"

echo "MAJESTIC_VDS_AI_PROCESSES_BEGIN"
if command -v ps >/dev/null 2>&1; then
  ps -eo comm= 2>/dev/null | sort | uniq -c \
    | grep -Ei 'ollama|llama|vllm|local-ai|text-generation|kobold|lmstudio|llama-server' \
    || echo "MAJESTIC_VDS_AI_PROCESSES=none-matched"
fi
echo "MAJESTIC_VDS_AI_PROCESSES_END"

if command -v ss >/dev/null 2>&1; then
  echo "MAJESTIC_VDS_LISTENING_PORTS_BEGIN"
  ss -ltnH 2>/dev/null | awk '{print $4}' | sort -u | head -40
  echo "MAJESTIC_VDS_LISTENING_PORTS_END"
fi

if [[ -d /var/lib/majestic-government ]]; then
  echo "MAJESTIC_VDS_LOCAL_MODEL_FILES_BEGIN"
  find /var/lib/majestic-government -type f \( -iname '*.gguf' -o -iname '*.safetensors' -o -iname 'config.json' \) \
    -printf '%f %s bytes\n' 2>/dev/null | head -30 || true
  echo "MAJESTIC_VDS_LOCAL_MODEL_FILES_END"
fi

echo "MAJESTIC_VDS_LOCAL_ENDPOINTS_BEGIN"
for port in 9931 11434 1234 8000 8001 8080 5000 5001 8081; do
  for route in /v1/models /api/tags; do
    response="$(curl --noproxy '*' -fsS --connect-timeout 1 --max-time 2 \
      -w $'\n%{http_code}' "http://127.0.0.1:\${port}\${route}" 2>/dev/null || true)"
    [[ -n "$response" ]] || continue
    status="\${response##*$'\n'}"
    body="\${response%$'\n'*}"
    if [[ "$status" == "200" ]]; then
      python3 -c '
import json, sys
port, route = sys.argv[1:3]
try:
    payload = json.loads(sys.stdin.read())
    if isinstance(payload, dict) and isinstance(payload.get("data"), list):
        names = [str(x.get("id", "")) for x in payload["data"] if isinstance(x, dict) and x.get("id")]
    elif isinstance(payload, dict) and isinstance(payload.get("models"), list):
        names = [str(x.get("name", "")) for x in payload["models"] if isinstance(x, dict) and x.get("name")]
    else:
        names = []
    print(f"MAJESTIC_VDS_LOCAL_ENDPOINT port={port} route={route} models={json.dumps(names, ensure_ascii=False)}")
except Exception:
    print(f"MAJESTIC_VDS_LOCAL_ENDPOINT port={port} route={route} status=200 model_list=unparsed")
' "$port" "$route" <<<"$body"
    fi
  done
done
echo "MAJESTIC_VDS_LOCAL_ENDPOINTS_END"

if [[ -f /etc/majestic-government/environment ]]; then
  (cut -d= -f1 /etc/majestic-government/environment \
    | grep -E '^MAJESTIC_LLM_' \
    | sort -u \
    | sed 's/^/MAJESTIC_VDS_LLM_ENV_KEY=/') || true
fi

echo "MAJESTIC_TASK_API_DIAGNOSTICS_BEGIN=1"
if command -v systemctl >/dev/null 2>&1; then
  systemctl show majestic-government.service \
    -p ActiveState -p SubState -p NRestarts -p ExecMainStatus \
    -p MemoryCurrent -p MemoryPeak -p Result --no-pager 2>/dev/null || true
fi
echo "MAJESTIC_TASK_API_RECENT_ERRORS_BEGIN"
journalctl -u majestic-government.service --since "3 hours ago" --no-pager -o short-iso 2>/dev/null \
  | grep -Ei 'MAJESTIC_TASK_ANALYSIS|Traceback|Exception|OperationalError|MemoryError|Killed|oom|error|failed|POST /api/tasks/[0-9]+/analysis' \
  | tail -100 || true
echo "MAJESTIC_TASK_API_RECENT_ERRORS_END"
echo "MAJESTIC_KERNEL_OOM_BEGIN"
journalctl -k --since "3 hours ago" --no-pager -o short-iso 2>/dev/null \
  | grep -Ei 'out of memory|oom-kill|killed process|memory cgroup' \
  | tail -60 || true
echo "MAJESTIC_KERNEL_OOM_END"
echo "MAJESTIC_NGINX_UPSTREAM_ERRORS_BEGIN"
grep -Ei 'upstream.*(failed|prematurely closed|timed out)|connect\\(\\) failed' \
  /var/log/nginx/error.log 2>/dev/null | tail -60 || true
echo "MAJESTIC_NGINX_UPSTREAM_ERRORS_END"
echo "MAJESTIC_TASK_API_DIAGNOSTICS_END=1"

echo "MAJESTIC_VDS_AI_DIAGNOSTICS_END=1"
