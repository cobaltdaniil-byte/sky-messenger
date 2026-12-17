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

async function findActiveBot(
  db: D1Database,
  botId: string,
  accountUuid: string,
): Promise<BotIdentity | null> {
  return db.prepare(`
    SELECT bot_uuid, bot_id, display_name, description, status, permissions_json
    FROM managed_bots
    WHERE bot_id = ? AND status = 'active'
      AND (visibility = 'public' OR created_by_account_uuid = ?)
    LIMIT 1
  `).bind(botId, accountUuid).first<BotIdentity>();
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


const BOT_USERNAME_PATTERN = /^[a-z][a-z0-9_]{0,28}bot$/u;
const BOT_COMMAND_PATTERN = /^[a-z0-9_]{1,32}$/iu;
const BOT_CREATE_HOURLY_LIMIT = 5;

function normalizeBotName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (!name || name.length > 64 || /[\u0000-\u001f\u007f]/u.test(name)) return null;
  return name;
}

function normalizeBotUsername(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const username = value.trim().replace(/^@/u, "").toLowerCase();
  if (username.length < 5 || username.length > 32 || !BOT_USERNAME_PATTERN.test(username)) return null;
  return username;
}

function normalizeBotCommands(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 40 ||
      value.some((item) => typeof item !== "string" || !BOT_COMMAND_PATTERN.test(item))) return null;
  return [...new Set(value.map((item) => (item as string).toLowerCase()))];
}

async function consumeBotCreationLimit(
  db: NonNullable<Env["DB"]>,
  accountUuid: string,
): Promise<boolean> {
  const subjectHash = await sha256Base64Url("sky-bot-create-limit-v1:" + accountUuid);
  const now = Date.now();
  const windowSize = 60 * 60 * 1000;
  const windowStart = Math.floor(now / windowSize) * windowSize;
  const result = await db.prepare(
    "INSERT INTO auth_rate_limits (subject_hash, action, window_start, hits) " +
    "VALUES (?, 'create-bot', ?, 1) " +
    "ON CONFLICT(subject_hash, action, window_start) " +
    "DO UPDATE SET hits = auth_rate_limits.hits + 1 WHERE auth_rate_limits.hits < ?",
  ).bind(subjectHash, windowStart, BOT_CREATE_HOURLY_LIMIT).run();
  return result.meta.changes === 1;
}

async function listOwnedBots(
  db: NonNullable<Env["DB"]>,
  accountUuid: string,
): Promise<Response> {
  const result = await db.prepare(
    "SELECT bot_uuid, bot_id, bot_username, display_name, description, status, visibility, " +
    "commands_json, rate_limit_per_minute, created_at, updated_at " +
    "FROM managed_bots WHERE created_by_account_uuid = ? " +
    "ORDER BY created_at DESC LIMIT 100",
  ).bind(accountUuid).all<{
    bot_uuid: string; bot_id: string; bot_username: string | null;
    display_name: string; description: string; status: "active" | "disabled" | "blocked";
    visibility: "private" | "public";
    commands_json: string; rate_limit_per_minute: number; created_at: number; updated_at: number;
  }>();
  return json({
    ok: true,
    bots: (result.results ?? []).map((bot) => {
      let commands: string[] = [];
      try {
        const parsed: unknown = JSON.parse(bot.commands_json);
        if (Array.isArray(parsed)) commands = parsed.filter((item): item is string => typeof item === "string");
      } catch { /* malformed legacy metadata is not exposed */ }
      return {
        id: bot.bot_uuid,
        botId: bot.bot_id,
        username: bot.bot_username,
        name: bot.display_name,
        description: bot.description,
        status: bot.status,
        visibility: bot.visibility,
        commands,
        rateLimitPerMinute: bot.rate_limit_per_minute,
        createdAt: bot.created_at,
        updatedAt: bot.updated_at,
      };
    }),
  });
}

