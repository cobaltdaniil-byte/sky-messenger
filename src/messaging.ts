import type { Env } from "./env.js";
import { originIsAllowed, resolveAuthenticatedAccount } from "./auth/handlers.js";
import { isEncryptedEnvelope, readJsonObject } from "./auth/validation.js";
import { keyedDigest } from "./auth/encoding.js";

const API = "/api/v1/";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  },
});
const uuid = () => crypto.randomUUID();
const validId = (v: unknown): v is string => typeof v === "string" && (v === "1" || /^[0-9]{9}$/.test(v));
const validUuid = (v: unknown): v is string => typeof v === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);

const CONTACT_REQUEST_LIMIT = 20;
const RATE_LIMIT_WINDOW_MS = 60_000;

async function consumeContactRequestRateLimit(
  request: Request,
  env: Env,
): Promise<boolean> {
  const secret = env.AUTH_INDEX_SECRET;
  if (!secret || !env.DB) throw new Error("contact_rate_limit_not_configured");
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const subjectHash = await keyedDigest(
    secret,
    "sky-rate-limit-v1",
    "contact-request:" + ip,
  );
  const now = Date.now();
  const windowStart = Math.floor(now / RATE_LIMIT_WINDOW_MS) * RATE_LIMIT_WINDOW_MS;
  const result = await env.DB.prepare(`
    INSERT INTO auth_rate_limits (subject_hash, action, window_start, hits)
    VALUES (?, 'contact-request', ?, 1)
    ON CONFLICT(subject_hash, action, window_start)
    DO UPDATE SET hits = hits + 1
    WHERE hits < ?
  `).bind(subjectHash, windowStart, CONTACT_REQUEST_LIMIT).run();

  if (windowStart % 3_600_000 === 0) {
    await env.DB.prepare(
      "DELETE FROM auth_rate_limits WHERE window_start < ?",
    ).bind(windowStart - 86_400_000).run();
  }

  return result.meta.changes === 1;
}

async function member(env: Env, conversation: string, account: string): Promise<boolean> {
  const row = await env.DB!.prepare(
    "SELECT 1 AS ok FROM conversation_members WHERE conversation_uuid = ? AND account_uuid = ?",
  ).bind(conversation, account).first<{ ok: number }>();
  return Boolean(row);
}

