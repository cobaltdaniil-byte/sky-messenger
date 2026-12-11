import type { D1Database, Env } from "./env.js";
import {
  deserializeProtocolValue,
  keyedDigest,
  randomToken,
  serializeProtocolValue,
  sha256Base64Url,
} from "./auth/encoding.js";
import { ensureOpaqueReady, opaque } from "./auth/opaque-runtime.js";
import { isOpaqueIdentifier, normalizeLogin, readJsonObject } from "./auth/validation.js";
import { originIsAllowed } from "./auth/handlers.js";

const PREFIX = "/api/v1/admin/auth/";
const SESSION_COOKIE = "__Host-sky_admin_session";
const DUMMY_ADMIN_IDENTIFIER = "sky-admin-opaque-dummy-login-v1";
const LOGIN_TTL_MS = 2 * 60 * 1000;
const SESSION_LIFETIME_SECONDS = 8 * 60 * 60;

interface AdminChallengeRow {
  admin_id: string;
  opaque_user_identifier: string;
  server_login_state: string;
  is_dummy: number;
  expires_at: number;
}

export interface AuthenticatedAdmin {
  adminId: string;
  displayName: string;
  role: "owner" | "admin" | "moderator" | "support";
}

function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  const output = new Headers(headers);
  output.set("Content-Type", "application/json; charset=utf-8");
  output.set("Cache-Control", "no-store");
  output.set("Pragma", "no-cache");
  output.set("X-Content-Type-Options", "nosniff");
  output.set("Referrer-Policy", "no-referrer");
  output.set("X-Frame-Options", "DENY");
  return new Response(JSON.stringify(body), { status, headers: output });
}

function fail(status: number, error: string, message: string): Response {
  return json({ error, message }, status);
}

function methodNotAllowed(allow: string): Response {
  return json({ error: "method_not_allowed" }, 405, { Allow: allow });
}

function getAdminSessionToken(request: Request): string | null {
  const cookie = request.headers.get("Cookie");
  if (!cookie) return null;
  for (const part of cookie.split(";")) {
    const [name, ...valueParts] = part.trim().split("=");
    if (name !== SESSION_COOKIE) continue;
    const value = valueParts.join("=");
    return /^[A-Za-z0-9_-]{43}$/u.test(value) ? value : null;
  }
  return null;
}

function adminSessionCookie(token: string): string {
  return SESSION_COOKIE + "=" + token +
    "; Max-Age=" + SESSION_LIFETIME_SECONDS +
    "; Path=/; Secure; HttpOnly; SameSite=Strict";
}

function clearAdminSessionCookie(): string {
  return SESSION_COOKIE + "=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict";
}

async function requireAdminAuthEnvironment(env: Env): Promise<
  | { ok: true; db: D1Database; serverSetup: string; authIndexSecret: string; dummyRecord: string }
  | { ok: false; response: Response }
> {
  if (env.AUTH_ENABLED !== "true") {
    return { ok: false, response: fail(503, "authentication_disabled", "Авторизация временно отключена.") };
  }
  if (!env.DB) {
    return { ok: false, response: fail(503, "database_not_configured", "База данных недоступна.") };
  }
  if (!env.OPAQUE_SERVER_SETUP || !env.AUTH_INDEX_SECRET || !env.OPAQUE_DUMMY_REGISTRATION_RECORD) {
    return { ok: false, response: fail(503, "admin_auth_not_configured", "Защищённый вход администратора не настроен.") };
  }
  await ensureOpaqueReady();
  return {
    ok: true,
    db: env.DB,
    serverSetup: env.OPAQUE_SERVER_SETUP,
    authIndexSecret: env.AUTH_INDEX_SECRET,
    dummyRecord: env.OPAQUE_DUMMY_REGISTRATION_RECORD,
  };
}

async function consumeAdminRateLimit(
  db: D1Database,
  secret: string,
  request: Request,
  action: string,
  limit: number,
): Promise<boolean> {
  const forwarded = request.headers.get("CF-Connecting-IP") ??
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ?? "unknown";
  const subjectHash = await keyedDigest(secret, "sky-admin-rate-limit-v1", forwarded + ":" + action);
  const windowStart = Math.floor(Date.now() / 60_000) * 60_000;
  const row = await db.prepare(`
    INSERT INTO admin_auth_rate_limits (subject_hash, action, window_start, hits)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(subject_hash, action, window_start)
    DO UPDATE SET hits = admin_auth_rate_limits.hits + 1
    RETURNING hits
  `).bind(subjectHash, action, windowStart).first<{ hits: number | string }>();
  return Number(row?.hits ?? limit + 1) <= limit;
}

