# SKY Bot Platform — Telegram-like target and implementation status

**Purpose:** deliver a familiar, feature-rich bot platform in SKY. “Like Telegram” means matching the user-facing capabilities and interaction model, not copying Telegram's proprietary transport, source code, or internal protocol.

## Current baseline (verified in source)

- Public bot catalogue; explicit Start operation; separate bot chats.
- Account-owned bot creation through a guided BotFather chat (`/newbot`), private/public visibility, unique username ending in `bot`, description and command-name metadata. `/mybots`, `/help`, `/cancel`, one-time token display and copy are supported.
- One-time bot token, token rotation, enable/disable, and owner management.
- Bot HTTP API with long-polling updates, acknowledgements, idempotent text replies.
- Bot chat messages stored outside ordinary private/group conversation tables.
- Bot chats are not E2EE; this boundary must remain visible.

This is a working text/polling MVP, not Telegram Bot API parity.

## Target capability groups

| Area | Target user-visible / API capability | Current state |
|---|---|---|
| Discovery | Searchable catalogue, bot profile, avatar/about, command list, Start/restart | Catalogue exists; profile/search/avatar still incomplete |
| Bot management | BotFather-style create, rename, username/about, command scope, privacy, token revoke/rotate, delete/archive, logs | Guided `/newbot` and `/mybots` chat flow, private/public access, owner profile/command editing, enable/disable and one-time token rotation are implemented. Delete/archive, command scopes, logs and other lifecycle actions remain incomplete |
| Bot chat | Slash-command menu, command suggestions, reply keyboards, inline keyboards, callback queries, edit/delete bot messages | Command quick-insert chips only; keyboards/callbacks/edit/delete not implemented |
| Attachments | Photos, videos, documents, audio, voice, stickers, locations, contacts, files | Not implemented |
| Delivery | Long polling and webhook delivery, retry/backoff, update offset, delivery diagnostics | Polling + ack; no webhook or operator diagnostics |
| Deep links | `sky.me/<bot>?start=<payload>`, start payload validation and routing | Not implemented |
| Group participation | Add bot to group, privacy mode, mention/reply routing, admin permissions | Not implemented |
| Rich surfaces | Web Apps / Mini Apps, menu button, login / secure app handoff | Not implemented |
| Inline mode | Inline query, chosen result, result rendering | Not implemented |
| Business / advanced | Business account connection, managed bot rights, guest queries, topics and advanced update types | Not implemented |
| Reliability | Per-bot scopes, limits, abuse reporting, audit, rate-limit visibility, developer sandbox and test chats | Partial: scopes, rate limits and account pseudonymization exist |

## Implementation order

1. **User experience foundation:** distinct Catalogue / My dialogs / My bots views, readable bot profiles, clear Start state, command presentation and a clean BotFather management area. The guided `/newbot` / `/mybots` conversation and curated public listing are now implemented in this branch; searchable profiles and avatars remain open.
2. **Bot API contract v2:** typed update envelope, update offsets, long polling, optional webhooks, delivery retry and idempotency guarantees.
3. **Interactive chat:** slash-command suggestions, reply keyboard and inline keyboard/callback query round-trip.
4. **Media:** secure upload/download and typed media updates for photo/video/document/audio/voice/sticker/location/contact.
5. **Bot lifecycle and links:** bot profile/avatar, commands menu scopes, deep links, rename/username editing, revoke/delete, logs and developer test chat.
6. **Groups and rich surfaces:** bot group membership/privacy controls, menu button, Web Apps/Mini Apps and inline mode.
7. **Hardening and parity review:** abuse/reporting, scopes, quotas, webhook SSRF protections, delivery observability, independent security review and end-to-end testing.

## Delivery rule

Each step must be a working vertical slice with server authorization, durable persistence, tests and a client path. Do not mark a feature complete because a button or form exists. Keep bot conversations isolated from ordinary encrypted conversations and disclose the bot/operator access boundary before users send content.