export async function handleMessagingRequest(request: Request, url: URL, env: Env): Promise<Response | null> {
  if (!url.pathname.startsWith(API) || !["contacts", "conversations", "messages"].some(
    (part) => url.pathname.startsWith(API + part),
  )) return null;

  if (!originIsAllowed(request)) return json({ error: "origin_not_allowed", message: "Запрос отклонён политикой безопасности." }, 403);
  if (!env.DB) return json({ error: "database_not_configured" }, 503);
  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) return json({ error: "not_authenticated", message: "Войди в аккаунт." }, 401);

  const path = url.pathname.slice(API.length);
  if (path === "contacts/request") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJsonObject(request, 4096);
    if (!body || !validId(body.publicId)) return json({ error: "invalid_public_id" }, 400);

    let allowed: boolean;
    try {
      allowed = await consumeContactRequestRateLimit(request, env);
    } catch {
      return json({ error: "rate_limit_unavailable", message: "Поиск контактов временно недоступен." }, 503);
    }
    if (!allowed) {
      return json({
        error: "rate_limited",
        message: "Слишком много запросов на добавление контактов. Повтори попытку через минуту.",
      }, 429);
    }

    const target = await env.DB.prepare("SELECT account_uuid FROM accounts WHERE public_id = ?")
      .bind(body.publicId).first<{ account_uuid: string }>();
    if (!target) return json({ error: "account_not_found" }, 404);
    if (target.account_uuid === account.accountUuid) return json({ error: "self_contact" }, 400);
    const now = Date.now();
    await env.DB.prepare(`
      INSERT INTO contact_requests (requester_uuid, recipient_uuid, status, created_at, updated_at)
      VALUES (?, ?, 'pending', ?, ?)
      ON CONFLICT(requester_uuid, recipient_uuid) DO NOTHING
    `).bind(account.accountUuid, target.account_uuid, now, now).run();
    return json({ ok: true, status: "pending" }, 201);
  }

  if (path === "contacts/cancel" || path === "contacts/decline") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJsonObject(request, 4096);
    if (!body || !validId(body.publicId)) return json({ error: "invalid_public_id" }, 400);
    const peer = await env.DB.prepare("SELECT account_uuid FROM accounts WHERE public_id = ?")
      .bind(body.publicId).first<{ account_uuid: string }>();
    if (!peer) return json({ error: "account_not_found" }, 404);
    if (peer.account_uuid === account.accountUuid) return json({ error: "self_contact" }, 400);

    // A sender may cancel only their own outgoing request. A recipient may
    // decline only an incoming request. The pending predicate also makes the
    // operation safe against a concurrent accept/cancel/decline race.
    const requesterUuid = path === "contacts/cancel" ? account.accountUuid : peer.account_uuid;
    const recipientUuid = path === "contacts/cancel" ? peer.account_uuid : account.accountUuid;
    const removed = await env.DB.prepare(`
      DELETE FROM contact_requests
      WHERE requester_uuid = ? AND recipient_uuid = ? AND status = 'pending'
    `).bind(requesterUuid, recipientUuid).run();
    if (removed.meta.changes !== 1) return json({ error: "contact_request_not_found" }, 404);

    return json({
      ok: true,
      status: path === "contacts/cancel" ? "cancelled" : "declined",
    });
  }

  if (path === "contacts") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const rows = await env.DB.prepare(`
      SELECT cr.status, cr.created_at,
        a.public_id AS other_public_id, a.display_name AS other_display_name,
        CASE WHEN cr.requester_uuid = ? THEN 'outgoing' ELSE 'incoming' END AS direction
      FROM contact_requests cr
      JOIN accounts a ON a.account_uuid =
        CASE WHEN cr.requester_uuid = ? THEN cr.recipient_uuid ELSE cr.requester_uuid END
      WHERE (cr.requester_uuid = ? OR cr.recipient_uuid = ?)
      ORDER BY cr.created_at DESC LIMIT 200
    `).bind(account.accountUuid, account.accountUuid, account.accountUuid, account.accountUuid)
      .all<Record<string, unknown>>();
    return json({ contacts: rows.results });
  }

  if (path === "contacts/accept") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJsonObject(request, 4096);
    if (!body || typeof body.publicId !== "string") return json({ error: "invalid_request" }, 400);
    const requester = await env.DB.prepare("SELECT account_uuid FROM accounts WHERE public_id = ?")
      .bind(body.publicId).first<{ account_uuid: string }>();
    if (!requester) return json({ error: "account_not_found" }, 404);
    const now = Date.now();
    const directKey = [account.accountUuid, requester.account_uuid].sort().join(":");
    const conversationId = uuid();
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE contact_requests SET status = 'accepted', updated_at = ?
        WHERE requester_uuid = ? AND recipient_uuid = ? AND status = 'pending'
      `).bind(now, requester.account_uuid, account.accountUuid),
      env.DB.prepare(`
        INSERT INTO conversations (conversation_uuid, kind, direct_key, created_by, created_at)
        SELECT ?, 'direct', ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM contact_requests
          WHERE requester_uuid = ? AND recipient_uuid = ? AND status = 'accepted'
        )
        ON CONFLICT(direct_key) DO NOTHING
      `).bind(conversationId, directKey, account.accountUuid, now, requester.account_uuid, account.accountUuid),
    ]);
    if (results[0]?.meta.changes !== 1) return json({ error: "request_not_found" }, 404);
    const conv = await env.DB.prepare("SELECT conversation_uuid FROM conversations WHERE direct_key = ?")
      .bind(directKey).first<{ conversation_uuid: string }>();
    if (!conv) return json({ error: "conversation_create_failed" }, 500);
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO conversation_members (conversation_uuid, account_uuid, joined_at) VALUES (?, ?, ?)")
        .bind(conv.conversation_uuid, account.accountUuid, now),
      env.DB.prepare("INSERT OR IGNORE INTO conversation_members (conversation_uuid, account_uuid, joined_at) VALUES (?, ?, ?)")
        .bind(conv.conversation_uuid, requester.account_uuid, now),
    ]);
    return json({ ok: true, conversationId: conv.conversation_uuid });
  }

  if (path === "conversations") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const rows = await env.DB.prepare(`
      SELECT c.conversation_uuid, c.kind, c.created_at,
        other.public_id AS other_public_id, other.display_name AS other_display_name,
        (SELECT envelope_json FROM encrypted_messages m
          WHERE m.conversation_uuid = c.conversation_uuid
          ORDER BY m.created_at DESC LIMIT 1) AS latest_envelope,
        (SELECT created_at FROM encrypted_messages m
          WHERE m.conversation_uuid = c.conversation_uuid
          ORDER BY m.created_at DESC LIMIT 1) AS latest_message_at
      FROM conversation_members mine
      JOIN conversations c ON c.conversation_uuid = mine.conversation_uuid
      LEFT JOIN conversation_members theirs
        ON theirs.conversation_uuid = c.conversation_uuid AND theirs.account_uuid <> mine.account_uuid
      LEFT JOIN accounts other ON other.account_uuid = theirs.account_uuid
      WHERE mine.account_uuid = ?
      ORDER BY COALESCE(latest_message_at, c.created_at) DESC LIMIT 100
    `).bind(account.accountUuid).all<Record<string, unknown>>();
    return json({ conversations: rows.results });
  }

  const readMatch = path.match(/^conversations\/([0-9a-f-]+)\/read$/i);
  if (readMatch && validUuid(readMatch[1])) {
    const conversationId = readMatch[1];
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!(await member(env, conversationId, account.accountUuid))) return json({ error: "conversation_not_found" }, 404);
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("UPDATE conversation_members SET last_read_at = ? WHERE conversation_uuid = ? AND account_uuid = ?")
        .bind(now, conversationId, account.accountUuid),
      env.DB.prepare(`
        UPDATE message_receipts SET read_at = COALESCE(read_at, ?)
        WHERE account_uuid = ? AND message_uuid IN (
          SELECT message_uuid FROM encrypted_messages
          WHERE conversation_uuid = ? AND sender_uuid <> ? AND deleted_at IS NULL
        )
      `).bind(now, account.accountUuid, conversationId, account.accountUuid),
    ]);
    return json({ ok: true, readAt: now });
  }

  const messagesMatch = path.match(/^conversations\/([0-9a-f-]+)\/messages$/i);
  if (messagesMatch && validUuid(messagesMatch[1])) {
    const conversationId = messagesMatch[1];
    if (!(await member(env, conversationId, account.accountUuid))) return json({ error: "conversation_not_found" }, 404);
    if (request.method === "GET") {
      const before = Number(url.searchParams.get("before") ?? Date.now() + 1);
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));
      const cursor = Number.isFinite(before) ? before : Date.now() + 1;
      const rows = await env.DB.prepare(`
        SELECT message_uuid, client_message_id, envelope_json, created_at,
          CASE WHEN sender_uuid = ? THEN 1 ELSE 0 END AS sender_is_self,
          (SELECT COUNT(*) FROM message_receipts r
            WHERE r.message_uuid = encrypted_messages.message_uuid AND r.delivered_at IS NOT NULL
          ) AS delivered_count,
          (SELECT COUNT(*) FROM message_receipts r
            WHERE r.message_uuid = encrypted_messages.message_uuid AND r.read_at IS NOT NULL
          ) AS read_count
        FROM encrypted_messages
        WHERE conversation_uuid = ? AND created_at < ? AND deleted_at IS NULL
        ORDER BY created_at DESC LIMIT ?
      `).bind(account.accountUuid, conversationId, cursor, limit)
        .all<Record<string, unknown>>();
      await env.DB.prepare(`
        UPDATE message_receipts SET delivered_at = COALESCE(delivered_at, ?)
        WHERE account_uuid = ? AND message_uuid IN (
          SELECT message_uuid FROM encrypted_messages
          WHERE conversation_uuid = ? AND sender_uuid <> ? AND created_at < ?
          ORDER BY created_at DESC LIMIT ?
        )
      `).bind(Date.now(), account.accountUuid, conversationId, account.accountUuid, cursor, limit).run();
      return json({ messages: rows.results.reverse() });
    }
    if (request.method === "POST") {
      const body = await readJsonObject(request, 128 * 1024);
      if (!body || typeof body.clientMessageId !== "string" ||
        !/^[A-Za-z0-9_-]{16,80}$/.test(body.clientMessageId) ||
        !isEncryptedEnvelope(body.envelope)) return json({ error: "invalid_encrypted_message" }, 400);
      const messageId = uuid();
      const now = Date.now();
      try {
        await env.DB.batch([
          env.DB.prepare(`
            INSERT INTO encrypted_messages
              (message_uuid, conversation_uuid, sender_uuid, client_message_id, envelope_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `).bind(messageId, conversationId, account.accountUuid, body.clientMessageId,
            JSON.stringify(body.envelope), now),
          env.DB.prepare(`
            INSERT INTO message_receipts (message_uuid, account_uuid)
            SELECT ?, account_uuid FROM conversation_members
            WHERE conversation_uuid = ? AND account_uuid <> ?
          `).bind(messageId, conversationId, account.accountUuid),
        ]);
      } catch {
        return json({ error: "duplicate_or_invalid_message" }, 409);
      }
      return json({ ok: true, messageId, createdAt: now }, 201);
    }
    return json({ error: "method_not_allowed" }, 405);
  }

  return json({ error: "not_found" }, 404);
}