async function createOwnedBot(
  request: Request,
  db: NonNullable<Env["DB"]>,
  accountUuid: string,
): Promise<Response> {
  const body = await readJsonObject(request, 16 * 1024);
  if (!body) return fail(400, "invalid_request", "Проверь данные нового бота.");
  const name = normalizeBotName(body.name);
  const username = normalizeBotUsername(body.username);
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const visibility = body.visibility === undefined ? "private" : body.visibility;
  const commands = normalizeBotCommands(body.commands);
  if (!name) return fail(400, "invalid_bot_name", "Имя бота должно содержать от 1 до 64 символов.");
  if (!username) return fail(400, "invalid_bot_username", "Username должен содержать 5–32 символа, начинаться с буквы и заканчиваться на bot.");
  if (description.length > 500) return fail(400, "invalid_bot_description", "Описание не должно превышать 500 символов.");
  if (visibility !== "private" && visibility !== "public") {
    return fail(400, "invalid_bot_visibility", "Выбери личный или общедоступный доступ.");
  }
  if (!commands) return fail(400, "invalid_bot_commands", "Команды должны быть латинскими идентификаторами длиной до 32 символов.");

  if (!(await consumeBotCreationLimit(db, accountUuid))) {
    return fail(429, "bot_creation_rate_limited", "Можно создать не более пяти ботов в час.");
  }
  const usernameTaken = await db.prepare(
    "SELECT bot_uuid FROM managed_bots WHERE bot_username = ? LIMIT 1",
  ).bind(username).first<{ bot_uuid: string }>();
  if (usernameTaken) return fail(409, "bot_username_taken", "Этот username уже занят. Выбери другой.");

  const botUuid = uuid();
  const botId = "skybot_" + crypto.randomUUID().replace(/-/gu, "").slice(0, 12);
  const token = randomToken();
  const tokenDigest = await sha256Base64Url(token);
  const now = Date.now();
  try {
    const inserted = await db.prepare(
      "INSERT INTO managed_bots (" +
        "bot_uuid, bot_id, bot_username, display_name, description, status, visibility, token_digest, " +
        "commands_json, permissions_json, rate_limit_per_minute, " +
        "created_by_account_uuid, created_by_admin_id, created_at, updated_at" +
      ") VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, 30, ?, NULL, ?, ?)",
    ).bind(
      botUuid, botId, username, name, description, visibility, tokenDigest,
      JSON.stringify(commands),
      JSON.stringify(["messages:read", "messages:send"]),
      accountUuid, now, now,
    ).run();
    if (inserted.meta.changes !== 1) {
      return fail(409, "bot_create_conflict", "Не удалось создать бота. Попробуй ещё раз.");
    }
  } catch {
    return fail(409, "bot_username_taken", "Этот username уже занят. Выбери другой.");
  }

  // The token is returned once and never stored in plaintext.
  return json({
    ok: true,
    bot: {
      id: botUuid, botId, username, name, description, status: "active", visibility, commands,
      rateLimitPerMinute: 30, createdAt: now, updatedAt: now,
    },
    token,
  }, 201);
}

