import type { Env } from "./env.js";
import { originIsAllowed, resolveAuthenticatedAccount } from "./auth/handlers.js";
import { readJsonObject } from "./auth/validation.js";
import {
  decryptCloudMessage,
  getCloudMessageKeyId,
  isCloudMessageEnvelope,
} from "./cloud-message-crypto.js";
import { keyedDigest, randomToken, sha256Base64Url } from "./auth/encoding.js";
import { publishLiveEvent } from "./live-events.js";
import { sendMessagePushToAccounts } from "./push.js";

const API = "/api/v1/";
const MAX_PROFILE_AVATAR_BYTES = 256 * 1024;

function decodeProfileAvatar(value: unknown): Uint8Array | null {
  if (typeof value !== "string" ||
      value.length < 8 ||
      value.length > Math.ceil(MAX_PROFILE_AVATAR_BYTES / 3) * 4 ||
      value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return null;
  }
  let binary: string;
  try { binary = atob(value); } catch { return null; }
  if (binary.length < 4 || binary.length > MAX_PROFILE_AVATAR_BYTES) return null;
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  // The client re-encodes photos as JPEG. Only JPEG bytes are stored/served;
  // SVG and arbitrary active content are never accepted as profile avatars.
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 ||
      bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) {
    return null;
  }
  return bytes;
}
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

async function findAccountByPublicId(
  db: NonNullable<Env["DB"]>,
  publicId: string,
): Promise<{ account_uuid: string } | null> {
  // A retired SKY ID is no longer a public lookup key. Historical aliases remain
  // private MLS credential identities only, so existing group credentials keep working.
  return db.prepare(`
    SELECT account_uuid
    FROM accounts
    WHERE public_id = ?
      AND NOT EXISTS (
        SELECT 1 FROM admin_principals principal
        WHERE principal.opaque_user_identifier = accounts.account_uuid
      )
  `).bind(publicId).first<{ account_uuid: string }>();
}

const CONTACT_REQUEST_LIMIT = 20;
const RATE_LIMIT_WINDOW_MS = 60_000;

async function consumeContactRequestRateLimit(
  accountUuid: string,
  env: Env,
  action: "contact-request" | "contact-lookup" | "direct-chat" | "contact-block" = "contact-request",
): Promise<boolean> {
  if (!env.DB) throw new Error("contact_rate_limit_database_unavailable");
  // These endpoints require an authenticated account, so a stable account-scoped
  // bucket is more reliable than trusting proxy IP headers or a separate IP secret.
  const subjectHash = await sha256Base64Url("sky-contact-rate-limit-v1:" + accountUuid);
  const now = Date.now();
  const windowStart = Math.floor(now / RATE_LIMIT_WINDOW_MS) * RATE_LIMIT_WINDOW_MS;
  const result = await env.DB.prepare(`
    INSERT INTO auth_rate_limits (subject_hash, action, window_start, hits)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(subject_hash, action, window_start)
    DO UPDATE SET hits = auth_rate_limits.hits + 1
    WHERE auth_rate_limits.hits < ?
  `).bind(subjectHash, action, windowStart, CONTACT_REQUEST_LIMIT).run();

  // Housekeeping must never make an otherwise valid profile lookup unavailable.
  // Run it only once per hour and treat cleanup failures as non-fatal.
  if (windowStart % 3_600_000 === 0) {
    try {
      await env.DB.prepare(
        "DELETE FROM auth_rate_limits WHERE window_start < ?",
      ).bind(windowStart - 86_400_000).run();
    } catch {
      // A later request can retry cleanup; the rate-limit decision is already stored.
    }
  }

  return result.meta.changes === 1;
}

async function member(env: Env, conversation: string, account: string): Promise<boolean> {
  const row = await env.DB!.prepare(
    "SELECT 1 AS ok FROM conversation_members WHERE conversation_uuid = ? AND account_uuid = ?",
  ).bind(conversation, account).first<{ ok: number }>();
  return Boolean(row);
}

async function pendingGroupInvite(env: Env, conversation: string, account: string): Promise<boolean> {
  const row = await env.DB!.prepare(`
    SELECT 1 AS ok
    FROM conversation_group_pending_invites pending
    INNER JOIN conversations c
      ON c.conversation_uuid = pending.conversation_uuid
     AND c.kind = 'group'
    WHERE pending.conversation_uuid = ? AND pending.account_uuid = ?
    LIMIT 1
  `).bind(conversation, account).first<{ ok: number }>();
  return Boolean(row);
}

async function isContactPairBlocked(
  db: NonNullable<Env["DB"]>,
  firstAccountUuid: string,
  secondAccountUuid: string,
): Promise<boolean> {
  const row = await db.prepare(`
    SELECT 1 AS blocked
    FROM contact_requests
    WHERE status = 'blocked'
      AND (
        (requester_uuid = ? AND recipient_uuid = ?)
        OR (requester_uuid = ? AND recipient_uuid = ?)
      )
    LIMIT 1
  `).bind(firstAccountUuid, secondAccountUuid, secondAccountUuid, firstAccountUuid)
    .first<{ blocked: number }>();
  return Boolean(row);
}

async function isDirectConversationBlocked(
  db: NonNullable<Env["DB"]>,
  conversationId: string,
  accountUuid: string,
): Promise<boolean> {
  const peer = await db.prepare(`
    SELECT peer.account_uuid
    FROM conversations conversation
    JOIN conversation_members mine
      ON mine.conversation_uuid = conversation.conversation_uuid
     AND mine.account_uuid = ?
    JOIN conversation_members peer
      ON peer.conversation_uuid = conversation.conversation_uuid
     AND peer.account_uuid <> mine.account_uuid
    WHERE conversation.conversation_uuid = ? AND conversation.kind = 'direct'
    LIMIT 1
  `).bind(accountUuid, conversationId).first<{ account_uuid: string }>();
  return peer ? isContactPairBlocked(db, accountUuid, peer.account_uuid) : false;
}

async function groupAdminRolesAvailable(env: Env): Promise<boolean> {
  try {
    const row = await env.DB!.prepare(`
      SELECT 1 AS available
      FROM sqlite_master
      WHERE type = 'table' AND name = 'conversation_group_admins'
    `).first<{ available: number }>();
    return row?.available === 1;
  } catch {
    // When the Preview schema has not received migration 0018 yet, retain
    // creator-only group metadata controls and keep group rosters readable.
    return false;
  }
}

