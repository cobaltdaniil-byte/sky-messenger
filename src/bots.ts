import type { Env, D1Database } from "./env.js";
import { originIsAllowed, resolveAuthenticatedAccount } from "./auth/handlers.js";
import { readJsonObject } from "./auth/validation.js";
import { randomToken, sha256Base64Url } from "./auth/encoding.js";

const USER_API = "/api/v1/";
const BOT_API = "/api/v1/bot-api/";
const MAX_MESSAGE_LENGTH = 4_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const USER_MESSAGES_PER_MINUTE = 30;
const BOT_API_PER_MINUTE = 120;

type BotPermission = "messages:read" | "messages:send";

interface BotIdentity {
  bot_uuid: string;
  bot_id: string;
  display_name: string;
  description: string;
  status: "active" | "disabled" | "blocked";
  permissions_json: string;
}

interface BotChatRow {
  chat_uuid: string;
  bot_id: string;
  bot_name: string;
  bot_description: string;
  bot_user_id: string;
  created_at: number;
  last_message_at: number;
}

interface BotMessageRow {
  message_uuid: string;
  sender_kind: "user" | "bot";
  text: string;
  created_at: number;
  bot_acknowledged_at: number | null;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
  },
});

const fail = (status: number, error: string, message: string) => json({ error, message }, status);
const uuid = () => crypto.randomUUID();
const validUuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);

function normalizeMessage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.normalize("NFC").trim();
  if (!text || text.length > MAX_MESSAGE_LENGTH || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) {
    return null;
  }
  return text;
}

function parsePermissions(value: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(value);
    return new Set(Array.isArray(parsed)
      ? parsed.filter((permission): permission is string => typeof permission === "string")
      : []);
  } catch {
    return new Set();
  }
}

async function consumeRateLimit(
  db: D1Database,
  subject: string,
  action: string,
  maximum: number,
): Promise<boolean> {
  const subjectHash = await sha256Base64Url("sky-bot-rate-limit-v1:" + subject);
  const now = Date.now();
  const windowStart = Math.floor(now / RATE_LIMIT_WINDOW_MS) * RATE_LIMIT_WINDOW_MS;
  const result = await db.prepare(`
    INSERT INTO auth_rate_limits (subject_hash, action, window_start, hits)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(subject_hash, action, window_start)
    DO UPDATE SET hits = auth_rate_limits.hits + 1
    WHERE auth_rate_limits.hits < ?
  `).bind(subjectHash, action, windowStart, maximum).run();
  return result.meta.changes === 1;
}

async function findActiveBot(db: D1Database, botId: string): Promise<BotIdentity | null> {
  return db.prepare(`
    SELECT bot_uuid, bot_id, display_name, description, status, permissions_json
    FROM managed_bots
    WHERE bot_id = ? AND status = 'active'
    LIMIT 1
  `).bind(botId).first<BotIdentity>();
}

async function authenticateBot(request: Request, db: D1Database): Promise<BotIdentity | null> {
  const authorization = request.headers.get("authorization") ?? "";
  const match = authorization.match(/^Bearer ([A-Za-z0-9_-]{43})$/u);
  if (!match) return null;
  const digest = await sha256Base64Url(match[1]!);
  const bot = await db.prepare(`
    SELECT bot_uuid, bot_id, display_name, description, status, permissions_json
    FROM managed_bots
    WHERE token_digest = ? AND status = 'active'
    LIMIT 1
  `).bind(digest).first<BotIdentity>();
  return bot ?? null;
}

function hasPermission(bot: BotIdentity, permission: BotPermission): boolean {
  return parsePermissions(bot.permissions_json).has(permission);
}

async function requireBot(
  request: Request,
  db: D1Database,
  permission: BotPermission,
): Promise<{ bot: BotIdentity } | { response: Response }> {
  const bot = await authenticateBot(request, db);
  if (!bot) return { response: fail(401, "invalid_bot_token", "Токен бота недействителен или бот отключён.") };
  if (!hasPermission(bot, permission)) {
    return { response: fail(403, "bot_permission_denied", "У бота нет необходимого разрешения.") };
  }
  if (!(await consumeRateLimit(db, bot.bot_uuid, "bot-api:" + permission, BOT_API_PER_MINUTE))) {
    return { response: fail(429, "bot_rate_limited", "Слишком много запросов от бота. Повтори попытку позже.") };
  }
  return { bot };
}