async function updateOwnedBot(
  request: Request,
  db: NonNullable<Env["DB"]>,
  accountUuid: string,
  botUuid: string,
): Promise<Response> {
  if (!validUuid(botUuid)) return fail(400, "invalid_bot_id", "Некорректный ID бота.");
  const current = await db.prepare(
    "SELECT bot_uuid, status FROM managed_bots " +
    "WHERE bot_uuid = ? AND created_by_account_uuid = ? LIMIT 1",
  ).bind(botUuid, accountUuid).first<{ bot_uuid: string; status: string }>();
  if (!current) return fail(404, "bot_not_found", "Бот не найден среди твоих ботов.");
  if (current.status === "blocked") return fail(403, "bot_blocked", "Бот заблокирован администрацией SKY.");

  const body = await readJsonObject(request, 16 * 1024);
  if (!body) return fail(400, "invalid_request", "Проверь изменения бота.");
  const sets: string[] = [];
  const values: Array<string | number> = [];
  const changed: string[] = [];

  if ("name" in body) {
    const name = normalizeBotName(body.name);
    if (!name) return fail(400, "invalid_bot_name", "Имя бота должно содержать от 1 до 64 символов.");
    sets.push("display_name = ?");
    values.push(name);
    changed.push("name");
  }
  if ("username" in body) {
    const username = normalizeBotUsername(body.username);
    if (!username) return fail(400, "invalid_bot_username", "Username должен содержать 5–32 символа, начинаться с буквы и заканчиваться на bot.");
    const taken = await db.prepare(
      "SELECT bot_uuid FROM managed_bots WHERE bot_username = ? AND bot_uuid <> ? LIMIT 1",
    ).bind(username, botUuid).first<{ bot_uuid: string }>();
    if (taken) return fail(409, "bot_username_taken", "Этот username уже занят. Выбери другой.");
    sets.push("bot_username = ?");
    values.push(username);
    changed.push("username");
  }
  if ("description" in body) {
    if (typeof body.description !== "string" || body.description.trim().length > 500) {
      return fail(400, "invalid_bot_description", "Описание не должно превышать 500 символов.");
    }
    sets.push("description = ?");
    values.push(body.description.trim());
    changed.push("description");
  }
  if ("commands" in body) {
    const commands = normalizeBotCommands(body.commands);
    if (!commands) return fail(400, "invalid_bot_commands", "Команды должны быть латинскими идентификаторами длиной до 32 символов.");
    sets.push("commands_json = ?");
    values.push(JSON.stringify(commands));
    changed.push("commands");
  }
  if ("visibility" in body) {
    if (body.visibility !== "private" && body.visibility !== "public") {
      return fail(400, "invalid_bot_visibility", "Выбери личный или общедоступный доступ.");
    }
    sets.push("visibility = ?");
    values.push(body.visibility);
    if (body.visibility === "private") sets.push("catalog_published = 0");
    changed.push("visibility");
  }
  if ("status" in body) {
    if (body.status !== "active" && body.status !== "disabled") {
      return fail(400, "invalid_bot_status", "Можно включить или выключить своего бота.");
    }
    sets.push("status = ?");
    values.push(body.status);
    changed.push("status");
  }
  if (changed.length === 0) return fail(400, "no_changes", "Не указаны изменения для сохранения.");

  const now = Date.now();
  sets.push("updated_at = ?");
  values.push(now, botUuid, accountUuid);
  try {
    const result = await db.prepare(
      "UPDATE managed_bots SET " + sets.join(", ") +
      " WHERE bot_uuid = ? AND created_by_account_uuid = ? AND status <> 'blocked'",
    ).bind(...values).run();
    if (result.meta.changes !== 1) return fail(409, "bot_update_conflict", "Бот успел изменить статус. Обнови список.");
  } catch {
    return fail(409, "bot_update_conflict", "Не удалось сохранить изменения. Проверь username и повтори попытку.");
  }
  return json({ ok: true, botId: botUuid, changed });
}

async function rotateOwnedBotToken(
  db: NonNullable<Env["DB"]>,
  accountUuid: string,
  botUuid: string,
): Promise<Response> {
  if (!validUuid(botUuid)) return fail(400, "invalid_bot_id", "Некорректный ID бота.");
  const current = await db.prepare(
    "SELECT bot_uuid, status FROM managed_bots " +
    "WHERE bot_uuid = ? AND created_by_account_uuid = ? LIMIT 1",
  ).bind(botUuid, accountUuid).first<{ bot_uuid: string; status: string }>();
  if (!current) return fail(404, "bot_not_found", "Бот не найден среди твоих ботов.");
  if (current.status === "blocked") return fail(403, "bot_blocked", "Бот заблокирован администрацией SKY.");
  if (!(await consumeRateLimit(db, accountUuid, "rotate-bot-token", 3))) {
    return fail(429, "bot_token_rate_limited", "Слишком часто запрашивается новый токен. Попробуй позже.");
  }
  const token = randomToken();
  const digest = await sha256Base64Url(token);
  const result = await db.prepare(
    "UPDATE managed_bots SET token_digest = ?, updated_at = ? " +
    "WHERE bot_uuid = ? AND created_by_account_uuid = ? AND status <> 'blocked'",
  ).bind(digest, Date.now(), botUuid, accountUuid).run();
  if (result.meta.changes !== 1) return fail(409, "bot_token_rotation_conflict", "Не удалось заменить токен. Повтори попытку.");
  return json({ ok: true, token, message: "Старый токен отозван. Новый показывается только один раз." });
}

