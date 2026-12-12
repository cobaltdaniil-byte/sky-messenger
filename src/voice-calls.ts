import type { Env } from "./env.js";
import {
  originIsAllowed,
  resolveAuthenticatedAccount,
  type AuthenticatedAccount,
} from "./auth/handlers.js";
import { readJsonObject } from "./auth/validation.js";
import { sha256Base64Url } from "./auth/encoding.js";
import { publishLiveEvent } from "./live-events.js";

const PREFIX = "/api/v1/calls";
const CALL_TTL_MS = 45_000;
const TURN_CREDENTIAL_TTL_SECONDS = 15 * 60;
const MAX_SDP_BYTES = 32_000;
const MAX_ICE_CANDIDATE_BYTES = 2_048;
const MAX_ICE_SIGNALS_PER_DEVICE = 80;

type CallStatus = "ringing" | "accepted" | "declined" | "missed" | "cancelled" | "ended";

interface CallRow {
  call_uuid: string;
  conversation_uuid: string;
  caller_account_uuid: string;
  caller_device_uuid: string;
  caller_public_id: string;
  caller_display_name: string;
  callee_account_uuid: string;
  callee_device_uuid: string | null;
  callee_public_id: string;
  callee_display_name: string;
  status: CallStatus;
  created_at: number;
  expires_at: number;
  accepted_at: number | null;
  ended_at: number | null;
  offer_json?: string | null;
  answer_json?: string | null;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
  },
});

const validUuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function parseSessionDescription(value: unknown, expectedType: "offer" | "answer"): RTCSessionDescriptionInit | null {
  if (!isRecord(value) || value.type !== expectedType ||
      typeof value.sdp !== "string" || value.sdp.length < 20 ||
      new TextEncoder().encode(value.sdp).byteLength > MAX_SDP_BYTES ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value.sdp)) {
    return null;
  }
  return { type: expectedType, sdp: value.sdp };
}

function parseIceCandidate(value: unknown): RTCIceCandidateInit | null {
  if (!isRecord(value) || typeof value.candidate !== "string" ||
      value.candidate.length === 0 || value.candidate.length > MAX_ICE_CANDIDATE_BYTES) {
    return null;
  }
  const sdpMid = value.sdpMid === null || typeof value.sdpMid === "string" &&
    value.sdpMid.length <= 64 ? value.sdpMid as string | null : undefined;
  const sdpMLineIndex = value.sdpMLineIndex === null ||
    Number.isInteger(value.sdpMLineIndex) && (value.sdpMLineIndex as number) >= 0 &&
    (value.sdpMLineIndex as number) <= 65_535
    ? value.sdpMLineIndex as number | null : undefined;
  const usernameFragment = value.usernameFragment === undefined ||
    value.usernameFragment === null ||
    typeof value.usernameFragment === "string" && value.usernameFragment.length <= 256
    ? value.usernameFragment as string | null | undefined : undefined;
  if (sdpMid === undefined && value.sdpMid !== undefined ||
      sdpMLineIndex === undefined && value.sdpMLineIndex !== undefined ||
      usernameFragment === undefined && value.usernameFragment !== undefined) return null;
  return {
    candidate: value.candidate,
    ...(sdpMid !== undefined ? { sdpMid } : {}),
    ...(sdpMLineIndex !== undefined ? { sdpMLineIndex } : {}),
    ...(usernameFragment !== undefined ? { usernameFragment } : {}),
  };
}

function decodePayload(value: string | null | undefined): unknown {
  if (!value) return null;
  try { return JSON.parse(value) as unknown; } catch { return null; }
}

function parseCursor(value: string | null): { createdAt: number; signalId: string } | null {
  if (!value) return { createdAt: 0, signalId: "00000000-0000-0000-0000-000000000000" };
  const match = value.match(/^(\d{1,13})\.([0-9a-f-]{36})$/i);
  if (!match) return null;
  const createdAt = Number(match[1]);
  if (!Number.isSafeInteger(createdAt) || createdAt < 0 || !validUuid(match[2])) return null;
  return { createdAt, signalId: match[2].toLowerCase() };
}

