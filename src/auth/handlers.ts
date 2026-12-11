import type { D1Database, Env } from "../env.js";
import {
  constantTimeEqual,
  deserializeProtocolValue,
  keyedDigest,
  randomToken,
  serializeProtocolValue,
  sha256Base64Url,
} from "./encoding.js";
import { ensureOpaqueReady, opaque } from "./opaque-runtime.js";
import {
  isRecoveryPublicKey,
  verifyRecoveryChallengeSignature,
} from "./recovery-proof.js";
import {
  isEncryptedEnvelope,
  isOpaqueIdentifier,
  normalizeDisplayName,
  normalizeLogin,
  readJsonObject,
} from "./validation.js";

const AUTH_PREFIX = "/api/v1/auth/";
const SESSION_COOKIE = "__Host-sky_session";
const DUMMY_USER_IDENTIFIER = "sky-opaque-dummy-login-v1";
// Long-lived sign-in: the persistent HttpOnly cookie is kept for 400 days.
const SESSION_LIFETIME_SECONDS = 400 * 24 * 60 * 60;
const REGISTRATION_TTL_MS = 10 * 60 * 1000;
const LOGIN_TTL_MS = 2 * 60 * 1000;
const RECOVERY_TTL_MS = 5 * 60 * 1000;
const RECOVERY_ENROLL_RECENT_AUTH_MS = 10 * 60 * 1000;

interface OwnerStateRow {
  owner_claimed: number;
}

interface AccountRow {
  account_uuid: string;
  public_id: string;
  display_name: string;
  role: string;
  admin_role?: "owner" | "admin" | "moderator" | "support" | null;
  is_verified: number | string;
  opaque_registration_record?: string;
  password_key_envelope?: string;
  recovery_key_envelope?: string;
  private_profile_envelope?: string;
  recovery_public_key?: string | null;
}

interface RegistrationChallengeRow {
  account_uuid: string;
  login_digest: string;
  display_name: string;
  is_owner: number;
  accepted: number;
  expires_at: number;
}

interface LoginChallengeRow {
  account_uuid: string;
  server_login_state: string;
  is_dummy: number;
  expires_at: number;
}

interface RecoveryChallengeRow {
  account_uuid: string;
  challenge_nonce: string;
  is_dummy: number;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
}

interface RecoveryAccountRow extends AccountRow {
  recovery_public_key: string;
  recovery_key_envelope: string;
  private_profile_envelope: string;
}

interface RecoveryEnrollmentChallengeRow {
  account_uuid: string;
  session_token_hash: string;
  challenge_nonce: string;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
}

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit): Response {
  const outputHeaders = new Headers(headers);
  outputHeaders.set("Content-Type", "application/json; charset=utf-8");
  outputHeaders.set("Cache-Control", "no-store");
  outputHeaders.set("Pragma", "no-cache");
  outputHeaders.set("X-Content-Type-Options", "nosniff");
  outputHeaders.set("Referrer-Policy", "no-referrer");
  outputHeaders.set("X-Frame-Options", "DENY");
  return new Response(JSON.stringify(body), { status, headers: outputHeaders });
}

function errorResponse(
  status: number,
  code: string,
  message: string,
  additionalHeaders?: HeadersInit,
): Response {
  return jsonResponse({ error: code, message }, status, additionalHeaders);
}

function methodNotAllowed(allow: string): Response {
  return errorResponse(
    405,
    "method_not_allowed",
    "Метод запроса не поддерживается.",
    { Allow: allow },
  );
}

export function originIsAllowed(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return true;

  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function serializeEnvelope(value: unknown): string | null {
  if (!isEncryptedEnvelope(value)) return null;
  return JSON.stringify(value);
}

function publicAccount(account: AccountRow) {
  return {
    id: account.public_id,
    name: account.display_name,
    role: account.role === "owner" ? "owner" : account.admin_role ?? "user",
    verified: Number(account.is_verified) === 1,
  };
}

function getSessionToken(request: Request): string | null {
  const cookie = request.headers.get("Cookie");
  if (!cookie) return null;

  for (const part of cookie.split(";")) {
    const [name, ...valueParts] = part.trim().split("=");
    if (name !== SESSION_COOKIE) continue;
    const value = valueParts.join("=");
    return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
  }

  return null;
}

/**
 * Bind the current authenticated cookie session to the device whose signed
 * registration has just been verified. Repeated registration on that device
 * is idempotent; one session cannot silently switch to a different device.
 */
export async function bindAuthenticatedSessionToDevice(
  request: Request,
  env: Env,
  accountUuid: string,
  deviceId: string,
): Promise<boolean> {
  if (!env.DB) return false;
  const token = getSessionToken(request);
  if (!token) return false;
  const tokenHash = await sha256Base64Url(token);
  const now = Date.now();

  await env.DB.prepare(`
    UPDATE sessions
    SET device_uuid = ?
    WHERE token_hash = ?
      AND account_uuid = ?
      AND expires_at > ?
      AND (device_uuid IS NULL OR device_uuid = ?)
      AND EXISTS (
        SELECT 1 FROM account_devices device
        WHERE device.device_uuid = ?
          AND device.account_uuid = ?
          AND device.revoked_at IS NULL
      )
  `).bind(deviceId, tokenHash, accountUuid, now, deviceId, deviceId, accountUuid).run();

  const session = await env.DB.prepare(`
    SELECT device_uuid
    FROM sessions
    WHERE token_hash = ? AND account_uuid = ? AND expires_at > ?
  `).bind(tokenHash, accountUuid, now).first<{ device_uuid: string | null }>();
  return session?.device_uuid === deviceId;
}

function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; Max-Age=${SESSION_LIFETIME_SECONDS}; Path=/; Secure; HttpOnly; SameSite=Strict`;
}

function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict`;
}

function randomPublicId(): string {
  const range = 900_000_000;
  const limit = Math.floor(0x1_0000_0000 / range) * range;

  for (;;) {
    const value = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
    if (value < limit) return String(100_000_000 + (value % range));
  }
}

async function generateUniquePublicId(db: D1Database): Promise<string> {
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const candidate = randomPublicId();
    const existing = await db.prepare(
      "SELECT account_uuid FROM accounts WHERE public_id = ?",
    ).bind(candidate).first<{ account_uuid: string }>();

    if (!existing) return candidate;
  }

  throw new Error("Unable to allocate a unique public ID");
}

async function requireAuthEnvironment(env: Env): Promise<
  | { ok: true; db: D1Database; serverSetup: string; authIndexSecret: string }
  | { ok: false; response: Response }