interface ExistingGroupCreation {
  created_by: string;
  group_name: string;
  created_by_device_uuid: string;
  has_invited_member: number | null;
  member_count: number;
  joined_account_count: number;
  pending_invite_count: number;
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
  if (path === "messages/crypto-config") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    if (!env.MESSAGE_ENCRYPTION_PUBLIC_KEY) {
      return json({ error: "message_encryption_unavailable" }, 503);
    }
    const keyId = await getCloudMessageKeyId(env.MESSAGE_ENCRYPTION_PUBLIC_KEY);
    return json({
      version: 1,
      algorithm: "RSA-OAEP-256+A256GCM",
      keyId,
      publicKey: env.MESSAGE_ENCRYPTION_PUBLIC_KEY,
    });
  }
  if (path === "contacts/me") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const profile = await env.DB.prepare(`
      SELECT account.public_id, account.display_name, account.is_verified,
        avatar.updated_at AS avatar_updated_at
      FROM accounts account
      LEFT JOIN account_profile_avatars avatar ON avatar.account_uuid = account.account_uuid
      WHERE account.account_uuid = ?
        AND NOT EXISTS (
          SELECT 1 FROM admin_principals principal
          WHERE principal.opaque_user_identifier = account.account_uuid
        )
      LIMIT 1
    `).bind(account.accountUuid).first<{
      public_id: string;
      display_name: string;
      is_verified: number | string;
      avatar_updated_at: number | string | null;
    }>();
    if (!profile) return json({ error: "account_not_found" }, 404);
    return json({
      profile: {
        publicId: profile.public_id,
        displayName: profile.display_name,
        verified: Number(profile.is_verified) === 1,
        avatarUpdatedAt: profile.avatar_updated_at === null ? null : Number(profile.avatar_updated_at),
        isContact: false,
        blockedByMe: false,
        blockedByThem: false,
        conversationId: null,
      },
    });
  }

  if (path === "contacts/avatar") {
    if (request.method === "GET") {
      const publicId = (url.searchParams.get("publicId") ?? "").trim();
      if (!validId(publicId)) return json({ error: "invalid_public_id" }, 400);
      const avatar = await env.DB.prepare(`
        SELECT avatar.image_data, avatar.byte_size, avatar.updated_at
        FROM account_profile_avatars avatar
        INNER JOIN accounts account ON account.account_uuid = avatar.account_uuid
        WHERE account.public_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM admin_principals principal
            WHERE principal.opaque_user_identifier = account.account_uuid
          )
        LIMIT 1
      `).bind(publicId).first<{
        image_data: Uint8Array | ArrayBuffer;
        byte_size: number;
        updated_at: number;
      }>();
      if (!avatar) return new Response(null, { status: 404, headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
      } });
      const bytes = avatar.image_data instanceof ArrayBuffer
        ? avatar.image_data
        : avatar.image_data.buffer.slice(
          avatar.image_data.byteOffset,
          avatar.image_data.byteOffset + avatar.image_data.byteLength,
        ) as ArrayBuffer;
      if (avatar.byte_size !== avatar.image_data.byteLength ||
          avatar.byte_size < 4 || avatar.byte_size > MAX_PROFILE_AVATAR_BYTES) {
        return new Response(null, { status: 404, headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        } });
      }
      return new Response(bytes, { status: 200, headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(avatar.byte_size),
        "Cache-Control": "private, max-age=300",
        "ETag": "\"sky-avatar-" + String(avatar.updated_at) + "\"",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
      } });
    }
    if (request.method === "PUT") {
      const body = await readJsonObject(request, 360_000);
      if (!body || Object.keys(body).length !== 1) {
        return json({ error: "invalid_avatar", message: "Выбери изображение JPEG и повтори загрузку." }, 400);
      }
      const bytes = decodeProfileAvatar(body.imageBase64);
      if (!bytes) {
        return json({ error: "invalid_avatar", message: "Не удалось обработать фото. Выбери другое изображение." }, 400);
      }
      const updatedAt = Date.now();
      try {
        await env.DB.prepare(`
          INSERT INTO account_profile_avatars (account_uuid, image_data, byte_size, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(account_uuid) DO UPDATE SET
            image_data = excluded.image_data,
            byte_size = excluded.byte_size,
            updated_at = excluded.updated_at
        `).bind(account.accountUuid, bytes, bytes.byteLength, updatedAt).run();
      } catch {
        return json({ error: "avatar_storage_unavailable", message: "Хранилище аватаров пока недоступно. Повтори попытку позже." }, 503);
      }
      return json({ ok: true, avatarUpdatedAt: updatedAt });
    }
    if (request.method === "DELETE") {
      try {
        await env.DB.prepare(
          "DELETE FROM account_profile_avatars WHERE account_uuid = ?",
        ).bind(account.accountUuid).run();
      } catch {
        return json({ error: "avatar_storage_unavailable", message: "Не удалось удалить аватар. Повтори попытку позже." }, 503);
      }
      return json({ ok: true });
    }
    return json({ error: "method_not_allowed" }, 405);
  }

  if (path === "contacts/profile") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const publicId = (url.searchParams.get("publicId") ?? "").trim();
    if (!validId(publicId)) return json({ error: "invalid_public_id" }, 400);
    let allowed: boolean;
    try {
      allowed = await consumeContactRequestRateLimit(account.accountUuid, env, "contact-lookup");
    } catch {
      return json({ error: "rate_limit_unavailable", message: "Поиск пользователей временно недоступен." }, 503);
    }
    if (!allowed) {
      return json({ error: "rate_limited", message: "Слишком много поисков. Повтори попытку через минуту." }, 429);
    }
    const profile = await env.DB.prepare(`
      SELECT accounts.account_uuid, accounts.public_id, accounts.display_name,
        accounts.is_verified, avatar.updated_at AS avatar_updated_at
      FROM accounts
      LEFT JOIN account_profile_avatars avatar
        ON avatar.account_uuid = accounts.account_uuid
      WHERE accounts.public_id = ?
        AND NOT EXISTS (
          SELECT 1 FROM admin_principals principal
          WHERE principal.opaque_user_identifier = accounts.account_uuid
        )
      LIMIT 1
    `).bind(publicId).first<{
      account_uuid: string;
      public_id: string;
      display_name: string;
      is_verified: number | string;
      avatar_updated_at: number | string | null;
    }>();
    if (!profile) return json({ error: "account_not_found", message: "Пользователь с таким SKY ID не найден." }, 404);
    if (profile.account_uuid === account.accountUuid) {
      return json({ error: "self_contact", message: "Это твой собственный SKY ID." }, 400);
    }
    const relation = await env.DB.prepare(`
      SELECT
        EXISTS(
          SELECT 1 FROM contact_requests
          WHERE requester_uuid = ? AND recipient_uuid = ? AND status = 'blocked'
        ) AS blocked_by_me,
        EXISTS(
          SELECT 1 FROM contact_requests
          WHERE requester_uuid = ? AND recipient_uuid = ? AND status = 'blocked'
        ) AS blocked_by_them,
        EXISTS(
          SELECT 1 FROM contact_requests
          WHERE status = 'accepted'
            AND (
              (requester_uuid = ? AND recipient_uuid = ?)
              OR (requester_uuid = ? AND recipient_uuid = ?)
            )
        ) AS is_contact
    `).bind(
      account.accountUuid, profile.account_uuid,
      profile.account_uuid, account.accountUuid,
      account.accountUuid, profile.account_uuid,
      profile.account_uuid, account.accountUuid,
    ).first<{ blocked_by_me: number; blocked_by_them: number; is_contact: number }>();
    const existing = await env.DB.prepare(`
      SELECT conversation.conversation_uuid
      FROM conversations conversation
      JOIN conversation_members mine
        ON mine.conversation_uuid = conversation.conversation_uuid
       AND mine.account_uuid = ?
      JOIN conversation_members peer
        ON peer.conversation_uuid = conversation.conversation_uuid
       AND peer.account_uuid = ?
      WHERE conversation.kind = 'direct'
      LIMIT 1
    `).bind(account.accountUuid, profile.account_uuid)
      .first<{ conversation_uuid: string }>();

    // This is the complete public profile contract. Phone numbers, login names,
    // recovery data and private profile envelopes are never included here.
    return json({
      profile: {
        publicId: profile.public_id,
        displayName: profile.display_name,
        verified: Number(profile.is_verified) === 1,
        avatarUpdatedAt: profile.avatar_updated_at === null ? null : Number(profile.avatar_updated_at),
        isContact: relation?.is_contact === 1,
        blockedByMe: relation?.blocked_by_me === 1,
        blockedByThem: relation?.blocked_by_them === 1,
        conversationId: existing?.conversation_uuid ?? null,
      },
    });
  }

  if (path === "contacts/open") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJsonObject(request, 4096);
    if (!body || !validId(body.publicId)) return json({ error: "invalid_public_id" }, 400);
    let allowed: boolean;
    try {
      allowed = await consumeContactRequestRateLimit(account.accountUuid, env, "direct-chat");
    } catch {
      return json({ error: "rate_limit_unavailable", message: "Создание переписки временно недоступно." }, 503);
    }
    if (!allowed) {
      return json({ error: "rate_limited", message: "Слишком много новых переписок. Повтори попытку через минуту." }, 429);
    }
    const target = await env.DB.prepare(`
      SELECT account_uuid, public_id, display_name
      FROM accounts
      WHERE public_id = ?
        AND NOT EXISTS (
          SELECT 1 FROM admin_principals principal
          WHERE principal.opaque_user_identifier = accounts.account_uuid
        )
      LIMIT 1
    `).bind(body.publicId).first<{
      account_uuid: string;
      public_id: string;
      display_name: string;
    }>();
    if (!target) return json({ error: "account_not_found", message: "Пользователь с таким SKY ID не найден." }, 404);
    if (target.account_uuid === account.accountUuid) {
      return json({ error: "self_contact", message: "Нельзя открыть переписку с самим собой." }, 400);
    }
    if (await isContactPairBlocked(env.DB, account.accountUuid, target.account_uuid)) {
      return json({ error: "contact_blocked", message: "Нельзя начать переписку: один из пользователей заблокировал другого." }, 403);
    }

    const now = Date.now();
    const directKey = [account.accountUuid, target.account_uuid].sort().join(":");
    const conversationId = uuid();
    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO conversations (conversation_uuid, kind, direct_key, created_by, created_at)
        VALUES (?, 'direct', ?, ?, ?)
        ON CONFLICT(direct_key) DO NOTHING
      `).bind(conversationId, directKey, account.accountUuid, now),
      env.DB.prepare(`
        UPDATE contact_requests SET status = 'accepted', updated_at = ?
        WHERE status = 'pending'
          AND (
            (requester_uuid = ? AND recipient_uuid = ?)
            OR (requester_uuid = ? AND recipient_uuid = ?)
          )
      `).bind(
        now, account.accountUuid, target.account_uuid,
        target.account_uuid, account.accountUuid,
      ),
      env.DB.prepare(`
        INSERT INTO contact_requests (requester_uuid, recipient_uuid, status, created_at, updated_at)
        SELECT ?, ?, 'accepted', ?, ?
        WHERE NOT EXISTS (
          SELECT 1 FROM contact_requests
          WHERE status = 'blocked'
            AND (
              (requester_uuid = ? AND recipient_uuid = ?)
              OR (requester_uuid = ? AND recipient_uuid = ?)
            )
        )
          AND NOT EXISTS (
            SELECT 1 FROM contact_requests
            WHERE status = 'accepted'
              AND (
                (requester_uuid = ? AND recipient_uuid = ?)
                OR (requester_uuid = ? AND recipient_uuid = ?)
              )
          )
        ON CONFLICT(requester_uuid, recipient_uuid) DO NOTHING
      `).bind(
        account.accountUuid, target.account_uuid, now, now,
        account.accountUuid, target.account_uuid,
        target.account_uuid, account.accountUuid,
        account.accountUuid, target.account_uuid,
        target.account_uuid, account.accountUuid,
      ),
      env.DB.prepare(`
        INSERT OR IGNORE INTO conversation_members (conversation_uuid, account_uuid, joined_at)
        SELECT conversation_uuid, ?, ?
        FROM conversations
        WHERE direct_key = ?
          AND NOT EXISTS (
            SELECT 1 FROM contact_requests
            WHERE status = 'blocked'
              AND (
                (requester_uuid = ? AND recipient_uuid = ?)
                OR (requester_uuid = ? AND recipient_uuid = ?)
              )
          )
      `).bind(
        account.accountUuid, now, directKey,
        account.accountUuid, target.account_uuid,
        target.account_uuid, account.accountUuid,
      ),
      env.DB.prepare(`
        INSERT OR IGNORE INTO conversation_members (conversation_uuid, account_uuid, joined_at)
        SELECT conversation_uuid, ?, ?
        FROM conversations
        WHERE direct_key = ?
          AND NOT EXISTS (
            SELECT 1 FROM contact_requests
            WHERE status = 'blocked'
              AND (
                (requester_uuid = ? AND recipient_uuid = ?)
                OR (requester_uuid = ? AND recipient_uuid = ?)
              )
          )
      `).bind(
        target.account_uuid, now, directKey,
        account.accountUuid, target.account_uuid,
        target.account_uuid, account.accountUuid,
      ),
    ]);

    if (await isContactPairBlocked(env.DB, account.accountUuid, target.account_uuid)) {
      return json({ error: "contact_blocked", message: "Пользователь заблокировал переписку." }, 403);
    }
    const conversation = await env.DB.prepare(
      "SELECT conversation_uuid FROM conversations WHERE direct_key = ?",
    ).bind(directKey).first<{ conversation_uuid: string }>();
    if (!conversation) return json({ error: "conversation_create_failed" }, 500);

    await publishLiveEvent(env, [target.account_uuid, account.accountUuid], {
      type: "conversation.changed",
      conversationId: conversation.conversation_uuid,
      createdAt: now,
    });
    return json({
      ok: true,
      conversationId: conversation.conversation_uuid,
      profile: { publicId: target.public_id, displayName: target.display_name },
    }, 201);
  }

  if (path === "contacts/block" || path === "contacts/unblock" || path === "contacts/delete") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJsonObject(request, 4096);
    if (!body || !validId(body.publicId)) return json({ error: "invalid_public_id" }, 400);
    const target = await findAccountByPublicId(env.DB, body.publicId);
    if (!target) return json({ error: "account_not_found", message: "Пользователь не найден." }, 404);
    if (target.account_uuid === account.accountUuid) return json({ error: "self_contact" }, 400);

    if (path === "contacts/block") {
      let allowed: boolean;
      try {
        allowed = await consumeContactRequestRateLimit(account.accountUuid, env, "contact-block");
      } catch {
        return json({ error: "rate_limit_unavailable", message: "Блокировка временно недоступна." }, 503);
      }
      if (!allowed) return json({ error: "rate_limited", message: "Слишком много действий. Повтори позже." }, 429);
      const now = Date.now();
      await env.DB.prepare(`
        INSERT INTO contact_requests (requester_uuid, recipient_uuid, status, created_at, updated_at)
        VALUES (?, ?, 'blocked', ?, ?)
        ON CONFLICT(requester_uuid, recipient_uuid)
        DO UPDATE SET status = 'blocked', updated_at = excluded.updated_at
      `).bind(account.accountUuid, target.account_uuid, now, now).run();
    } else if (path === "contacts/unblock") {
      await env.DB.prepare(`
        DELETE FROM contact_requests
        WHERE requester_uuid = ? AND recipient_uuid = ? AND status = 'blocked'
      `).bind(account.accountUuid, target.account_uuid).run();
    } else {
      // Removing a contact does not erase the conversation or its encrypted history.
      // A block is a separate choice and is therefore deliberately preserved.
      await env.DB.prepare(`
        DELETE FROM contact_requests
        WHERE status <> 'blocked'
          AND (
            (requester_uuid = ? AND recipient_uuid = ?)
            OR (requester_uuid = ? AND recipient_uuid = ?)
          )
      `).bind(
        account.accountUuid, target.account_uuid,
        target.account_uuid, account.accountUuid,
      ).run();
    }

    await publishLiveEvent(env, [target.account_uuid, account.accountUuid], {
      type: "conversation.changed",
      conversationId: null,
      createdAt: Date.now(),
    });
    return json({
      ok: true,
      blocked: path === "contacts/block"
        ? true
        : path === "contacts/unblock"
          ? false
          : undefined,
      deleted: path === "contacts/delete",
    });
  }

  if (path === "contacts/request") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJsonObject(request, 4096);
    if (!body || !validId(body.publicId)) return json({ error: "invalid_public_id" }, 400);

    let allowed: boolean;
    try {
      allowed = await consumeContactRequestRateLimit(account.accountUuid, env);
    } catch {
      return json({ error: "rate_limit_unavailable", message: "Поиск контактов временно недоступен." }, 503);
    }
    if (!allowed) {
      return json({
        error: "rate_limited",
        message: "Слишком много запросов на добавление контактов. Повтори попытку через минуту.",
      }, 429);
    }

    const target = await findAccountByPublicId(env.DB, body.publicId);
    if (!target) return json({ error: "account_not_found" }, 404);
    if (target.account_uuid === account.accountUuid) return json({ error: "self_contact" }, 400);
    if (await isContactPairBlocked(env.DB, account.accountUuid, target.account_uuid)) {
      return json({ error: "contact_blocked", message: "Нельзя отправить запрос: один из пользователей заблокировал другого." }, 403);
    }
    const now = Date.now();
    await env.DB.prepare(`
      INSERT INTO contact_requests (requester_uuid, recipient_uuid, status, created_at, updated_at)
      VALUES (?, ?, 'pending', ?, ?)
      ON CONFLICT(requester_uuid, recipient_uuid) DO NOTHING
    `).bind(account.accountUuid, target.account_uuid, now, now).run();
    await publishLiveEvent(env, [target.account_uuid], {
      type: "conversation.changed",
      conversationId: null,
      createdAt: now,
    });
    return json({ ok: true, status: "pending" }, 201);
  }

  if (path === "contacts/cancel" || path === "contacts/decline") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJsonObject(request, 4096);
    if (!body || !validId(body.publicId)) return json({ error: "invalid_public_id" }, 400);
    const peer = await findAccountByPublicId(env.DB, body.publicId);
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
    await publishLiveEvent(env, [peer.account_uuid], {
      type: "conversation.changed",
      conversationId: null,
      createdAt: Date.now(),
    });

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
        a.is_verified AS other_verified, avatar.updated_at AS other_avatar_updated_at,
        CASE WHEN cr.requester_uuid = ? THEN 'outgoing' ELSE 'incoming' END AS direction
      FROM contact_requests cr
      JOIN accounts a ON a.account_uuid =
        CASE WHEN cr.requester_uuid = ? THEN cr.recipient_uuid ELSE cr.requester_uuid END
      LEFT JOIN account_profile_avatars avatar ON avatar.account_uuid = a.account_uuid
      WHERE NOT EXISTS (
        SELECT 1 FROM admin_principals principal
        WHERE principal.opaque_user_identifier = a.account_uuid
      )
        AND (cr.requester_uuid = ? OR cr.recipient_uuid = ?)
      ORDER BY cr.created_at DESC LIMIT 200
    `).bind(account.accountUuid, account.accountUuid, account.accountUuid, account.accountUuid)
      .all<Record<string, unknown>>();
    return json({ contacts: rows.results });
  }

  if (path === "contacts/accept") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJsonObject(request, 4096);
    if (!body || typeof body.publicId !== "string") return json({ error: "invalid_request" }, 400);
    const requester = await findAccountByPublicId(env.DB, body.publicId);
    if (!requester) return json({ error: "account_not_found" }, 404);
    if (await isContactPairBlocked(env.DB, account.accountUuid, requester.account_uuid)) {
      return json({ error: "contact_blocked", message: "Этот пользователь заблокирован." }, 403);
    }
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
    await publishLiveEvent(env, [requester.account_uuid], {
      type: "conversation.changed",
      conversationId: conv.conversation_uuid,
      createdAt: now,
    });
    return json({ ok: true, conversationId: conv.conversation_uuid });
  }

  if (path === "conversations/groups") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJsonObject(request, 4096);
    if (!body || !validUuid(body.conversationId) || !validId(body.memberPublicId) ||
        typeof body.groupName !== "string") {
      return json({ error: "invalid_group_request" }, 400);
    }

    const groupName = body.groupName.trim();
    const groupNameLength = Array.from(groupName).length;
    if (groupNameLength < 1 || groupNameLength > 64) {
      return json({ error: "invalid_group_name" }, 400);
    }
    if (body.memberPublicId === account.publicId) {
      return json({ error: "group_cannot_invite_self" }, 400);
    }
    if (!account.deviceId) {
      return json({ error: "registered_device_required" }, 409);
    }

    const conversationId = body.conversationId.toLowerCase();
    const invitee = await findAccountByPublicId(env.DB, body.memberPublicId);
    if (!invitee) return json({ error: "group_invitee_not_found" }, 404);
    if (invitee.account_uuid === account.accountUuid) {
      return json({ error: "group_cannot_invite_self" }, 400);
    }

    const findExistingGroup = () => env.DB!.prepare(`
      SELECT c.created_by, g.group_name, g.created_by_device_uuid,
        (SELECT 1 FROM conversation_members invited
          WHERE invited.conversation_uuid = c.conversation_uuid
            AND invited.account_uuid = ?) AS has_invited_member,
        (SELECT COUNT(*) FROM conversation_members members
          WHERE members.conversation_uuid = c.conversation_uuid) AS member_count,
        (SELECT COUNT(DISTINCT devices.account_uuid) FROM conversation_group_devices devices
          WHERE devices.conversation_uuid = c.conversation_uuid) AS joined_account_count,
        (SELECT COUNT(*) FROM conversation_group_pending_invites pending
          WHERE pending.conversation_uuid = c.conversation_uuid) AS pending_invite_count
      FROM conversations c
      INNER JOIN conversation_groups g ON g.conversation_uuid = c.conversation_uuid
      WHERE c.conversation_uuid = ? AND c.kind = 'group'
    `).bind(invitee.account_uuid, conversationId).first<ExistingGroupCreation>();

    const matchesExisting = (existing: ExistingGroupCreation | null): existing is ExistingGroupCreation =>
      Boolean(existing &&
        existing.created_by === account.accountUuid &&
        existing.group_name === groupName &&
        existing.created_by_device_uuid === account.deviceId &&
        existing.has_invited_member === 1);

    const groupResult = (existing: ExistingGroupCreation, duplicate: boolean) => ({
      ok: true,
      conversationId,
      groupName: existing.group_name,
      creatorDeviceId: existing.created_by_device_uuid,
      memberCount: existing.member_count,
      joinedAccountCount: existing.joined_account_count,
      pendingInviteCount: existing.pending_invite_count,
      duplicate,
    });

    let existing: ExistingGroupCreation | null;
    try {
      existing = await findExistingGroup();
    } catch {
      // Migrations 0014/0015 must be present before group creation is enabled.
      return json({ error: "group_schema_not_ready" }, 503);
    }
    if (existing) {
      if (!matchesExisting(existing)) return json({ error: "group_conversation_id_conflict" }, 409);
      await publishLiveEvent(env, [invitee.account_uuid], {
        type: "conversation.changed",
        conversationId,
        createdAt: Date.now(),
      });
      return json(groupResult(existing, true));
    }

    const usedConversationId = await env.DB.prepare(
      "SELECT kind FROM conversations WHERE conversation_uuid = ?",
    ).bind(conversationId).first<{ kind: string }>();
    if (usedConversationId) return json({ error: "group_conversation_id_conflict" }, 409);

    const activeDevice = await env.DB.prepare(`
      SELECT 1 AS ok FROM account_devices
      WHERE device_uuid = ? AND account_uuid = ? AND revoked_at IS NULL
    `).bind(account.deviceId, account.accountUuid).first<{ ok: number }>();
    if (!activeDevice) return json({ error: "registered_device_required" }, 409);

    const acceptedContact = await env.DB.prepare(`
      SELECT 1 AS ok FROM contact_requests
      WHERE status = 'accepted'
        AND (
          (requester_uuid = ? AND recipient_uuid = ?)
          OR (requester_uuid = ? AND recipient_uuid = ?)
        )
      LIMIT 1
    `).bind(
      account.accountUuid, invitee.account_uuid,
      invitee.account_uuid, account.accountUuid,
    ).first<{ ok: number }>();
    if (!acceptedContact) return json({ error: "group_invitee_not_accepted_contact" }, 409);

    const now = Date.now();
    try {
      // D1 batch keeps the conversation, account-level invitation, exact creator
      // device membership and serialized pending invite in one transaction.
      await env.DB.batch([
        env.DB.prepare(`
          INSERT INTO conversations
            (conversation_uuid, kind, direct_key, created_by, created_at)
          SELECT ?, 'group', NULL, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM contact_requests
            WHERE status = 'accepted'
              AND (
                (requester_uuid = ? AND recipient_uuid = ?)
                OR (requester_uuid = ? AND recipient_uuid = ?)
              )
          )
          AND EXISTS (
            SELECT 1 FROM account_devices
            WHERE device_uuid = ? AND account_uuid = ? AND revoked_at IS NULL
          )
        `).bind(
          conversationId, account.accountUuid, now,
          account.accountUuid, invitee.account_uuid,
          invitee.account_uuid, account.accountUuid,
          account.deviceId, account.accountUuid,
        ),
        env.DB.prepare(`
          INSERT INTO conversation_members (conversation_uuid, account_uuid, joined_at)
          SELECT ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM conversations
            WHERE conversation_uuid = ? AND kind = 'group' AND created_by = ?
          )
        `).bind(
          conversationId, account.accountUuid, now,
          conversationId, account.accountUuid,
        ),
        env.DB.prepare(`
          INSERT INTO conversation_members (conversation_uuid, account_uuid, joined_at)
          SELECT ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM conversations
            WHERE conversation_uuid = ? AND kind = 'group' AND created_by = ?
          )
          AND EXISTS (
            SELECT 1 FROM contact_requests
            WHERE status = 'accepted'
              AND (
                (requester_uuid = ? AND recipient_uuid = ?)
                OR (requester_uuid = ? AND recipient_uuid = ?)
              )
          )
        `).bind(
          conversationId, invitee.account_uuid, now,
          conversationId, account.accountUuid,
          account.accountUuid, invitee.account_uuid,
          invitee.account_uuid, account.accountUuid,
        ),
        env.DB.prepare(`
          INSERT INTO conversation_groups
            (conversation_uuid, group_name, created_by_device_uuid, created_at)
          SELECT ?, ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM conversations
            WHERE conversation_uuid = ? AND kind = 'group' AND created_by = ?
          )
        `).bind(
          conversationId, groupName, account.deviceId, now,
          conversationId, account.accountUuid,
        ),
        env.DB.prepare(`
          INSERT INTO conversation_group_devices
            (conversation_uuid, account_uuid, device_uuid, joined_at)
          SELECT ?, ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM conversation_groups
            WHERE conversation_uuid = ? AND created_by_device_uuid = ?
          )
        `).bind(
          conversationId, account.accountUuid, account.deviceId, now,
          conversationId, account.deviceId,
        ),
        env.DB.prepare(`
          INSERT INTO conversation_group_pending_invites
            (conversation_uuid, account_uuid, created_at)
          SELECT ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM conversation_members
            WHERE conversation_uuid = ? AND account_uuid = ?
          )
        `).bind(
          conversationId, invitee.account_uuid, now,
          conversationId, invitee.account_uuid,
        ),
      ]);
    } catch {
      let raced: ExistingGroupCreation | null = null;
      let idWasUsed = false;
      try {
        raced = await findExistingGroup();
        idWasUsed = Boolean(await env.DB.prepare(
          "SELECT 1 AS ok FROM conversations WHERE conversation_uuid = ?",
        ).bind(conversationId).first<{ ok: number }>());
      } catch {
        return json({ error: "group_creation_unavailable" }, 503);
      }
      if (raced) {
        return matchesExisting(raced)
          ? json(groupResult(raced, true))
          : json({ error: "group_conversation_id_conflict" }, 409);
      }
      if (idWasUsed) return json({ error: "group_conversation_id_conflict" }, 409);
      return json({ error: "group_creation_unavailable" }, 503);
    }

    const created = await findExistingGroup();
    if (!created || !matchesExisting(created) ||
        created.member_count !== 2 ||
        created.joined_account_count !== 1 ||
        created.pending_invite_count !== 1) {
      return json({ error: "group_creation_incomplete" }, 503);
    }
    await publishLiveEvent(env, [invitee.account_uuid], {
      type: "conversation.changed",
      conversationId,
      createdAt: now,
    });
    return json(groupResult(created, false), 201);
  }


  if (path === "conversations/invite-links/redeem") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!account.deviceId) {
      return json({ error: "registered_device_required", message: "Подтверди устройство, чтобы отправить запрос на вступление." }, 409);
    }
    const body = await readJsonObject(request, 4096);
    if (!body || Object.keys(body).length !== 1 ||
        typeof body.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.token)) {
      return json({ error: "invalid_group_invite_token", message: "Ссылка-приглашение выглядит некорректно." }, 400);
    }
    if (!env.AUTH_INDEX_SECRET) {
      return json({ error: "group_invite_unavailable", message: "Приглашения по ссылке временно недоступны." }, 503);
    }
    const tokenDigest = await keyedDigest(env.AUTH_INDEX_SECRET, "sky-group-invite-link-v1", body.token);
    const now = Date.now();
    const link = await env.DB.prepare(`
      SELECT link.invite_link_uuid, link.conversation_uuid, group_info.group_name
      FROM conversation_group_invite_links link
      INNER JOIN conversation_groups group_info
        ON group_info.conversation_uuid = link.conversation_uuid
      WHERE link.token_digest = ?
        AND link.revoked_at IS NULL
        AND link.expires_at > ?
        AND link.uses_count < link.max_uses
        AND EXISTS (
          SELECT 1
          FROM conversations c
          INNER JOIN conversation_groups group_info
            ON group_info.conversation_uuid = c.conversation_uuid
          INNER JOIN conversation_group_devices creator_joined
            ON creator_joined.conversation_uuid = c.conversation_uuid
           AND creator_joined.account_uuid = c.created_by
           AND creator_joined.device_uuid = group_info.created_by_device_uuid
          INNER JOIN account_devices creator_device
            ON creator_device.device_uuid = link.created_by_device_uuid
           AND creator_device.account_uuid = link.created_by_account_uuid
           AND creator_device.revoked_at IS NULL
          WHERE c.conversation_uuid = link.conversation_uuid
            AND c.created_by = link.created_by_account_uuid
            AND group_info.created_by_device_uuid = link.created_by_device_uuid
        )
      LIMIT 1
    `).bind(tokenDigest, now).first<{
      invite_link_uuid: string;
      conversation_uuid: string;
      group_name: string;
    }>();
    if (!link) {
      return json({ error: "group_invite_expired_or_revoked", message: "Ссылка-приглашение недействительна, отозвана или больше не принимает запросы." }, 410);
    }
    if (await member(env, link.conversation_uuid, account.accountUuid)) {
      return json({ error: "group_already_member", message: "Ты уже состоишь в этой группе." }, 409);
    }
    const existingRequest = await env.DB.prepare(`
      SELECT request_uuid
      FROM conversation_group_join_requests
      WHERE conversation_uuid = ? AND account_uuid = ? AND status = 'pending'
      LIMIT 1
    `).bind(link.conversation_uuid, account.accountUuid).first<{ request_uuid: string }>();
    if (existingRequest) {
      return json({
        ok: true,
        conversationId: link.conversation_uuid,
        groupName: link.group_name,
        requestId: existingRequest.request_uuid,
        status: "pending",
        duplicate: true,
      });
    }

    const requestId = uuid();
    let results: Array<{ meta: { changes: number } }>;
    try {
      results = await env.DB.batch([
        env.DB.prepare(`
          INSERT INTO conversation_group_join_requests
            (request_uuid, conversation_uuid, account_uuid, invite_link_uuid, status, created_at, updated_at)
          SELECT ?, link.conversation_uuid, ?, link.invite_link_uuid, 'pending', ?, ?
          FROM conversation_group_invite_links link
          WHERE link.invite_link_uuid = ?
            AND link.token_digest = ?
            AND link.revoked_at IS NULL
            AND link.expires_at > ?
            AND link.uses_count < link.max_uses
            AND NOT EXISTS (
              SELECT 1 FROM conversation_members member
              WHERE member.conversation_uuid = link.conversation_uuid
                AND member.account_uuid = ?
            )
            AND NOT EXISTS (
              SELECT 1 FROM conversation_group_join_requests pending
              WHERE pending.conversation_uuid = link.conversation_uuid
                AND pending.account_uuid = ? AND pending.status = 'pending'
            )
        `).bind(
          requestId, account.accountUuid, now, now,
          link.invite_link_uuid, tokenDigest, now,
          account.accountUuid, account.accountUuid,
        ),
        env.DB.prepare(`
          UPDATE conversation_group_invite_links
          SET uses_count = uses_count + 1
          WHERE invite_link_uuid = ?
            AND token_digest = ?
            AND revoked_at IS NULL
            AND expires_at > ?
            AND uses_count < max_uses
            AND EXISTS (
              SELECT 1 FROM conversation_group_join_requests request
              WHERE request.request_uuid = ?
                AND request.invite_link_uuid = conversation_group_invite_links.invite_link_uuid
                AND request.status = 'pending'
            )
        `).bind(link.invite_link_uuid, tokenDigest, now, requestId),
      ]);
    } catch {
      return json({ error: "group_join_request_failed", message: "Не удалось отправить запрос. Обнови страницу и попробуй снова." }, 503);
    }
    if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
      return json({ error: "group_invite_expired_or_revoked", message: "Ссылка больше не принимает запросы. Попроси создателя отправить новую." }, 410);
    }

    const recipients = await env.DB.prepare(
      "SELECT account_uuid FROM conversation_members WHERE conversation_uuid = ?",
    ).bind(link.conversation_uuid).all<{ account_uuid: string }>();
    await publishLiveEvent(env, recipients.results.map((row) => row.account_uuid), {
      type: "conversation.changed",
      conversationId: link.conversation_uuid,
      createdAt: now,
    });
    return json({
      ok: true,
      conversationId: link.conversation_uuid,
      groupName: link.group_name,
      requestId,
      status: "pending",
      duplicate: false,
    }, 201);
  }

  const groupInviteLinksMatch = path.match(/^conversations\/([0-9a-f-]+)\/invite-links$/i);
  if (groupInviteLinksMatch && validUuid(groupInviteLinksMatch[1])) {
    const conversationId = groupInviteLinksMatch[1].toLowerCase();
    if (!account.deviceId) {
      return json({ error: "registered_device_required", message: "Сначала подтверди это устройство." }, 409);
    }
    const creator = await env.DB.prepare(`
      SELECT 1 AS ok
      FROM conversations c
      INNER JOIN conversation_groups group_info
        ON group_info.conversation_uuid = c.conversation_uuid
      INNER JOIN conversation_group_devices joined
        ON joined.conversation_uuid = c.conversation_uuid
       AND joined.account_uuid = c.created_by
       AND joined.device_uuid = group_info.created_by_device_uuid
      INNER JOIN account_devices device
        ON device.device_uuid = group_info.created_by_device_uuid
       AND device.account_uuid = c.created_by
       AND device.revoked_at IS NULL
      WHERE c.conversation_uuid = ? AND c.kind = 'group'
        AND c.created_by = ? AND group_info.created_by_device_uuid = ?
    `).bind(conversationId, account.accountUuid, account.deviceId).first<{ ok: number }>();
    if (!creator) {
      return json({ error: "group_creator_device_required", message: "Управлять ссылками может только исходное активное устройство создателя группы." }, 403);
    }
    if (request.method === "GET") {
      const current = await env.DB.prepare(`
        SELECT invite_link_uuid, created_at, expires_at, uses_count, max_uses
        FROM conversation_group_invite_links
        WHERE conversation_uuid = ? AND revoked_at IS NULL AND expires_at > ?
        ORDER BY created_at DESC
        LIMIT 1
      `).bind(conversationId, Date.now()).first<{
        invite_link_uuid: string;
        created_at: number;
        expires_at: number;
        uses_count: number;
        max_uses: number;
      }>();
      return json({ ok: true, link: current ?? null });
    }
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJsonObject(request, 4096);
    const expiresInHours = body?.expiresInHours;
    if (!body || Object.keys(body).length !== 1 ||
        (expiresInHours !== 24 && expiresInHours !== 168 && expiresInHours !== 720)) {
      return json({ error: "invalid_group_invite_expiry", message: "Выбери срок действия ссылки: 24 часа, 7 или 30 дней." }, 400);
    }
    if (!env.AUTH_INDEX_SECRET) {
      return json({ error: "group_invite_unavailable", message: "Приглашения по ссылке временно недоступны." }, 503);
    }
    const now = Date.now();
    const expiryHours = expiresInHours as 24 | 168 | 720;
    const expiresAt = now + expiryHours * 60 * 60 * 1000;
    const token = randomToken(32);
    const tokenDigest = await keyedDigest(env.AUTH_INDEX_SECRET, "sky-group-invite-link-v1", token);
    const linkId = uuid();
    try {
      const results = await env.DB.batch([
        env.DB.prepare(`
          UPDATE conversation_group_invite_links
          SET revoked_at = ?
          WHERE conversation_uuid = ? AND revoked_at IS NULL
        `).bind(now, conversationId),
        env.DB.prepare(`
          INSERT INTO conversation_group_invite_links
            (invite_link_uuid, conversation_uuid, token_digest,
             created_by_account_uuid, created_by_device_uuid,
             created_at, expires_at, max_uses)
          SELECT ?, ?, ?, ?, ?, ?, ?, 100
          WHERE EXISTS (
            SELECT 1 FROM conversations c
            INNER JOIN conversation_groups group_info
              ON group_info.conversation_uuid = c.conversation_uuid
            INNER JOIN conversation_group_devices joined
              ON joined.conversation_uuid = c.conversation_uuid
             AND joined.account_uuid = c.created_by
             AND joined.device_uuid = group_info.created_by_device_uuid
            INNER JOIN account_devices device
              ON device.device_uuid = group_info.created_by_device_uuid
             AND device.account_uuid = c.created_by
             AND device.revoked_at IS NULL
            WHERE c.conversation_uuid = ? AND c.kind = 'group'
              AND c.created_by = ? AND group_info.created_by_device_uuid = ?
          )
        `).bind(
          linkId, conversationId, tokenDigest,
          account.accountUuid, account.deviceId,
          now, expiresAt, conversationId, account.accountUuid, account.deviceId,
        ),
      ]);
      if (results[1]?.meta.changes !== 1) {
        return json({ error: "group_invite_link_create_failed", message: "Не удалось создать ссылку. Обнови страницу и повтори попытку." }, 409);
      }
    } catch {
      return json({ error: "group_invite_link_unavailable", message: "Сначала необходимо применить миграцию приглашений по ссылке." }, 503);
    }
    const inviteUrl = new URL(request.url).origin + "/#join=" + token;
    return json({ ok: true, inviteLinkId: linkId, inviteUrl, expiresAt, maxUses: 100 }, 201);
  }

  const groupInviteLinkRevokeMatch = path.match(/^conversations\/([0-9a-f-]+)\/invite-links\/([0-9a-f-]+)$/i);
  if (groupInviteLinkRevokeMatch && validUuid(groupInviteLinkRevokeMatch[1]) && validUuid(groupInviteLinkRevokeMatch[2])) {
    const conversationId = groupInviteLinkRevokeMatch[1].toLowerCase();
    const inviteLinkId = groupInviteLinkRevokeMatch[2].toLowerCase();
    if (request.method !== "DELETE") return json({ error: "method_not_allowed" }, 405);
    if (!account.deviceId || !(await member(env, conversationId, account.accountUuid))) {
      return json({ error: "conversation_not_found", message: "Группа не найдена." }, 404);
    }
    const result = await env.DB.prepare(`
      UPDATE conversation_group_invite_links
      SET revoked_at = COALESCE(revoked_at, ?)
      WHERE invite_link_uuid = ?
        AND conversation_uuid = ?
        AND revoked_at IS NULL
        AND EXISTS (
          SELECT 1 FROM conversations c
          INNER JOIN conversation_groups group_info
            ON group_info.conversation_uuid = c.conversation_uuid
          INNER JOIN conversation_group_devices joined
            ON joined.conversation_uuid = c.conversation_uuid
           AND joined.account_uuid = c.created_by
           AND joined.device_uuid = group_info.created_by_device_uuid
          INNER JOIN account_devices device
            ON device.device_uuid = group_info.created_by_device_uuid
           AND device.account_uuid = c.created_by
           AND device.revoked_at IS NULL
          WHERE c.conversation_uuid = ? AND c.kind = 'group'
            AND c.created_by = ? AND group_info.created_by_device_uuid = ?
        )
    `).bind(Date.now(), inviteLinkId, conversationId, conversationId, account.accountUuid, account.deviceId).run();
    if (result.meta.changes !== 1) {
      return json({ error: "group_invite_link_not_found", message: "Активная ссылка не найдена." }, 404);
    }
    return json({ ok: true, inviteLinkId, revoked: true });
  }

  const groupJoinRequestsMatch = path.match(/^conversations\/([0-9a-f-]+)\/join-requests$/i);
  if (groupJoinRequestsMatch && validUuid(groupJoinRequestsMatch[1])) {
    const conversationId = groupJoinRequestsMatch[1].toLowerCase();
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const owner = await env.DB.prepare(`
      SELECT 1 AS ok
      FROM conversations c
      INNER JOIN conversation_groups group_info
        ON group_info.conversation_uuid = c.conversation_uuid
      INNER JOIN conversation_group_devices joined
        ON joined.conversation_uuid = c.conversation_uuid
       AND joined.account_uuid = c.created_by
       AND joined.device_uuid = group_info.created_by_device_uuid
      INNER JOIN account_devices device
        ON device.device_uuid = group_info.created_by_device_uuid
       AND device.account_uuid = c.created_by
       AND device.revoked_at IS NULL
      WHERE c.conversation_uuid = ? AND c.kind = 'group'
        AND c.created_by = ? AND group_info.created_by_device_uuid = ?
    `).bind(conversationId, account.accountUuid, account.deviceId).first<{ ok: number }>();
    if (!owner) {
      return json({ error: "group_creator_device_required", message: "Запросы на вступление может рассматривать только создатель группы." }, 403);
    }
    const rows = await env.DB.prepare(`
      SELECT request.request_uuid, account.public_id, account.display_name, request.created_at
      FROM conversation_group_join_requests request
      INNER JOIN accounts account ON account.account_uuid = request.account_uuid
      WHERE request.conversation_uuid = ? AND request.status = 'pending'
      ORDER BY request.created_at, account.public_id
    `).bind(conversationId).all<{
      request_uuid: string;
      public_id: string;
      display_name: string;
      created_at: number;
    }>();
    return json({ ok: true, conversationId, requests: rows.results });
  }

  const groupJoinRequestDecisionMatch = path.match(/^conversations\/([0-9a-f-]+)\/join-requests\/([0-9a-f-]+)$/i);
  if (groupJoinRequestDecisionMatch && validUuid(groupJoinRequestDecisionMatch[1]) && validUuid(groupJoinRequestDecisionMatch[2])) {
    const conversationId = groupJoinRequestDecisionMatch[1].toLowerCase();
    const requestId = groupJoinRequestDecisionMatch[2].toLowerCase();
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJsonObject(request, 4096);
    if (!body || Object.keys(body).length !== 1 ||
        (body.decision !== "approve" && body.decision !== "decline")) {
      return json({ error: "invalid_group_join_decision", message: "Выбери, одобрить или отклонить запрос." }, 400);
    }
    const now = Date.now();
    const owner = await env.DB.prepare(`
      SELECT 1 AS ok
      FROM conversations c
      INNER JOIN conversation_groups group_info
        ON group_info.conversation_uuid = c.conversation_uuid
      INNER JOIN conversation_group_devices joined
        ON joined.conversation_uuid = c.conversation_uuid
       AND joined.account_uuid = c.created_by
       AND joined.device_uuid = group_info.created_by_device_uuid
      INNER JOIN account_devices device
        ON device.device_uuid = group_info.created_by_device_uuid
       AND device.account_uuid = c.created_by
       AND device.revoked_at IS NULL
      WHERE c.conversation_uuid = ? AND c.kind = 'group'
        AND c.created_by = ? AND group_info.created_by_device_uuid = ?
    `).bind(conversationId, account.accountUuid, account.deviceId).first<{ ok: number }>();
    if (!owner) {
      return json({ error: "group_creator_device_required", message: "Одобрять запросы может только исходное активное устройство создателя группы." }, 403);
    }
    const pending = await env.DB.prepare(`
      SELECT account_uuid
      FROM conversation_group_join_requests
      WHERE request_uuid = ? AND conversation_uuid = ? AND status = 'pending'
    `).bind(requestId, conversationId).first<{ account_uuid: string }>();
    if (!pending) {
      return json({ error: "group_join_request_not_found", message: "Ожидающий запрос не найден." }, 404);
    }

    if (body.decision === "decline") {
      const declined = await env.DB.prepare(`
        UPDATE conversation_group_join_requests
        SET status = 'declined', updated_at = ?
        WHERE request_uuid = ? AND conversation_uuid = ? AND status = 'pending'
      `).bind(now, requestId, conversationId).run();
      if (declined.meta.changes !== 1) {
        return json({ error: "group_join_request_changed", message: "Запрос уже обработан. Обнови список." }, 409);
      }
      await publishLiveEvent(env, [pending.account_uuid], {
        type: "conversation.changed",
        conversationId,
        createdAt: now,
      });
      return json({ ok: true, requestId, decision: "declined" });
    }

    try {
      const results = await env.DB.batch([
        env.DB.prepare(`
          INSERT INTO conversation_members (conversation_uuid, account_uuid, joined_at)
          SELECT ?, request.account_uuid, ?
          FROM conversation_group_join_requests request
          WHERE request.request_uuid = ?
            AND request.conversation_uuid = ?
            AND request.status = 'pending'
            AND EXISTS (
              SELECT 1 FROM conversations c
              INNER JOIN conversation_groups group_info
                ON group_info.conversation_uuid = c.conversation_uuid
              INNER JOIN conversation_group_devices creator_joined
                ON creator_joined.conversation_uuid = c.conversation_uuid
               AND creator_joined.account_uuid = c.created_by
               AND creator_joined.device_uuid = group_info.created_by_device_uuid
              INNER JOIN account_devices creator_device
                ON creator_device.device_uuid = group_info.created_by_device_uuid
               AND creator_device.account_uuid = c.created_by
               AND creator_device.revoked_at IS NULL
              WHERE c.conversation_uuid = ? AND c.kind = 'group'
                AND c.created_by = ? AND group_info.created_by_device_uuid = ?
            )
            AND NOT EXISTS (
              SELECT 1 FROM conversation_group_pending_invites pending_invite
              WHERE pending_invite.conversation_uuid = ?
            )
            AND NOT EXISTS (
              SELECT 1 FROM conversation_group_devices joined
              WHERE joined.conversation_uuid = ? AND joined.account_uuid = request.account_uuid
            )
            AND NOT EXISTS (
              SELECT 1 FROM mls_group_member_removal_coordinators removal
              WHERE removal.conversation_uuid = ? AND removal.delivery_uuid IS NULL
            )
        `).bind(
          conversationId, now, requestId, conversationId,
          conversationId, account.accountUuid, account.deviceId,
          conversationId, conversationId, conversationId,
        ),
        env.DB.prepare(`
          INSERT INTO conversation_group_pending_invites
            (conversation_uuid, account_uuid, created_at)
          SELECT ?, request.account_uuid, ?
          FROM conversation_group_join_requests request
          WHERE request.request_uuid = ?
            AND request.conversation_uuid = ?
            AND request.status = 'pending'
            AND EXISTS (
              SELECT 1 FROM conversation_members member
              WHERE member.conversation_uuid = ? AND member.account_uuid = request.account_uuid
            )
            AND NOT EXISTS (
              SELECT 1 FROM conversation_group_devices joined
              WHERE joined.conversation_uuid = ? AND joined.account_uuid = request.account_uuid
            )
            AND NOT EXISTS (
              SELECT 1 FROM conversation_group_pending_invites pending_invite
              WHERE pending_invite.conversation_uuid = ? AND pending_invite.account_uuid <> request.account_uuid
            )
        `).bind(
          conversationId, now, requestId, conversationId,
          conversationId, conversationId, conversationId,
        ),
        env.DB.prepare(`
          UPDATE conversation_group_join_requests
          SET status = 'approved', updated_at = ?
          WHERE request_uuid = ? AND conversation_uuid = ? AND status = 'pending'
            AND EXISTS (
              SELECT 1 FROM conversation_group_pending_invites pending_invite
              WHERE pending_invite.conversation_uuid = conversation_group_join_requests.conversation_uuid
                AND pending_invite.account_uuid = conversation_group_join_requests.account_uuid
            )
        `).bind(now, requestId, conversationId),
      ]);
      if (results.some((result) => result.meta.changes !== 1)) {
        return json({ error: "group_join_approval_conflict", message: "Группа уже подключает другого участника или запрос изменился. Обнови список и повтори попытку." }, 409);
      }
    } catch {
      return json({ error: "group_join_approval_failed", message: "Не удалось подготовить безопасное приглашение. Повтори попытку." }, 503);
    }

    await publishLiveEvent(env, [pending.account_uuid], {
      type: "conversation.changed",
      conversationId,
      createdAt: now,
    });
    return json({ ok: true, requestId, decision: "approved" }, 201);
  }

  const groupAdminsMatch = path.match(/^conversations\/([0-9a-f-]+)\/admins$/i);
  if (groupAdminsMatch && validUuid(groupAdminsMatch[1])) {
    const conversationId = groupAdminsMatch[1].toLowerCase();
    if (request.method !== "PUT") return json({ error: "method_not_allowed" }, 405);
    if (!(await member(env, conversationId, account.accountUuid))) {
      return json({ error: "conversation_not_found", message: "Группа не найдена." }, 404);
    }
    if (!account.deviceId) {
      return json({ error: "registered_device_required", message: "Сначала подтверди это устройство." }, 409);
    }

    const body = await readJsonObject(request, 4096);
    if (!body || Object.keys(body).length !== 2 || !validId(body.memberPublicId) ||
        (body.role !== "admin" && body.role !== "member")) {
      return json({ error: "invalid_group_admin_request", message: "Укажи участника и роль." }, 400);
    }

    let ownerDevice: { ok: number } | null;
    try {
      ownerDevice = await env.DB.prepare(`
        SELECT 1 AS ok
        FROM conversations c
        INNER JOIN conversation_groups group_info
          ON group_info.conversation_uuid = c.conversation_uuid
        INNER JOIN conversation_group_devices joined
          ON joined.conversation_uuid = c.conversation_uuid
         AND joined.account_uuid = c.created_by
         AND joined.device_uuid = group_info.created_by_device_uuid
        INNER JOIN account_devices device
          ON device.device_uuid = group_info.created_by_device_uuid
         AND device.account_uuid = c.created_by
         AND device.revoked_at IS NULL
        WHERE c.conversation_uuid = ? AND c.kind = 'group'
          AND c.created_by = ? AND group_info.created_by_device_uuid = ?
      `).bind(conversationId, account.accountUuid, account.deviceId).first<{ ok: number }>();
    } catch {
      return json({ error: "group_admin_state_unavailable" }, 503);
    }
    if (!ownerDevice) {
      return json({ error: "group_creator_device_required", message: "Назначать администраторов может только исходное устройство создателя группы." }, 403);
    }

    const target = await findAccountByPublicId(env.DB, body.memberPublicId);
    if (!target) return json({ error: "group_member_not_found" }, 404);
    if (target.account_uuid === account.accountUuid) {
      return json({ error: "group_owner_role_implicit", message: "Создатель группы уже имеет полный доступ." }, 400);
    }
    const joinedTarget = await env.DB.prepare(`
      SELECT 1 AS ok
      FROM conversation_group_devices joined
      INNER JOIN account_devices device
        ON device.device_uuid = joined.device_uuid
       AND device.account_uuid = joined.account_uuid
       AND device.revoked_at IS NULL
      WHERE joined.conversation_uuid = ? AND joined.account_uuid = ?
    `).bind(conversationId, target.account_uuid).first<{ ok: number }>();
    if (!joinedTarget) {
      return json({ error: "group_admin_requires_joined_member", message: "Назначить администратором можно только участника с подтверждённым защищённым подключением." }, 409);
    }

    try {
      if (body.role === "admin") {
        await env.DB.prepare(`
          INSERT OR IGNORE INTO conversation_group_admins
            (conversation_uuid, account_uuid, granted_by_account_uuid, granted_at)
          VALUES (?, ?, ?, ?)
        `).bind(conversationId, target.account_uuid, account.accountUuid, Date.now()).run();
      } else {
        await env.DB.prepare(`
          DELETE FROM conversation_group_admins
          WHERE conversation_uuid = ? AND account_uuid = ?
        `).bind(conversationId, target.account_uuid).run();
      }
    } catch {
      return json({ error: "group_admin_update_failed", message: "Не удалось изменить права участника группы." }, 503);
    }

    const recipients = await env.DB.prepare(
      "SELECT account_uuid FROM conversation_members WHERE conversation_uuid = ?",
    ).bind(conversationId).all<{ account_uuid: string }>();
    await publishLiveEvent(env, recipients.results.map((row) => row.account_uuid), {
      type: "conversation.changed",
      conversationId,
      createdAt: Date.now(),
    });
    return json({ ok: true, conversationId, memberPublicId: body.memberPublicId, role: body.role });
  }

  const groupNameMatch = path.match(/^conversations\/([0-9a-f-]+)\/name$/i);
  if (groupNameMatch && validUuid(groupNameMatch[1])) {
    const conversationId = groupNameMatch[1].toLowerCase();
    if (request.method !== "PATCH") return json({ error: "method_not_allowed" }, 405);
    if (!(await member(env, conversationId, account.accountUuid))) {
      return json({ error: "conversation_not_found", message: "Группа не найдена." }, 404);
    }
    if (!account.deviceId) {
      return json({ error: "registered_device_required", message: "Сначала подтверди это устройство." }, 409);
    }

    const body = await readJsonObject(request, 4096);
    if (!body || Object.keys(body).length !== 1 || typeof body.groupName !== "string") {
      return json({ error: "invalid_group_name", message: "Укажи название группы." }, 400);
    }
    const groupName = body.groupName.trim();
    const groupNameLength = Array.from(groupName).length;
    if (groupNameLength < 1 || groupNameLength > 64) {
      return json({ error: "invalid_group_name", message: "Название группы должно содержать от 1 до 64 символов." }, 400);
    }

    let groupExists: { ok: number } | null;
    try {
      groupExists = await env.DB.prepare(`
        SELECT 1 AS ok
        FROM conversations c
        INNER JOIN conversation_groups g ON g.conversation_uuid = c.conversation_uuid
        WHERE c.conversation_uuid = ? AND c.kind = 'group'
      `).bind(conversationId).first<{ ok: number }>();
    } catch {
      return json({ error: "group_rename_unavailable", message: "Не удалось проверить группу." }, 503);
    }
    if (!groupExists) return json({ error: "group_not_found", message: "Группа не найдена." }, 404);

    let renamed: { meta: { changes: number } } | null = null;
    const adminRolesAvailable = await groupAdminRolesAvailable(env);
    try {
      renamed = adminRolesAvailable
        ? await env.DB.prepare(`
        UPDATE conversation_groups
        SET group_name = ?
        WHERE conversation_uuid = ?
          AND EXISTS (
            SELECT 1
            FROM conversations c
            WHERE c.conversation_uuid = conversation_groups.conversation_uuid
              AND c.kind = 'group'
              AND (
                (
                  c.created_by = ?
                  AND EXISTS (
                    SELECT 1
                    FROM conversation_members owner_member
                    INNER JOIN conversation_group_devices owner_joined
                      ON owner_joined.conversation_uuid = c.conversation_uuid
                     AND owner_joined.account_uuid = c.created_by
                    INNER JOIN account_devices owner_device
                      ON owner_device.device_uuid = owner_joined.device_uuid
                     AND owner_device.account_uuid = owner_joined.account_uuid
                     AND owner_device.revoked_at IS NULL
                    WHERE owner_member.conversation_uuid = c.conversation_uuid
                      AND owner_member.account_uuid = c.created_by
                      AND owner_joined.device_uuid = ?
                      AND conversation_groups.created_by_device_uuid = owner_device.device_uuid
                  )
                )
                OR EXISTS (
                  SELECT 1
                  FROM conversation_group_admins admin
                  INNER JOIN conversation_group_devices admin_joined
                    ON admin_joined.conversation_uuid = admin.conversation_uuid
                   AND admin_joined.account_uuid = admin.account_uuid
                  INNER JOIN account_devices admin_device
                    ON admin_device.device_uuid = admin_joined.device_uuid
                   AND admin_device.account_uuid = admin.account_uuid
                   AND admin_device.revoked_at IS NULL
                  WHERE admin.conversation_uuid = c.conversation_uuid
                    AND admin.account_uuid = ?
                    AND admin_joined.device_uuid = ?
                )
              )
          )
      `).bind(groupName, conversationId, account.accountUuid, account.deviceId, account.accountUuid, account.deviceId).run()
        : await env.DB.prepare(`UPDATE conversation_groups
SET group_name = ?
WHERE conversation_uuid = ?
  AND EXISTS (
    SELECT 1
    FROM conversations c
    INNER JOIN conversation_members creator_member
      ON creator_member.conversation_uuid = c.conversation_uuid
     AND creator_member.account_uuid = c.created_by
    INNER JOIN account_devices device
      ON device.device_uuid = ?
     AND device.account_uuid = c.created_by
     AND device.revoked_at IS NULL
    INNER JOIN conversation_group_devices joined
      ON joined.conversation_uuid = c.conversation_uuid
     AND joined.account_uuid = c.created_by
     AND joined.device_uuid = device.device_uuid
    WHERE c.conversation_uuid = conversation_groups.conversation_uuid
      AND c.kind = 'group'
      AND c.created_by = ?
      AND conversation_groups.created_by_device_uuid = device.device_uuid
  )`).bind(groupName, conversationId, account.deviceId, account.accountUuid).run();
    } catch {
      return json({ error: "group_rename_unavailable", message: "Не удалось сохранить название группы." }, 503);
    }
    if (!renamed || renamed.meta.changes !== 1) {
      return json({
        error: "group_creator_device_required",
        message: "Менять название может только создатель или назначенный администратор группы.",
      }, 403);
    }
    const groupRecipients = await env.DB.prepare(
      "SELECT account_uuid FROM conversation_members WHERE conversation_uuid = ? AND account_uuid <> ?",
    ).bind(conversationId, account.accountUuid).all<{ account_uuid: string }>();
    await publishLiveEvent(env, groupRecipients.results.map((row) => row.account_uuid), {
      type: "conversation.changed",
      conversationId,
      createdAt: Date.now(),
    });
    return json({ ok: true, conversationId, groupName });
  }

  const groupDescriptionMatch = path.match(/^conversations\/([0-9a-f-]+)\/description$/i);
  if (groupDescriptionMatch && validUuid(groupDescriptionMatch[1])) {
    const conversationId = groupDescriptionMatch[1].toLowerCase();
    if (request.method !== "PATCH") return json({ error: "method_not_allowed" }, 405);
    if (!(await member(env, conversationId, account.accountUuid))) {
      return json({ error: "conversation_not_found", message: "Группа не найдена." }, 404);
    }
    if (!account.deviceId) {
      return json({ error: "registered_device_required", message: "Сначала подтверди это устройство." }, 409);
    }

    const body = await readJsonObject(request, 4096);
    if (!body || Object.keys(body).length !== 1 || typeof body.description !== "string") {
      return json({ error: "invalid_group_description", message: "Укажи описание группы." }, 400);
    }
    const description = body.description.trim();
    const descriptionLength = Array.from(description).length;
    if (descriptionLength > 280) {
      return json({
        error: "invalid_group_description",
        message: "Описание группы не должно превышать 280 символов.",
      }, 400);
    }

    let updated: { meta: { changes: number } } | null = null;
    const adminRolesAvailable = await groupAdminRolesAvailable(env);
    try {
      updated = adminRolesAvailable
        ? await env.DB.prepare(`
        UPDATE conversation_groups
        SET description = ?
        WHERE conversation_uuid = ?
          AND EXISTS (
            SELECT 1
            FROM conversations c
            WHERE c.conversation_uuid = conversation_groups.conversation_uuid
              AND c.kind = 'group'
              AND (
                (
                  c.created_by = ?
                  AND EXISTS (
                    SELECT 1
                    FROM conversation_members owner_member
                    INNER JOIN conversation_group_devices owner_joined
                      ON owner_joined.conversation_uuid = c.conversation_uuid
                     AND owner_joined.account_uuid = c.created_by
                    INNER JOIN account_devices owner_device
                      ON owner_device.device_uuid = owner_joined.device_uuid
                     AND owner_device.account_uuid = owner_joined.account_uuid
                     AND owner_device.revoked_at IS NULL
                    WHERE owner_member.conversation_uuid = c.conversation_uuid
                      AND owner_member.account_uuid = c.created_by
                      AND owner_joined.device_uuid = ?
                      AND conversation_groups.created_by_device_uuid = owner_device.device_uuid
                  )
                )
                OR EXISTS (
                  SELECT 1
                  FROM conversation_group_admins admin
                  INNER JOIN conversation_group_devices admin_joined
                    ON admin_joined.conversation_uuid = admin.conversation_uuid
                   AND admin_joined.account_uuid = admin.account_uuid
                  INNER JOIN account_devices admin_device
                    ON admin_device.device_uuid = admin_joined.device_uuid
                   AND admin_device.account_uuid = admin.account_uuid
                   AND admin_device.revoked_at IS NULL
                  WHERE admin.conversation_uuid = c.conversation_uuid
                    AND admin.account_uuid = ?
                    AND admin_joined.device_uuid = ?
                )
              )
          )
      `).bind(description, conversationId, account.accountUuid, account.deviceId, account.accountUuid, account.deviceId).run()
        : await env.DB.prepare(`UPDATE conversation_groups
SET description = ?
WHERE conversation_uuid = ?
  AND EXISTS (
    SELECT 1
    FROM conversations c
    INNER JOIN conversation_members creator_member
      ON creator_member.conversation_uuid = c.conversation_uuid
     AND creator_member.account_uuid = c.created_by
    INNER JOIN account_devices device
      ON device.device_uuid = ?
     AND device.account_uuid = c.created_by
     AND device.revoked_at IS NULL
    INNER JOIN conversation_group_devices joined
      ON joined.conversation_uuid = c.conversation_uuid
     AND joined.account_uuid = c.created_by
     AND joined.device_uuid = device.device_uuid
    WHERE c.conversation_uuid = conversation_groups.conversation_uuid
      AND c.kind = 'group'
      AND c.created_by = ?
      AND conversation_groups.created_by_device_uuid = device.device_uuid
  )`).bind(description, conversationId, account.deviceId, account.accountUuid).run();
    } catch {
      return json({
        error: "group_description_unavailable",
        message: "Не удалось сохранить описание группы.",
      }, 503);
    }
    if (!updated || updated.meta.changes !== 1) {
      return json({
        error: "group_creator_device_required",
        message: "Менять описание может только создатель или назначенный администратор группы.",
      }, 403);
    }

    const groupRecipients = await env.DB.prepare(
      "SELECT account_uuid FROM conversation_members WHERE conversation_uuid = ? AND account_uuid <> ?",
    ).bind(conversationId, account.accountUuid).all<{ account_uuid: string }>();
    await publishLiveEvent(env, groupRecipients.results.map((row) => row.account_uuid), {
      type: "conversation.changed",
      conversationId,
      createdAt: Date.now(),
    });
    return json({ ok: true, conversationId, description });
  }

  const groupMembersMatch = path.match(/^conversations\/([0-9a-f-]+)\/members$/i);
  if (groupMembersMatch && validUuid(groupMembersMatch[1])) {
    const conversationId = groupMembersMatch[1].toLowerCase();
    if (!account.deviceId) {
      return json({ error: "registered_device_required", message: "Сначала подтверди это устройство." }, 409);
    }
    // An invitee may need the roster before its account-level membership is
    // reconciled. A targeted pending invite OR an active device already joined
    // to this MLS group is sufficient for read-only roster access. Never infer
    // access from a client-supplied conversation ID alone.
    const accountIsMember = await member(env, conversationId, account.accountUuid);
    const accountHasPendingInvite = await pendingGroupInvite(env, conversationId, account.accountUuid);
    const joinedDevice = account.deviceId
      ? await env.DB!.prepare(`
          SELECT 1 AS ok
          FROM conversation_group_devices joined
          INNER JOIN account_devices device
            ON device.device_uuid = joined.device_uuid
           AND device.account_uuid = joined.account_uuid
           AND device.revoked_at IS NULL
          INNER JOIN conversations conversation
            ON conversation.conversation_uuid = joined.conversation_uuid
           AND conversation.kind = 'group'
          WHERE joined.conversation_uuid = ?
            AND joined.account_uuid = ?
            AND joined.device_uuid = ?
          LIMIT 1
        `).bind(conversationId, account.accountUuid, account.deviceId).first<{ ok: number }>()
      : null;
    if (!accountIsMember && !accountHasPendingInvite && !joinedDevice) {
      return json({ error: "conversation_not_found", message: "Группа не найдена." }, 404);
    }

    // Repair an account-level membership row only when the server already has
    // proof of an explicit pending invite or an active device joined to this
    // exact group. This keeps the group list and roster authorization in sync.
    if (!accountIsMember) {
      try {
        await env.DB!.prepare(`
          INSERT OR IGNORE INTO conversation_members
            (conversation_uuid, account_uuid, joined_at)
          SELECT ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM conversation_group_pending_invites pending
            WHERE pending.conversation_uuid = ? AND pending.account_uuid = ?
          )
          OR EXISTS (
            SELECT 1 FROM conversation_group_devices joined
            INNER JOIN account_devices device
              ON device.device_uuid = joined.device_uuid
             AND device.account_uuid = joined.account_uuid
             AND device.revoked_at IS NULL
            WHERE joined.conversation_uuid = ?
              AND joined.account_uuid = ?
          )
        `).bind(
          conversationId, account.accountUuid, Date.now(),
          conversationId, account.accountUuid,
          conversationId, account.accountUuid,
        ).run();
      } catch {
        return json({ error: "group_membership_reconciliation_unavailable", message: "Не удалось восстановить доступ к списку участников группы." }, 503);
      }
    }

    type GroupMetadata = {
      created_by: string;
      group_name: string;
      description: string;
      created_by_device_uuid: string;
      // SQLite returns EXISTS as 0/1; PostgreSQL returns booleans.
      creator_device_active: number | boolean;
      creator_device_joined: number | boolean;
    };
    const loadGroup = () => env.DB!.prepare(`
      SELECT c.created_by, g.group_name, g.description, g.created_by_device_uuid,
        EXISTS (
          SELECT 1 FROM account_devices device
          WHERE device.device_uuid = g.created_by_device_uuid
            AND device.account_uuid = c.created_by
            AND device.revoked_at IS NULL
        ) AS creator_device_active,
        EXISTS (
          SELECT 1 FROM conversation_group_devices joined
          WHERE joined.conversation_uuid = c.conversation_uuid
            AND joined.account_uuid = c.created_by
            AND joined.device_uuid = g.created_by_device_uuid
        ) AS creator_device_joined
      FROM conversations c
      INNER JOIN conversation_groups g ON g.conversation_uuid = c.conversation_uuid
      WHERE c.conversation_uuid = ? AND c.kind = 'group'
    `).bind(conversationId).first<GroupMetadata>();

    let group: GroupMetadata | null;
    try {
      group = await loadGroup();
    } catch {
      return json({ error: "group_schema_not_ready", message: "Групповые функции пока не включены на сервере." }, 503);
    }
    if (!group) return json({ error: "group_not_found", message: "Группа не найдена." }, 404);

    const creatorDevice = group.created_by === account.accountUuid &&
      group.created_by_device_uuid === account.deviceId &&
      Boolean(group.creator_device_active) &&
      Boolean(group.creator_device_joined);

    if (request.method === "GET") {
      try {
        const adminRolesAvailable = await groupAdminRolesAvailable(env);
        const memberRowsPromise = adminRolesAvailable
          ? env.DB.prepare(`
              SELECT account.public_id, account.display_name,
                account.is_verified AS is_verified,
                avatar.updated_at AS avatar_updated_at,
                COALESCE((
                  SELECT json_group_array(alias.alias_public_id)
                  FROM account_public_id_aliases alias
                  WHERE alias.account_uuid = account.account_uuid
                ), '[]') AS identity_public_ids_json,
                CASE
                  WHEN account.account_uuid = ? THEN 'owner'
                  WHEN admin.account_uuid IS NOT NULL THEN 'admin'
                  ELSE 'member'
                END AS role,
                CASE
                  WHEN EXISTS (
                    SELECT 1 FROM conversation_group_devices joined
                    WHERE joined.conversation_uuid = member.conversation_uuid
                      AND joined.account_uuid = member.account_uuid
                  ) THEN 'joined'
                  WHEN pending.account_uuid IS NOT NULL THEN 'pending'
                  ELSE 'not_joined'
                END AS status
              FROM conversation_members member
              INNER JOIN accounts account ON account.account_uuid = member.account_uuid
              LEFT JOIN account_profile_avatars avatar ON avatar.account_uuid = account.account_uuid
              LEFT JOIN conversation_group_admins admin
                ON admin.conversation_uuid = member.conversation_uuid
               AND admin.account_uuid = member.account_uuid
              LEFT JOIN conversation_group_pending_invites pending
                ON pending.conversation_uuid = member.conversation_uuid
               AND pending.account_uuid = member.account_uuid
              WHERE member.conversation_uuid = ?
              ORDER BY member.joined_at, account.public_id
            `).bind(group.created_by, conversationId).all<{
              public_id: string;
              display_name: string;
              is_verified: number | string | boolean;
              avatar_updated_at: number | string | null;
              identity_public_ids_json: string;
              role: "owner" | "admin" | "member";
              status: "joined" | "pending" | "not_joined";
            }>()
          : env.DB.prepare(`
              SELECT account.public_id, account.display_name,
                account.is_verified AS is_verified,
                avatar.updated_at AS avatar_updated_at,
                COALESCE((
                  SELECT json_group_array(alias.alias_public_id)
                  FROM account_public_id_aliases alias
                  WHERE alias.account_uuid = account.account_uuid
                ), '[]') AS identity_public_ids_json,
                CASE WHEN account.account_uuid = ? THEN 'owner' ELSE 'member' END AS role,
                CASE
                  WHEN EXISTS (
                    SELECT 1 FROM conversation_group_devices joined
                    WHERE joined.conversation_uuid = member.conversation_uuid
                      AND joined.account_uuid = member.account_uuid
                  ) THEN 'joined'
                  WHEN pending.account_uuid IS NOT NULL THEN 'pending'
                  ELSE 'not_joined'
                END AS status
              FROM conversation_members member
              INNER JOIN accounts account ON account.account_uuid = member.account_uuid
              LEFT JOIN account_profile_avatars avatar ON avatar.account_uuid = account.account_uuid
              LEFT JOIN conversation_group_pending_invites pending
                ON pending.conversation_uuid = member.conversation_uuid
               AND pending.account_uuid = member.account_uuid
              WHERE member.conversation_uuid = ?
              ORDER BY member.joined_at, account.public_id
            `).bind(group.created_by, conversationId).all<{
              public_id: string;
              display_name: string;
              is_verified: number | string | boolean;
              avatar_updated_at: number | string | null;
              identity_public_ids_json: string;
              role: "owner" | "member";
              status: "joined" | "pending" | "not_joined";
            }>();
        const pendingInvitePromise = env.DB.prepare(`
          SELECT account.public_id, account.display_name,
            CASE
              WHEN pending.device_uuid IS NULL THEN 'waiting_for_key_package'
              ELSE 'waiting_for_welcome_ack'
            END AS stage,
            CASE
              WHEN conversation.created_by = pending.account_uuid
                OR EXISTS (
                  SELECT 1 FROM conversation_group_devices prior
                  WHERE prior.conversation_uuid = pending.conversation_uuid
                    AND prior.account_uuid = pending.account_uuid
                )
                OR EXISTS (
                  SELECT 1 FROM mls_device_revocation_coordinators revoked
                  WHERE revoked.conversation_uuid = pending.conversation_uuid
                    AND revoked.account_uuid = pending.account_uuid
                    AND revoked.committed_at IS NOT NULL
                )
              THEN 1 ELSE 0
            END AS device_rejoin
          FROM conversation_group_pending_invites pending
          INNER JOIN accounts account ON account.account_uuid = pending.account_uuid
          INNER JOIN conversations conversation
            ON conversation.conversation_uuid = pending.conversation_uuid
          WHERE pending.conversation_uuid = ?
        `).bind(conversationId).first<{
          public_id: string;
          display_name: string;
          stage: "waiting_for_key_package" | "waiting_for_welcome_ack";
          device_rejoin: number | boolean;
        }>();
        const adminDevicePromise = adminRolesAvailable
          ? env.DB.prepare(`
              SELECT 1 AS ok
              FROM conversation_group_admins admin
              INNER JOIN conversation_group_devices joined
                ON joined.conversation_uuid = admin.conversation_uuid
               AND joined.account_uuid = admin.account_uuid
              INNER JOIN account_devices device
                ON device.device_uuid = joined.device_uuid
               AND device.account_uuid = joined.account_uuid
               AND device.revoked_at IS NULL
              WHERE admin.conversation_uuid = ?
                AND admin.account_uuid = ?
                AND joined.device_uuid = ?
              LIMIT 1
            `).bind(conversationId, account.accountUuid, account.deviceId).first<{ ok: number }>()
          : Promise.resolve(null);
        const joinedDevicePromise = account.deviceId
          ? env.DB.prepare(`
              SELECT 1 AS ok FROM conversation_group_devices
              WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?
            `).bind(conversationId, account.accountUuid, account.deviceId).first<{ ok: number }>()
          : Promise.resolve(null);
        const joinedAccountPromise = env.DB.prepare(`
          SELECT 1 AS ok FROM conversation_group_devices
          WHERE conversation_uuid = ? AND account_uuid = ?
          LIMIT 1
        `).bind(conversationId, account.accountUuid).first<{ ok: number }>();
        const [memberRows, pendingInvite, adminDevice, joinedDevice, joinedAccount] = await Promise.all([
          memberRowsPromise,
          pendingInvitePromise,
          adminDevicePromise,
          joinedDevicePromise,
          joinedAccountPromise,
        ]);
        return json({
          ok: true,
          conversationId,
          groupName: group.group_name,
          description: group.description,
          members: memberRows.results.map((row) => {
            let identityPublicIds: string[] = [];
            try {
              const parsed: unknown = JSON.parse(row.identity_public_ids_json);
              if (Array.isArray(parsed)) {
                identityPublicIds = parsed.filter(
                  (value): value is string => typeof value === "string" && /^[0-9]{9}$/u.test(value),
                );
              }
            } catch {
              // No aliases means the current public ID remains usable.
            }
            return { ...row, identity_public_ids: identityPublicIds };
          }),
          pendingInvite: pendingInvite ? {
            publicId: pendingInvite.public_id,
            displayName: pendingInvite.display_name,
            stage: pendingInvite.stage,
            deviceRejoin: Boolean(pendingInvite.device_rejoin),
          } : null,
          isCreatorDevice: creatorDevice,
          isJoinedDevice: Boolean(joinedDevice),
          isJoinedAccount: Boolean(joinedAccount),
          canInvite: creatorDevice && pendingInvite === null,
          canManageAdmins: creatorDevice && adminRolesAvailable,
          canEditDetails: creatorDevice || Boolean(adminDevice),
        });
      } catch {
        return json({ error: "group_members_unavailable", message: "Не удалось загрузить список участников группы." }, 503);
      }
    }

    if (request.method === "DELETE") {
      if (!creatorDevice) {
        return json({
          error: "group_creator_device_required",
          message: "Отменять приглашения может только исходное устройство создателя группы.",
        }, 403);
      }
      const body = await readJsonObject(request, 4096);
      if (!body || Object.keys(body).length !== 1 || !validId(body.memberPublicId)) {
        return json({ error: "invalid_group_member_request", message: "Укажи корректный SKY ID участника." }, 400);
      }
      const invitee = await findAccountByPublicId(env.DB, body.memberPublicId);
      if (!invitee) {
        return json({ error: "group_invitee_not_found", message: "Аккаунт с таким SKY ID не найден." }, 404);
      }

      type PendingInviteState = {
        device_uuid: string | null;
        key_package_uuid: string | null;
        commit_delivery_uuid: string | null;
        welcome_delivery_uuid: string | null;
      };
      let pending: PendingInviteState | null;
      try {
        pending = await env.DB.prepare(`
          SELECT device_uuid, key_package_uuid, commit_delivery_uuid, welcome_delivery_uuid
          FROM conversation_group_pending_invites
          WHERE conversation_uuid = ? AND account_uuid = ?
        `).bind(conversationId, invitee.account_uuid).first<PendingInviteState>();
      } catch {
        return json({ error: "group_invite_state_unavailable", message: "Не удалось проверить приглашение." }, 503);
      }
      if (!pending) {
        return json({ error: "group_pending_invite_not_found", message: "Ожидающее приглашение не найдено." }, 404);
      }
      if (pending.device_uuid !== null || pending.key_package_uuid !== null ||
          pending.commit_delivery_uuid !== null || pending.welcome_delivery_uuid !== null) {
        return json({
          error: "group_invite_already_advanced",
          message: "Устройство уже подготовило защищённое подключение. Дождись завершения MLS Welcome.",
        }, 409);
      }

      let cancellation;
      try {
        cancellation = await env.DB.batch([
          env.DB.prepare(`
            DELETE FROM conversation_group_pending_invites
            WHERE conversation_uuid = ? AND account_uuid = ?
              AND device_uuid IS NULL AND key_package_uuid IS NULL
              AND commit_delivery_uuid IS NULL AND welcome_delivery_uuid IS NULL
              AND EXISTS (
                SELECT 1 FROM conversations c
                INNER JOIN conversation_groups group_info
                  ON group_info.conversation_uuid = c.conversation_uuid
                INNER JOIN account_devices creator_device
                  ON creator_device.device_uuid = group_info.created_by_device_uuid
                 AND creator_device.account_uuid = c.created_by
                 AND creator_device.revoked_at IS NULL
                WHERE c.conversation_uuid = ? AND c.kind = 'group'
                  AND c.created_by = ? AND group_info.created_by_device_uuid = ?
              )
              AND EXISTS (
                SELECT 1 FROM conversation_members member
                WHERE member.conversation_uuid = ? AND member.account_uuid = ?
              )
              AND NOT EXISTS (
                SELECT 1 FROM conversation_group_devices joined
                WHERE joined.conversation_uuid = ? AND joined.account_uuid = ?
              )
              AND NOT EXISTS (
                SELECT 1 FROM mls_deliveries delivery
                WHERE delivery.conversation_uuid = ?
                  AND delivery.recipient_uuid = ?
                  AND delivery.packet_type IN ('commit', 'welcome')
              )
          `).bind(
            conversationId, invitee.account_uuid,
            conversationId, account.accountUuid, account.deviceId,
            conversationId, invitee.account_uuid,
            conversationId, invitee.account_uuid,
            conversationId, invitee.account_uuid,
          ),
          env.DB.prepare(`
            DELETE FROM conversation_members
            WHERE conversation_uuid = ? AND account_uuid = ?
              AND NOT EXISTS (
                SELECT 1 FROM conversation_group_pending_invites pending
                WHERE pending.conversation_uuid = ? AND pending.account_uuid = ?
              )
              AND NOT EXISTS (
                SELECT 1 FROM conversation_group_devices joined
                WHERE joined.conversation_uuid = ? AND joined.account_uuid = ?
              )
              AND NOT EXISTS (
                SELECT 1 FROM mls_deliveries delivery
                WHERE delivery.conversation_uuid = ?
                  AND delivery.recipient_uuid = ?
                  AND delivery.packet_type IN ('commit', 'welcome')
              )
          `).bind(
            conversationId, invitee.account_uuid,
            conversationId, invitee.account_uuid,
            conversationId, invitee.account_uuid,
            conversationId, invitee.account_uuid,
          ),
        ]);
      } catch {
        return json({ error: "group_invite_cancel_failed", message: "Не удалось безопасно отменить приглашение." }, 503);
      }

      if (cancellation[0]?.meta.changes !== 1 || cancellation[1]?.meta.changes !== 1) {
        return json({
          error: "group_invite_cancel_race",
          message: "Состояние приглашения изменилось. Обнови список участников.",
        }, 409);
      }
      await publishLiveEvent(env, [invitee.account_uuid], {
        type: "conversation.changed",
        conversationId,
        createdAt: Date.now(),
      });
      return json({
        ok: true,
        conversationId,
        memberPublicId: body.memberPublicId,
        status: "cancelled",
      });
    }

    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!creatorDevice) {
      return json({
        error: "group_creator_device_required",
        message: "Добавлять участников может только исходное устройство создателя группы.",
      }, 403);
    }
    const body = await readJsonObject(request, 4096);
    if (!body || Object.keys(body).length !== 1 ||
        !validId(body.memberPublicId)) {
      return json({ error: "invalid_group_member_request", message: "Укажи корректный SKY ID участника." }, 400);
    }
    if (body.memberPublicId === account.publicId) {
      return json({ error: "group_cannot_invite_self", message: "Нельзя добавить в группу самого себя повторно." }, 400);
    }

    const invitee = await findAccountByPublicId(env.DB, body.memberPublicId);
    if (!invitee) return json({ error: "group_invitee_not_found", message: "Аккаунт с таким SKY ID не найден." }, 404);

    const acceptedContact = await env.DB.prepare(`
      SELECT 1 AS ok FROM contact_requests
      WHERE status = 'accepted'
        AND (
          (requester_uuid = ? AND recipient_uuid = ?)
          OR (requester_uuid = ? AND recipient_uuid = ?)
        )
      LIMIT 1
    `).bind(
      account.accountUuid, invitee.account_uuid,
      invitee.account_uuid, account.accountUuid,
    ).first<{ ok: number }>();
    if (!acceptedContact) {
      return json({
        error: "group_invitee_not_accepted_contact",
        message: "Сначала добавь этого человека в подтверждённые контакты.",
      }, 409);
    }

    const readInviteState = async () => {
      const [pending, existingMember, joined] = await Promise.all([
        env.DB!.prepare(
          "SELECT account_uuid FROM conversation_group_pending_invites WHERE conversation_uuid = ?",
        ).bind(conversationId).first<{ account_uuid: string }>(),
        env.DB!.prepare(
          "SELECT 1 AS ok FROM conversation_members WHERE conversation_uuid = ? AND account_uuid = ?",
        ).bind(conversationId, invitee.account_uuid).first<{ ok: number }>(),
        env.DB!.prepare(
          "SELECT 1 AS ok FROM conversation_group_devices WHERE conversation_uuid = ? AND account_uuid = ?",
        ).bind(conversationId, invitee.account_uuid).first<{ ok: number }>(),
      ]);
      return { pending, existingMember: Boolean(existingMember), joined: Boolean(joined) };
    };

    let inviteState;
    try {
      inviteState = await readInviteState();
    } catch {
      return json({ error: "group_invite_state_unavailable", message: "Не удалось проверить состояние приглашения." }, 503);
    }
    if (inviteState.pending) {
      if (inviteState.pending.account_uuid === invitee.account_uuid) {
        return json({
          ok: true,
          conversationId,
          memberPublicId: body.memberPublicId,
          status: "pending",
          duplicate: true,
        });
      }
      return json({
        error: "group_invite_pending",
        message: "Сначала дождись, пока предыдущий участник примет защищённое приглашение.",
      }, 409);
    }
    if (inviteState.joined && inviteState.existingMember) {
      return json({ ok: true, conversationId, memberPublicId: body.memberPublicId, status: "joined", duplicate: true });
    }
    if (inviteState.joined) {
      return json({ error: "group_member_state_conflict", message: "Состояние участника группы требует проверки." }, 409);
    }
    if (inviteState.existingMember) {
      return json({
        error: "group_member_state_conflict",
        message: "Состояние этого участника требует проверки; повторное приглашение остановлено.",
      }, 409);
    }

    const now = Date.now();
    let invitationBatchCreated = false;
    try {
      // The serialized pending-invite row is the server-side gate: a second
      // account cannot be added until the current invitee ACKs its exact Welcome.
      const batchResults = await env.DB.batch([
        env.DB.prepare(`
          INSERT INTO conversation_members (conversation_uuid, account_uuid, joined_at)
          SELECT ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM conversations c
            INNER JOIN conversation_groups group_info
              ON group_info.conversation_uuid = c.conversation_uuid
            INNER JOIN conversation_group_devices creator_device
              ON creator_device.conversation_uuid = c.conversation_uuid
             AND creator_device.account_uuid = c.created_by
             AND creator_device.device_uuid = group_info.created_by_device_uuid
            INNER JOIN account_devices active_device
              ON active_device.device_uuid = group_info.created_by_device_uuid
             AND active_device.account_uuid = c.created_by
             AND active_device.revoked_at IS NULL
            WHERE c.conversation_uuid = ? AND c.kind = 'group'
              AND c.created_by = ? AND group_info.created_by_device_uuid = ?
          )
          AND EXISTS (
            SELECT 1 FROM contact_requests
            WHERE status = 'accepted'
              AND (
                (requester_uuid = ? AND recipient_uuid = ?)
                OR (requester_uuid = ? AND recipient_uuid = ?)
              )
          )
          AND NOT EXISTS (
            SELECT 1 FROM conversation_group_pending_invites
            WHERE conversation_uuid = ?
          )
          AND NOT EXISTS (
            SELECT 1 FROM mls_group_member_removal_coordinators
            WHERE conversation_uuid = ? AND delivery_uuid IS NULL
          )
          AND NOT EXISTS (
            SELECT 1 FROM conversation_members
            WHERE conversation_uuid = ? AND account_uuid = ?
          )
        `).bind(
          conversationId, invitee.account_uuid, now,
          conversationId, account.accountUuid, account.deviceId,
          account.accountUuid, invitee.account_uuid,
          invitee.account_uuid, account.accountUuid,
          conversationId, conversationId, conversationId, invitee.account_uuid,
        ),
        env.DB.prepare(`
          INSERT INTO conversation_group_pending_invites
            (conversation_uuid, account_uuid, created_at)
          SELECT ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM conversation_members
            WHERE conversation_uuid = ? AND account_uuid = ?
          )
          AND EXISTS (
            SELECT 1 FROM conversation_group_devices
            WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?
          )
          AND NOT EXISTS (
            SELECT 1 FROM conversation_group_devices
            WHERE conversation_uuid = ? AND account_uuid = ?
          )
          AND NOT EXISTS (
            SELECT 1 FROM conversation_group_pending_invites
            WHERE conversation_uuid = ?
          )
          AND NOT EXISTS (
            SELECT 1 FROM mls_group_member_removal_coordinators
            WHERE conversation_uuid = ? AND delivery_uuid IS NULL
          )
        `).bind(
          conversationId, invitee.account_uuid, now,
          conversationId, invitee.account_uuid,
          conversationId, account.accountUuid, account.deviceId,
          conversationId, invitee.account_uuid,
          conversationId, conversationId,
        ),
      ]);
      invitationBatchCreated = batchResults[0]?.meta.changes === 1 &&
        batchResults[1]?.meta.changes === 1;
    } catch {
      // Re-read after a concurrent insert or transient D1 error. This makes
      // an exact retry idempotent while refusing a different in-flight target.
    }

    try {
      inviteState = await readInviteState();
    } catch {
      return json({ error: "group_invite_state_unavailable", message: "Не удалось подтвердить создание приглашения." }, 503);
    }
    if (inviteState.joined && inviteState.existingMember) {
      return json({ ok: true, conversationId, memberPublicId: body.memberPublicId, status: "joined", duplicate: true });
    }
    if (inviteState.pending?.account_uuid === invitee.account_uuid) {
      await publishLiveEvent(env, [invitee.account_uuid], {
        type: "conversation.changed",
        conversationId,
        createdAt: Date.now(),
      });
      return json({
        ok: true,
        conversationId,
        memberPublicId: body.memberPublicId,
        status: "pending",
        duplicate: !invitationBatchCreated,
      }, invitationBatchCreated ? 201 : 200);
    }
    if (inviteState.pending) {
      return json({
        error: "group_invite_pending",
        message: "Сначала дождись, пока предыдущий участник примет защищённое приглашение.",
      }, 409);
    }
    if (inviteState.joined) {
      return json({ error: "group_member_already_joined", message: "Этот человек уже состоит в группе." }, 409);
    }
    return json({
      error: "group_invite_creation_failed",
      message: "Не удалось подготовить приглашение. Обнови список участников и повтори попытку.",
    }, 503);
  }

  if (path === "conversations") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    // Preview may intentionally still run migrations 0001–0013. Keep the
    // existing direct-chat list working until all device-scoped group tables exist.
    const groupSchema = await env.DB.prepare(`
      SELECT COUNT(*) AS installed
      FROM sqlite_master
      WHERE type = 'table'
        AND name IN (
          'conversation_groups',
          'conversation_group_devices',
          'conversation_group_pending_invites'
        )
    `).first<{ installed: number }>();
    const groupFeaturesAvailable = groupSchema?.installed === 3;
    const query = groupFeaturesAvailable ? `
      SELECT * FROM (
      SELECT c.conversation_uuid, c.kind, c.created_at,
        CASE WHEN c.kind = 'direct' THEN other.public_id ELSE NULL END AS other_public_id,
        CASE WHEN c.kind = 'direct' THEN other.display_name ELSE NULL END AS other_display_name,
        CASE WHEN c.kind = 'direct' THEN other.is_verified ELSE NULL END AS other_verified,
        CASE WHEN c.kind = 'direct' THEN avatar.updated_at ELSE NULL END AS other_avatar_updated_at,
        group_info.group_name,
        group_info.created_by_device_uuid,
        creator.public_id AS created_by_public_id,
        (SELECT COUNT(*) FROM conversation_members members
          WHERE members.conversation_uuid = c.conversation_uuid) AS member_count,
        (SELECT envelope_json FROM encrypted_messages m
          WHERE m.conversation_uuid = c.conversation_uuid
          ORDER BY m.created_at DESC LIMIT 1) AS latest_envelope,
        CASE
          WHEN COALESCE((SELECT MAX(delivery.created_at) FROM mls_deliveries delivery
            WHERE delivery.conversation_uuid = c.conversation_uuid
              AND delivery.packet_type = 'application'), 0) >
               COALESCE((SELECT MAX(message.created_at) FROM encrypted_messages message
            WHERE message.conversation_uuid = c.conversation_uuid), 0)
          THEN (SELECT MAX(delivery.created_at) FROM mls_deliveries delivery
            WHERE delivery.conversation_uuid = c.conversation_uuid
              AND delivery.packet_type = 'application')
          ELSE (SELECT MAX(message.created_at) FROM encrypted_messages message
            WHERE message.conversation_uuid = c.conversation_uuid)
        END AS latest_message_at
      FROM conversation_members mine
      JOIN conversations c ON c.conversation_uuid = mine.conversation_uuid
      LEFT JOIN conversation_members theirs
        ON c.kind = 'direct'
       AND theirs.conversation_uuid = c.conversation_uuid
       AND theirs.account_uuid <> mine.account_uuid
      LEFT JOIN accounts other ON other.account_uuid = theirs.account_uuid
      LEFT JOIN account_profile_avatars avatar ON avatar.account_uuid = other.account_uuid
      LEFT JOIN conversation_groups group_info
        ON group_info.conversation_uuid = c.conversation_uuid
      LEFT JOIN accounts creator ON creator.account_uuid = c.created_by
      WHERE mine.account_uuid = ?
      ) AS conversation_rows
      ORDER BY COALESCE(latest_message_at, created_at) DESC LIMIT 100
    ` : `
      SELECT * FROM (
      SELECT c.conversation_uuid, c.kind, c.created_at,
        other.public_id AS other_public_id, other.display_name AS other_display_name,
        other.is_verified AS other_verified,
        avatar.updated_at AS other_avatar_updated_at,
        NULL AS group_name,
        NULL AS created_by_device_uuid,
        creator.public_id AS created_by_public_id,
        (SELECT COUNT(*) FROM conversation_members members
          WHERE members.conversation_uuid = c.conversation_uuid) AS member_count,
        (SELECT envelope_json FROM encrypted_messages m
          WHERE m.conversation_uuid = c.conversation_uuid
          ORDER BY m.created_at DESC LIMIT 1) AS latest_envelope,
        CASE
          WHEN COALESCE((SELECT MAX(delivery.created_at) FROM mls_deliveries delivery
            WHERE delivery.conversation_uuid = c.conversation_uuid
              AND delivery.packet_type = 'application'), 0) >
               COALESCE((SELECT MAX(message.created_at) FROM encrypted_messages message
            WHERE message.conversation_uuid = c.conversation_uuid), 0)
          THEN (SELECT MAX(delivery.created_at) FROM mls_deliveries delivery
            WHERE delivery.conversation_uuid = c.conversation_uuid
              AND delivery.packet_type = 'application')
          ELSE (SELECT MAX(message.created_at) FROM encrypted_messages message
            WHERE message.conversation_uuid = c.conversation_uuid)
        END AS latest_message_at
      FROM conversation_members mine
      JOIN conversations c ON c.conversation_uuid = mine.conversation_uuid
      LEFT JOIN conversation_members theirs
        ON theirs.conversation_uuid = c.conversation_uuid AND theirs.account_uuid <> mine.account_uuid
      LEFT JOIN accounts other ON other.account_uuid = theirs.account_uuid
      LEFT JOIN account_profile_avatars avatar ON avatar.account_uuid = other.account_uuid
      LEFT JOIN accounts creator ON creator.account_uuid = c.created_by
      WHERE mine.account_uuid = ?
      ) AS conversation_rows
      ORDER BY COALESCE(latest_message_at, created_at) DESC LIMIT 100
    `;
    const rows = await env.DB.prepare(query)
      .bind(account.accountUuid)
      .all<Record<string, unknown>>();
    return json({ conversations: rows.results, groupFeaturesAvailable });
  }

  const deliveredReceiptMatch = path.match(
    /^conversations\/([0-9a-f-]+)\/messages\/([0-9a-f-]+)\/delivered$/i,
  );
  if (deliveredReceiptMatch &&
      validUuid(deliveredReceiptMatch[1]) &&
      validUuid(deliveredReceiptMatch[2])) {
    const conversationId = deliveredReceiptMatch[1]!.toLowerCase();
    const messageId = deliveredReceiptMatch[2]!.toLowerCase();
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!account.deviceId) {
      return json({ error: "registered_device_required" }, 409);
    }
    if (!(await member(env, conversationId, account.accountUuid))) {
      return json({ error: "conversation_not_found" }, 404);
    }
    const receipt = await env.DB.prepare(`
      SELECT message.sender_uuid, receipt.delivered_at
      FROM encrypted_messages message
      INNER JOIN message_receipts receipt
        ON receipt.message_uuid = message.message_uuid
       AND receipt.account_uuid = ?
      WHERE message.message_uuid = ?
        AND message.conversation_uuid = ?
        AND message.sender_uuid <> ?
        AND message.deleted_at IS NULL
      LIMIT 1
    `).bind(account.accountUuid, messageId, conversationId, account.accountUuid)
      .first<{ sender_uuid: string; delivered_at: number | null }>();
    if (!receipt) return json({ error: "message_not_for_recipient" }, 404);

    const now = Date.now();
    const updated = await env.DB.prepare(`
      UPDATE message_receipts
      SET delivered_at = ?
      WHERE message_uuid = ?
        AND account_uuid = ?
        AND delivered_at IS NULL
    `).bind(now, messageId, account.accountUuid).run();
    if (updated.meta.changes > 0) {
      await publishLiveEvent(
        env,
        [receipt.sender_uuid],
        { type: "receipt.updated", conversationId, createdAt: now },
      );
    }
    return json({
      ok: true,
      deliveredAt: receipt.delivered_at ?? now,
      duplicate: updated.meta.changes === 0,
    });
  }

  const readMatch = path.match(/^conversations\/([0-9a-f-]+)\/read$/i);
  if (readMatch && validUuid(readMatch[1])) {
    const conversationId = readMatch[1];
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!(await member(env, conversationId, account.accountUuid))) return json({ error: "conversation_not_found" }, 404);
    const now = Date.now();
    const unreadSenders = await env.DB.prepare(`
      SELECT DISTINCT message.sender_uuid
      FROM encrypted_messages message
      INNER JOIN message_receipts receipt ON receipt.message_uuid = message.message_uuid
      WHERE message.conversation_uuid = ?
        AND message.sender_uuid <> ?
        AND message.deleted_at IS NULL
        AND receipt.account_uuid = ?
        AND receipt.read_at IS NULL
    `).bind(conversationId, account.accountUuid, account.accountUuid)
      .all<{ sender_uuid: string }>();
    const updated = await env.DB.batch([
      env.DB.prepare("UPDATE conversation_members SET last_read_at = ? WHERE conversation_uuid = ? AND account_uuid = ?")
        .bind(now, conversationId, account.accountUuid),
      env.DB.prepare(`
        UPDATE message_receipts SET read_at = ?
        WHERE account_uuid = ? AND read_at IS NULL AND message_uuid IN (
          SELECT message_uuid FROM encrypted_messages
          WHERE conversation_uuid = ? AND sender_uuid <> ? AND deleted_at IS NULL
        )
      `).bind(now, account.accountUuid, conversationId, account.accountUuid),
    ]);
    if ((updated[1]?.meta.changes ?? 0) > 0) {
      await publishLiveEvent(
        env,
        unreadSenders.results.map((row) => row.sender_uuid),
        { type: "receipt.updated", conversationId, createdAt: now },
      );
    }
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
      const deliveredAt = Date.now();
      const delivered = await env.DB.prepare(`
        UPDATE message_receipts SET delivered_at = ?
        WHERE account_uuid = ? AND delivered_at IS NULL AND message_uuid IN (
          SELECT message_uuid FROM encrypted_messages
          WHERE conversation_uuid = ? AND sender_uuid <> ? AND created_at < ?
            AND deleted_at IS NULL
          ORDER BY created_at DESC LIMIT ?
        )
      `).bind(deliveredAt, account.accountUuid, conversationId, account.accountUuid, cursor, limit).run();
      if (delivered.meta.changes > 0) {
        const senders = await env.DB.prepare(`
          SELECT DISTINCT message.sender_uuid
          FROM encrypted_messages message
          INNER JOIN message_receipts receipt ON receipt.message_uuid = message.message_uuid
          WHERE message.conversation_uuid = ?
            AND message.sender_uuid <> ?
            AND receipt.account_uuid = ?
            AND receipt.delivered_at IS NOT NULL
        `).bind(conversationId, account.accountUuid, account.accountUuid)
          .all<{ sender_uuid: string }>();
        await publishLiveEvent(
          env,
          senders.results.map((row) => row.sender_uuid),
          { type: "receipt.updated", conversationId, createdAt: deliveredAt },
        );
      }
      const rows = await env.DB.prepare(`
        SELECT message_uuid, client_message_id, envelope_json, created_at,
          (SELECT sender.public_id FROM accounts sender
            WHERE sender.account_uuid = encrypted_messages.sender_uuid) AS sender_public_id,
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
      const keyId = env.MESSAGE_ENCRYPTION_PUBLIC_KEY
        ? await getCloudMessageKeyId(env.MESSAGE_ENCRYPTION_PUBLIC_KEY)
        : null;
      const messages = [];
      for (const row of rows.results.reverse()) {
        let envelope: unknown = null;
        try {
          envelope = JSON.parse(String(row.envelope_json));
        } catch {
          return json({ error: "stored_message_invalid" }, 503);
        }
        if (!isCloudMessageEnvelope(envelope)) {
          // Keep older opaque records visible in history without deleting or
          // attempting to reinterpret their previous account-key encryption.
          messages.push({ ...row, text: null, legacy_encrypted: true });
          continue;
        }
        if (!env.MESSAGE_ENCRYPTION_PRIVATE_KEY || !keyId) {
          return json({ error: "message_encryption_unavailable" }, 503);
        }
        let text: string;
        try {
          text = await decryptCloudMessage(
            env.MESSAGE_ENCRYPTION_PRIVATE_KEY,
            keyId,
            {
              conversationId,
              clientMessageId: String(row.client_message_id),
              senderPublicId: String(row.sender_public_id),
            },
            envelope,
          );
        } catch {
          return json({ error: "message_decryption_failed" }, 503);
        }
        messages.push({ ...row, text, legacy_encrypted: false });
      }
      return json({ messages });
    }
    if (request.method === "POST") {
      if (await isDirectConversationBlocked(env.DB, conversationId, account.accountUuid)) {
        return json({ error: "contact_blocked", message: "Отправка сообщений заблокирована." }, 403);
      }
      const body = await readJsonObject(request, 128 * 1024);
      if (!body || typeof body.clientMessageId !== "string" ||
        !/^[A-Za-z0-9_-]{16,80}$/.test(body.clientMessageId) ||
        !isCloudMessageEnvelope(body.envelope)) return json({ error: "invalid_encrypted_message" }, 400);
      if (!env.MESSAGE_ENCRYPTION_PRIVATE_KEY || !env.MESSAGE_ENCRYPTION_PUBLIC_KEY) {
        return json({ error: "message_encryption_unavailable" }, 503);
      }
      const keyId = await getCloudMessageKeyId(env.MESSAGE_ENCRYPTION_PUBLIC_KEY);
      try {
        // Validate the client envelope before storing it. Plaintext is held only
        // in memory; PostgreSQL receives only the encrypted envelope.
        await decryptCloudMessage(
          env.MESSAGE_ENCRYPTION_PRIVATE_KEY,
          keyId,
          { conversationId, clientMessageId: body.clientMessageId, senderPublicId: account.publicId },
          body.envelope,
        );
      } catch {
        return json({ error: "invalid_encrypted_message" }, 400);
      }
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
      const recipients = await env.DB.prepare(
        "SELECT account_uuid FROM conversation_members WHERE conversation_uuid = ? AND account_uuid <> ?",
      ).bind(conversationId, account.accountUuid).all<{ account_uuid: string }>();
      await publishLiveEvent(
        env,
        recipients.results.map((row) => row.account_uuid),
        { type: "message.created", conversationId, createdAt: now },
      );
      try {
        await sendMessagePushToAccounts(
          env,
          recipients.results.map((row) => row.account_uuid),
          conversationId,
          messageId,
        );
      } catch {
        // Push is a best-effort wake-up; the encrypted message is already durable.
      }
      return json({ ok: true, messageId, createdAt: now }, 201);
    }
    return json({ error: "method_not_allowed" }, 405);
  }

  return json({ error: "not_found" }, 404);
}
