# SKY Bot API — MVP

The first-party bot platform is available in the isolated web-bots branch. It uses the existing SKY account session for users and a separate one-time bot token for bot developers.

## Security boundary

A bot is an automated recipient, not a human conversation. A user must explicitly open a bot chat before messages are sent. Bot chats are not end-to-end encrypted. Text is stored in plaintext on the SKY server for delivery/history and is available to the bot, its owner/operator, and service operators who have access to server data. Do not send passwords, recovery phrases, one-time codes, private keys, or sensitive personal information.

Ordinary user-to-user conversations are not routed through this API and are not exposed to bots. There is no implicit group membership or group-message access in this MVP. Bot permissions are enforced server-side.

## Creating and enabling a bot

An owner or administrator creates the bot in the administration console. The server returns a random token once; it is not shown again and is stored only as a SHA-256 digest. Store it in the bot application's secret manager. Do not put it in browser code, source control, error messages, or logs.

A bot is created disabled. It must be explicitly enabled by an administrator. For replying, select both permissions:
- `messages:read` — receive user messages using polling.
- `messages:send` — send replies into a bot chat.

## Bot HTTP API

All requests use HTTPS and JSON. Authenticate with:

```http
Authorization: Bearer <BOT_TOKEN>
```

`GET /api/v1/bot-api/updates?limit=30`

Returns up to 50 pending messages addressed to this bot. Updates are delivered at least once; a bot should process them idempotently.

`POST /api/v1/bot-api/updates/ack`

Acknowledge processed updates:

```json
{ "updateIds": ["<update-id>"] }
```

Only update IDs belonging to the authenticated bot are acknowledged.

`POST /api/v1/bot-api/messages`

Send a text reply:

```json
{ "chatId": "<chat-id>", "text": "Hello!" }
```

Text is limited to 4,000 characters. A bot can send only to one of its own existing chats.

## User-facing endpoints

These endpoints use the existing SKY secure session cookie and same-origin checks:
- `GET /api/v1/bots` — active bot directory.
- `GET /api/v1/bot-chats` — chats started by the current account.
- `POST /api/v1/bots/:botId/start` — explicitly start a chat and enqueue `/start`.
- `GET /api/v1/bot-chats/:chatId/messages` — chat history.
- `POST /api/v1/bot-chats/:chatId/messages` — send text with a unique `clientMessageId`.

The bot receives a per-bot pseudonymous `userId`; it does not receive a phone number, contact list, SKY public ID, device keys, or the user's ordinary conversation history.

## MVP limits

Polling is implemented; webhooks, media, inline keyboards, group bots, and bot participation in calls are not part of this first server slice. User and bot requests are rate limited. New bot chats and messages are stored as plaintext in separate tables for delivery/history, not in ordinary encrypted-conversation tables. The backend and bot operator can access this bot-chat content; this explicit boundary must remain visible in the UI.