async function startAdminLogin(request: Request, env: Env): Promise<Response> {
  const configured = await requireAdminAuthEnvironment(env);
  if (!configured.ok) return configured.response;
  const body = await readJsonObject(request, 32 * 1024);
  if (!body) return fail(400, "invalid_request", "Проверь данные входа.");

  const login = normalizeLogin(body.login);
  if (!login || !isOpaqueIdentifier(body.startLoginRequest)) {
    return fail(400, "invalid_login", "Проверь логин и данные авторизации.");
  }
  if (!(await consumeAdminRateLimit(
    configured.db, configured.authIndexSecret, request, "login-start", 8,
  ))) {
    return fail(429, "rate_limited", "Слишком много попыток входа. Попробуй позже.");
  }

  const loginDigest = await keyedDigest(
    configured.authIndexSecret, "sky-login-index-v1", login,
  );
  const principal = await configured.db.prepare(`
    SELECT admin_id, opaque_user_identifier, opaque_registration_record
    FROM admin_principals
    WHERE login_digest = ? AND disabled_at IS NULL
  `).bind(loginDigest).first<{
    admin_id: string;
    opaque_user_identifier: string;
    opaque_registration_record: string;
  }>();

  const isDummy = !principal;
  const userIdentifier = principal?.opaque_user_identifier ?? DUMMY_ADMIN_IDENTIFIER;
  const registrationRecord = deserializeProtocolValue(
    principal?.opaque_registration_record ?? configured.dummyRecord,
  );

  try {
    const { loginResponse, serverLoginState } = opaque.server.startLogin({
      userIdentifier,
      registrationRecord,
      serverSetup: configured.serverSetup,
      startLoginRequest: body.startLoginRequest,
    });
    const loginId = randomToken();
    const loginIdHash = await sha256Base64Url(loginId);
    const serializedState = serializeProtocolValue(serverLoginState, 32 * 1024);
    if (!serializedState) {
      return fail(503, "login_unavailable", "Не удалось начать защищённый вход.");
    }
    const now = Date.now();
    await configured.db.prepare(`
      INSERT INTO admin_login_challenges (
        login_id_hash, admin_id, opaque_user_identifier,
        server_login_state, is_dummy, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      loginIdHash,
      principal?.admin_id ?? DUMMY_ADMIN_IDENTIFIER,
      userIdentifier,
      serializedState,
      isDummy ? 1 : 0,
      now,
      now + LOGIN_TTL_MS,
    ).run();

    return json({
      loginId,
      loginResponse,
      serverStaticPublicKey: opaque.server.getPublicKey(configured.serverSetup),
      expiresInSeconds: Math.floor(LOGIN_TTL_MS / 1000),
    });
  } catch {
    return fail(401, "invalid_credentials", "Неверный логин или пароль.");
  }
}

async function finishAdminLogin(request: Request, env: Env): Promise<Response> {
  const configured = await requireAdminAuthEnvironment(env);
  if (!configured.ok) return configured.response;
  const body = await readJsonObject(request, 32 * 1024);
  if (!body) return fail(400, "invalid_request", "Проверь данные входа.");

  const loginId = typeof body.loginId === "string" ? body.loginId : "";
  if (!/^[A-Za-z0-9_-]{43}$/u.test(loginId) || !isOpaqueIdentifier(body.finishLoginRequest)) {
    return fail(400, "invalid_login", "Данные авторизации недействительны.");
  }
  if (!(await consumeAdminRateLimit(
    configured.db, configured.authIndexSecret, request, "login-finish", 8,
  ))) {
    return fail(429, "rate_limited", "Слишком много попыток входа. Попробуй позже.");
  }

  const loginIdHash = await sha256Base64Url(loginId);
  const challenge = await configured.db.prepare(`
    SELECT admin_id, opaque_user_identifier, server_login_state, is_dummy, expires_at
    FROM admin_login_challenges WHERE login_id_hash = ?
  `).bind(loginIdHash).first<AdminChallengeRow>();

  if (!challenge || challenge.expires_at <= Date.now()) {
    return fail(401, "invalid_credentials", "Неверный логин или пароль.");
  }
  try {
    opaque.server.finishLogin({
      finishLoginRequest: body.finishLoginRequest,
      serverLoginState: deserializeProtocolValue(challenge.server_login_state),
    });
  } catch {
    await configured.db.prepare("DELETE FROM admin_login_challenges WHERE login_id_hash = ?")
      .bind(loginIdHash).run();
    return fail(401, "invalid_credentials", "Неверный логин или пароль.");
  }
  if (challenge.is_dummy === 1) {
    await configured.db.prepare("DELETE FROM admin_login_challenges WHERE login_id_hash = ?")
      .bind(loginIdHash).run();
    return fail(401, "invalid_credentials", "Неверный логин или пароль.");
  }

  const now = Date.now();
  const token = randomToken();
  const tokenHash = await sha256Base64Url(token);
  try {
    const results = await configured.db.batch([
      configured.db.prepare(`
        UPDATE admin_login_challenges SET expires_at = 0
        WHERE login_id_hash = ? AND expires_at > ? AND is_dummy = 0
      `).bind(loginIdHash, now),
      configured.db.prepare(`
        INSERT INTO admin_sessions (token_hash, admin_id, created_at, expires_at)
        SELECT ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM admin_login_challenges
          WHERE login_id_hash = ? AND expires_at = 0 AND is_dummy = 0
        )
          AND EXISTS (
            SELECT 1 FROM admin_principals
            WHERE admin_id = ? AND disabled_at IS NULL
          )
      `).bind(
        tokenHash, challenge.admin_id, now,
        now + SESSION_LIFETIME_SECONDS * 1000,
        loginIdHash, challenge.admin_id,
      ),
      configured.db.prepare(`
        DELETE FROM admin_login_challenges
        WHERE login_id_hash = ? AND expires_at = 0
      `).bind(loginIdHash),
    ]);
    if (results[0]?.meta.changes !== 1) {
      return fail(401, "invalid_credentials", "Неверный логин или пароль.");
    }
    if (results[1]?.meta.changes !== 1) {
      return fail(503, "session_unavailable", "Не удалось создать защищённую сессию администратора.");
    }
    const admin = await configured.db.prepare(`
      SELECT admin_id, display_name, role
      FROM admin_principals
      WHERE admin_id = ? AND disabled_at IS NULL
    `).bind(challenge.admin_id).first<AuthenticatedAdmin>();
    if (!admin) return fail(401, "invalid_credentials", "Неверный логин или пароль.");
    return json(
      { ok: true, admin: { id: admin.adminId, displayName: admin.displayName, role: admin.role } },
      200,
      { "Set-Cookie": adminSessionCookie(token) },
    );
  } catch {
    return fail(503, "session_unavailable", "Не удалось создать защищённую сессию администратора.");
  }
}

export async function resolveAuthenticatedAdmin(
  request: Request,
  env: Env,
): Promise<AuthenticatedAdmin | null> {
  if (!env.DB) return null;
  const token = getAdminSessionToken(request);
  if (!token) return null;
  const tokenHash = await sha256Base64Url(token);
  const now = Date.now();
  await env.DB.prepare(`
    UPDATE admin_sessions SET expires_at = ?
    WHERE token_hash = ? AND expires_at > ?
      AND EXISTS (
        SELECT 1 FROM admin_principals
        WHERE admin_principals.admin_id = admin_sessions.admin_id
          AND admin_principals.disabled_at IS NULL
      )
  `).bind(now + SESSION_LIFETIME_SECONDS * 1000, tokenHash, now).run();

  return env.DB.prepare(`
    SELECT principal.admin_id AS "adminId",
      principal.display_name AS "displayName", principal.role
    FROM admin_sessions session
    INNER JOIN admin_principals principal ON principal.admin_id = session.admin_id
    WHERE session.token_hash = ? AND session.expires_at > ?
      AND principal.disabled_at IS NULL
  `).bind(tokenHash, now).first<AuthenticatedAdmin>();
}

async function currentAdmin(request: Request, env: Env): Promise<Response> {
  const admin = await resolveAuthenticatedAdmin(request, env);
  if (!admin) return fail(401, "not_authenticated", "Войди в админ-панель.");
  return json({ ok: true, admin: { id: admin.adminId, displayName: admin.displayName, role: admin.role } });
}

async function logoutAdmin(request: Request, env: Env): Promise<Response> {
  const token = getAdminSessionToken(request);
  if (token && env.DB) {
    const tokenHash = await sha256Base64Url(token);
    await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash = ?")
      .bind(tokenHash).run();
  }
  return json({ ok: true }, 200, { "Set-Cookie": clearAdminSessionCookie() });
}

export async function handleAdminAuthRequest(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response | null> {
  if (!url.pathname.startsWith(PREFIX)) return null;
  if (!originIsAllowed(request)) return fail(403, "origin_not_allowed", "Запрос отклонён политикой безопасности.");
  const endpoint = url.pathname.slice(PREFIX.length).replace(/\/$/u, "");
  try {
    if (endpoint === "login/start") {
      return request.method === "POST" ? await startAdminLogin(request, env) : methodNotAllowed("POST");
    }
    if (endpoint === "login/finish") {
      return request.method === "POST" ? await finishAdminLogin(request, env) : methodNotAllowed("POST");
    }
    if (endpoint === "me") {
      return request.method === "GET" ? await currentAdmin(request, env) : methodNotAllowed("GET");
    }
    if (endpoint === "logout") {
      return request.method === "POST" ? await logoutAdmin(request, env) : methodNotAllowed("POST");
    }
    return fail(404, "admin_auth_route_not_found", "Маршрут авторизации администратора не найден.");
  } catch (error) {
    console.error(
      "[SKY admin auth] request failed",
      error instanceof Error ? error.name + ": " + error.message : "unknown error",
    );
    return fail(503, "admin_auth_unavailable", "Авторизация администратора временно недоступна.");
  }
}