async function botApiRequest(request: Request, url: URL, env: Env): Promise<Response | null> {
  if (!url.pathname.startsWith(BOT_API)) return null;
  if (!env.DB) return fail(503, "database_not_configured", "База данных недоступна.");

  if (url.pathname === BOT_API + "updates" && request.method === "GET") {
    const authorized = await requireBot(request, env.DB, "messages:read");
    if ("response" in authorized) return authorized.response;
    const limitValue = Number(url.searchParams.get("limit") ?? "30");
    const limit = Number.isInteger(limitValue) && limitValue > 0 ? Math.min(limitValue, 50) : 30;
    const rows = await env.DB.prepare(`
      SELECT message.message_uuid AS update_id, chat.chat_uuid AS chat_id,
        chat.bot_user_id AS user_id, message.text, message.created_at
      FROM bot_messages message
      INNER JOIN bot_chats chat ON chat.chat_uuid = message.chat_uuid
      WHERE chat.bot_uuid = ?
        AND message.sender_kind = 'user'
        AND message.bot_acknowledged_at IS NULL
      ORDER BY message.created_at ASC, message.message_uuid ASC
      LIMIT ?
    `).bind(authorized.bot.bot_uuid, limit).all<{
      update_id: string; chat_id: string; user_id: string; text: string; created_at: number;
    }>();
    return json({
      ok: true,
      updates: (rows.results ?? []).map((row) => ({
        updateId: row.update_id,
        type: "message",
        chatId: row.chat_id,
        userId: row.user_id,
        message: { text: row.text, date: row.created_at },
      })),
    });
  }

  if (url.pathname === BOT_API + "updates/ack" && request.method === "POST") {
    const authorized = await requireBot(request, env.DB, "messages:read");
    if ("response" in authorized) return authorized.response;
    const body = await readJsonObject(request, 8 * 1024);
    if (!body || !Array.isArray(body.updateIds) || body.updateIds.length < 1 ||
        body.updateIds.length > 50 ||
        body.updateIds.some((id) => typeof id !== "string" || !validUuid(id))) {
      return fail(400, "invalid_update_ids", "Передай от 1 до 50 корректных ID обновлений.");
    }
    const ids = [...new Set(body.updateIds as string[])];
    const statements = ids.map((id) => env.DB!.prepare(`
      UPDATE bot_messages
      SET bot_acknowledged_at = ?
      WHERE message_uuid = ?
        AND sender_kind = 'user'
        AND bot_acknowledged_at IS NULL
        AND chat_uuid IN (SELECT chat_uuid FROM bot_chats WHERE bot_uuid = ?)
    `).bind(Date.now(), id, authorized.bot.bot_uuid));
    const results = await env.DB.batch(statements);
    const acknowledged = results.reduce((sum, result) => sum + result.meta.changes, 0);
    return json({ ok: true, acknowledged });
  }

  if (url.pathname === BOT_API + "messages" && request.method === "POST") {
    const authorized = await requireBot(request, env.DB, "messages:send");
    if ("response" in authorized) return authorized.response;
    const body = await readJsonObject(request, 12 * 1024);
    if (!body || typeof body.chatId !== "string" || !validUuid(body.chatId)) {
      return fail(400, "invalid_bot_chat", "Укажи корректный ID диалога с ботом.");
    }
    const text = normalizeMessage(body.text);
    const clientMessageId = typeof body.clientMessageId === "string" &&
      /^[A-Za-z0-9_-]{8,80}$/u.test(body.clientMessageId) ? body.clientMessageId : null;
    if (!text || !clientMessageId) {
      return fail(400, "invalid_bot_message", "Укажи уникальный clientMessageId и текст до 4000 символов.");
    }
    const chat = await env.DB.prepare(`
      SELECT chat_uuid FROM bot_chats
      WHERE chat_uuid = ? AND bot_uuid = ? LIMIT 1
    `).bind(body.chatId, authorized.bot.bot_uuid).first<{ chat_uuid: string }>();
    if (!chat) return fail(404, "bot_chat_not_found", "Диалог не найден.");
    const existing = await env.DB.prepare(`
      SELECT message_uuid, text, created_at
      FROM bot_messages
      WHERE chat_uuid = ? AND sender_kind = 'bot' AND client_message_id = ?
      LIMIT 1
    `).bind(chat.chat_uuid, clientMessageId).first<{
      message_uuid: string; text: string; created_at: number;
    }>();
    if (existing) {
      return json({
        ok: true, duplicate: true,
        message: { id: existing.message_uuid, sender: "bot", text: existing.text, date: existing.created_at },
      });
    }
    const messageId = uuid();
    const now = Date.now();
    const inserted = await env.DB.prepare(`
      INSERT INTO bot_messages (
        message_uuid, chat_uuid, sender_kind, client_message_id, text, created_at
      ) VALUES (?, ?, 'bot', ?, ?, ?)
      ON CONFLICT(chat_uuid, sender_kind, client_message_id) DO NOTHING
    `).bind(messageId, chat.chat_uuid, clientMessageId, text, now).run();
    if (inserted.meta.changes === 0) {
      const duplicate = await env.DB.prepare(`
        SELECT message_uuid, text, created_at
        FROM bot_messages
        WHERE chat_uuid = ? AND sender_kind = 'bot' AND client_message_id = ?
        LIMIT 1
      `).bind(chat.chat_uuid, clientMessageId).first<{
        message_uuid: string; text: string; created_at: number;
      }>();
      if (!duplicate) return fail(409, "bot_message_conflict", "Не удалось подтвердить результат отправки.");
      return json({
        ok: true, duplicate: true,
        message: { id: duplicate.message_uuid, sender: "bot", text: duplicate.text, date: duplicate.created_at },
      });
    }
    await env.DB.prepare(
      "UPDATE bot_chats SET last_message_at = ? WHERE chat_uuid = ?",
    ).bind(now, chat.chat_uuid).run();
    return json({ ok: true, message: { id: messageId, sender: "bot", text, date: now } }, 201);
  }

  if (request.method !== "GET" && request.method !== "POST") {
    return fail(405, "method_not_allowed", "Метод запроса не поддерживается.");
  }
  return fail(404, "bot_api_route_not_found", "Маршрут Bot API не найден.");
}

