#!/usr/bin/env python3
"""Verify Gemini and Groq inference through the saved MAJESTIC SOCKS5 settings."""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

SERVICE_DIR = Path("/opt/majestic-government")
os.environ.setdefault("MAJESTIC_DB_PATH", "/var/lib/majestic-government/app.sqlite3")
os.environ.setdefault("MAJESTIC_PROXY_KEY_PATH", "/etc/majestic-government/proxy-credentials.key")
sys.path.insert(0, str(SERVICE_DIR))
import api as service  # noqa: E402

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
                "content": 'Return exactly this JSON object: {"proxy_ready": true}',
            }
        ],
        "response_format": {"type": "json_object"},
        "temperature": 0.1,
        token_field: 128,
    }
    if provider == "groq":
        payload["reasoning_effort"] = "low"
        payload["reasoning_format"] = "hidden"
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": "Bearer " + key,
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "MAJESTIC-GOVERNMENT/1.0 (+https://gov.cobaltinc.ru; SOCKS5 provider check)",
        },
        method="POST",
    )
    try:
        with service._open_provider_request(request, timeout=45, provider=provider) as response:
            envelope = json.loads(response.read(1_000_000).decode("utf-8"))
        content = envelope["choices"][0]["message"]["content"]
        answer = json.loads(content)
        if answer.get("proxy_ready") is not True:
            raise ValueError("unexpected response")
        print("MAJESTIC_" + provider.upper() + "_SOCKS5_INFERENCE=ok MODEL=" + model)
        return True
    except urllib.error.HTTPError as exc:
        print("MAJESTIC_" + provider.upper() + "_SOCKS5_INFERENCE=failed HTTP=" + str(exc.code))
    except Exception as exc:
        print("MAJESTIC_" + provider.upper() + "_SOCKS5_INFERENCE=failed ERROR=" + type(exc).__name__)
    return False


def main() -> int:
    settings = service.admin_proxy_settings()
    if not settings["enabled"] or not settings["configured"]:
        print("MAJESTIC_SOCKS5_PROXY=not_configured_or_disabled")
        return 1

    results = []
    gemini_key = read_env_value("MAJESTIC_GEMINI_API_KEY")
    gemini_enabled = read_env_value("MAJESTIC_GEMINI_ENABLED").lower() in {"1", "true", "yes", "on"}
    if gemini_key and gemini_enabled:
        results.append(smoke(
            "gemini",
            gemini_key,
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
            "gemini-3.5-flash-lite",
            "max_tokens",
        ))
    else:
        print("MAJESTIC_GEMINI_SOCKS5_INFERENCE=skipped_key_or_provider_disabled")

    groq_key = read_env_value("MAJESTIC_GROQ_API_KEY")
    if groq_key:
        results.append(smoke(
            "groq",
            groq_key,
            "https://api.groq.com/openai/v1/chat/completions",
            "openai/gpt-oss-120b",
            "max_completion_tokens",
        ))
    else:
        print("MAJESTIC_GROQ_SOCKS5_INFERENCE=skipped_no_api_key")

    if not results:
        print("MAJESTIC_SOCKS5_PROVIDER_CHECK=skipped_no_configured_provider")
        return 1
    if all(results):
        print("MAJESTIC_SOCKS5_PROVIDER_CHECK=ok")
        return 0
    print("MAJESTIC_SOCKS5_PROVIDER_CHECK=partial_or_failed")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
