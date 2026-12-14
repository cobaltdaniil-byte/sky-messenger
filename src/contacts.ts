import type { D1Database, Env } from "./env.js";
import { keyedDigest } from "./auth/encoding.js";
import { originIsAllowed, resolveAuthenticatedAccount } from "./auth/handlers.js";
import { readJsonObject } from "./auth/validation.js";

const CONTACTS_PREFIX = "/api/v1/contacts/";
const MAX_LOOKUP_NUMBERS = 250;
const LOOKUP_WINDOW_MS = 10 * 60 * 1000;
const LOOKUPS_PER_WINDOW = 2;

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    },
  });
}

export function normalizeContactPhone(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/[ ()-]/g, "");
  return /^\+[1-9][0-9]{7,14}$/.test(normalized) ? normalized : null;
}

async function consumeLookupLimit(
  db: D1Database,
  secret: string,
  accountUuid: string,
  action: string,
  maximum: number,
): Promise<boolean> {
  const subjectHash = await keyedDigest(
    secret,
    "sky-contact-discovery-rate-v1",
    accountUuid,
  );
  const now = Date.now();
  const windowStart = Math.floor(now / LOOKUP_WINDOW_MS) * LOOKUP_WINDOW_MS;
  const result = await db.prepare(
    "INSERT INTO auth_rate_limits (subject_hash, action, window_start, hits) " +
    "VALUES (?, ?, ?, 1) " +
    "ON CONFLICT(subject_hash, action, window_start) " +
    "DO UPDATE SET hits = auth_rate_limits.hits + 1 " +
    "WHERE auth_rate_limits.hits < ?",
  ).bind(subjectHash, action, windowStart, maximum).run();

  if (now % (6 * 60 * 60 * 1000) < 60_000) {
    await db.prepare(
      "DELETE FROM auth_rate_limits " +
      "WHERE action IN ('contact-match', 'contact-phone') AND window_start < ?",
    ).bind(now - 7 * 24 * 60 * 60 * 1000).run();
  }

  return result.meta.changes === 1;
}

async function saveOwnPhone(
  request: Request,
  db: D1Database,
  secret: string,
  accountUuid: string,
): Promise<Response> {
  const body = await readJsonObject(request, 2_048);
  if (!body) return jsonResponse({ error: "invalid_request" }, 400);
  if (body.allowDiscovery !== true) {
    return jsonResponse({ error: "explicit_consent_required" }, 400);
  }

  const phoneNumber = normalizeContactPhone(body.phoneNumber);
  if (!phoneNumber) return jsonResponse({ error: "phone_number_invalid" }, 400);
  if (!(await consumeLookupLimit(db, secret, accountUuid, "contact-phone", 5))) {
    return jsonResponse({ error: "rate_limited" }, 429);
  }

  const phoneDigest = await keyedDigest(
    secret,
    "sky-contact-phone-index-v1",
    phoneNumber,
  );
  try {
    await db.prepare(
      "INSERT INTO account_phone_discovery (" +
      "account_uuid, phone_digest, discoverable, phone_ownership_verified_at, updated_at" +
      ") VALUES (?, ?, 1, NULL, ?) " +
      "ON CONFLICT(account_uuid) DO UPDATE SET " +
      "phone_digest = excluded.phone_digest, discoverable = 1, " +
      "phone_ownership_verified_at = NULL, updated_at = excluded.updated_at",
    ).bind(accountUuid, phoneDigest, Date.now()).run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/unique|duplicate/i.test(message)) {
      return jsonResponse({ error: "phone_already_registered" }, 409);
    }
    return jsonResponse({ error: "contact_discovery_unavailable" }, 503);
  }

  return jsonResponse({
    ok: true,
    phoneDiscoveryEnabled: true,
    phoneOwnershipVerified: false,
    storedValue: "keyed_hash_only",
  });
}

async function getOwnPhoneStatus(
  db: D1Database,
  accountUuid: string,
): Promise<Response> {
  const row = await db.prepare(
    "SELECT discoverable, phone_ownership_verified_at " +
    "FROM account_phone_discovery WHERE account_uuid = ?",
  ).bind(accountUuid).first<{
    discoverable: number | string;
    phone_ownership_verified_at: number | null;
  }>();
  return jsonResponse({
    ok: true,
    phoneDiscoveryEnabled: Number(row?.discoverable ?? 0) === 1,
    phoneOwnershipVerified: row?.phone_ownership_verified_at !== null &&
      row?.phone_ownership_verified_at !== undefined,
  });
}

async function removeOwnPhone(
  db: D1Database,
  accountUuid: string,
): Promise<Response> {
  await db.prepare(
    "DELETE FROM account_phone_discovery WHERE account_uuid = ?",
  ).bind(accountUuid).run();
  return jsonResponse({ ok: true, phoneDiscoveryEnabled: false });
}