> {
  if (env.AUTH_ENABLED !== "true") {
    return {
      ok: false,
      response: errorResponse(
        503,
        "authentication_disabled",
        "Авторизация отключена настройкой сервера.",
      ),
    };
  }

  if (!env.DB) {
    return {
      ok: false,
      response: errorResponse(
        503,
        "database_not_configured",
        "Хранилище аккаунтов ещё не настроено. Регистрация пока закрыта.",
      ),
    };
  }

  if (!env.OPAQUE_SERVER_SETUP || !env.AUTH_INDEX_SECRET || !env.OPAQUE_DUMMY_REGISTRATION_RECORD) {
    return {
      ok: false,
      response: errorResponse(
        503,
        "authentication_not_configured",
        "Криптографическая конфигурация авторизации ещё не настроена.",
      ),
    };
  }

  try {
    await ensureOpaqueReady();
    return {
      ok: true,
      db: env.DB,
      serverSetup: env.OPAQUE_SERVER_SETUP,
      authIndexSecret: env.AUTH_INDEX_SECRET,
    };
  } catch {
    return {
      ok: false,
      response: errorResponse(
        503,
        "authentication_unavailable",
        "Модуль защищённой авторизации временно недоступен.",
      ),
    };
  }
}

async function ownerState(db: D1Database): Promise<OwnerStateRow | null> {
  return db.prepare(
    "SELECT owner_claimed FROM system_state WHERE id = 1",
  ).first<OwnerStateRow>();
}

async function consumeRateLimit(
  db: D1Database,
  authIndexSecret: string,
  request: Request,
  action: string,
  maximum: number,
): Promise<boolean> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const subjectHash = await keyedDigest(authIndexSecret, "sky-rate-limit-v1", `${action}:${ip}`);
  const now = Date.now();
  const windowStart = Math.floor(now / 60_000) * 60_000;

  const result = await db.prepare(`
    INSERT INTO auth_rate_limits (subject_hash, action, window_start, hits)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(subject_hash, action, window_start)
    DO UPDATE SET hits = auth_rate_limits.hits + 1
    WHERE auth_rate_limits.hits < ?
  `).bind(subjectHash, action, windowStart, maximum).run();

  // Prune old hashed rate-limit buckets at most once per hour.
  if (windowStart % 3_600_000 === 0) {
    await db.prepare(
      "DELETE FROM auth_rate_limits WHERE window_start < ?",
    ).bind(windowStart - 86_400_000).run();
  }

  return result.meta.changes === 1;
}

