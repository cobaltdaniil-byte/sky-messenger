#!/usr/bin/env python3
"""Private Discord intake worker for MAJESTIC GOVERNMENT."""
from __future__ import annotations

import asyncio
import base64
import logging
import os
import re
from datetime import datetime
from pathlib import PurePosixPath
from typing import Any

API_URL = os.environ.get(
    "MAJESTIC_DISCORD_API_URL",
    "http://127.0.0.1:8765/api/internal/discord/intake",
).strip()
API_TOKEN = os.environ.get("MAJESTIC_DISCORD_INTAKE_TOKEN", "").strip()
BOT_TOKEN = os.environ.get("MAJESTIC_DISCORD_BOT_TOKEN", "").strip()
CHANNEL_ID = os.environ.get("MAJESTIC_DISCORD_CHANNEL_ID", "").strip()
WANTED_CHANNEL_ID = os.environ.get("MAJESTIC_DISCORD_WANTED_CHANNEL_ID", "").strip()
MAX_FILE_BYTES = 12 * 1024 * 1024
MAX_TOTAL_BYTES = 40 * 1024 * 1024
MAX_FILES = 10
ALLOWED_EXTENSIONS = {
    ".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff",
    ".doc", ".docx", ".odt", ".rtf", ".txt",
}


def _value(obj: Any, name: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _iso_timestamp(value: Any) -> str:
    if value is None:
        return ""
    if hasattr(value, "isoformat"):
        try:
            return value.isoformat()
        except (TypeError, ValueError):
            return ""
    return str(value)[:80]


def _snapshot_list(message: Any) -> list:
    snapshots = _value(message, "message_snapshots", None)
    if snapshots is None:
        snapshots = _value(message, "snapshots", None)
    return list(snapshots or [])


def _embed_text(embed: Any) -> str:
    values = []
    for field in ("title", "description"):
        value = _value(embed, field, "")
        if value:
            values.append(str(value).strip())
    fields = _value(embed, "fields", []) or []
    for item in fields:
        name = _value(item, "name", "")
        value = _value(item, "value", "")
        if name or value:
            values.append((str(name) + ": " + str(value)).strip(": "))
    return "\n".join(value for value in values if value)


def collect_message_parts(message: Any) -> dict:
    """Read both the visible forward and its immutable source snapshot."""
    snapshots = _snapshot_list(message)
    texts = []
    attachments = []
    seen_text = set()
    seen_attachments = set()
    source_timestamp = ""

    def add_text(value: Any) -> None:
        text = str(value or "").strip()
        if text and text not in seen_text:
            seen_text.add(text)
            texts.append(text)

    def add_attachments(values: Any) -> None:
        for attachment in values or []:
            identity = (
                str(_value(attachment, "id", "")),
                str(_value(attachment, "filename", "")),
                str(_value(attachment, "url", "")),
            )
            if identity not in seen_attachments:
                seen_attachments.add(identity)
                attachments.append(attachment)

    for snapshot in snapshots:
        add_text(_value(snapshot, "content", ""))
        add_attachments(_value(snapshot, "attachments", []))
        if not source_timestamp:
            source_timestamp = _iso_timestamp(_value(snapshot, "created_at", None))

        for embed in _value(snapshot, "embeds", []) or []:
            add_text(_embed_text(embed))

    add_text(_value(message, "content", ""))
    add_attachments(_value(message, "attachments", []))
    for embed in _value(message, "embeds", []) or []:
        add_text(_embed_text(embed))

    if not source_timestamp:
        source_timestamp = _iso_timestamp(_value(message, "created_at", None))

    reference = _value(message, "reference", None)
    reference_type = _value(reference, "type", None)
    is_forwarded = bool(snapshots) or str(reference_type).lower() in {"1", "forward"}
    return {
        "text": "\n\n".join(texts).strip(),
        "attachments": attachments,
        "source_timestamp": source_timestamp,
        "is_forwarded": is_forwarded,
    }


def intake_type_for_channel(channel_id: Any) -> str:
    """Choose the dedicated intake pipeline for a Discord channel."""
    value = str(channel_id or "").strip()
    if WANTED_CHANNEL_ID and value == WANTED_CHANNEL_ID:
        return "wanted"
    return "task"


def is_intake_channel(channel_id: Any) -> bool:
    value = str(channel_id or "").strip()
    return bool(value and value in {item for item in (CHANNEL_ID, WANTED_CHANNEL_ID) if item})


def intake_channel_id_for(channel: Any) -> str:
    """Resolve a Discord thread to its configured parent intake channel."""
    channel_id = str(_value(channel, "id", channel) or "").strip()
    if is_intake_channel(channel_id):
        return channel_id
    parent_id = str(_value(channel, "parent_id", "") or "").strip()
    if is_intake_channel(parent_id):
        return parent_id
    return channel_id


def safe_filename(value: Any) -> str:
    raw = str(value or "document").replace("\\", "/").split("/")[-1].strip()
    raw = re.sub(r"[^A-Za-z0-9А-Яа-яЁё._ -]+", "_", raw)
    raw = raw.strip(" .")[:150] or "document"
    suffix = PurePosixPath(raw).suffix.lower()
    if suffix not in ALLOWED_EXTENSIONS:
        raise ValueError("Неподдерживаемый тип вложения: " + (suffix or "без расширения"))
    return raw


def _message_title(text: str, filenames: list[str]) -> str:
    """Choose a useful title while ignoring the Discord wanted-routing header."""
    mention_pattern = re.compile(r"<@!?[0-9]{1,24}>|<@&[0-9]{1,24}>|(?<![\w])@[0-9]{1,24}\b")
    meaningful_lines = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        line = re.sub(r"^\s*#{1,6}\s*", "", line)
        if not line:
            continue
        line = mention_pattern.sub(" ", line)
        line = re.sub(
            r"^\s*(?:розыск|wanted)(?:\s+лица?)?\s*[:—–-]?\s*",
            "",
            line,
            flags=re.IGNORECASE,
        )
        line = line.strip()
        if line:
            meaningful_lines.append(line)

    # Prefer an explicit wanted person's identity over a generic first line.
    for line in meaningful_lines:
        match = re.match(
            r"^(?:ФИО(?:\s+разыскиваемого(?:\s+лица)?)?|full\s*name|person)\s*[:—-]\s*(.+)$",
            line,
            re.IGNORECASE,
        )
        if match and match.group(1).strip():
            return match.group(1).strip()[:160]
    if meaningful_lines:
        return meaningful_lines[0][:160]
    if filenames:
        return filenames[0][:160]
    return "Материалы из Discord"


def _display_name(author: Any) -> str:
    return str(
        _value(author, "display_name", None)
        or _value(author, "global_name", None)
        or _value(author, "name", None)
        or "Сотрудник Discord"
    )[:120]


async def build_intake_payload(message: Any) -> dict:
    """Download all forwarded attachments immediately and encode one task bundle."""
    collected = collect_message_parts(message)
    text = collected["text"]
    attachments = collected["attachments"]

    if len(text) > 10000:
        raise ValueError("Текст поручения из Discord превышает лимит 10 000 символов.")
    if len(attachments) > MAX_FILES:
        raise ValueError("В одном сообщении допускается не более 10 вложений.")

    files = []
    total_size = 0
    used_names = set()
    for attachment in attachments:
        filename = safe_filename(_value(attachment, "filename", "document"))
        if filename.casefold() in used_names:
            base = PurePosixPath(filename).stem
            ext = PurePosixPath(filename).suffix
            filename = (base[:130] + "_" + str(len(files) + 1) + ext)[:180]
        used_names.add(filename.casefold())

        declared_size = int(_value(attachment, "size", 0) or 0)
        if declared_size > MAX_FILE_BYTES:
            raise ValueError("Файл «" + filename + "» превышает лимит 12 МБ.")
        raw_bytes = await attachment.read()
        if not raw_bytes:
            raise ValueError("Файл «" + filename + "» пустой или недоступен.")
        if len(raw_bytes) > MAX_FILE_BYTES:
            raise ValueError("Файл «" + filename + "» превышает лимит 12 МБ.")
        total_size += len(raw_bytes)
        if total_size > MAX_TOTAL_BYTES:
            raise ValueError("Общий размер вложений превышает лимит 40 МБ.")
        files.append({
            "documentName": filename,
            "fileBase64": base64.b64encode(raw_bytes).decode("ascii"),
        })

    if not files:
        if not text:
            raise ValueError("В пересланном сообщении нет текста или файлов для импорта.")
        text_bytes = text.encode("utf-8")
        files.append({
            "documentName": "discord-message.txt",
            "fileBase64": base64.b64encode(text_bytes).decode("ascii"),
        })
        total_size = len(text_bytes)

    guild = _value(message, "guild", None)
    channel = _value(message, "channel", None)
    author = _value(message, "author", None)
    guild_id = str(_value(guild, "id", "") or "")
    channel_id = intake_channel_id_for(channel)
    message_id = str(_value(message, "id", "") or "")
    if not all(re.fullmatch(r"[0-9]{5,25}", item) for item in (channel_id, message_id)):
        raise ValueError("Discord не передал корректный ID канала или сообщения.")

    source_url = str(_value(message, "jump_url", "") or "")[:500]
    forwarded_by = _display_name(author)
    forwarder_id = str(_value(author, "id", "") or "")
    source_timestamp = collected["source_timestamp"]
    description_parts = [
        "Источник: Discord, канал приёма MAJESTIC GOVERNMENT.",
        "Дата исходного сообщения: " + (source_timestamp or "не указана"),
        "Переслал: " + forwarded_by + ((" (ID " + forwarder_id + ")") if forwarder_id else ""),
    ]
    if source_url:
        description_parts.append("Ссылка на сообщение приёма: " + source_url)
    description = "\n".join(description_parts)[:9500]

    return {
        "channelId": channel_id,
        "messageId": message_id,
        "guildId": guild_id,
        "forwarderId": forwarder_id,
        "forwarderName": forwarded_by,
        "sourceUrl": source_url,
        "sourceTimestamp": source_timestamp,
        "isForwarded": collected["is_forwarded"],
        "title": _message_title(text, [item["documentName"] for item in files]),
        "intakeType": intake_type_for_channel(channel_id),
        "instructionText": text,
        "description": description,
        "files": files,
        "totalSize": total_size,
    }


async def submit_to_majestic(session: Any, payload: dict) -> dict:
    import aiohttp

    timeout = aiohttp.ClientTimeout(total=210, connect=10)
    async with session.post(
        API_URL,
        json=payload,
        headers={"Authorization": "Bearer " + API_TOKEN},
        timeout=timeout,
    ) as response:
        try:
            result = await response.json(content_type=None)
        except Exception as exc:
            raise RuntimeError("MAJESTIC API вернул некорректный ответ.") from exc
        if response.status not in (200, 201, 202):
            detail = str(result.get("error") or "Не удалось создать карточку.") if isinstance(result, dict) else "Не удалось создать карточку."
            raise RuntimeError(detail[:240])
        if not isinstance(result, dict):
            raise RuntimeError("MAJESTIC API вернул некорректный ответ.")
        return result


async def run_bot() -> None:
    if (not BOT_TOKEN or not API_TOKEN or not CHANNEL_ID.isdigit()
            or (WANTED_CHANNEL_ID and not WANTED_CHANNEL_ID.isdigit())
            or (WANTED_CHANNEL_ID and WANTED_CHANNEL_ID == CHANNEL_ID)):
        raise RuntimeError("Discord intake is not configured: check the service environment files.")

    import aiohttp
    import discord

    intents = discord.Intents.none()
    intents.guilds = True
    intents.guild_messages = True
    intents.message_content = True

    class IntakeClient(discord.Client):
        async def on_ready(self) -> None:
            logging.info(
                "Connected to Discord; task channel ID=%s; wanted channel ID=%s; message_content_intent_requested=%s",
                CHANNEL_ID, WANTED_CHANNEL_ID or "disabled", bool(self.intents.message_content),
            )
            for label, configured_id in (("tasks", CHANNEL_ID), ("wanted", WANTED_CHANNEL_ID)):
                if not configured_id:
                    continue
                try:
                    channel = self.get_channel(int(configured_id))
                    if channel is None:
                        channel = await self.fetch_channel(int(configured_id))
                    guild = _value(channel, "guild", None)
                    permissions = channel.permissions_for(guild.me) if guild and guild.me else None
                    if permissions is None:
                        logging.warning(
                            "Discord %s channel resolved but permissions are unavailable channel=%s type=%s",
                            label, configured_id, type(channel).__name__,
                        )
                        continue
                    logging.info(
                        "Discord %s channel accessible channel=%s name=%s type=%s view_channel=%s read_message_history=%s send_messages=%s",
                        label, configured_id, _value(channel, "name", ""),
                        type(channel).__name__, permissions.view_channel,
                        permissions.read_message_history, permissions.send_messages,
                    )
                    if not permissions.view_channel or not permissions.read_message_history:
                        logging.error(
                            "Discord bot lacks required read permissions in %s channel=%s",
                            label, configured_id,
                        )
                    if not permissions.send_messages:
                        logging.warning(
                            "Discord bot cannot send acknowledgement in %s channel=%s",
                            label, configured_id,
                        )
                except discord.Forbidden:
                    logging.error(
                        "Discord bot is not permitted to access %s channel=%s; grant View Channel and Read Message History",
                        label, configured_id,
                    )
                except discord.NotFound:
                    logging.error(
                        "Discord %s channel=%s was not found; verify server membership and channel ID",
                        label, configured_id,
                    )
                except Exception:
                    logging.exception(
                        "Could not verify Discord %s channel access channel=%s",
                        label, configured_id,
                    )

        async def on_message(self, message: Any) -> None:
            if message.author.bot:
                return
            intake_channel_id = intake_channel_id_for(message.channel)
            if not is_intake_channel(intake_channel_id):
                return
            collected = collect_message_parts(message)
            logging.info(
                "Discord intake event received message=%s intake_channel=%s actual_channel=%s parent_channel=%s text_chars=%s attachments=%s snapshots=%s",
                message.id,
                intake_channel_id,
                _value(message.channel, "id", ""),
                _value(message.channel, "parent_id", ""),
                len(collected["text"]),
                len(collected["attachments"]),
                len(_snapshot_list(message)),
            )
            if not collected["text"] and not collected["attachments"]:
                logging.error(
                    "Discord intake message has no visible text or attachments message=%s channel=%s; check the Message Content Intent and channel permissions",
                    message.id, intake_channel_id,
                )
                try:
                    await message.reply(
                        "Бот увидел сообщение, но Discord не передал его текст или вложения. Проверьте для бота разрешение View Channel и включённый Message Content Intent в Discord Developer Portal.",
                        mention_author=False,
                    )
                except Exception:
                    logging.warning("Could not post empty-message diagnostic for message=%s", message.id)
                return
            try:
                payload = await build_intake_payload(message)
                async with aiohttp.ClientSession() as session:
                    result = await submit_to_majestic(session, payload)
                wanted_case = result.get("wanted_case") or {}
                task = result.get("task") or {}
                task_id = task.get("id", "?")
                if wanted_case:
                    case_id = wanted_case.get("id", "?")
                    people = int(wanted_case.get("person_count") or 0)
                    if result.get("processing"):
                        reply = "Материалы розыска уже обрабатываются Gemini."
                    elif result.get("analysis_status") in {"ready", "needs_review"}:
                        reply = "Материалы розыска приняты и проанализированы Gemini. Запись №" + str(case_id) + "; лиц в разборе: " + str(people) + "."
                    elif result.get("analysis_status") == "source_fallback":
                        reply = "Материалы розыска приняты. Gemini не выделил лиц или временно недоступен; сведения из исходного сообщения Discord сохранены в карточке №" + str(case_id) + "."
                    else:
                        reply = "Материалы розыска сохранены (запись №" + str(case_id) + "), но Gemini пока не завершил анализ. Исходные файлы сохранены; статус можно проверить в кабинете USSS."
                elif result.get("processing"):
                    reply = "Это сообщение уже обрабатывается. Новую карточку не создавал."
                elif result.get("duplicate"):
                    reply = "Это сообщение уже было принято. Повторную карточку не создавал; задание №" + str(task_id) + "."
                elif result.get("ocr_status") == "ready":
                    reply = (
                        "Заявление принято. Создано задание №" + str(task_id)
                        + "; файлов: " + str(task.get("document_count", len(payload["files"])))
                        + "; распознавание Gemini сохранено."
                    )
                else:
                    reply = (
                        "Заявление принято. Создано задание №" + str(task_id)
                        + ". Исходные файлы сохранены; распознавание будет доступно после обработки Gemini."
                    )
                await message.reply(reply, mention_author=False)
                logging.info(
                    "Discord intake accepted message=%s channel=%s type=%s wanted_case=%s task=%s duplicate=%s",
                    message.id, intake_channel_id, payload.get("intakeType"),
                    wanted_case.get("id", ""), task_id, bool(result.get("duplicate")),
                )
            except ValueError as exc:
                logging.warning(
                    "Discord intake rejected message=%s channel=%s reason=%s",
                    message.id, intake_channel_id, str(exc)[:240],
                )
                await message.reply("Не удалось принять заявление: " + str(exc)[:240], mention_author=False)
            except Exception as exc:
                logging.exception("Discord intake failed for message=%s (%s)", message.id, type(exc).__name__)
                try:
                    await message.reply(
                        "Не удалось передать заявление в MAJESTIC. Исходное сообщение не удалено; сообщите администратору.",
                        mention_author=False,
                    )
                except Exception:
                    logging.warning("Could not post intake failure receipt for message=%s", message.id)

    client = IntakeClient(intents=intents)
    await client.start(BOT_TOKEN)


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )
    asyncio.run(run_bot())


if __name__ == "__main__":
    main()
