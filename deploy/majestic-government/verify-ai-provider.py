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
    if provider == "gemini":
        catalog_url = "https://generativelanguage.googleapis.com/v1beta/openai/models"
        catalog_request = urllib.request.Request(
            catalog_url,
            headers={
                "Authorization": "Bearer " + key,
                "Accept": "application/json",
                "User-Agent": "MAJESTIC-GOVERNMENT/1.0 (+https://gov.cobaltinc.ru; API connectivity check)",
            },
        )
        try:
            with urllib.request.urlopen(catalog_request, timeout=30) as response:
                catalog = json.loads(response.read(2_000_000).decode("utf-8"))
            names = [
                str(item.get("id", ""))
                for item in catalog.get("data", [])
                if isinstance(item, dict)
            ]
            print("MAJESTIC_GEMINI_MODEL_IN_CATALOG=" + ("1" if model in names else "0"))
            if model not in names:
                print("MAJESTIC_GEMINI_FLASH_MODELS=" + ",".join(
                    name for name in names if "flash" in name.lower()
                )[:600])
        except urllib.error.HTTPError as exc:
            raw = b""
            try:
                raw = exc.fp.read(4000) if exc.fp else exc.read(4000)
            except Exception:
                pass
            print("MAJESTIC_GEMINI_CATALOG_HTTP=" + str(exc.code))
            if raw:
                print("MAJESTIC_GEMINI_CATALOG_BODY=" + raw.decode("utf-8", errors="replace")[:600])
        except Exception as exc:
            print("MAJESTIC_GEMINI_CATALOG_ERROR=" + type(exc).__name__)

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
        raw = b""
        try:
            raw = exc.fp.read(8000) if exc.fp else exc.read(8000)
        except Exception:
            pass
        message = raw.decode("utf-8", errors="replace").replace(key, "[redacted]")[:700]
        if message:
            print("MAJESTIC_" + provider.upper() + "_VDS_DETAIL=" + message)
        for header in ("content-type", "server", "www-authenticate"):
            value = str(exc.headers.get(header, ""))[:180]
            if value:
                print("MAJESTIC_" + provider.upper() + "_VDS_" + header.upper().replace("-", "_") + "=" + value)
    except Exception as exc:
        print("MAJESTIC_" + provider.upper() + "_VDS_INFERENCE=failed ERROR=" + type(exc).__name__)
    return False


def main() -> int:
    providers = [
        (
            "sambanova",
            "MAJESTIC_SAMBANOVA_API_KEY",
            "https://api.sambanova.ai/v1/chat/completions",
            "gpt-oss-120b",
            "max_completion_tokens",
        ),
    ]
    # Google currently rejects this VDS IP with FAILED_PRECONDITION location restriction.
    # Only retry Gemini if an administrator explicitly enables it after the IP is reclassified.
    if read_env_value("MAJESTIC_GEMINI_ENABLED").lower() in {"1", "true", "yes", "on"}:
        providers.append((
            "gemini",
            "MAJESTIC_GEMINI_API_KEY",
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
            "gemini-3.5-flash-lite",
            "max_tokens",
        ))

    configured = 0
    for provider, env_name, url, model, token_field in providers:
        key = read_env_value(env_name)
        if not key:
            continue
        configured += 1
        if smoke(provider, key, url, model, token_field):
            return 0
    if configured == 0:
        print("MAJESTIC_REMOTE_AI_INFERENCE=skipped_no_enabled_remote_provider_key")
        return 0
    print("MAJESTIC_REMOTE_AI_INFERENCE=failed_all_enabled_providers")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