function encodeCursor(createdAt: number, signalId: string): string {
  return String(createdAt) + "." + signalId;
}

async function activeCallRow(
  db: NonNullable<Env["DB"]>,
  callId: string,
): Promise<CallRow | null> {
  return db.prepare(`
    SELECT call.call_uuid, call.conversation_uuid,
      call.caller_account_uuid, call.caller_device_uuid,
      caller.public_id AS caller_public_id, caller.display_name AS caller_display_name,
      call.callee_account_uuid, call.callee_device_uuid,
      callee.public_id AS callee_public_id, callee.display_name AS callee_display_name,
      call.status, call.created_at, call.expires_at, call.accepted_at, call.ended_at,
      (SELECT payload_json FROM voice_call_signals signal
        WHERE signal.call_uuid = call.call_uuid AND signal.signal_type = 'offer'
        LIMIT 1) AS offer_json,
      (SELECT payload_json FROM voice_call_signals signal
        WHERE signal.call_uuid = call.call_uuid AND signal.signal_type = 'answer'
        LIMIT 1) AS answer_json
    FROM voice_calls call
    INNER JOIN accounts caller ON caller.account_uuid = call.caller_account_uuid
    INNER JOIN accounts callee ON callee.account_uuid = call.callee_account_uuid
    WHERE call.call_uuid = ?
    LIMIT 1
  `).bind(callId).first<CallRow>();
}

async function notifyCallChanged(
  env: Env,
  row: Pick<CallRow, "caller_account_uuid" | "callee_account_uuid" | "conversation_uuid">,
  exceptAccountUuid?: string,
): Promise<void> {
  const targets = [row.caller_account_uuid, row.callee_account_uuid]
    .filter((accountUuid) => accountUuid !== exceptAccountUuid);
  await publishLiveEvent(env, targets, {
    type: "call.changed",
    conversationId: row.conversation_uuid,
    createdAt: Date.now(),
  });
}

function toPublicCall(row: CallRow, currentAccountUuid: string) {
  const incoming = row.callee_account_uuid === currentAccountUuid;
  return {
    id: row.call_uuid,
    conversationId: row.conversation_uuid,
    direction: incoming ? "incoming" as const : "outgoing" as const,
    peer: incoming
      ? { publicId: row.caller_public_id, displayName: row.caller_display_name }
      : { publicId: row.callee_public_id, displayName: row.callee_display_name },
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    offer: decodePayload(row.offer_json) as RTCSessionDescriptionInit | null,
    answer: incoming ? null : decodePayload(row.answer_json) as RTCSessionDescriptionInit | null,
  };
}

async function consumeCallRateLimit(
  env: Env,
  accountUuid: string,
): Promise<boolean> {
  if (!env.DB) return false;
  const subjectHash = await sha256Base64Url("sky-voice-call-rate-limit-v1:" + accountUuid);
  const now = Date.now();
  const windowStart = Math.floor(now / 60_000) * 60_000;
  const result = await env.DB.prepare(`
    INSERT INTO auth_rate_limits (subject_hash, action, window_start, hits)
    VALUES (?, 'voice-call-initiate', ?, 1)
    ON CONFLICT(subject_hash, action, window_start)
    DO UPDATE SET hits = auth_rate_limits.hits + 1
    WHERE auth_rate_limits.hits < 6
  `).bind(subjectHash, windowStart).run();
  return result.meta.changes === 1;
}

