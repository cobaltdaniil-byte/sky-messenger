#!/usr/bin/env python3
"""Verify configured remote MAJESTIC AI providers from the VDS without logging secrets."""
from __future__ import annotations

import json
import urllib.error
import urllib.request
from pathlib import Path

ENV_FILE = Path("/etc/majestic-government/groq.env")


def read_env_value(name: str) -> str:
    if not ENV_FILE.is_file():
        return ""
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        key, separator, value = line.partition("=")
        if separator and key == name:
            return value.strip()
    return ""


def smoke(provider: str, key: str, url: str, model: str, token_field: str) -> bool:
    payload = {
        "model": model,
        "messages": [
            {
                "role": "user",
                "content": 'Return exactly this JSON object: {"vds_ready": true}',
            }
        ],
        "temperature": 0.1,
        token_field: 256,
    }
    if provider == "sambanova":
        payload["reasoning_effort"] = "low"
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": "Bearer " + key,
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "MAJESTIC-GOVERNMENT/1.0 (+https://gov.cobaltinc.ru; server-to-server API client)",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            envelope = json.loads(response.read(1_000_000).decode("utf-8"))
        content = envelope["choices"][0]["message"]["content"]
        answer = json.loads(content)
        if answer.get("vds_ready") is not True:
            raise ValueError("unexpected response")
        print("MAJESTIC_" + provider.upper() + "_VDS_INFERENCE=ok MODEL=" + model)
        return True
    except urllib.error.HTTPError as exc:
        print("MAJESTIC_" + provider.upper() + "_VDS_INFERENCE=failed HTTP=" + str(exc.code))
        try:
            raw = exc.read(8000).decode("utf-8", errors="replace")
            data = json.loads(raw)
            error = data.get("error", data) if isinstance(data, dict) else {}
            message = str(error.get("message", "") or error.get("status", "") or "")
            message = message.replace(key, "[redacted]")[:500]
            if message:
                print("MAJESTIC_" + provider.upper() + "_VDS_DETAIL=" + message)
        except Exception:
            pass
    except Exception as exc:
        print("MAJESTIC_" + provider.upper() + "_VDS_INFERENCE=failed ERROR=" + type(exc).__name__)
    return False


def main() -> int:
    providers = [
        (
            "gemini",
            "MAJESTIC_GEMINI_API_KEY",
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
            "gemini-3.5-flash-lite",
            "max_tokens",
        ),
        (
            "sambanova",
            "MAJESTIC_SAMBANOVA_API_KEY",
            "https://api.sambanova.ai/v1/chat/completions",
            "gpt-oss-120b",
            "max_completion_tokens",
        ),
    ]
    configured = 0
    for provider, env_name, url, model, token_field in providers:
        key = read_env_value(env_name)
        if not key:
            continue
        configured += 1
        if smoke(provider, key, url, model, token_field):
            return 0
    if configured == 0:
        print("MAJESTIC_REMOTE_AI_INFERENCE=skipped_no_gemini_or_sambanova_key")
        return 0
    print("MAJESTIC_REMOTE_AI_INFERENCE=failed_all_configured_providers")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