async function startRegistration(request: Request, env: Env, ownerBootstrap = false): Promise<Response> {
  const configured = await requireAuthEnvironment(env);
  if (!configured.ok) return configured.response;

  const { db, serverSetup, authIndexSecret } = configured;
  const body = await readJsonObject(request);
  if (!body) return errorResponse(400, "invalid_request", "Проверь данные запроса.");

  // Phone numbers must only arrive inside a client-encrypted profile envelope.
  if ("phone" in body || "phoneNumber" in body || "phone_number" in body) {
    return errorResponse(
      400,
      "plaintext_phone_rejected",
      "Номер телефона должен передаваться только в зашифрованном профиле.",
    );
  }

  const login = normalizeLogin(body.login);
  const displayName = normalizeDisplayName(body.displayName);
  if (!login || !displayName || !isOpaqueIdentifier(body.registrationRequest)) {
    return errorResponse(400, "invalid_registration", "Проверь логин, имя и данные регистрации.");
  }

  if (!(await consumeRateLimit(db, authIndexSecret, request, "register-start", 5))) {
    return errorResponse(429, "rate_limited", "Слишком много попыток. Попробуй позже.");
  }

  const state = await ownerState(db);
  if (!state) {
    return errorResponse(
      503,
      "database_migration_required",
      "Схема базы аккаунтов ещё не установлена.",
    );
  }

  const isOwner = ownerBootstrap;
  if (ownerBootstrap) {
    if (state.owner_claimed !== 0) {
      return errorResponse(
        409,
        "admin_setup_already_completed",
        "Первоначальная регистрация администратора уже завершена.",
      );
    }
    if (!env.OWNER_BOOTSTRAP_TOKEN) {
      return errorResponse(
        503,
        "owner_bootstrap_not_configured",
        "Первоначальная настройка администратора ещё не подготовлена.",
      );
    }

    const suppliedToken = typeof body.ownerBootstrapToken === "string"
      ? body.ownerBootstrapToken
      : "";
    if (!constantTimeEqual(suppliedToken, env.OWNER_BOOTSTRAP_TOKEN)) {
      return errorResponse(
        403,
        "owner_bootstrap_required",
        "Для отдельной регистрации администратора нужен одноразовый код настройки.",
      );
    }
  }

  const loginDigest = await keyedDigest(authIndexSecret, "sky-login-index-v1", login);
  const existing = await db.prepare(
    "SELECT account_uuid FROM accounts WHERE login_digest = ?",
  ).bind(loginDigest).first<{ account_uuid: string }>();

  const accountUuid = crypto.randomUUID();
  const registrationTicket = randomToken();
  const ticketHash = await sha256Base64Url(registrationTicket);
  const expiresAt = Date.now() + REGISTRATION_TTL_MS;

  try {
    const { registrationResponse } = opaque.server.createRegistrationResponse({
      serverSetup,
      userIdentifier: accountUuid,
      registrationRequest: body.registrationRequest,
    });

    const publicKey = opaque.server.getPublicKey(serverSetup);
    await db.prepare(`
      INSERT INTO registration_challenges (
        ticket_hash, account_uuid, login_digest, display_name,
        is_owner, accepted, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      ticketHash,
      accountUuid,
      loginDigest,
      displayName,
      isOwner ? 1 : 0,
      existing ? 0 : 1,
      Date.now(),
      expiresAt,
    ).run();

    return jsonResponse({
      registrationTicket,
      registrationResponse,
      serverStaticPublicKey: publicKey,
      firstAccountSetup: isOwner,
      expiresInSeconds: Math.floor(REGISTRATION_TTL_MS / 1000),
    });
  } catch {
    return errorResponse(
      503,
      "registration_unavailable",
      "Не удалось начать регистрацию. Попробуй позже.",
    );
  }
}

async function finishRegistration(request: Request, env: Env, ownerBootstrap = false): Promise<Response> {
  const configured = await requireAuthEnvironment(env);
  if (!configured.ok) return configured.response;

  const { db } = configured;
  const body = await readJsonObject(request);
  if (!body) return errorResponse(400, "invalid_request", "Проверь данные запроса.");

  if ("phone" in body || "phoneNumber" in body || "phone_number" in body) {
    return errorResponse(
      400,
      "plaintext_phone_rejected",
      "Номер телефона должен передаваться только в зашифрованном профиле.",
    );
  }

  const ticket = typeof body.registrationTicket === "string" ? body.registrationTicket : "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) {
    return errorResponse(400, "invalid_registration_ticket", "Сеанс регистрации недействителен.");
  }

  const registrationRecord = isOpaqueIdentifier(body.registrationRecord) ? body.registrationRecord : null;
  const passwordKeyEnvelope = serializeEnvelope(body.passwordKeyEnvelope);
  const recoveryKeyEnvelope = serializeEnvelope(body.recoveryKeyEnvelope);
  const privateProfileEnvelope = serializeEnvelope(body.privateProfileEnvelope);
  const recoveryPublicKey = isRecoveryPublicKey(body.recoveryPublicKey)
    ? body.recoveryPublicKey
    : null;
  const phoneSource = body.phoneSource === "android_hint" ? "android_hint" : body.phoneSource === "manual" ? "manual" : null;

  if (
    !registrationRecord ||
    !passwordKeyEnvelope ||
    !recoveryKeyEnvelope ||
    !privateProfileEnvelope ||
    !recoveryPublicKey ||
    !phoneSource
  ) {
    return errorResponse(
      400,
      "invalid_registration_payload",
      "Не удалось проверить защищённые данные аккаунта.",
    );
  }

  const ticketHash = await sha256Base64Url(ticket);
  const challenge = await db.prepare(`
    SELECT account_uuid, login_digest, display_name, is_owner, accepted, expires_at
    FROM registration_challenges
    WHERE ticket_hash = ?
  `).bind(ticketHash).first<RegistrationChallengeRow>();

  if (!challenge || challenge.expires_at < Date.now()) {
    if (challenge) {
      await db.prepare("DELETE FROM registration_challenges WHERE ticket_hash = ?")
        .bind(ticketHash).run();
    }
    return errorResponse(410, "registration_expired", "Время регистрации истекло. Начни заново.");
  }

  if ((challenge.is_owner === 1) !== ownerBootstrap) {
    return errorResponse(403, "registration_route_mismatch", "Регистрация должна завершаться на том же защищённом маршруте.");
  }

  if (challenge.accepted !== 1) {
    await db.prepare("DELETE FROM registration_challenges WHERE ticket_hash = ?")
      .bind(ticketHash).run();
    return errorResponse(
      409,
      "registration_not_completed",
      "Не удалось создать аккаунт. Проверь логин и попробуй ещё раз.",
    );
  }

  const now = Date.now();
  const sessionToken = randomToken();
  const sessionHash = await sha256Base64Url(sessionToken);

  try {
    // Every visible SKY ID, including the initial administrator's, is generated
    // by the same collision-checked nine-digit allocator.
    const publicId = await generateUniquePublicId(db);
    const insertAccount = db.prepare(`
      INSERT INTO accounts (
        account_uuid, public_id, login_digest, display_name,
        opaque_registration_record, password_key_envelope,
        recovery_key_envelope, private_profile_envelope,
        phone_source, recovery_public_key, is_owner, is_verified, role, created_at
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'user', ?
      WHERE EXISTS (
        SELECT 1 FROM registration_challenges
        WHERE ticket_hash = ? AND account_uuid = ?
          AND accepted = 1 AND expires_at > ?
      )
      AND EXISTS (
        SELECT 1 FROM system_state
        WHERE id = 1 AND (? = 0 OR owner_claimed = 0)
      )
    `).bind(
      challenge.account_uuid,
      publicId,
      challenge.login_digest,
      challenge.display_name,
      registrationRecord,
      passwordKeyEnvelope,
      recoveryKeyEnvelope,
      privateProfileEnvelope,
      phoneSource,
      recoveryPublicKey,
      now,
      ticketHash,
      challenge.account_uuid,
      now,
      challenge.is_owner,
    );

    const insertOwnerRole = db.prepare(`
      INSERT INTO account_admin_roles (
        account_uuid, role, granted_by_account_uuid, created_at, updated_at
      )
      SELECT ?, 'owner', NULL, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM accounts WHERE account_uuid = ?
      )
      AND EXISTS (
        SELECT 1 FROM system_state WHERE id = 1 AND owner_claimed = 0
      )
    `).bind(challenge.account_uuid, now, now, challenge.account_uuid);

    const claimOwnerSetup = db.prepare(`
      UPDATE system_state
      SET owner_claimed = 1
      WHERE id = 1 AND owner_claimed = 0
        AND EXISTS (
          SELECT 1 FROM account_admin_roles
          WHERE account_uuid = ? AND role = 'owner'
        )
    `).bind(challenge.account_uuid);

    const insertSession = db.prepare(`
      INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at)
      SELECT ?, account_uuid, ?, ?
      FROM accounts
      WHERE account_uuid = ?
        AND EXISTS (
          SELECT 1 FROM registration_challenges
          WHERE ticket_hash = ? AND account_uuid = ?
            AND accepted = 1 AND expires_at > ?
        )
    `).bind(
      sessionHash,
      now,
      now + SESSION_LIFETIME_SECONDS * 1000,
      challenge.account_uuid,
      ticketHash,
      challenge.account_uuid,
      now,
    );

    const registrationStatements = [insertAccount];
    if (challenge.is_owner === 1) {
      registrationStatements.push(insertOwnerRole, claimOwnerSetup);
    }
    registrationStatements.push(
      insertSession,
      db.prepare("DELETE FROM registration_challenges WHERE ticket_hash = ?").bind(ticketHash),
    );
    await db.batch(registrationStatements);

    // D1 local/runtime adapters do not consistently populate meta.changes for batch
    // statements. Verify the exact session created by this one-time challenge instead.
    // The session INSERT above is itself gated by the still-live challenge, preventing
    // a concurrent replay from minting a second session after the first batch commits.
    const account = await db.prepare(`
      SELECT a.account_uuid, a.public_id, a.display_name, a.role, a.is_verified,
             (SELECT r.role FROM account_admin_roles r
              WHERE r.account_uuid = a.account_uuid) AS admin_role
      FROM accounts a
      INNER JOIN sessions s ON s.account_uuid = a.account_uuid
      WHERE a.account_uuid = ? AND s.token_hash = ? AND s.expires_at > ?
    `).bind(challenge.account_uuid, sessionHash, now).first<AccountRow>();

    if (!account) {
      return errorResponse(
        409,
        "registration_conflict",
        "Не удалось завершить регистрацию. Начни процесс заново.",
      );
    }

    return jsonResponse(
      {
        ok: true,
        account: publicAccount(account),
        message: "Аккаунт создан. Сохрани код восстановления отдельно от телефона.",
      },
      201,
      { "Set-Cookie": sessionCookie(sessionToken) },
    );
  } catch (error) {
    console.error(
      "[SKY auth] registration transaction failed",
      error instanceof Error ? error.name + ": " + error.message : "unknown error",
    );
    return errorResponse(
      409,
      "registration_conflict",
      "Не удалось завершить регистрацию. Начни процесс заново.",
    );
  }
}

async function startLogin(request: Request, env: Env): Promise<Response> {
  const configured = await requireAuthEnvironment(env);
  if (!configured.ok) return configured.response;

  const { db, serverSetup, authIndexSecret } = configured;
  const body = await readJsonObject(request);
  if (!body) return errorResponse(400, "invalid_request", "Проверь данные запроса.");

  const login = normalizeLogin(body.login);
  if (!login || !isOpaqueIdentifier(body.startLoginRequest)) {
    return errorResponse(400, "invalid_login", "Проверь логин и данные авторизации.");
  }

  if (!(await consumeRateLimit(db, authIndexSecret, request, "login-start", 10))) {
    return errorResponse(429, "rate_limited", "Слишком много попыток. Попробуй позже.");
  }

  const loginDigest = await keyedDigest(authIndexSecret, "sky-login-index-v1", login);
  const account = await db.prepare(`
    SELECT account_uuid, opaque_registration_record
    FROM accounts
    WHERE login_digest = ?
      AND NOT EXISTS (
        SELECT 1 FROM account_controls control
        WHERE control.account_uuid = accounts.account_uuid
          AND control.status <> 'active'
          AND (control.expires_at IS NULL OR control.expires_at > ?)
      )
  `).bind(loginDigest, Date.now()).first<{
    account_uuid: string;
    opaque_registration_record: string;
  }>();

  // Use a random-password dummy record for unknown logins so the initial OPAQUE
  // response does not disclose whether the requested account exists.
  const isDummy = !account;
  const loginAccountUuid = account?.account_uuid ?? DUMMY_USER_IDENTIFIER;
  const registrationRecord = account
    ? deserializeProtocolValue(account.opaque_registration_record)
    : deserializeProtocolValue(env.OPAQUE_DUMMY_REGISTRATION_RECORD!);

  try {
    const { loginResponse, serverLoginState } = opaque.server.startLogin({
      userIdentifier: loginAccountUuid,
      registrationRecord,
      serverSetup,
      startLoginRequest: body.startLoginRequest,
    });

    const loginId = randomToken();
    const loginIdHash = await sha256Base64Url(loginId);
    const serializedState = serializeProtocolValue(serverLoginState, 32 * 1024);
    if (!serializedState) {
      return errorResponse(503, "login_unavailable", "Не удалось начать вход. Попробуй позже.");
    }

    await db.prepare(`
      INSERT INTO login_challenges (
        login_id_hash, account_uuid, server_login_state, is_dummy, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).bind(
      loginIdHash,
      loginAccountUuid,
      serializedState,
      isDummy ? 1 : 0,
      Date.now(),
      Date.now() + LOGIN_TTL_MS,
    ).run();

    return jsonResponse({
      loginId,
      loginResponse,
      serverStaticPublicKey: opaque.server.getPublicKey(serverSetup),
      expiresInSeconds: Math.floor(LOGIN_TTL_MS / 1000),
    });
  } catch {
    return errorResponse(401, "invalid_credentials", "Неверный логин или пароль.");
  }
}