async function userBotRequest(request: Request, url: URL, env: Env): Promise<Response | null> {
  if (!url.pathname.startsWith(USER_API + "bots") &&
      !url.pathname.startsWith(USER_API + "bot-chats")) return null;
  if (!originIsAllowed(request)) return fail(403, "origin_not_allowed", "Запрос отклонён политикой безопасности.");
  if (!env.DB) return fail(503, "database_not_configured", "База данных недоступна.");
  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) return fail(401, "not_authenticated", "Войди в аккаунт.");

  if (url.pathname === USER_API + "bots" && request.method === "GET") {
    const result = await env.DB.prepare(`
      SELECT bot_id, display_name, description, commands_json, permissions_json
      FROM managed_bots
      WHERE status = 'active'
      ORDER BY display_name ASC
      LIMIT 100
    `).all<{ bot_id: string; display_name: string; description: string; commands_json: string; permissions_json: string }>();
    return json({
      ok: true,
      bots: (result.results ?? []).filter((bot) => {
        const permissions = parsePermissions(bot.permissions_json);
        return permissions.has("messages:read") && permissions.has("messages:send");
      }).map((bot) => {
        let commands: string[] = [];
        try {
          const value: unknown = JSON.parse(bot.commands_json);
          if (Array.isArray(value)) commands = value.filter((item): item is string => typeof item === "string");
        } catch { /* malformed legacy command metadata is not exposed */ }
        return { botId: bot.bot_id, name: bot.display_name, description: bot.description, commands };
      }),
    });
  }

  if (url.pathname === USER_API + "bot-chats" && request.method === "GET") {
    const result = await env.DB.prepare(`
      SELECT chat.chat_uuid, bot.bot_id, bot.display_name AS bot_name,
        bot.description AS bot_description, chat.bot_user_id,
        chat.created_at, chat.last_message_at
      FROM bot_chats chat
      INNER JOIN managed_bots bot ON bot.bot_uuid = chat.bot_uuid
      WHERE chat.user_account_uuid = ? AND bot.status = 'active'
      ORDER BY chat.last_message_at DESC, chat.created_at DESC
      LIMIT 100
    `).bind(account.accountUuid).all<BotChatRow>();
    return json({ ok: true, chats: result.results ?? [] });
  }

  const startMatch = url.pathname.match(/^\/api\/v1\/bots\/(skybot_[a-f0-9]{12})\/start$/u);
  if (startMatch && request.method === "POST") {
    const bot = await findActiveBot(env.DB, startMatch[1]!);
    if (!bot) return fail(404, "bot_not_found", "Активный бот не найден.");
    if (!hasPermission(bot, "messages:read") || !hasPermission(bot, "messages:send")) {
      return fail(409, "bot_not_ready", "Этот бот пока не настроен на приём и отправку сообщений.");
    }
    if (!(await consumeRateLimit(env.DB, account.accountUuid, "start-bot-chat", USER_MESSAGES_PER_MINUTE))) {
      return fail(429, "bot_chat_rate_limited", "Слишком часто запускаются диалоги с ботами.");
    }
    const current = await env.DB.prepare(`
      SELECT chat_uuid, bot_id, bot_name, bot_description, bot_user_id, created_at, last_message_at
      FROM (
        SELECT chat.chat_uuid, bot.bot_id, bot.display_name AS bot_name,
          bot.description AS bot_description, chat.bot_user_id,
          chat.created_at, chat.last_message_at
        FROM bot_chats chat
        INNER JOIN managed_bots bot ON bot.bot_uuid = chat.bot_uuid
        WHERE chat.bot_uuid = ? AND chat.user_account_uuid = ?
      ) AS existing_chat LIMIT 1
    `).bind(bot.bot_uuid, account.accountUuid).first<BotChatRow>();
    if (current) return json({ ok: true, chat: current, created: false });
    const chatId = uuid();
    const now = Date.now();
    const botUserId = randomToken(16);
    const insert = await env.DB.prepare(`
      INSERT INTO bot_chats (
        chat_uuid, bot_uuid, user_account_uuid, bot_user_id, created_at, last_message_at
      )
      SELECT ?, ?, ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM managed_bots WHERE bot_uuid = ? AND status = 'active'
      )
      ON CONFLICT(bot_uuid, user_account_uuid) DO NOTHING
    `).bind(chatId, bot.bot_uuid, account.accountUuid, botUserId, now, now, bot.bot_uuid).run();
    const chat = await env.DB.prepare(`
      SELECT chat.chat_uuid, bot.bot_id, bot.display_name AS bot_name,
        bot.description AS bot_description, chat.bot_user_id,
        chat.created_at, chat.last_message_at
      FROM bot_chats chat
      INNER JOIN managed_bots bot ON bot.bot_uuid = chat.bot_uuid
      WHERE chat.bot_uuid = ? AND chat.user_account_uuid = ?
      LIMIT 1
    `).bind(bot.bot_uuid, account.accountUuid).first<BotChatRow>();
    if (!chat) return fail(409, "bot_chat_conflict", "Не удалось открыть диалог с ботом.");
    if (insert.meta.changes === 1) {
      const startMessageId = uuid();
      await env.DB.prepare(`
        INSERT INTO bot_messages (
          message_uuid, chat_uuid, sender_kind, client_message_id, text, created_at
        ) VALUES (?, ?, 'user', ?, '/start', ?)
      `).bind(startMessageId, chat.chat_uuid, startMessageId, now).run();
    }
    return json({ ok: true, chat, created: insert.meta.changes === 1 }, 201);
  }

  const messagesMatch = url.pathname.match(/^\/api\/v1\/bot-chats\/([0-9a-f-]+)\/messages$/iu);
  if (messagesMatch) {
    const chatId = messagesMatch[1]!;
    if (!validUuid(chatId)) return fail(400, "invalid_bot_chat", "Некорректный ID диалога.");
    const chat = await env.DB.prepare(`
      SELECT chat.chat_uuid, chat.bot_uuid, chat.bot_user_id
      FROM bot_chats chat
      INNER JOIN managed_bots bot ON bot.bot_uuid = chat.bot_uuid
      WHERE chat.chat_uuid = ? AND chat.user_account_uuid = ? AND bot.status = 'active'
      LIMIT 1
    `).bind(chatId, account.accountUuid).first<{
      chat_uuid: string; bot_uuid: string; bot_user_id: string;
    }>();
    if (!chat) return fail(404, "bot_chat_not_found", "Диалог с ботом не найден.");

    if (request.method === "GET") {
      const rows = await env.DB.prepare(`
        SELECT message_uuid, sender_kind, text, created_at
        FROM bot_messages
        WHERE chat_uuid = ?
        ORDER BY created_at ASC, message_uuid ASC
        LIMIT 200
      `).bind(chatId).all<BotMessageRow>();
      return json({
        ok: true,
        messages: (rows.results ?? []).map((message) => ({
          id: message.message_uuid,
          sender: message.sender_kind,
          text: message.text,
          date: message.created_at,
        })),
      });
    }

    if (request.method === "POST") {
      const body = await readJsonObject(request, 12 * 1024);
      if (!body) return fail(400, "invalid_request", "Проверь данные сообщения.");
      const text = normalizeMessage(body.text);
      const clientMessageId = typeof body.clientMessageId === "string" &&
        /^[A-Za-z0-9_-]{8,80}$/u.test(body.clientMessageId) ? body.clientMessageId : null;
      if (!text || !clientMessageId) {
        return fail(400, "invalid_bot_message", "Сообщение и уникальный ID обязательны; максимум 4000 символов.");
      }
      if (!(await consumeRateLimit(env.DB, account.accountUuid, "send-bot-message", USER_MESSAGES_PER_MINUTE))) {
        return fail(429, "bot_chat_rate_limited", "Слишком много сообщений боту. Повтори позже.");
      }
      const existing = await env.DB.prepare(`
        SELECT message_uuid, sender_kind, text, created_at
        FROM bot_messages
        WHERE chat_uuid = ? AND sender_kind = 'user' AND client_message_id = ?
        LIMIT 1
      `).bind(chatId, clientMessageId).first<BotMessageRow>();
      if (existing) {
        return json({
          ok: true, duplicate: true,
          message: { id: existing.message_uuid, sender: "user", text: existing.text, date: existing.created_at },
        });
      }
      const messageId = uuid();
      const now = Date.now();
      const inserted = await env.DB.prepare(`
        INSERT INTO bot_messages (
          message_uuid, chat_uuid, sender_kind, client_message_id, text, created_at
        ) VALUES (?, ?, 'user', ?, ?, ?)
        ON CONFLICT(chat_uuid, sender_kind, client_message_id) DO NOTHING
      `).bind(messageId, chatId, clientMessageId, text, now).run();
      if (inserted.meta.changes === 0) {
        const duplicate = await env.DB.prepare(`
          SELECT message_uuid, sender_kind, text, created_at
          FROM bot_messages
          WHERE chat_uuid = ? AND sender_kind = 'user' AND client_message_id = ?
          LIMIT 1
        `).bind(chatId, clientMessageId).first<BotMessageRow>();
        if (!duplicate) return fail(409, "bot_message_conflict", "Не удалось подтвердить результат отправки.");
        return json({
          ok: true, duplicate: true,
          message: { id: duplicate.message_uuid, sender: "user", text: duplicate.text, date: duplicate.created_at },
        });
      }
      await env.DB.prepare(
        "UPDATE bot_chats SET last_message_at = ? WHERE chat_uuid = ?",
      ).bind(now, chatId).run();
      return json({
        ok: true,
        message: { id: messageId, sender: "user", text, date: now },
      }, 201);
    }
  }

  if (request.method !== "GET" && request.method !== "POST") {
    return fail(405, "method_not_allowed", "Метод запроса не поддерживается.");
  }
  return fail(404, "bot_route_not_found", "Маршрут ботов не найден.");
}

export async function handleBotRequest(request: Request, url: URL, env: Env): Promise<Response | null> {
  if (url.pathname.startsWith(BOT_API)) return botApiRequest(request, url, env);
  if (url.pathname.startsWith(USER_API + "bots") ||
      url.pathname.startsWith(USER_API + "bot-chats")) {
    return userBotRequest(request, url, env);
  }
  return null;
}