async function turnCredentials(
  account: AuthenticatedAccount,
  env: Env,
): Promise<{ iceServers: RTCIceServer[]; relayAvailable: boolean; expiresAt: number }> {
  const stunUrls = (env.VOICE_STUN_URLS ?? "")
    .split(",").map((value) => value.trim()).filter(Boolean);
  const turnUrls = (env.VOICE_TURN_URLS ?? "")
    .split(",").map((value) => value.trim()).filter(Boolean);
  const iceServers: RTCIceServer[] = [];
  if (stunUrls.length > 0) iceServers.push({ urls: stunUrls });
  if (turnUrls.length > 0 && env.VOICE_TURN_SECRET) {
    const expiresAt = Math.floor(Date.now() / 1000) + TURN_CREDENTIAL_TTL_SECONDS;
    const username = String(expiresAt) + ":" + account.publicId;
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(env.VOICE_TURN_SECRET),
      { name: "HMAC", hash: "SHA-1" },
      false,
      ["sign"],
    );
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(username));
    const binary = Array.from(new Uint8Array(mac), (byte) => String.fromCharCode(byte)).join("");
    iceServers.push({
      urls: turnUrls,
      username,
      credential: btoa(binary),
    });
    return { iceServers, relayAvailable: true, expiresAt: expiresAt * 1000 };
  }
  if (iceServers.length === 0) throw new Error("voice_ice_not_configured");
  return { iceServers, relayAvailable: false, expiresAt: Date.now() + TURN_CREDENTIAL_TTL_SECONDS * 1000 };
}