async function finishLogin(request: Request, env: Env): Promise<Response> {
  const configured = await requireAuthEnvironment(env);
  if (!configured.ok) return configured.response;

  const { db } = configured;
  const body = await readJsonObject(request);
  if (!body) return errorResponse(400, "invalid_request", "Проверь данные запроса.");

  const loginId = typeof body.loginId === "string" ? body.loginId : "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(loginId) || !isOpaqueIdentifier(body.finishLoginRequest)) {
    return errorResponse(400, "invalid_login", "Данные авторизации недействительны.");
  }

  const loginIdHash = await sha256Base64Url(loginId);
  const challenge = await db.prepare(`
    SELECT account_uuid, server_login_state, is_dummy, expires_at
    FROM login_challenges
    WHERE login_id_hash = ?
  `).bind(loginIdHash).first<LoginChallengeRow>();

  if (!challenge || challenge.expires_at < Date.now()) {
    return errorResponse(401, "invalid_credentials", "Неверный логин или пароль.");
  }

  try {
    opaque.server.finishLogin({
      finishLoginRequest: body.finishLoginRequest,
      serverLoginState: deserializeProtocolValue(challenge.server_login_state),
    });
  } catch {
    await db.prepare("DELETE FROM login_challenges WHERE login_id_hash = ?")
      .bind(loginIdHash).run();
    return errorResponse(401, "invalid_credentials", "Неверный логин или пароль.");
  }

  if (challenge.is_dummy === 1) {
    await db.prepare("DELETE FROM login_challenges WHERE login_id_hash = ?")
      .bind(loginIdHash).run();
    return errorResponse(401, "invalid_credentials", "Неверный логин или пароль.");
  }

  const now = Date.now();
  const sessionToken = randomToken();
  const sessionHash = await sha256Base64Url(sessionToken);

  try {
    // Claim the one-time challenge and create the session in the same D1 batch.
    // The temporary expires_at=0 marker is visible only inside this transaction.
    // A concurrent/replayed request cannot claim the row after the first batch deletes it.
    const results = await db.batch([
      db.prepare(`
        UPDATE login_challenges
        SET expires_at = 0
        WHERE login_id_hash = ? AND expires_at > ?
      `).bind(loginIdHash, now),
      db.prepare(`
        INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at)
        SELECT ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM login_challenges
          WHERE login_id_hash = ? AND expires_at = 0
        )
      `).bind(
        sessionHash,
        challenge.account_uuid,
        now,
        now + SESSION_LIFETIME_SECONDS * 1000,
        loginIdHash,
      ),
      db.prepare(`
        DELETE FROM login_challenges
        WHERE login_id_hash = ? AND expires_at = 0
      `).bind(loginIdHash),
    ]);

    if (results[0]?.meta.changes !== 1) {
      return errorResponse(401, "invalid_credentials", "Неверный логин или пароль.");
    }

    if (results[1]?.meta.changes !== 1) {
      return errorResponse(503, "session_unavailable", "Не удалось создать защищённую сессию.");
    }

    const account = await db.prepare(`
      SELECT account_uuid, public_id, display_name, role, is_verified,
             password_key_envelope, recovery_key_envelope, recovery_public_key,
             (SELECT r.role FROM account_admin_roles r
              WHERE r.account_uuid = accounts.account_uuid) AS admin_role
      FROM accounts
      WHERE account_uuid = ?
    `).bind(challenge.account_uuid).first<AccountRow>();

    if (!account) {
      return errorResponse(401, "invalid_credentials", "Неверный логин или пароль.");
    }

    return jsonResponse(
      {
        ok: true,
        account: publicAccount(account),
        passwordKeyEnvelope: account.password_key_envelope,
        recoveryKeyEnvelope: account.recovery_key_envelope,
        recoveryConfigured: Boolean(account.recovery_public_key),
      },
      200,
      { "Set-Cookie": sessionCookie(sessionToken) },
    );
  } catch {
    return errorResponse(503, "session_unavailable", "Не удалось создать защищённую сессию.");
  }
}