async function userBotRequest(request: Request, url: URL, env: Env): Promise<Response | null> {
  if (!url.pathname.startsWith(USER_API + "bots") &&
      !url.pathname.startsWith(USER_API + "bot-chats") &&
      !url.pathname.startsWith(USER_API + "my-bots")) return null;
  if (!originIsAllowed(request)) return fail(403, "origin_not_allowed", "Запрос отклонён политикой безопасности.");
  if (!env.DB) return fail(503, "database_not_configured", "База данных недоступна.");
  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) return fail(401, "not_authenticated", "Войди в аккаунт.");


  const myBotsPath = USER_API + "my-bots";
  if (url.pathname === myBotsPath && request.method === "GET") {
    return listOwnedBots(env.DB, account.accountUuid);
  }
  if (url.pathname === myBotsPath && request.method === "POST") {
    return createOwnedBot(request, env.DB, account.accountUuid);
  }
  const ownedBotTokenMatch = url.pathname.match(/^\/api\/v1\/my-bots\/([0-9a-f-]+)\/token\/rotate$/iu);
  if (ownedBotTokenMatch && request.method === "POST") {
    return rotateOwnedBotToken(env.DB, account.accountUuid, ownedBotTokenMatch[1]!);
  }
  const ownedBotMatch = url.pathname.match(/^\/api\/v1\/my-bots\/([0-9a-f-]+)$/iu);
  if (ownedBotMatch && request.method === "PATCH") {
    return updateOwnedBot(request, env.DB, account.accountUuid, ownedBotMatch[1]!);
  }

  if (url.pathname === USER_API + "bots" && request.method === "GET") {
    const result = await env.DB.prepare(`
      SELECT bot_id, bot_username, display_name, description, commands_json, permissions_json
      FROM managed_bots
      WHERE status = 'active' AND visibility = 'public' AND catalog_published = 1
      ORDER BY display_name ASC
      LIMIT 100
    `).all<{ bot_id: string; bot_username: string | null; display_name: string; description: string; commands_json: string; permissions_json: string }>();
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
        return { botId: bot.bot_id, username: bot.bot_username, name: bot.display_name, description: bot.description, commands };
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
        AND (bot.visibility = 'public' OR bot.created_by_account_uuid = ?)
      ORDER BY chat.last_message_at DESC, chat.created_at DESC
      LIMIT 100
    `).bind(account.accountUuid, account.accountUuid).all<BotChatRow>();
    return json({ ok: true, chats: result.results ?? [] });
  }

  const startMatch = url.pathname.match(/^\/api\/v1\/bots\/(skybot_[a-f0-9]{12})\/start$/u);
  if (startMatch && request.method === "POST") {
    const bot = await findActiveBot(env.DB, startMatch[1]!, account.accountUuid);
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
        SELECT 1 FROM managed_bots
        WHERE bot_uuid = ? AND status = 'active'
          AND (visibility = 'public' OR created_by_account_uuid = ?)
      )
      ON CONFLICT(bot_uuid, user_account_uuid) DO NOTHING
    `).bind(chatId, bot.bot_uuid, account.accountUuid, botUserId, now, now, bot.bot_uuid, account.accountUuid).run();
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
        AND (bot.visibility = 'public' OR bot.created_by_account_uuid = ?)
      LIMIT 1
    `).bind(chatId, account.accountUuid, account.accountUuid).first<{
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

  if (request.method !== "GET" && request.method !== "POST" && request.method !== "PATCH") {
    return fail(405, "method_not_allowed", "Метод запроса не поддерживается.");
  }
  return fail(404, "bot_route_not_found", "Маршрут ботов не найден.");
}

export async function handleBotRequest(request: Request, url: URL, env: Env): Promise<Response | null> {
  if (url.pathname.startsWith(BOT_API)) return botApiRequest(request, url, env);
  if (url.pathname.startsWith(USER_API + "bots") ||
      url.pathname.startsWith(USER_API + "bot-chats") ||
      url.pathname.startsWith(USER_API + "my-bots")) {
    return userBotRequest(request, url, env);
  }
  return null;
}
