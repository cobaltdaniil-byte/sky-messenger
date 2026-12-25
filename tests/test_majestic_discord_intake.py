import asyncio
import base64
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy" / "majestic-government"))
import discord_intake


class FakeAttachment:
    def __init__(self, filename, payload, attachment_id="1"):
        self.filename = filename
        self.size = len(payload)
        self.id = attachment_id
        self.url = "https://cdn.discordapp.com/attachments/" + attachment_id
        self._payload = payload

    async def read(self):
        return self._payload


class DiscordIntakeTests(unittest.TestCase):
    def test_forward_snapshot_text_and_attachments_are_used(self):
        original_file = FakeAttachment("claim.pdf", b"%PDF-1.7", "20")
        duplicate_file = FakeAttachment("claim.pdf", b"%PDF-1.7", "20")
        snapshot = SimpleNamespace(
            content="Original court filing",
            attachments=[original_file],
            embeds=[],
            created_at=datetime(2026, 12, 24, tzinfo=timezone.utc),
        )
        message = SimpleNamespace(
            message_snapshots=[snapshot],
            content="",
            attachments=[duplicate_file],
            embeds=[],
            created_at=datetime(2026, 12, 24, tzinfo=timezone.utc),
            reference=SimpleNamespace(type=1),
        )

        collected = discord_intake.collect_message_parts(message)

        self.assertEqual(collected["text"], "Original court filing")
        self.assertEqual(len(collected["attachments"]), 1)
        self.assertTrue(collected["is_forwarded"])
        self.assertIn("2026-12-24", collected["source_timestamp"])

    def test_payload_downloads_forwarded_attachment_and_preserves_metadata(self):
        attachment = FakeAttachment("court-order.pdf", b"%PDF-1.7", "21")
        snapshot = SimpleNamespace(
            content="Case SC 811/03",
            attachments=[attachment],
            embeds=[],
            created_at=datetime(2026, 12, 24, tzinfo=timezone.utc),
        )
        author = SimpleNamespace(id=123456789, display_name="Officer One")
        guild = SimpleNamespace(id=987654321)
        channel = SimpleNamespace(id=1585660264290717726)
        message = SimpleNamespace(
            id=111111111111111111,
            guild=guild,
            channel=channel,
            author=author,
            message_snapshots=[snapshot],
            content="Что требуется выполнить: проверить реквизиты постановления и выделить прямые поручения USSS.",
            attachments=[],
            embeds=[],
            created_at=datetime(2026, 12, 24, tzinfo=timezone.utc),
            reference=SimpleNamespace(type=1),
            jump_url="https://discord.com/channels/1/2/3",
        )

        payload = asyncio.run(discord_intake.build_intake_payload(message))

        self.assertEqual(payload["channelId"], "1585660264290717726")
        self.assertEqual(payload["intakeType"], "task")
        self.assertEqual(payload["messageId"], "111111111111111111")
        self.assertEqual(payload["forwarderName"], "Officer One")
        self.assertEqual(len(payload["files"]), 1)
        self.assertEqual(payload["files"][0]["documentName"], "court-order.pdf")
        self.assertEqual(base64.b64decode(payload["files"][0]["fileBase64"]), b"%PDF-1.7")
        self.assertEqual(
            payload["instructionText"],
            "Case SC 811/03\n\nЧто требуется выполнить: проверить реквизиты постановления и выделить прямые поручения USSS.",
        )
        self.assertIn("Источник: Discord", payload["description"])
        self.assertNotIn("Что требуется выполнить:", payload["description"])

    def test_wanted_channel_is_routed_to_separate_intake(self):
        from unittest import mock
        with mock.patch.object(discord_intake, "WANTED_CHANNEL_ID", "1585955545276485633"):
            self.assertEqual(discord_intake.intake_type_for_channel("1585955545276485633"), "wanted")
            self.assertTrue(discord_intake.is_intake_channel("1585955545276485633"))
            self.assertEqual(discord_intake.intake_type_for_channel("1585660264290717726"), "task")
            self.assertFalse(discord_intake.is_intake_channel("999999999999999999"))

    def test_wanted_thread_is_routed_to_its_parent_intake_channel(self):
        from unittest import mock

        channel = SimpleNamespace(id=222222222222222222, parent_id=1585955545276485633)
        message = SimpleNamespace(
            id=111111111111111111,
            guild=SimpleNamespace(id=987654321),
            channel=channel,
            author=SimpleNamespace(id=123456789, display_name="Officer One"),
            message_snapshots=[],
            content="Ориентировка DC-830-01. Требуется установить местонахождение лица.",
            attachments=[],
            embeds=[],
            created_at=datetime(2026, 12, 25, tzinfo=timezone.utc),
            reference=None,
            jump_url="https://discord.com/channels/1/2/3",
        )
        with mock.patch.object(discord_intake, "CHANNEL_ID", "1585660264290717726"):
            with mock.patch.object(discord_intake, "WANTED_CHANNEL_ID", "1585955545276485633"):
                payload = asyncio.run(discord_intake.build_intake_payload(message))
                self.assertEqual(discord_intake.intake_channel_id_for(channel), "1585955545276485633")

        self.assertEqual(payload["channelId"], "1585955545276485633")
        self.assertEqual(payload["intakeType"], "wanted")
        self.assertEqual(payload["title"], "Ориентировка DC-830-01. Требуется установить местонахождение лица.")
        self.assertNotIn("Розыск — ", payload["title"])
        self.assertNotIn("<@", payload["title"])
        self.assertEqual(payload["files"][0]["documentName"], "discord-message.txt")

    def test_wanted_routing_heading_and_mentions_are_not_used_as_card_title(self):
        attachment = FakeAttachment("DC-830-01.pdf", b"%PDF-1.7", "30")
        message = SimpleNamespace(
            id=111111111111111111,
            guild=SimpleNamespace(id=987654321),
            channel=SimpleNamespace(id=1585955545276485633),
            author=SimpleNamespace(id=123456789, display_name="Officer One"),
            message_snapshots=[],
            content=(
                "## Розыск — <@486441916091858965> <@1409192239611252859> "
                "<@533986702667153418> <@523877918204755968>"
            ),
            attachments=[attachment],
            embeds=[],
            created_at=datetime(2026, 12, 25, tzinfo=timezone.utc),
            reference=None,
            jump_url="",
        )

        payload = asyncio.run(discord_intake.build_intake_payload(message))

        self.assertEqual(payload["intakeType"], "wanted")
        self.assertEqual(payload["title"], "DC-830-01.pdf")
        self.assertNotIn("Розыск", payload["title"])
        self.assertNotIn("<@", payload["title"])

    def test_text_only_message_becomes_a_txt_source_document(self):
        message = SimpleNamespace(
            id=111111111111111111,
            guild=SimpleNamespace(id=987654321),
            channel=SimpleNamespace(id=1585660264290717726),
            author=SimpleNamespace(id=123456789, display_name="Officer One"),
            message_snapshots=[],
            content="Новый иск. Дело SC 811/03.",
            attachments=[],
            embeds=[],
            created_at=datetime(2026, 12, 24, tzinfo=timezone.utc),
            reference=None,
            jump_url="",
        )

        payload = asyncio.run(discord_intake.build_intake_payload(message))

        self.assertEqual(payload["files"][0]["documentName"], "discord-message.txt")
        self.assertEqual(
            base64.b64decode(payload["files"][0]["fileBase64"]).decode("utf-8"),
            "Новый иск. Дело SC 811/03.",
        )
        self.assertEqual(payload["instructionText"], "Новый иск. Дело SC 811/03.")

    def test_safe_filename_rejects_unsupported_extensions_and_paths(self):
        self.assertEqual(discord_intake.safe_filename("../../case image.jpg"), "case image.jpg")
        with self.assertRaises(ValueError):
            discord_intake.safe_filename("payload.exe")


if __name__ == "__main__":
    unittest.main()