async function getCurrentAccount(request: Request, env: Env): Promise<Response> {
  const configured = await requireAuthEnvironment(env);
  if (!configured.ok) return configured.response;

  const token = getSessionToken(request);
  if (!token) return errorResponse(401, "not_authenticated", "Войди в свой аккаунт.");

  const tokenHash = await sha256Base64Url(token);
  const now = Date.now();
  // Refresh the persistent session when an existing user returns to SKY.
  // Never extend an expired/revoked session or one bound to a revoked device.
  await configured.db.prepare(`
    UPDATE sessions
    SET expires_at = ?
    WHERE token_hash = ? AND expires_at > ?
      AND (
        device_uuid IS NULL OR EXISTS (
          SELECT 1 FROM account_devices device
          WHERE device.device_uuid = sessions.device_uuid
            AND device.account_uuid = sessions.account_uuid
            AND device.revoked_at IS NULL
        )
      )
  `).bind(now + SESSION_LIFETIME_SECONDS * 1000, tokenHash, now).run();

  const account = await configured.db.prepare(`
    SELECT a.account_uuid, a.public_id, a.display_name, a.role, a.is_verified,
      (SELECT r.role FROM account_admin_roles r WHERE r.account_uuid = a.account_uuid) AS admin_role
    FROM sessions s
    INNER JOIN accounts a ON a.account_uuid = s.account_uuid
    WHERE s.token_hash = ? AND s.expires_at > ?
      AND (
        s.device_uuid IS NULL OR EXISTS (
          SELECT 1 FROM account_devices device
          WHERE device.device_uuid = s.device_uuid
            AND device.account_uuid = s.account_uuid
            AND device.revoked_at IS NULL
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM account_controls control
        WHERE control.account_uuid = a.account_uuid
          AND control.status <> 'active'
          AND (control.expires_at IS NULL OR control.expires_at > ?)
      )
  `).bind(tokenHash, now, now).first<AccountRow>();

  if (!account) return errorResponse(401, "not_authenticated", "Сессия завершена. Войди снова.");
  return jsonResponse(
    { account: publicAccount(account) },
    200,
    { "Set-Cookie": sessionCookie(token) },
  );
}

async function logout(request: Request, env: Env): Promise<Response> {
  const configured = await requireAuthEnvironment(env);
  if (!configured.ok) return configured.response;

  const token = getSessionToken(request);
  if (token) {
    const tokenHash = await sha256Base64Url(token);
    await configured.db.prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(tokenHash).run();
  }

  return jsonResponse(
    { ok: true },
    200,
    { "Set-Cookie": clearSessionCookie() },
  );
}

