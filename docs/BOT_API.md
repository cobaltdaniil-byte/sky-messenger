# SKY Bot API — initial text/polling MVP (not full Telegram parity)

The first-party bot platform is available in the isolated web-bots branch. It uses the existing SKY account session for users and a separate one-time bot token for bot developers.

## Security boundary

A bot is an automated recipient, not a human conversation. A user must explicitly open a bot chat before messages are sent. Bot chats are not end-to-end encrypted. Text is stored in plaintext on the SKY server for delivery/history and is available to the bot, its owner/operator, and service operators who have access to server data. Do not send passwords, recovery phrases, one-time codes, private keys, or sensitive personal information.

Ordinary user-to-user conversations are not routed through this API and are not exposed to bots. There is no implicit group membership or group-message access in this MVP. Bot permissions are enforced server-side.

## Creating and managing a bot

Any signed-in SKY user can open **Боты → Каталог → BotFather** and create a bot through a Telegram-like conversation:
1. Send `/newbot`; BotFather asks for a display name, a unique public username ending in `bot`, and an optional description.
2. Choose access: `/private` (the default and recommended choice; only the owner can start it) or `/public` (other users can start it).
3. SKY creates the bot and returns a random 43-character token once. Copy it into the bot application's environment or secret manager. SKY stores only the token hash.
4. Use `/mybots` to see your bots. Open **Мои боты** to edit the profile and commands, enable or disable a bot, or rotate its token.

A public bot is **not automatically listed**: only an administrator can publish an active public bot into the shared catalogue. Private bots cannot be published and remain restricted to their owner. Changing a public bot to private removes it from the catalogue. Rotating a token revokes the previous one immediately and reveals the replacement only once. A blocked bot can only be restored by an administrator. A user may create at most five bots per hour.

Owner endpoints use the existing SKY session cookie and same-origin checks:
- `GET /api/v1/my-bots` — list bots owned by the current account.
- `POST /api/v1/my-bots` — create a bot. JSON: `{ "name": "SKY Helper", "username": "sky_helper_bot", "description": "Help in SKY", "commands": ["start", "help"], "visibility": "private" }`. Omit `visibility` only for older clients; the server defaults it to `private`.
- `PATCH /api/v1/my-bots/:botUuid` — update name, username, description, commands, or active/disabled status.
- `POST /api/v1/my-bots/:botUuid/token/rotate` — revoke the old token and issue a new one.

Bot usernames are unique and contain 5–32 lowercase Latin letters, digits or underscores; they start with a letter and end in `bot`. Every user-created bot gets the `messages:read` and `messages:send` scopes. Group and contacts scopes are deliberately not granted.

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

Send a text reply with a stable idempotency key (reuse the same `clientMessageId` when retrying the same request):

```json
{ "chatId": "<chat-id>", "clientMessageId": "reply-000001", "text": "Hello!" }
```

Text is limited to 4,000 characters. A bot can send only to one of its own existing chats. Duplicate requests with the same chat and `clientMessageId` return the previous result instead of creating another message.

## User-facing endpoints

These endpoints use the existing SKY secure session cookie and same-origin checks:
- `GET /api/v1/bots` — active, administrator-published public bot directory.
- `GET /api/v1/bot-chats` — chats started by the current account.
- `POST /api/v1/bots/:botId/start` — explicitly start a chat and enqueue `/start`.
- `GET /api/v1/bot-chats/:chatId/messages` — chat history.
- `POST /api/v1/bot-chats/:chatId/messages` — send text with a unique `clientMessageId`.

The bot receives a per-bot pseudonymous `userId`; it does not receive a phone number, contact list, SKY public ID, device keys, or the user's ordinary conversation history.

## MVP limits

Polling is implemented; webhooks, media, inline keyboards, group bots, and bot participation in calls are not part of this first server slice. User and bot requests are rate limited. New bot chats and messages are stored as plaintext in separate tables for delivery/history, not in ordinary encrypted-conversation tables. The backend and bot operator can access this bot-chat content; this explicit boundary must remain visible in the UI.


## Minimal polling example

A runnable example is available at `examples/sky-echo-bot.mjs`. It handles `/start`, `/help`, and echoes other text. Run it with Node.js 22 or newer:

```bash
SKY_API_BASE="https://msg.cobaltinc.ru/api/v1/bot-api" \
SKY_BOT_TOKEN="<paste-the-one-time-token>" \
node examples/sky-echo-bot.mjs
```

Keep `SKY_BOT_TOKEN` in the process environment or a secret manager. Never place it in browser JavaScript or commit it to Git. User-created bots receive `messages:read` and `messages:send` automatically and are active immediately. That does not automatically publish a public bot in the directory. Bots created by an administrator may still require explicit activation in the administration console. This example only works after the bot platform has been deployed to the target SKY server.


The intended broader platform scope and remaining capability gaps are tracked in [BOT_PLATFORM_PARITY_PLAN.md](./BOT_PLATFORM_PARITY_PLAN.md). The user-facing web area now separates **Каталог / Мои диалоги / Мои боты**, but these navigation improvements do not imply that missing API capabilities (keyboards, media, webhooks, group bots, Mini Apps, inline mode and deep links) have already been implemented.


Bot command names are also exposed as quick-insert chips in the user chat. This is only a command-entry aid: the current text transport does not yet support Telegram-style reply/inline keyboards or callback queries.
