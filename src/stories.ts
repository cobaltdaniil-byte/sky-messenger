import type { Env } from "./env.js";
import { originIsAllowed, resolveAuthenticatedAccount } from "./auth/handlers.js";
import { readJsonObject } from "./auth/validation.js";
import { sha256Base64Url } from "./auth/encoding.js";
import { getCloudMessageKeyId } from "./cloud-message-crypto.js";
import { decryptCloudMedia, isCloudMediaEnvelope } from "./cloud-media-crypto.js";
import { publishLiveEvent } from "./live-events.js";

const API = "/api/v1/";
const STORY_TTL_MS = 24 * 60 * 60 * 1000;
const STORY_CREATE_LIMIT = 5;
const STORY_RATE_WINDOW_MS = 60 * 60 * 1000;
const MAX_CREATE_BODY_BYTES = 9_000_000;
const STORY_REACTIONS = new Set(["❤️", "👍", "😂", "🔥", "👏", "😮", "😢"]);
const PUBLIC_ID_PATTERN = /^(?:1|[0-9]{9})$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface StoryRow {
  story_uuid: string;
  author_account_uuid: string;
  story_kind: "photo" | "video" | "text";
  content_type: string;
  content_envelope_json: string;
  thumbnail_envelope_json: string | null;
  caption_envelope_json: string | null;
  audience_mode: "contacts" | "selected";
  byte_size: number;
  created_at: number;
  expires_at: number;
  author_public_id: string;
  author_display_name: string;
  author_verified: number | string;
  author_avatar_updated_at: number | string | null;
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

function validPublicId(value: unknown): value is string {
  return typeof value === "string" && PUBLIC_ID_PATTERN.test(value);
}

function validUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function allowedContentType(kind: unknown, contentType: unknown): contentType is string {
  if (typeof contentType !== "string") return false;
  if (kind === "photo") return ["image/jpeg", "image/png", "image/webp"].includes(contentType);
  if (kind === "video") return ["video/mp4", "video/webm"].includes(contentType);
  return kind === "text" && contentType === "text/plain";
}

function hasJpegSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function hasImageSignature(bytes: Uint8Array): boolean {
  if (hasJpegSignature(bytes)) return true;
  if (bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return true;
  return bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP";
}

function hasVideoSignature(bytes: Uint8Array, contentType: string): boolean {
  if (contentType === "video/mp4") {
    return bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp";
  }
  return bytes.length >= 4 &&
    bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
}

function decodeStoryText(bytes: Uint8Array, maximumCharacters: number): string | null {
  let value: string;
  try {
    value = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const normalized = value.normalize("NFC").trim();
  if (!normalized || Array.from(normalized).length > maximumCharacters ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(normalized)) return null;
  return normalized;
}

/**
 * Captions written before presentation metadata existed are plain UTF-8.
 * New captions are versioned JSON inside the same encrypted media envelope.
 * Return a canonical string for either form; never expose or store plaintext.
 */
function decodeStoryCaption(bytes: Uint8Array): string | null {
  let value: string;
  try {
    value = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const normalized = value.normalize("NFC").trim();
  if (!normalized || normalized.length > 1_200 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(normalized)) return null;

  try {
    const parsed: unknown = JSON.parse(normalized);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      if (record.version === 1) {
        if (typeof record.text !== "string" ||
            Array.from(record.text.normalize("NFC")).length > 500 ||
            /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(record.text) ||
            !["top", "center", "bottom"].includes(String(record.position)) ||
            !["small", "normal", "large"].includes(String(record.size)) ||
            !["none", "blue", "violet", "dark", "sunset", "green"].includes(String(record.background))) {
          return null;
        }
        return JSON.stringify({
          version: 1,
          text: record.text.normalize("NFC").trim(),
          position: record.position,
          size: record.size,
          background: record.background,
        });
      }
    }
  } catch {
    // Older captions are plain text and may contain JSON punctuation.
  }

  return Array.from(normalized).length <= 500 ? normalized : null;
}

async function consumeStoryCreateLimit(accountUuid: string, env: Env, now: number): Promise<boolean> {
  if (!env.DB) throw new Error("story_rate_limit_database_unavailable");
  const subjectHash = await sha256Base64Url("sky-story-create-v1:" + accountUuid);
  const windowStart = Math.floor(now / STORY_RATE_WINDOW_MS) * STORY_RATE_WINDOW_MS;
  const result = await env.DB.prepare(`
    INSERT INTO auth_rate_limits (subject_hash, action, window_start, hits)
    VALUES (?, 'story-create', ?, 1)
    ON CONFLICT(subject_hash, action, window_start)
    DO UPDATE SET hits = auth_rate_limits.hits + 1
    WHERE auth_rate_limits.hits < ?
  `).bind(subjectHash, windowStart, STORY_CREATE_LIMIT).run();
  return result.meta.changes === 1;
}

async function getEligibleAudience(
  env: Env,
  authorAccountUuid: string,
  publicIds: string[],
): Promise<string[]> {
  if (!env.DB || publicIds.length === 0) return [];
  const placeholders = publicIds.map(() => "?").join(", ");
  const rows = await env.DB.prepare(`
    SELECT target.account_uuid
    FROM accounts target
    WHERE target.public_id IN (${placeholders})
      AND target.account_uuid <> ?
      AND NOT EXISTS (
        SELECT 1 FROM admin_principals principal
        WHERE principal.opaque_user_identifier = target.account_uuid
      )
      AND NOT EXISTS (
        SELECT 1 FROM story_exclusions exclusion
        WHERE exclusion.author_account_uuid = ?
          AND exclusion.excluded_account_uuid = target.account_uuid
      )
      AND NOT EXISTS (
        SELECT 1 FROM contact_requests blocked
        WHERE blocked.status = 'blocked'
          AND (
            (blocked.requester_uuid = ? AND blocked.recipient_uuid = target.account_uuid)
            OR (blocked.requester_uuid = target.account_uuid AND blocked.recipient_uuid = ?)
          )
      )
      AND (
        EXISTS (
          SELECT 1 FROM contact_requests contact
          WHERE contact.status = 'accepted'
            AND (
              (contact.requester_uuid = ? AND contact.recipient_uuid = target.account_uuid)
              OR (contact.requester_uuid = target.account_uuid AND contact.recipient_uuid = ?)
            )
        )
        OR EXISTS (
          SELECT 1
          FROM conversations conversation
          INNER JOIN conversation_members author_member
            ON author_member.conversation_uuid = conversation.conversation_uuid
           AND author_member.account_uuid = ?
          INNER JOIN conversation_members target_member
            ON target_member.conversation_uuid = conversation.conversation_uuid
           AND target_member.account_uuid = target.account_uuid
          WHERE conversation.kind = 'direct'
        )
      )
  `).bind(
    ...publicIds,
    authorAccountUuid,
    authorAccountUuid,
    authorAccountUuid,
    authorAccountUuid,
    authorAccountUuid,
    authorAccountUuid,
    authorAccountUuid,
  ).all<{ account_uuid: string }>();
  return rows.results.map((row) => row.account_uuid);
}

function storyAccessPredicate(): string {
  return `(
    story.author_account_uuid = viewer.account_uuid
    OR (
      NOT EXISTS (
        SELECT 1 FROM contact_requests blocked
        WHERE blocked.status = 'blocked'
          AND (
            (blocked.requester_uuid = story.author_account_uuid AND blocked.recipient_uuid = viewer.account_uuid)
            OR (blocked.requester_uuid = viewer.account_uuid AND blocked.recipient_uuid = story.author_account_uuid)
          )
      )
      AND NOT EXISTS (
        SELECT 1 FROM story_exclusions exclusion
        WHERE exclusion.author_account_uuid = story.author_account_uuid
          AND exclusion.excluded_account_uuid = viewer.account_uuid
      )
      AND (
        (
          story.audience_mode = 'contacts'
          AND (
            EXISTS (
              SELECT 1 FROM contact_requests contact
              WHERE contact.status = 'accepted'
                AND (
                  (contact.requester_uuid = story.author_account_uuid AND contact.recipient_uuid = viewer.account_uuid)
                  OR (contact.requester_uuid = viewer.account_uuid AND contact.recipient_uuid = story.author_account_uuid)
                )
            )
            OR EXISTS (
              SELECT 1
              FROM conversations conversation
              INNER JOIN conversation_members author_member
                ON author_member.conversation_uuid = conversation.conversation_uuid
               AND author_member.account_uuid = story.author_account_uuid
              INNER JOIN conversation_members viewer_member
                ON viewer_member.conversation_uuid = conversation.conversation_uuid
               AND viewer_member.account_uuid = viewer.account_uuid
              WHERE conversation.kind = 'direct'
            )
          )
        )
        OR (
          story.audience_mode = 'selected'
          AND EXISTS (
            SELECT 1 FROM story_audience audience
            WHERE audience.story_uuid = story.story_uuid
              AND audience.viewer_account_uuid = viewer.account_uuid
          )
        )
      )
    )
  )`;
}

async function loadAccessibleStory(
  env: Env,
  accountUuid: string,
  storyId: string,
  now: number,
): Promise<StoryRow | null> {
  const predicate = storyAccessPredicate();
  return env.DB!.prepare(`
    WITH viewer AS (SELECT ? AS account_uuid)
    SELECT story.story_uuid, story.author_account_uuid, story.story_kind,
      story.content_type, story.content_envelope_json, story.thumbnail_envelope_json,
      story.caption_envelope_json, story.audience_mode, story.byte_size,
      story.created_at, story.expires_at,
      story.author_public_id_at_creation AS author_public_id,
      author.display_name AS author_display_name,
      author.is_verified AS author_verified,
      avatar.updated_at AS author_avatar_updated_at
    FROM stories story
    CROSS JOIN viewer
    INNER JOIN accounts author ON author.account_uuid = story.author_account_uuid
    LEFT JOIN account_profile_avatars avatar ON avatar.account_uuid = author.account_uuid
    WHERE story.story_uuid = ?
      AND story.expires_at > ?
      AND ${predicate}
    LIMIT 1
  `).bind(accountUuid, storyId, now).first<StoryRow>();
}

async function getStoryAudienceAccounts(
  env: Env,
  storyId: string,
  authorAccountUuid: string,
  audienceMode: "contacts" | "selected",
): Promise<string[]> {
  if (audienceMode === "selected") {
    const rows = await env.DB!.prepare(`
      SELECT audience.viewer_account_uuid AS account_uuid
      FROM story_audience audience
      INNER JOIN accounts target ON target.account_uuid = audience.viewer_account_uuid
      WHERE audience.story_uuid = ?
        AND NOT EXISTS (
          SELECT 1 FROM admin_principals principal
          WHERE principal.opaque_user_identifier = target.account_uuid
        )
        AND NOT EXISTS (
          SELECT 1 FROM story_exclusions exclusion
          WHERE exclusion.author_account_uuid = ?
            AND exclusion.excluded_account_uuid = target.account_uuid
        )
        AND NOT EXISTS (
          SELECT 1 FROM contact_requests blocked
          WHERE blocked.status = 'blocked'
            AND (
              (blocked.requester_uuid = ? AND blocked.recipient_uuid = target.account_uuid)
              OR (blocked.requester_uuid = target.account_uuid AND blocked.recipient_uuid = ?)
            )
        )
    `).bind(storyId, authorAccountUuid, authorAccountUuid, authorAccountUuid)
      .all<{ account_uuid: string }>();
    return rows.results.map((row) => row.account_uuid);
  }
  const rows = await env.DB!.prepare(`
    SELECT target.account_uuid
    FROM accounts target
    WHERE target.account_uuid <> ?
      AND NOT EXISTS (
        SELECT 1 FROM contact_requests blocked
        WHERE blocked.status = 'blocked'
          AND (
            (blocked.requester_uuid = ? AND blocked.recipient_uuid = target.account_uuid)
            OR (blocked.requester_uuid = target.account_uuid AND blocked.recipient_uuid = ?)
          )
      )
      AND NOT EXISTS (
        SELECT 1 FROM story_exclusions exclusion
        WHERE exclusion.author_account_uuid = ?
          AND exclusion.excluded_account_uuid = target.account_uuid
      )
      AND NOT EXISTS (
        SELECT 1 FROM admin_principals principal
        WHERE principal.opaque_user_identifier = target.account_uuid
      )
      AND (
        EXISTS (
          SELECT 1 FROM contact_requests contact
          WHERE contact.status = 'accepted'
            AND (
              (contact.requester_uuid = ? AND contact.recipient_uuid = target.account_uuid)
              OR (contact.requester_uuid = target.account_uuid AND contact.recipient_uuid = ?)
            )
        )
        OR EXISTS (
          SELECT 1
          FROM conversations conversation
          INNER JOIN conversation_members author_member
            ON author_member.conversation_uuid = conversation.conversation_uuid
           AND author_member.account_uuid = ?
          INNER JOIN conversation_members target_member
            ON target_member.conversation_uuid = conversation.conversation_uuid
           AND target_member.account_uuid = target.account_uuid
          WHERE conversation.kind = 'direct'
        )
      )
  `).bind(
    authorAccountUuid,
    authorAccountUuid,
    authorAccountUuid,
    authorAccountUuid,
    authorAccountUuid,
    authorAccountUuid,
    authorAccountUuid,
  ).all<{ account_uuid: string }>();
  return rows.results.map((row) => row.account_uuid);
}

async function decryptStoryAsset(
  env: Env,
  story: StoryRow,
  assetKind: "content" | "thumbnail" | "caption",
): Promise<Uint8Array | null> {
  if (!env.MESSAGE_ENCRYPTION_PRIVATE_KEY || !env.MESSAGE_ENCRYPTION_PUBLIC_KEY) return null;
  const value = assetKind === "content"
    ? story.content_envelope_json
    : assetKind === "thumbnail"
      ? story.thumbnail_envelope_json
      : story.caption_envelope_json;
  if (!value) return null;
  let envelope: unknown;
  try {
    envelope = JSON.parse(value);
  } catch {
    throw new Error("stored_story_envelope_invalid");
  }
  if (!isCloudMediaEnvelope(envelope)) throw new Error("stored_story_envelope_invalid");
  const keyId = await getCloudMessageKeyId(env.MESSAGE_ENCRYPTION_PUBLIC_KEY);
  return decryptCloudMedia(
    env.MESSAGE_ENCRYPTION_PRIVATE_KEY,
    keyId,
    {
      storyId: story.story_uuid,
      authorPublicId: story.author_public_id,
      assetKind,
    },
    envelope,
  );
}

function binaryResponse(bytes: Uint8Array, contentType: string): Response {
  return new Response(bytes.slice().buffer, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
    },
  });
}

async function markStoryViewed(env: Env, story: StoryRow, viewerAccountUuid: string): Promise<void> {
  if (story.author_account_uuid === viewerAccountUuid) return;
  const viewedAt = Date.now();
  const inserted = await env.DB!.prepare(`
    INSERT INTO story_views (story_uuid, viewer_account_uuid, viewed_at)
    VALUES (?, ?, ?)
    ON CONFLICT(story_uuid, viewer_account_uuid) DO NOTHING
  `).bind(story.story_uuid, viewerAccountUuid, viewedAt).run();
  if (inserted.meta.changes > 0) {
    await publishStoryChanged(env, [story.author_account_uuid], story.story_uuid, viewedAt);
  }
}

async function publishStoryChanged(
  env: Env,
  accounts: string[],
  storyId: string,
  createdAt: number,
): Promise<void> {
  if (accounts.length === 0) return;
  try {
    await publishLiveEvent(env, accounts, {
      type: "stories.changed",
      conversationId: storyId,
      createdAt,
    });
  } catch {
    // Live events are a best-effort wake-up; API polling remains authoritative.
  }
}

export async function handleStoriesRequest(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response | null> {
  const pathname = url.pathname;
  if (!pathname.startsWith(API + "stories") &&
      !pathname.startsWith(API + "story-exclusions")) return null;

  if (!originIsAllowed(request)) {
    return json({ error: "origin_not_allowed", message: "Запрос отклонён политикой безопасности." }, 403);
  }
  if (!env.DB) return json({ error: "database_not_configured" }, 503);
  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) return json({ error: "not_authenticated", message: "Войди в аккаунт." }, 401);

  const now = Date.now();
  // Visibility is filtered by expires_at even if cleanup has not run yet.
  // Lazy deletion is best-effort; the periodic VDS cleanup is added separately.
  try {
    await env.DB.prepare("DELETE FROM stories WHERE expires_at <= ?").bind(now).run();
  } catch {
    // A transient cleanup problem must not hide still-active stories.
  }

  const path = pathname.slice(API.length);
  if (path === "stories" && request.method === "GET") {
    const rows = await env.DB.prepare(`
      WITH viewer AS (SELECT ? AS account_uuid)
      SELECT story.story_uuid, story.story_kind, story.content_type,
        story.author_account_uuid, story.created_at, story.expires_at,
        author.public_id AS author_public_id,
        author.display_name AS author_display_name,
        author.is_verified AS author_verified,
        avatar.updated_at AS author_avatar_updated_at,
        CASE WHEN view.viewer_account_uuid IS NULL THEN 0 ELSE 1 END AS viewed,
        CASE WHEN story.caption_envelope_json IS NULL THEN 0 ELSE 1 END AS has_caption,
        (SELECT COUNT(*) FROM story_reactions reaction
          WHERE reaction.story_uuid = story.story_uuid) AS reaction_count,
        (SELECT reaction.reaction FROM story_reactions reaction
          WHERE reaction.story_uuid = story.story_uuid
            AND reaction.viewer_account_uuid = viewer.account_uuid
          LIMIT 1) AS my_reaction,
        CASE WHEN story.author_account_uuid = viewer.account_uuid THEN
          (SELECT COUNT(*) FROM story_views story_view WHERE story_view.story_uuid = story.story_uuid)
          ELSE NULL END AS viewer_count
      FROM stories story
      CROSS JOIN viewer
      INNER JOIN accounts author ON author.account_uuid = story.author_account_uuid
      LEFT JOIN account_profile_avatars avatar ON avatar.account_uuid = author.account_uuid
      LEFT JOIN story_views view
        ON view.story_uuid = story.story_uuid
       AND view.viewer_account_uuid = viewer.account_uuid
      WHERE story.expires_at > ?
        AND ${storyAccessPredicate()}
      ORDER BY story.created_at DESC
      LIMIT 300
    `).bind(account.accountUuid, now).all<Record<string, unknown>>();
    return json({
      ok: true,
      stories: rows.results.map((row) => ({
        id: row.story_uuid,
        kind: row.story_kind,
        contentType: row.content_type,
        authorPublicId: row.author_public_id,
        authorName: row.author_display_name,
        authorVerified: Number(row.author_verified) === 1,
        authorAvatarUpdatedAt: row.author_avatar_updated_at === null
          ? null : Number(row.author_avatar_updated_at),
        createdAt: Number(row.created_at),
        expiresAt: Number(row.expires_at),
        viewed: Number(row.viewed) === 1,
        reactionCount: Number(row.reaction_count ?? 0),
        myReaction: row.my_reaction ?? null,
        viewerCount: row.viewer_count === null ? null : Number(row.viewer_count),
        contentUrl: "/api/v1/stories/" + encodeURIComponent(String(row.story_uuid)) + "/content",
        thumbnailUrl: row.story_kind === "text" ? null :
          "/api/v1/stories/" + encodeURIComponent(String(row.story_uuid)) + "/thumbnail",
        captionUrl: Number(row.has_caption) === 1
          ? "/api/v1/stories/" + encodeURIComponent(String(row.story_uuid)) + "/caption"
          : null,
      })),
    });
  }

  if (path === "story-exclusions" && request.method === "GET") {
    const rows = await env.DB.prepare(`
      SELECT account.public_id, account.display_name, exclusion.created_at
      FROM story_exclusions exclusion
      INNER JOIN accounts account ON account.account_uuid = exclusion.excluded_account_uuid
      WHERE exclusion.author_account_uuid = ?
      ORDER BY exclusion.created_at DESC
      LIMIT 500
    `).bind(account.accountUuid).all<Record<string, unknown>>();
    return json({
      ok: true,
      exclusions: rows.results.map((row) => ({
        publicId: row.public_id,
        displayName: row.display_name,
        createdAt: Number(row.created_at),
      })),
    });
  }

  if (path === "story-exclusions" && request.method === "PUT") {
    const body = await readJsonObject(request, 4096);
    if (!body || Object.keys(body).length !== 1 || !validPublicId(body.publicId)) {
      return json({ error: "invalid_public_id" }, 400);
    }
    const target = await env.DB.prepare(
      "SELECT account_uuid FROM accounts WHERE public_id = ?",
    ).bind(body.publicId).first<{ account_uuid: string }>();
    if (!target || target.account_uuid === account.accountUuid) {
      return json({ error: "account_not_found" }, 404);
    }
    await env.DB.prepare(`
      INSERT INTO story_exclusions (author_account_uuid, excluded_account_uuid, created_at)
      VALUES (?, ?, ?)
      ON CONFLICT(author_account_uuid, excluded_account_uuid) DO NOTHING
    `).bind(account.accountUuid, target.account_uuid, now).run();
    return json({ ok: true, excluded: true });
  }

  if (path.startsWith("story-exclusions/") && request.method === "DELETE") {
    const publicId = path.slice("story-exclusions/".length);
    if (!validPublicId(publicId)) return json({ error: "invalid_public_id" }, 400);
    const removed = await env.DB.prepare(`
      DELETE FROM story_exclusions
      WHERE author_account_uuid = ?
        AND excluded_account_uuid = (
          SELECT account_uuid FROM accounts WHERE public_id = ?
        )
    `).bind(account.accountUuid, publicId).run();
    return json({ ok: true, removed: removed.meta.changes > 0 });
  }

  if (path === "stories" && request.method === "POST") {
    const body = await readJsonObject(request, MAX_CREATE_BODY_BYTES);
    if (!body ||
        !validUuid(body.storyId) ||
        !["photo", "video", "text"].includes(String(body.kind)) ||
        !allowedContentType(body.kind, body.contentType) ||
        !isCloudMediaEnvelope(body.contentEnvelope) ||
        (body.thumbnailEnvelope !== undefined && body.thumbnailEnvelope !== null &&
          !isCloudMediaEnvelope(body.thumbnailEnvelope)) ||
        (body.captionEnvelope !== undefined && body.captionEnvelope !== null &&
          !isCloudMediaEnvelope(body.captionEnvelope)) ||
        (body.audienceMode !== undefined && body.audienceMode !== "contacts" && body.audienceMode !== "selected")) {
      return json({ error: "invalid_story", message: "Не удалось подготовить историю. Проверь файл и повтори попытку." }, 400);
    }
    const kind = body.kind as "photo" | "video" | "text";
    const contentType = body.contentType as string;
    const audienceMode = (body.audienceMode ?? "contacts") as "contacts" | "selected";
    const selectedPublicIdsValue = body.audienceMode === "selected"
      ? body.audiencePublicIds
      : [];
    const selectedPublicIds = Array.isArray(selectedPublicIdsValue)
      ? selectedPublicIdsValue as string[]
      : [];
    if (audienceMode === "selected" &&
        (!Array.isArray(selectedPublicIds) || selectedPublicIds.length < 1 ||
          selectedPublicIds.length > 200 ||
          !selectedPublicIds.every(validPublicId) ||
          new Set(selectedPublicIds).size !== selectedPublicIds.length)) {
      return json({ error: "invalid_story_audience", message: "Выбери от 1 до 200 получателей истории." }, 400);
    }
    if (audienceMode !== "selected" && body.audiencePublicIds !== undefined) {
      return json({ error: "invalid_story_audience" }, 400);
    }

    if (!env.MESSAGE_ENCRYPTION_PRIVATE_KEY || !env.MESSAGE_ENCRYPTION_PUBLIC_KEY) {
      return json({ error: "story_encryption_unavailable", message: "Загрузка историй временно недоступна." }, 503);
    }
    if (kind === "text" && body.thumbnailEnvelope !== undefined && body.thumbnailEnvelope !== null) {
      return json({ error: "unexpected_story_thumbnail", message: "Текстовой истории миниатюра не нужна." }, 400);
    }
    if (kind !== "text" && !body.thumbnailEnvelope) {
      return json({ error: "story_thumbnail_required", message: "Для фото и видео нужна миниатюра." }, 400);
    }

    let eligibleAudience: string[] = [];
    if (audienceMode === "selected") {
      eligibleAudience = await getEligibleAudience(env, account.accountUuid, selectedPublicIds);
      if (eligibleAudience.length !== selectedPublicIds.length) {
        return json({
          error: "invalid_story_audience",
          message: "В выбранную аудиторию можно добавить только контакт или собеседника личного чата SKY.",
        }, 400);
      }
    }

    const keyId = await getCloudMessageKeyId(env.MESSAGE_ENCRYPTION_PUBLIC_KEY);
    let contentBytes: Uint8Array | null = null;
    let thumbnailBytes: Uint8Array | null = null;
    let captionBytes: Uint8Array | null = null;
    let contentByteSize = 0;
    try {
      contentBytes = await decryptCloudMedia(
        env.MESSAGE_ENCRYPTION_PRIVATE_KEY,
        keyId,
        { storyId: body.storyId, authorPublicId: account.publicId, assetKind: "content" },
        body.contentEnvelope,
      );
      contentByteSize = contentBytes.byteLength;
      if (kind === "photo" && !hasImageSignature(contentBytes)) {
        return json({ error: "invalid_story_media", message: "Файл не похож на поддерживаемую фотографию." }, 400);
      }
      if (kind === "video" && !hasVideoSignature(contentBytes, contentType)) {
        return json({ error: "invalid_story_media", message: "Файл не похож на поддерживаемое видео." }, 400);
      }
      if (kind === "text" && !decodeStoryText(contentBytes, 2_000)) {
        return json({ error: "invalid_story_text", message: "Текст истории должен содержать не более 2 000 символов." }, 400);
      }

      if (body.thumbnailEnvelope) {
        thumbnailBytes = await decryptCloudMedia(
          env.MESSAGE_ENCRYPTION_PRIVATE_KEY,
          keyId,
          { storyId: body.storyId, authorPublicId: account.publicId, assetKind: "thumbnail" },
          body.thumbnailEnvelope,
        );
        if (!hasJpegSignature(thumbnailBytes)) {
          return json({ error: "invalid_story_thumbnail", message: "Миниатюра истории повреждена." }, 400);
        }
      }
      if (body.captionEnvelope) {
        captionBytes = await decryptCloudMedia(
          env.MESSAGE_ENCRYPTION_PRIVATE_KEY,
          keyId,
          { storyId: body.storyId, authorPublicId: account.publicId, assetKind: "caption" },
          body.captionEnvelope,
        );
        if (!decodeStoryCaption(captionBytes)) {
          return json({ error: "invalid_story_caption", message: "Подпись не должна превышать 500 символов." }, 400);
        }
      }
    } catch {
      return json({ error: "invalid_story_envelope", message: "Не удалось проверить зашифрованную историю." }, 400);
    } finally {
      contentBytes?.fill(0);
      thumbnailBytes?.fill(0);
      captionBytes?.fill(0);
    }

    let withinLimit: boolean;
    try {
      withinLimit = await consumeStoryCreateLimit(account.accountUuid, env, now);
    } catch {
      return json({ error: "story_rate_limit_unavailable", message: "Публикация временно недоступна." }, 503);
    }
    if (!withinLimit) {
      return json({ error: "story_rate_limited", message: "Можно опубликовать не более пяти историй в час." }, 429);
    }

    const expiresAt = now + STORY_TTL_MS;
    const statements = [
      env.DB.prepare(`
        INSERT INTO stories (
          story_uuid, author_account_uuid, author_public_id_at_creation,
          story_kind, content_type, content_envelope_json, thumbnail_envelope_json,
          caption_envelope_json, audience_mode, byte_size, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        body.storyId as string,
        account.accountUuid,
        account.publicId,
        kind,
        contentType,
        JSON.stringify(body.contentEnvelope),
        body.thumbnailEnvelope ? JSON.stringify(body.thumbnailEnvelope) : null,
        body.captionEnvelope ? JSON.stringify(body.captionEnvelope) : null,
        audienceMode,
        contentByteSize,
        now,
        expiresAt,
      ),
      ...eligibleAudience.map((viewerUuid) => env.DB!.prepare(`
        INSERT INTO story_audience (story_uuid, viewer_account_uuid, added_at)
        VALUES (?, ?, ?)
        ON CONFLICT(story_uuid, viewer_account_uuid) DO NOTHING
      `).bind(body.storyId as string, viewerUuid, now)),
    ];
    try {
      await env.DB.batch(statements);
    } catch {
      return json({ error: "story_create_failed", message: "Не удалось опубликовать историю." }, 409);
    }

    const audience = await getStoryAudienceAccounts(env, body.storyId, account.accountUuid, audienceMode);
    await publishStoryChanged(env, audience, body.storyId, now);
    return json({
      ok: true,
      story: {
        id: body.storyId,
        kind,
        contentType,
        createdAt: now,
        expiresAt,
        audienceMode,
        viewerCount: 0,
      },
    }, 201);
  }

  const storyMatch = path.match(/^stories\/([0-9a-f-]{36})(?:\/(content|thumbnail|caption|viewers|reaction))?$/i);
  if (!storyMatch || !validUuid(storyMatch[1])) {
    return json({ error: "not_found" }, 404);
  }
  const storyId = storyMatch[1];
  const action = storyMatch[2] ?? "";
  const story = await loadAccessibleStory(env, account.accountUuid, storyId, now);
  if (!story) return json({ error: "story_not_found", message: "История недоступна или срок её действия истёк." }, 404);

  if (action === "caption" && request.method === "GET") {
    if (!story.caption_envelope_json) return json({ error: "story_caption_not_found" }, 404);
    let bytes: Uint8Array | null = null;
    try {
      bytes = await decryptStoryAsset(env, story, "caption");
      if (!bytes) return json({ error: "story_encryption_unavailable" }, 503);
      const caption = decodeStoryCaption(bytes);
      if (!caption) return json({ error: "story_caption_invalid" }, 503);
      return new Response(caption, { status: 200, headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
      } });
    } catch {
      return json({ error: "story_decryption_failed" }, 503);
    } finally {
      bytes?.fill(0);
    }
  }

  if ((action === "content" || action === "thumbnail") && request.method === "GET") {
    const assetKind = action === "content" ? "content" : "thumbnail";
    if (assetKind === "thumbnail" && story.story_kind === "text") {
      return json({ error: "story_thumbnail_not_found" }, 404);
    }
    let bytes: Uint8Array | null = null;
    try {
      bytes = await decryptStoryAsset(env, story, assetKind);
      if (!bytes) return json({ error: "story_encryption_unavailable" }, 503);
      if (assetKind === "content") await markStoryViewed(env, story, account.accountUuid);
      const contentType = assetKind === "thumbnail" ? "image/jpeg" : story.content_type;
      return binaryResponse(bytes, contentType);
    } catch {
      return json({ error: "story_decryption_failed", message: "Не удалось открыть историю." }, 503);
    } finally {
      bytes?.fill(0);
    }
  }

  if (action === "viewers" && request.method === "GET") {
    if (story.author_account_uuid !== account.accountUuid) {
      return json({ error: "story_viewers_forbidden" }, 403);
    }
    const rows = await env.DB.prepare(`
      SELECT account.public_id, account.display_name, account.is_verified,
        avatar.updated_at AS avatar_updated_at, view.viewed_at
      FROM story_views view
      INNER JOIN accounts account ON account.account_uuid = view.viewer_account_uuid
      LEFT JOIN account_profile_avatars avatar ON avatar.account_uuid = account.account_uuid
      WHERE view.story_uuid = ?
      ORDER BY view.viewed_at DESC
      LIMIT 500
    `).bind(storyId).all<Record<string, unknown>>();
    return json({
      ok: true,
      viewers: rows.results.map((row) => ({
        publicId: row.public_id,
        displayName: row.display_name,
        verified: Number(row.is_verified) === 1,
        avatarUpdatedAt: row.avatar_updated_at === null ? null : Number(row.avatar_updated_at),
        viewedAt: Number(row.viewed_at),
      })),
    });
  }

  if (action === "reaction" && request.method === "PUT") {
    if (story.author_account_uuid === account.accountUuid) {
      return json({ error: "story_author_cannot_react" }, 400);
    }
    const body = await readJsonObject(request, 4096);
    if (!body || Object.keys(body).length !== 1 ||
        typeof body.reaction !== "string" || !STORY_REACTIONS.has(body.reaction)) {
      return json({ error: "invalid_story_reaction" }, 400);
    }
    await env.DB.prepare(`
      INSERT INTO story_reactions (story_uuid, viewer_account_uuid, reaction, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(story_uuid, viewer_account_uuid)
      DO UPDATE SET reaction = excluded.reaction, updated_at = excluded.updated_at
    `).bind(storyId, account.accountUuid, body.reaction, now, now).run();
    await publishStoryChanged(env, [story.author_account_uuid], storyId, now);
    return json({ ok: true, reaction: body.reaction });
  }

  if (action === "reaction" && request.method === "DELETE") {
    const removed = await env.DB.prepare(`
      DELETE FROM story_reactions
      WHERE story_uuid = ? AND viewer_account_uuid = ?
    `).bind(storyId, account.accountUuid).run();
    await publishStoryChanged(env, [story.author_account_uuid], storyId, now);
    return json({ ok: true, removed: removed.meta.changes > 0 });
  }

  if (!action && request.method === "DELETE") {
    if (story.author_account_uuid !== account.accountUuid) {
      return json({ error: "story_delete_forbidden" }, 403);
    }
    const audience = await getStoryAudienceAccounts(env, storyId, account.accountUuid, story.audience_mode);
    await env.DB.prepare(
      "DELETE FROM stories WHERE story_uuid = ? AND author_account_uuid = ?",
    ).bind(storyId, account.accountUuid).run();
    await publishStoryChanged(env, audience, storyId, now);
    return json({ ok: true, deleted: true });
  }

  return json({ error: "method_not_allowed" }, 405);
}