async function startRecovery(request: Request, env: Env): Promise<Response> {
  const configured = await requireAuthEnvironment(env);
  if (!configured.ok) return configured.response;

  const { db, authIndexSecret } = configured;
  const body = await readJsonObject(request);
  if (!body) return errorResponse(400, "invalid_request", "Проверь данные запроса.");

  const login = normalizeLogin(body.login);
  if (!login) return errorResponse(400, "invalid_login", "Проверь логин и попробуй ещё раз.");

  if (!(await consumeRateLimit(db, authIndexSecret, request, "recovery-start", 5))) {
    return errorResponse(429, "rate_limited", "Слишком много попыток. Попробуй позже.");
  }

  const loginDigest = await keyedDigest(authIndexSecret, "sky-login-index-v1", login);
  const account = await db.prepare(`
    SELECT account_uuid, recovery_public_key
    FROM accounts
    WHERE login_digest = ?
  `).bind(loginDigest).first<{
    account_uuid: string;
    recovery_public_key: string | null;
  }>();

  // Accounts without an enrolled recovery key deliberately use the same dummy
  // response shape as unknown logins.
  const isDummy = !account || !account.recovery_public_key;
  const accountUuid = account?.account_uuid ?? DUMMY_USER_IDENTIFIER;
  const challengeId = randomToken();
  const challengeIdHash = await sha256Base64Url(challengeId);
  const challengeNonce = randomToken();
  const now = Date.now();

  try {
    await db.prepare(`
      INSERT INTO recovery_challenges (
        challenge_id_hash, account_uuid, challenge_nonce,
        is_dummy, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).bind(
      challengeIdHash,
      accountUuid,
      challengeNonce,
      isDummy ? 1 : 0,
      now,
      now + RECOVERY_TTL_MS,
    ).run();

    return jsonResponse({
      challengeId,
      challengeNonce,
      expiresInSeconds: Math.floor(RECOVERY_TTL_MS / 1000),
    });
  } catch {
    return errorResponse(
      503,
      "recovery_unavailable",
      "Восстановление сейчас недоступно. Попробуй позже.",
    );
  }
}

async function finishRecovery(request: Request, env: Env): Promise<Response> {
  const configured = await requireAuthEnvironment(env);
  if (!configured.ok) return configured.response;

  const { db, authIndexSecret } = configured;
  const body = await readJsonObject(request);
  if (!body) return errorResponse(400, "invalid_request", "Проверь данные запроса.");

  const challengeId = typeof body.challengeId === "string" ? body.challengeId : "";
  const signature = typeof body.signature === "string" ? body.signature : "";
  if (!/^[A-Za-z0-9_-]{43}$/u.test(challengeId) || !/^[A-Za-z0-9_-]{86}$/u.test(signature)) {
    return errorResponse(400, "invalid_recovery_proof", "Данные восстановления недействительны.");
  }

  if (!(await consumeRateLimit(db, authIndexSecret, request, "recovery-finish", 10))) {
    return errorResponse(429, "rate_limited", "Слишком много попыток. Попробуй позже.");
  }

  const challengeIdHash = await sha256Base64Url(challengeId);
  const challenge = await db.prepare(`
    SELECT account_uuid, challenge_nonce, is_dummy, created_at, expires_at, consumed_at
    FROM recovery_challenges
    WHERE challenge_id_hash = ?
  `).bind(challengeIdHash).first<RecoveryChallengeRow>();

  const now = Date.now();
  if (!challenge || challenge.expires_at <= now || challenge.consumed_at !== null) {
    if (challenge) {
      await db.prepare("DELETE FROM recovery_challenges WHERE challenge_id_hash = ?")
        .bind(challengeIdHash).run();
    }
    return errorResponse(401, "invalid_credentials", "Не удалось восстановить доступ. Проверь логин и recovery phrase.");
  }

  if (challenge.is_dummy === 1) {
    await db.prepare("DELETE FROM recovery_challenges WHERE challenge_id_hash = ?")
      .bind(challengeIdHash).run();
    return errorResponse(401, "invalid_credentials", "Не удалось восстановить доступ. Проверь логин и recovery phrase.");
  }

  const account = await db.prepare(`
    SELECT account_uuid, public_id, display_name, role, is_verified,
           recovery_public_key, recovery_key_envelope, private_profile_envelope
    FROM accounts
    WHERE account_uuid = ?
  `).bind(challenge.account_uuid).first<RecoveryAccountRow>();

  if (
    !account ||
    !account.recovery_public_key ||
    !(await verifyRecoveryChallengeSignature(
      account.recovery_public_key,
      challengeId,
      challenge.challenge_nonce,
      signature,
    ))
  ) {
    await db.prepare("DELETE FROM recovery_challenges WHERE challenge_id_hash = ?")
      .bind(challengeIdHash).run();
    return errorResponse(401, "invalid_credentials", "Не удалось восстановить доступ. Проверь логин и recovery phrase.");
  }

  const sessionToken = randomToken();
  const sessionHash = await sha256Base64Url(sessionToken);

  try {
    // Atomically consume the challenge and create exactly one new session.
    // The D1 batch is verified by reading this exact session row afterward;
    // batch meta.changes is not reliable across local and deployed D1 runtimes.
    await db.batch([
      db.prepare(`
        UPDATE recovery_challenges
        SET consumed_at = ?
        WHERE challenge_id_hash = ?
          AND account_uuid = ?
          AND is_dummy = 0
          AND consumed_at IS NULL
          AND expires_at > ?
          AND EXISTS (
            SELECT 1 FROM accounts
            WHERE accounts.account_uuid = recovery_challenges.account_uuid
              AND accounts.recovery_public_key = ?
          )
      `).bind(
        now,
        challengeIdHash,
        account.account_uuid,
        now,
        account.recovery_public_key,
      ),
      db.prepare(`
        INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at)
        SELECT ?, accounts.account_uuid, ?, ?
        FROM accounts
        WHERE accounts.account_uuid = ?
          AND accounts.recovery_public_key = ?
          AND EXISTS (
            SELECT 1 FROM recovery_challenges
            WHERE challenge_id_hash = ?
              AND account_uuid = ?
              AND is_dummy = 0
              AND consumed_at = ?
          )
      `).bind(
        sessionHash,
        now,
        now + SESSION_LIFETIME_SECONDS * 1000,
        account.account_uuid,
        account.recovery_public_key,
        challengeIdHash,
        account.account_uuid,
        now,
      ),
      db.prepare(`
        DELETE FROM recovery_challenges
        WHERE challenge_id_hash = ? AND consumed_at = ?
      `).bind(challengeIdHash, now),
    ]);

    const recovered = await db.prepare(`
      SELECT a.account_uuid, a.public_id, a.display_name, a.role,
             a.is_verified, a.recovery_key_envelope, a.private_profile_envelope,
             (SELECT r.role FROM account_admin_roles r WHERE r.account_uuid = a.account_uuid) AS admin_role
      FROM accounts a
      INNER JOIN sessions s ON s.account_uuid = a.account_uuid
      WHERE a.account_uuid = ? AND s.token_hash = ? AND s.expires_at > ?
        AND NOT EXISTS (
          SELECT 1 FROM account_controls control
          WHERE control.account_uuid = a.account_uuid
            AND control.status <> 'active'
            AND (control.expires_at IS NULL OR control.expires_at > ?)
        )
    `).bind(account.account_uuid, sessionHash, now, now).first<RecoveryAccountRow>();

    if (!recovered) {
      return errorResponse(401, "invalid_credentials", "Не удалось восстановить доступ. Проверь логин и recovery phrase.");
    }

    return jsonResponse(
      {
        ok: true,
        account: publicAccount(recovered),
        recoveryKeyEnvelope: recovered.recovery_key_envelope,
        privateProfileEnvelope: recovered.private_profile_envelope,
      },
      200,
      { "Set-Cookie": sessionCookie(sessionToken) },
    );
  } catch (error) {
    console.error(
      "[SKY auth] recovery transaction failed",
      error instanceof Error ? error.name + ": " + error.message : "unknown error",
    );
    return errorResponse(503, "recovery_unavailable", "Не удалось завершить восстановление. Попробуй позже.");
  }
}

async function resolveRecentRecoveryEnrollmentSession(
  request: Request,
  db: D1Database,
  now: number,
): Promise<
  | { ok: true; accountUuid: string; sessionTokenHash: string; recoveryPublicKey: string | null }
  | { ok: false; response: Response }
> {
  const token = getSessionToken(request);
  if (!token) {
    return { ok: false, response: errorResponse(401, "not_authenticated", "Войди в свой аккаунт.") };
  }

  const tokenHash = await sha256Base64Url(token);
  const session = await db.prepare(`
    SELECT a.account_uuid, a.recovery_public_key, s.created_at
    FROM sessions s
    INNER JOIN accounts a ON a.account_uuid = s.account_uuid
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).bind(tokenHash, now).first<{
    account_uuid: string;
    recovery_public_key: string | null;
    created_at: number;
  }>();

  if (!session) {
    return { ok: false, response: errorResponse(401, "not_authenticated", "Сессия завершена. Войди снова.") };
  }
  if (session.created_at < now - RECOVERY_ENROLL_RECENT_AUTH_MS) {
    return {
      ok: false,
      response: errorResponse(
        403,
        "recent_authentication_required",
        "Для настройки recovery phrase нужно заново войти в аккаунт.",
      ),
    };
  }

  return {
    ok: true,
    accountUuid: session.account_uuid,
    sessionTokenHash: tokenHash,
    recoveryPublicKey: session.recovery_public_key,
  };
}