interface PhoneMatchRow {
  phone_digest: string;
  public_id: string;
  display_name: string;
  is_verified: number | string;
}

async function matchContacts(
  request: Request,
  db: D1Database,
  secret: string,
  accountUuid: string,
): Promise<Response> {
  const body = await readJsonObject(request, 32 * 1024);
  if (!body || !Array.isArray(body.phoneNumbers) ||
      body.phoneNumbers.length < 1 ||
      body.phoneNumbers.length > MAX_LOOKUP_NUMBERS) {
    return jsonResponse({
      error: "phone_numbers_invalid",
      maximum: MAX_LOOKUP_NUMBERS,
    }, 400);
  }

  const normalized = new Set<string>();
  for (const candidate of body.phoneNumbers) {
    const phoneNumber = normalizeContactPhone(candidate);
    if (!phoneNumber) return jsonResponse({ error: "phone_number_invalid" }, 400);
    normalized.add(phoneNumber);
  }

  if (!(await consumeLookupLimit(db, secret, accountUuid, "contact-match", LOOKUPS_PER_WINDOW))) {
    return jsonResponse({ error: "rate_limited" }, 429);
  }

  const digestToPhone = new Map<string, string>();
  for (const phoneNumber of normalized) {
    const digest = await keyedDigest(secret, "sky-contact-phone-index-v1", phoneNumber);
    digestToPhone.set(digest, phoneNumber);
  }
  const digests = [...digestToPhone.keys()];
  const placeholders = digests.map(() => "?").join(", ");
  const rows = await db.prepare(
    "SELECT indexed.phone_digest, account.public_id, account.display_name, account.is_verified " +
    "FROM account_phone_discovery indexed " +
    "INNER JOIN accounts account ON account.account_uuid = indexed.account_uuid " +
    "WHERE indexed.discoverable = 1 AND indexed.phone_digest IN (" + placeholders + ") " +
    "AND indexed.account_uuid <> ? " +
    "AND NOT EXISTS (" +
      "SELECT 1 FROM contact_requests blocked WHERE blocked.status = 'blocked' AND (" +
        "(blocked.requester_uuid = ? AND blocked.recipient_uuid = indexed.account_uuid) OR " +
        "(blocked.requester_uuid = indexed.account_uuid AND blocked.recipient_uuid = ?)" +
      ")" +
    ") " +
    "AND NOT EXISTS (" +
      "SELECT 1 FROM admin_principals principal " +
      "WHERE principal.opaque_user_identifier = indexed.account_uuid" +
    ") " +
    "AND NOT EXISTS (" +
      "SELECT 1 FROM account_controls control " +
      "WHERE control.account_uuid = indexed.account_uuid AND control.status <> 'active' " +
      "AND (control.expires_at IS NULL OR control.expires_at > ?)" +
    ")",
  ).bind(...digests, accountUuid, accountUuid, accountUuid, Date.now())
    .all<PhoneMatchRow>();

  const matches = rows.results.map((row) => ({
    phoneNumber: digestToPhone.get(row.phone_digest) ?? "",
    account: {
      id: row.public_id,
      name: row.display_name,
      verified: Number(row.is_verified) === 1,
    },
    phoneOwnershipVerified: false,
  })).filter((match) => match.phoneNumber !== "");

  return jsonResponse({
    ok: true,
    checkedCount: normalized.size,
    matches,
  });
}

export async function handleContactsRequest(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response | null> {
  if (!url.pathname.startsWith(CONTACTS_PREFIX)) return null;
  if (!originIsAllowed(request)) return jsonResponse({ error: "origin_not_allowed" }, 403);

  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) return jsonResponse({ error: "not_authenticated" }, 401);
  if (!account.deviceId) {
    return jsonResponse({ error: "registered_device_required" }, 409);
  }
  if (!env.DB || !env.AUTH_INDEX_SECRET) {
    return jsonResponse({ error: "contact_discovery_not_configured" }, 503);
  }

  const endpoint = url.pathname.slice(CONTACTS_PREFIX.length);
  if (endpoint === "phone") {
    if (request.method === "GET") {
      return getOwnPhoneStatus(env.DB, account.accountUuid);
    }
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed", allow: "GET, POST" }, 405);
    }
    return saveOwnPhone(request, env.DB, env.AUTH_INDEX_SECRET, account.accountUuid);
  }

  if (endpoint === "phone/remove") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed", allow: "POST" }, 405);
    }
    return removeOwnPhone(env.DB, account.accountUuid);
  }

  if (endpoint === "match") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed", allow: "POST" }, 405);
    }
    return matchContacts(request, env.DB, env.AUTH_INDEX_SECRET, account.accountUuid);
  }

  return jsonResponse({ error: "not_found" }, 404);
}