export async function handleVoiceCallRequest(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response | null> {
  if (url.pathname !== PREFIX && !url.pathname.startsWith(PREFIX + "/")) return null;
  if (!originIsAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  if (!env.DB) return json({ error: "database_not_configured" }, 503);
  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) return json({ error: "not_authenticated", message: "Войди в аккаунт." }, 401);
  if (!account.deviceId) {
    return json({
      error: "registered_device_required",
      message: "Подтверди это устройство, чтобы совершать звонки.",
    }, 409);
  }

  const path = url.pathname === PREFIX ? "" : url.pathname.slice(PREFIX.length + 1);
  const now = Date.now();

  if (path === "ice-servers") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    try {
      return json(await turnCredentials(account, env));
    } catch (error) {
      if (error instanceof Error && error.message === "voice_ice_not_configured") {
        return json({
          error: "voice_ice_not_configured",
          message: "Сервер медиасвязи ещё не настроен.",
        }, 503);
      }
      return json({ error: "voice_ice_configuration_unavailable" }, 503);
    }
  }

  if (path === "" && request.method === "GET") {
    await env.DB.prepare(`
      UPDATE voice_calls SET status = 'missed', ended_at = ?
      WHERE status = 'ringing' AND expires_at <= ?
    `).bind(now, now).run();
    const listed = await env.DB.prepare(`
      SELECT call.call_uuid, call.conversation_uuid,
        call.caller_account_uuid, call.caller_device_uuid,
        caller.public_id AS caller_public_id, caller.display_name AS caller_display_name,
        call.callee_account_uuid, call.callee_device_uuid,
        callee.public_id AS callee_public_id, callee.display_name AS callee_display_name,
        call.status, call.created_at, call.expires_at, call.accepted_at, call.ended_at,
        (SELECT payload_json FROM voice_call_signals signal
          WHERE signal.call_uuid = call.call_uuid AND signal.signal_type = 'offer'
          LIMIT 1) AS offer_json,
        (SELECT payload_json FROM voice_call_signals signal
          WHERE signal.call_uuid = call.call_uuid AND signal.signal_type = 'answer'
          LIMIT 1) AS answer_json
      FROM voice_calls call
      INNER JOIN accounts caller ON caller.account_uuid = call.caller_account_uuid
      INNER JOIN accounts callee ON callee.account_uuid = call.callee_account_uuid
      WHERE (call.caller_account_uuid = ? OR call.callee_account_uuid = ?)
        AND call.status IN ('ringing', 'accepted')
      ORDER BY call.created_at DESC
      LIMIT 5
    `).bind(account.accountUuid, account.accountUuid).all<CallRow>();
    return json({ calls: (listed.results ?? []).map((row) => toPublicCall(row, account.accountUuid)) });
  }

  if (path === "" && request.method === "POST") {
    const body = await readJsonObject(request, MAX_SDP_BYTES + 4096);
    if (!body || Object.keys(body).some((key) => !["conversationId", "offer"].includes(key)) ||
        !validUuid(body.conversationId)) {
      return json({ error: "invalid_voice_call", message: "Не удалось создать звонок." }, 400);
    }
    const offer = parseSessionDescription(body.offer, "offer");
    if (!offer) return json({ error: "invalid_voice_offer", message: "Некорректное предложение звонка." }, 400);

    let peer: { account_uuid: string } | null = null;
    try {
      peer = await env.DB.prepare(`
        SELECT peer.account_uuid
        FROM conversations conversation
        INNER JOIN conversation_members mine
          ON mine.conversation_uuid = conversation.conversation_uuid
         AND mine.account_uuid = ?
        INNER JOIN conversation_members peer
          ON peer.conversation_uuid = conversation.conversation_uuid
         AND peer.account_uuid <> mine.account_uuid
        WHERE conversation.conversation_uuid = ?
          AND conversation.kind = 'direct'
          AND (SELECT COUNT(*) FROM conversation_members members
            WHERE members.conversation_uuid = conversation.conversation_uuid) = 2
          AND EXISTS (
            SELECT 1 FROM contact_requests relation
            WHERE relation.status = 'accepted'
              AND ((relation.requester_uuid = mine.account_uuid AND relation.recipient_uuid = peer.account_uuid)
                OR (relation.requester_uuid = peer.account_uuid AND relation.recipient_uuid = mine.account_uuid))
          )
          AND NOT EXISTS (
            SELECT 1 FROM contact_requests blocked
            WHERE blocked.status = 'blocked'
              AND ((blocked.requester_uuid = mine.account_uuid AND blocked.recipient_uuid = peer.account_uuid)
                OR (blocked.requester_uuid = peer.account_uuid AND blocked.recipient_uuid = mine.account_uuid))
          )
        LIMIT 1
      `).bind(account.accountUuid, body.conversationId).first<{ account_uuid: string }>();
    } catch {
      return json({ error: "voice_call_lookup_unavailable" }, 503);
    }
    if (!peer || peer.account_uuid === account.accountUuid) {
      return json({ error: "voice_call_peer_unavailable", message: "Звонить можно только контакту из личного чата." }, 403);
    }
    if (!await consumeCallRateLimit(env, account.accountUuid)) {
      return json({ error: "voice_call_rate_limited", message: "Слишком много попыток звонка. Повтори позже." }, 429);
    }
    const callId = crypto.randomUUID();
    const signalId = crypto.randomUUID();
    const expiresAt = now + CALL_TTL_MS;
    try {
      const results = await env.DB.batch([
        env.DB.prepare(`
          INSERT INTO voice_calls (
            call_uuid, conversation_uuid, caller_account_uuid, caller_device_uuid,
            callee_account_uuid, media_kind, status, created_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, 'audio', 'ringing', ?, ?)
        `).bind(callId, body.conversationId, account.accountUuid, account.deviceId,
          peer.account_uuid, now, expiresAt),
        env.DB.prepare(`
          INSERT INTO voice_call_signals (
            signal_uuid, call_uuid, sender_account_uuid, sender_device_uuid,
            signal_type, payload_json, created_at
          )
          SELECT ?, ?, ?, ?, 'offer', ?, ?
          WHERE EXISTS (
            SELECT 1 FROM voice_calls
            WHERE call_uuid = ? AND caller_account_uuid = ? AND caller_device_uuid = ?
              AND status = 'ringing'
          )
        `).bind(signalId, callId, account.accountUuid, account.deviceId,
          JSON.stringify(offer), now, callId, account.accountUuid, account.deviceId),
      ]);
      if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
        return json({ error: "voice_call_create_conflict" }, 409);
      }
    } catch {
      return json({
        error: "voice_call_already_active",
        message: "У одного из собеседников уже есть активный звонок.",
      }, 409);
    }
    const row = await activeCallRow(env.DB, callId);
    if (!row) return json({ error: "voice_call_not_found" }, 404);
    await notifyCallChanged(env, row, account.accountUuid);
    return json({ call: toPublicCall(row, account.accountUuid) }, 201);
  }

  const callPath = path.match(/^([0-9a-f-]{36})(?:\/(accept|decline|end|signals))?$/i);
  if (!callPath || !validUuid(callPath[1])) return json({ error: "not_found" }, 404);
  const callId = callPath[1].toLowerCase();
  const action = callPath[2] ?? "";

  const row = await activeCallRow(env.DB, callId);
  if (!row) return json({ error: "voice_call_not_found" }, 404);
  const isCaller = row.caller_account_uuid === account.accountUuid &&
    row.caller_device_uuid === account.deviceId;
  const isCallee = row.callee_account_uuid === account.accountUuid &&
    (row.callee_device_uuid === null || row.callee_device_uuid === account.deviceId);
  if (!isCaller && !isCallee) return json({ error: "voice_call_not_found" }, 404);

  if (action === "" && request.method === "GET") {
    if (row.status === "ringing" && row.expires_at <= now) {
      await env.DB.prepare(`
        UPDATE voice_calls SET status = 'missed', ended_at = ?
        WHERE call_uuid = ? AND status = 'ringing' AND expires_at <= ?
      `).bind(now, callId, now).run();
      const expired = await activeCallRow(env.DB, callId);
      if (expired) return json({ call: toPublicCall(expired, account.accountUuid) });
    }
    return json({ call: toPublicCall(row, account.accountUuid) });
  }

  if (action === "accept" && request.method === "POST") {
    if (!isCallee) return json({ error: "voice_call_wrong_device", message: "Звонок уже принят на другом устройстве." }, 409);
    const body = await readJsonObject(request, MAX_SDP_BYTES + 4096);
    if (!body || Object.keys(body).some((key) => key !== "answer")) {
      return json({ error: "invalid_voice_answer" }, 400);
    }
    const answer = parseSessionDescription(body.answer, "answer");
    if (!answer) return json({ error: "invalid_voice_answer" }, 400);
    if (row.status === "accepted" && row.callee_device_uuid === account.deviceId) {
      const existing = decodePayload(row.answer_json) as RTCSessionDescriptionInit | null;
      if (existing?.sdp === answer.sdp) return json({ ok: true, duplicate: true });
      return json({ error: "voice_call_already_answered" }, 409);
    }
    const acceptedAt = Date.now();
    const answerId = crypto.randomUUID();
    try {
      const results = await env.DB.batch([
        env.DB.prepare(`
          UPDATE voice_calls
          SET status = 'accepted', callee_device_uuid = ?, accepted_at = ?
          WHERE call_uuid = ? AND callee_account_uuid = ? AND status = 'ringing'
            AND expires_at > ? AND callee_device_uuid IS NULL
        `).bind(account.deviceId, acceptedAt, callId, account.accountUuid, acceptedAt),
        env.DB.prepare(`
          INSERT INTO voice_call_signals (
            signal_uuid, call_uuid, sender_account_uuid, sender_device_uuid,
            signal_type, payload_json, created_at
          )
          SELECT ?, ?, ?, ?, 'answer', ?, ?
          WHERE EXISTS (
            SELECT 1 FROM voice_calls
            WHERE call_uuid = ? AND status = 'accepted'
              AND callee_account_uuid = ? AND callee_device_uuid = ?
          )
        `).bind(answerId, callId, account.accountUuid, account.deviceId,
          JSON.stringify(answer), acceptedAt, callId, account.accountUuid, account.deviceId),
      ]);
      if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
        return json({ error: "voice_call_accept_conflict", message: "Звонок уже завершён или принят на другом устройстве." }, 409);
      }
    } catch {
      return json({ error: "voice_call_accept_conflict" }, 409);
    }
    const updated = await activeCallRow(env.DB, callId);
    if (updated) await notifyCallChanged(env, updated);
    return json({ ok: true, duplicate: false });
  }

  if (action === "decline" && request.method === "POST" ||
      action === "end" && request.method === "POST") {
    const targetStatus = action === "decline" ? "declined" :
      row.status === "ringing" ? (isCaller ? "cancelled" : "declined") : "ended";
    if (row.status !== "ringing" && row.status !== "accepted") {
      return json({ ok: true, alreadyEnded: true });
    }
    const updated = await env.DB.prepare(`
      UPDATE voice_calls SET status = ?, ended_at = ?
      WHERE call_uuid = ? AND status IN ('ringing', 'accepted')
        AND (
          (caller_account_uuid = ? AND caller_device_uuid = ?)
          OR
          (callee_account_uuid = ? AND (callee_device_uuid IS NULL OR callee_device_uuid = ?))
        )
    `).bind(targetStatus, Date.now(), callId,
      account.accountUuid, account.deviceId, account.accountUuid, account.deviceId).run();
    if (updated.meta.changes !== 1) return json({ error: "voice_call_end_conflict" }, 409);
    await notifyCallChanged(env, row);
    return json({ ok: true, status: targetStatus });
  }

  if (action === "signals" && request.method === "GET") {
    const cursor = parseCursor(url.searchParams.get("after"));
    if (!cursor) return json({ error: "invalid_voice_call_cursor" }, 400);
    const listed = await env.DB.prepare(`
      SELECT signal_uuid, signal_type, payload_json, created_at
      FROM voice_call_signals
      WHERE call_uuid = ? AND sender_account_uuid <> ?
        AND (created_at > ? OR (created_at = ? AND signal_uuid > ?))
      ORDER BY created_at ASC, signal_uuid ASC
      LIMIT 100
    `).bind(callId, account.accountUuid, cursor.createdAt, cursor.createdAt, cursor.signalId)
      .all<{ signal_uuid: string; signal_type: "offer" | "answer" | "ice"; payload_json: string; created_at: number }>();
    const signals = listed.results.map((signal) => ({
      id: signal.signal_uuid,
      type: signal.signal_type,
      payload: decodePayload(signal.payload_json),
      createdAt: signal.created_at,
    }));
    const last = listed.results.at(-1);
    return json({
      signals,
      nextCursor: last ? encodeCursor(last.created_at, last.signal_uuid) : url.searchParams.get("after"),
    });
  }

  if (action === "signals" && request.method === "POST") {
    if (row.status !== "ringing" && row.status !== "accepted") {
      return json({ error: "voice_call_not_active" }, 409);
    }
    if (!isCaller && !(isCallee && row.status === "accepted" &&
        row.callee_device_uuid === account.deviceId)) {
      return json({ error: "voice_call_wrong_device" }, 409);
    }
    const body = await readJsonObject(request, 8192);
    const candidate = body && Object.keys(body).length === 1
      ? parseIceCandidate(body.candidate) : null;
    if (!candidate) return json({ error: "invalid_voice_ice_candidate" }, 400);
    const count = await env.DB.prepare(`
      SELECT COUNT(*) AS total FROM voice_call_signals
      WHERE call_uuid = ? AND sender_device_uuid = ? AND signal_type = 'ice'
    `).bind(callId, account.deviceId).first<{ total: number }>();
    if ((count?.total ?? 0) >= MAX_ICE_SIGNALS_PER_DEVICE) {
      return json({ error: "voice_call_ice_limit" }, 429);
    }
    try {
      await env.DB.prepare(`
        INSERT INTO voice_call_signals (
          signal_uuid, call_uuid, sender_account_uuid, sender_device_uuid,
          signal_type, payload_json, created_at
        ) VALUES (?, ?, ?, ?, 'ice', ?, ?)
      `).bind(crypto.randomUUID(), callId, account.accountUuid, account.deviceId,
        JSON.stringify(candidate), Date.now()).run();
    } catch {
      return json({ error: "voice_call_signal_rejected" }, 409);
    }
    await notifyCallChanged(env, row, account.accountUuid);
    return json({ ok: true });
  }

  return json({ error: "method_not_allowed" }, 405);
}