async function startRecoveryEnrollment(request: Request, env: Env): Promise<Response> {
  const configured = await requireAuthEnvironment(env);
  if (!configured.ok) return configured.response;

  const now = Date.now();
  const session = await resolveRecentRecoveryEnrollmentSession(request, configured.db, now);
  if (!session.ok) return session.response;
  if (session.recoveryPublicKey) {
    return errorResponse(
      409,
      "recovery_already_enrolled",
      "Код восстановления уже настроен.",
    );
  }

  if (!(await consumeRateLimit(configured.db, configured.authIndexSecret, request, "recovery-enroll-start", 5))) {
    return errorResponse(429, "rate_limited", "Слишком много попыток. Попробуй позже.");
  }

  const enrollmentId = randomToken();
  const enrollmentIdHash = await sha256Base64Url(enrollmentId);
  const challengeNonce = randomToken();

  try {
    await configured.db.prepare(`
      INSERT INTO recovery_enrollment_challenges (
        enrollment_id_hash, account_uuid, challenge_nonce, created_at, expires_at,
        session_token_hash
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).bind(
      enrollmentIdHash,
      session.accountUuid,
      challengeNonce,
      now,
      now + RECOVERY_TTL_MS,
      session.sessionTokenHash,
    ).run();

    return jsonResponse({
      enrollmentId,
      challengeNonce,
      expiresInSeconds: Math.floor(RECOVERY_TTL_MS / 1000),
    });
  } catch {
    return errorResponse(
      503,
      "recovery_enrollment_unavailable",
      "Настройка кода восстановления временно недоступна.",
    );
  }
}

async function finishRecoveryEnrollment(request: Request, env: Env): Promise<Response> {
  const configured = await requireAuthEnvironment(env);
  if (!configured.ok) return configured.response;

  const body = await readJsonObject(request);
  if (!body) return errorResponse(400, "invalid_request", "Проверь данные запроса.");

  const enrollmentId = typeof body.enrollmentId === "string" ? body.enrollmentId : "";
  const recoveryPublicKey = isRecoveryPublicKey(body.recoveryPublicKey)
    ? body.recoveryPublicKey
    : null;
  const signature = typeof body.signature === "string" ? body.signature : "";

  if (
    !/^[A-Za-z0-9_-]{43}$/u.test(enrollmentId) ||
    !recoveryPublicKey ||
    !/^[A-Za-z0-9_-]{86}$/u.test(signature)
  ) {
    return errorResponse(400, "invalid_recovery_proof", "Данные настройки восстановления недействительны.");
  }

  const now = Date.now();
  const session = await resolveRecentRecoveryEnrollmentSession(request, configured.db, now);
  if (!session.ok) return session.response;
  if (session.recoveryPublicKey) {
    return session.recoveryPublicKey === recoveryPublicKey
      ? jsonResponse({ ok: true, alreadyEnrolled: true })
      : errorResponse(409, "recovery_already_enrolled", "Recovery key уже настроен. Для его замены нужна отдельная процедура.");
  }

  if (!(await consumeRateLimit(configured.db, configured.authIndexSecret, request, "recovery-enroll-finish", 5))) {
    return errorResponse(429, "rate_limited", "Слишком много попыток. Попробуй позже.");
  }

  const enrollmentIdHash = await sha256Base64Url(enrollmentId);
  const challenge = await configured.db.prepare(`
    SELECT account_uuid, session_token_hash, challenge_nonce, created_at, expires_at, consumed_at
    FROM recovery_enrollment_challenges
    WHERE enrollment_id_hash = ?
  `).bind(enrollmentIdHash).first<RecoveryEnrollmentChallengeRow>();

  if (
    !challenge ||
    challenge.account_uuid !== session.accountUuid ||
    challenge.session_token_hash !== session.sessionTokenHash ||
    challenge.expires_at <= now ||
    challenge.consumed_at !== null
  ) {
    if (challenge && challenge.account_uuid === session.accountUuid) {
      await configured.db.prepare("DELETE FROM recovery_enrollment_challenges WHERE enrollment_id_hash = ?")
        .bind(enrollmentIdHash).run();
    }
    return errorResponse(401, "invalid_recovery_proof", "Не удалось подтвердить recovery key. Начни настройку заново.");
  }

  if (!(await verifyRecoveryChallengeSignature(
    recoveryPublicKey,
    enrollmentId,
    challenge.challenge_nonce,
    signature,
  ))) {
    await configured.db.prepare("DELETE FROM recovery_enrollment_challenges WHERE enrollment_id_hash = ?")
      .bind(enrollmentIdHash).run();
    return errorResponse(401, "invalid_recovery_proof", "Не удалось подтвердить recovery key. Начни настройку заново.");
  }

  try {
    await configured.db.batch([
      configured.db.prepare(`
        UPDATE recovery_enrollment_challenges
        SET consumed_at = ?
        WHERE enrollment_id_hash = ?
          AND account_uuid = ?
          AND consumed_at IS NULL
          AND expires_at > ?
          AND session_token_hash = ?
          AND EXISTS (
            SELECT 1 FROM sessions
            WHERE sessions.account_uuid = recovery_enrollment_challenges.account_uuid
              AND sessions.token_hash = recovery_enrollment_challenges.session_token_hash
              AND sessions.expires_at > ?
              AND sessions.created_at >= ?
          )
      `).bind(
        now,
        enrollmentIdHash,
        session.accountUuid,
        now,
        session.sessionTokenHash,
        now,
        now - RECOVERY_ENROLL_RECENT_AUTH_MS,
      ),
      configured.db.prepare(`
        UPDATE accounts
        SET recovery_public_key = ?
        WHERE account_uuid = ?
          AND recovery_public_key IS NULL
          AND EXISTS (
            SELECT 1 FROM recovery_enrollment_challenges
            WHERE enrollment_id_hash = ?
              AND account_uuid = ?
              AND consumed_at = ?
          )
      `).bind(
        recoveryPublicKey,
        session.accountUuid,
        enrollmentIdHash,
        session.accountUuid,
        now,
      ),
      configured.db.prepare(`
        DELETE FROM recovery_enrollment_challenges
        WHERE enrollment_id_hash = ? AND consumed_at = ?
      `).bind(enrollmentIdHash, now),
    ]);

    const saved = await configured.db.prepare(
      "SELECT recovery_public_key FROM accounts WHERE account_uuid = ?",
    ).bind(session.accountUuid).first<{ recovery_public_key: string | null }>();

    if (saved?.recovery_public_key !== recoveryPublicKey) {
      return errorResponse(
        409,
        "recovery_enrollment_conflict",
        "Не удалось сохранить recovery key. Начни настройку заново.",
      );
    }

    return jsonResponse({ ok: true, alreadyEnrolled: false });
  } catch (error) {
    console.error(
      "[SKY auth] recovery enrollment transaction failed",
      error instanceof Error ? error.name + ": " + error.message : "unknown error",
    );
    return errorResponse(
      503,
      "recovery_enrollment_unavailable",
      "Не удалось завершить настройку восстановления. Попробуй позже.",
    );
  }
}

export async function handleAuthRequest(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response | null> {
  if (!url.pathname.startsWith(AUTH_PREFIX)) return null;

  if (!originIsAllowed(request)) {
    return errorResponse(403, "origin_not_allowed", "Запрос отклонён политикой безопасности.");
  }

  const endpoint = url.pathname.slice(AUTH_PREFIX.length);

  try {
    if (endpoint === "registration/start") {
      return request.method === "POST"
        ? await startRegistration(request, env, false)
        : methodNotAllowed("POST");
    }

    if (endpoint === "registration/finish") {
      return request.method === "POST"
        ? await finishRegistration(request, env, false)
        : methodNotAllowed("POST");
    }

    if (endpoint === "admin-registration/status") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      const configured = await requireAuthEnvironment(env);
      if (!configured.ok) return configured.response;
      const state = await ownerState(configured.db);
      if (!state) return errorResponse(503, "database_migration_required", "Схема базы аккаунтов ещё не установлена.");
      return jsonResponse({ available: state.owner_claimed === 0 });
    }

    if (endpoint === "admin-registration/start") {
      return request.method === "POST"
        ? await startRegistration(request, env, true)
        : methodNotAllowed("POST");
    }

    if (endpoint === "admin-registration/finish") {
      return request.method === "POST"
        ? await finishRegistration(request, env, true)
        : methodNotAllowed("POST");
    }

    if (endpoint === "login/start") {
      return request.method === "POST"
        ? await startLogin(request, env)
        : methodNotAllowed("POST");
    }

    if (endpoint === "login/finish") {
      return request.method === "POST"
        ? await finishLogin(request, env)
        : methodNotAllowed("POST");
    }

    if (endpoint === "recovery/start") {
      return request.method === "POST"
        ? await startRecovery(request, env)
        : methodNotAllowed("POST");
    }

    if (endpoint === "recovery/finish") {
      return request.method === "POST"
        ? await finishRecovery(request, env)
        : methodNotAllowed("POST");
    }

    if (endpoint === "recovery/enroll/start") {
      return request.method === "POST"
        ? await startRecoveryEnrollment(request, env)
        : methodNotAllowed("POST");
    }

    if (endpoint === "recovery/enroll/finish") {
      return request.method === "POST"
        ? await finishRecoveryEnrollment(request, env)
        : methodNotAllowed("POST");
    }

    if (endpoint === "me") {
      return request.method === "GET"
        ? await getCurrentAccount(request, env)
        : methodNotAllowed("GET");
    }

    if (endpoint === "logout") {
      return request.method === "POST"
        ? await logout(request, env)
        : methodNotAllowed("POST");
    }

    return errorResponse(404, "not_found", "Маршрут авторизации не найден.");
  } catch (error) {
    // Do not turn temporary D1/Worker failures into an opaque HTML 500.
    // Log the endpoint and a bounded diagnostic, never request bodies/secrets.
    const name = error instanceof Error ? error.name : "UnknownError";
    const detail = error instanceof Error ? error.message.slice(0, 240) : "unknown failure";
    console.error("[SKY auth] unhandled route failure", endpoint, name, detail);
    return errorResponse(
      503,
      "auth_service_unavailable",
      "Сервис авторизации временно недоступен. Попробуй ещё раз через минуту.",
    );
  }
}

export function authenticationConfigured(env: Env): boolean {
  return Boolean(
    env.DB && env.OPAQUE_SERVER_SETUP && env.AUTH_INDEX_SECRET &&
    env.OPAQUE_DUMMY_REGISTRATION_RECORD,
  );
}

export interface AuthenticatedAccount {
  accountUuid: string;
  publicId: string;
  displayName: string;
  role: "owner" | "admin" | "moderator" | "support" | "user";
  /** Null only for legacy or not-yet-registered login sessions. */
  deviceId: string | null;
}

/** Resolve the existing secure session cookie for feature APIs without exposing its token. */
export async function resolveAuthenticatedAccount(
  request: Request,
  env: Env,
): Promise<AuthenticatedAccount | null> {
  if (!env.DB) return null;
  const token = getSessionToken(request);
  if (!token) return null;

  const tokenHash = await sha256Base64Url(token);
  const now = Date.now();
  const account = await env.DB.prepare(
    "SELECT a.account_uuid, a.public_id, a.display_name, " +
    "CASE WHEN a.role = 'owner' THEN 'owner' ELSE COALESCE(admin_role.role, 'user') END AS role, " +
    "s.device_uuid " +
    "FROM sessions s INNER JOIN accounts a ON a.account_uuid = s.account_uuid " +
    "LEFT JOIN account_admin_roles admin_role ON admin_role.account_uuid = a.account_uuid " +
    "WHERE s.token_hash = ? AND s.expires_at > ? " +
    "AND (s.device_uuid IS NULL OR EXISTS (" +
      "SELECT 1 FROM account_devices device WHERE device.device_uuid = s.device_uuid " +
      "AND device.account_uuid = s.account_uuid AND device.revoked_at IS NULL)) " +
    "AND NOT EXISTS (SELECT 1 FROM account_controls control " +
      "WHERE control.account_uuid = a.account_uuid AND control.status <> 'active' " +
      "AND (control.expires_at IS NULL OR control.expires_at > ?))"
  ).bind(tokenHash, now, now).first<{
    account_uuid: string;
    public_id: string;
    display_name: string;
    role: "owner" | "admin" | "moderator" | "support" | "user";
    device_uuid: string | null;
  }>();

  if (!account) return null;
  return {
    accountUuid: account.account_uuid,
    publicId: account.public_id,
    displayName: account.display_name,
    role: account.role,
    deviceId: account.device_uuid,
  };
}
