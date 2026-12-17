import type { Env, D1Database } from "./env.js";
import { keyedDigest, randomToken, sha256Base64Url } from "./auth/encoding.js";
import { normalizeDisplayName, normalizeLogin, readJsonObject } from "./auth/validation.js";
import { originIsAllowed, resolveAuthenticatedAccount } from "./auth/handlers.js";
import { resolveAuthenticatedAdmin, type AuthenticatedAdmin } from "./admin-auth.js";
import { publishLiveEvent } from "./live-events.js";

const PREFIX = "/api/v1/admin/console";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SKY_ID_PATTERN = /^[0-9]{9}$/u;
const BOT_COMMAND_PATTERN = /^[a-z][a-z0-9_]{0,31}$/u;

type Permission =
  | "stats:read" | "users:read" | "users:manage" | "ids:manage"
  | "verification:manage" | "devices:read" | "devices:manage"
  | "reports:read" | "reports:manage" | "audit:read"
  | "bots:read" | "bots:manage" | "roles:manage";

const ROLE_PERMISSIONS: Record<string, ReadonlySet<Permission>> = {
  admin: new Set([
    "stats:read", "users:read", "users:manage", "ids:manage",
    "verification:manage", "devices:read", "devices:manage",
    "reports:read", "reports:manage", "audit:read", "bots:read", "bots:manage",
  ]),
  moderator: new Set([
    "stats:read", "users:read", "verification:manage",
    "reports:read", "reports:manage", "audit:read",
  ]),
  support: new Set(["stats:read", "users:read", "devices:read", "reports:read"]),
};

interface AdminContext {
  db: D1Database;
  actor: AuthenticatedAdmin;
}

interface UserRow {
  account_uuid: string;
  public_id: string;
  display_name: string;
  is_verified: number | string;
  role: string;
  created_at: number;
  status: "active" | "suspended" | "banned";
  reason: string | null;
  expires_at: number | null;
  active_devices: number;
  last_seen_at: number | null;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}

function fail(status: number, error: string, message: string): Response {
  return json({ error, message }, status);
}

function can(account: AuthenticatedAdmin, permission: Permission): boolean {
  if (account.role === "owner") return true;
  return ROLE_PERMISSIONS[account.role]?.has(permission) ?? false;
}

async function authorize(
  request: Request,
  env: Env,
  permission: Permission,
): Promise<{ context: AdminContext } | { response: Response }> {
  if (!originIsAllowed(request)) {
    return { response: fail(403, "origin_not_allowed", "Запрос отклонён политикой безопасности.") };
  }
  if (!env.DB) return { response: fail(503, "database_not_configured", "База данных недоступна.") };
  const actor = await resolveAuthenticatedAdmin(request, env);
  if (!actor) return { response: fail(401, "not_authenticated", "Войди в аккаунт.") };
  if (!can(actor, permission)) {
    return { response: fail(403, "permission_denied", "У этой роли нет прав на действие.") };
  }
  return { context: { db: env.DB, actor } };
}

async function audit(
  db: D1Database,
  actor: AuthenticatedAdmin,
  action: string,
  targetType: string,
  targetId: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  const serialized = JSON.stringify(details);
  await db.prepare(`
    INSERT INTO admin_identity_audit_log (
      actor_admin_id, action, target_type, target_id, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).bind(
    actor.adminId, action, targetType, targetId, serialized.slice(0, 4000), Date.now(),
  ).run();
}

function safeLimit(value: string | null, fallback = 50, maximum = 100): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, maximum) : fallback;
}

function publicUser(row: UserRow, now: number) {
  const status = row.status !== "active" && row.expires_at !== null && row.expires_at <= now
    ? "active" : row.status;
  return {
    id: row.account_uuid,
    skyId: row.public_id,
    displayName: row.display_name,
    verified: Number(row.is_verified) === 1,
    role: "user" as const,
    status,
    statusReason: status === "active" ? null : row.reason,
    statusExpiresAt: status === "active" ? null : row.expires_at,
    createdAt: row.created_at,
    activeDevices: row.active_devices,
    lastSeenAt: row.last_seen_at,
  };
}

async function overview(db: D1Database): Promise<Response> {
  const now = Date.now();
  const day = now - 86_400_000;
  const week = now - 7 * 86_400_000;
  const [
    accounts, verified, recent, devices, groups, reports, openReports,
    administrators, bots, activeBots, banned,
  ] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS count FROM accounts account WHERE NOT EXISTS (SELECT 1 FROM admin_principals principal WHERE principal.opaque_user_identifier = account.account_uuid)").first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM accounts account WHERE is_verified = 1 AND NOT EXISTS (SELECT 1 FROM admin_principals principal WHERE principal.opaque_user_identifier = account.account_uuid)").first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM accounts account WHERE created_at >= ? AND NOT EXISTS (SELECT 1 FROM admin_principals principal WHERE principal.opaque_user_identifier = account.account_uuid)").bind(week)
      .first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM account_devices device WHERE revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM admin_principals principal WHERE principal.opaque_user_identifier = device.account_uuid)")
      .first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM conversations WHERE kind = 'group'")
      .first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM abuse_reports")
      .first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM abuse_reports WHERE status IN ('new', 'reviewing')")
      .first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM admin_principals")
      .first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM managed_bots")
      .first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM managed_bots WHERE status = 'active'")
      .first<{ count: number }>(),
    db.prepare(`
      SELECT COUNT(*) AS count FROM account_controls control
      WHERE status IN ('banned', 'suspended')
        AND (expires_at IS NULL OR expires_at > ?)
        AND NOT EXISTS (
          SELECT 1 FROM admin_principals principal
          WHERE principal.opaque_user_identifier = control.account_uuid
        )
    `).bind(now).first<{ count: number }>(),
  ]);
  const signupsToday = await db.prepare("SELECT COUNT(*) AS count FROM accounts account WHERE created_at >= ? AND NOT EXISTS (SELECT 1 FROM admin_principals principal WHERE principal.opaque_user_identifier = account.account_uuid)")
    .bind(day).first<{ count: number }>();
  return json({
    ok: true,
    asOf: new Date(now).toISOString(),
    stats: {
      accounts: accounts?.count ?? 0,
      verified: verified?.count ?? 0,
      unverified: Math.max(0, (accounts?.count ?? 0) - (verified?.count ?? 0)),
      signupsToday: signupsToday?.count ?? 0,
      signups7d: recent?.count ?? 0,
      activeDevices: devices?.count ?? 0,
      groups: groups?.count ?? 0,
      reports: reports?.count ?? 0,
      openReports: openReports?.count ?? 0,
      administrators: administrators?.count ?? 0,
      bots: bots?.count ?? 0,
      activeBots: activeBots?.count ?? 0,
      restrictedAccounts: banned?.count ?? 0,
    },
  });
}

async function listUsers(db: D1Database, url: URL): Promise<Response> {
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 80);
  const pattern = "%" + query.replace(/[\\%_]/gu, "\\$&") + "%";
  const limit = safeLimit(url.searchParams.get("limit"));
  const now = Date.now();
  const result = await db.prepare(`
    SELECT
      account.account_uuid, account.public_id, account.display_name,
      account.is_verified, account.role, account.created_at,
      COALESCE(control.status, 'active') AS status,
      control.reason,
      control.expires_at AS expires_at,
      (SELECT COUNT(*) FROM account_devices device
        WHERE device.account_uuid = account.account_uuid AND device.revoked_at IS NULL) AS active_devices,
      (SELECT MAX(device.last_seen_at) FROM account_devices device
        WHERE device.account_uuid = account.account_uuid) AS last_seen_at
    FROM accounts account
    LEFT JOIN account_controls control ON control.account_uuid = account.account_uuid
    WHERE NOT EXISTS (
      SELECT 1 FROM admin_principals principal
      WHERE principal.opaque_user_identifier = account.account_uuid
    )
      AND (? = '' OR account.public_id LIKE ? ESCAPE '\\\\'
        OR account.display_name LIKE ? ESCAPE '\\\\'
        OR account.account_uuid = ?
        OR EXISTS (
          SELECT 1 FROM account_public_id_aliases alias
          WHERE alias.account_uuid = account.account_uuid AND alias.alias_public_id = ?
        ))
    ORDER BY account.created_at DESC
    LIMIT ?
  `).bind(query, pattern, pattern, query, query, limit).all<UserRow>();
  const users = (result.results ?? []).map((row) => publicUser(row, now));
  return json({ ok: true, users, limit, query });
}

async function getAccount(db: D1Database, accountUuid: string): Promise<{
  account_uuid: string; public_id: string; role: string; is_verified: number | string;
} | null> {
  return db.prepare(`
    SELECT account.account_uuid, account.public_id,
      account.role AS role, account.is_verified
    FROM accounts account
    WHERE account.account_uuid = ?
      AND NOT EXISTS (
        SELECT 1 FROM admin_principals principal
        WHERE principal.opaque_user_identifier = account.account_uuid
      )
  `).bind(accountUuid).first();
}

async function updateUser(
  request: Request,
  db: D1Database,
  actor: AuthenticatedAdmin,
  accountUuid: string,
  env: Env,
): Promise<Response> {
  if (!UUID_PATTERN.test(accountUuid)) return fail(400, "invalid_account_id", "Некорректный ID аккаунта.");
  const body = await readJsonObject(request, 16 * 1024);
  if (!body) return fail(400, "invalid_request", "Проверь данные запроса.");
  if ("adminRole" in body) {
    return fail(
      409,
      "independent_admin_identity_required",
      "Административную роль нельзя назначить профилю мессенджера. Для этого создаётся отдельная административная учётная запись.",
    );
  }
  const target = await getAccount(db, accountUuid);
  if (!target) return fail(404, "account_not_found", "Аккаунт не найден.");
  if (target.role === "owner") {
    return fail(403, "owner_protected", "Аккаунт владельца нельзя изменять из панели.");
  }
  const changed: string[] = [];
  let previousSkyId: string | null = null;
  const auditDetails: Record<string, unknown> = { targetSkyId: target.public_id };

  if ("displayName" in body) {
    if (!can(actor, "users:manage")) return fail(403, "permission_denied", "Нет прав для изменения профиля.");
    const displayName = normalizeDisplayName(body.displayName);
    if (!displayName) return fail(400, "invalid_display_name", "Имя должно содержать от 1 до 48 символов.");
    await db.prepare("UPDATE accounts SET display_name = ? WHERE account_uuid = ?")
      .bind(displayName, accountUuid).run();
    changed.push("display_name");
  }

  if ("skyId" in body) {
    if (!can(actor, "ids:manage")) return fail(403, "permission_denied", "Нет прав для смены SKY ID.");
    const skyId = typeof body.skyId === "string" ? body.skyId.trim() : "";
    if (!SKY_ID_PATTERN.test(skyId)) {
      return fail(400, "invalid_sky_id", "SKY ID должен состоять из девяти цифр.");
    }

    const collision = await db.prepare(`
      SELECT account_uuid FROM accounts WHERE public_id = ?
      UNION ALL
      SELECT account_uuid FROM account_public_id_aliases WHERE alias_public_id = ?
      LIMIT 1
    `).bind(skyId, skyId).first<{ account_uuid: string }>();
    if (collision && collision.account_uuid !== accountUuid) {
      return fail(409, "sky_id_taken", "Этот SKY ID уже занят или использовался ранее.");
    }
    if (skyId !== target.public_id) {
      await db.prepare(`
        INSERT OR IGNORE INTO account_public_id_aliases (alias_public_id, account_uuid, created_at)
        VALUES (?, ?, ?)
      `).bind(target.public_id, accountUuid, Date.now()).run();
      await db.prepare("UPDATE accounts SET public_id = ? WHERE account_uuid = ? AND is_owner = 0")
        .bind(skyId, accountUuid).run();
      changed.push("sky_id");
      previousSkyId = target.public_id;
      auditDetails.previousSkyId = target.public_id;
      auditDetails.newSkyId = skyId;
    }
  }

  if ("verified" in body) {
    if (!can(actor, "verification:manage")) return fail(403, "permission_denied", "Нет прав для изменения верификации.");
    if (typeof body.verified !== "boolean") return fail(400, "invalid_verification", "Поле verified должно быть логическим.");
    await db.prepare("UPDATE accounts SET is_verified = ? WHERE account_uuid = ? AND is_owner = 0")
      .bind(body.verified ? 1 : 0, accountUuid).run();
    changed.push("verification");
    auditDetails.verified = body.verified;
  }

  if ("status" in body) {
    if (!can(actor, "users:manage")) return fail(403, "permission_denied", "Нет прав для ограничения аккаунтов.");
    const status = body.status;
    if (status !== "active" && status !== "suspended" && status !== "banned") {
      return fail(400, "invalid_status", "Неизвестный статус аккаунта.");
    }
    const reason = status === "active" ? null
      : typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
    if (status !== "active" && (!reason || reason.length < 3)) {
      return fail(400, "moderation_reason_required", "Укажи причину ограничения (не менее 3 символов).");
    }
    let expiresAt: number | null = null;
    if (status !== "active" && body.expiresAt !== undefined && body.expiresAt !== null) {
      expiresAt = typeof body.expiresAt === "number" ? body.expiresAt : Number(body.expiresAt);
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
        return fail(400, "invalid_expiry", "Дата окончания ограничения должна быть в будущем.");
      }
    }
    await db.prepare(`
      INSERT INTO account_controls (
        account_uuid, status, reason, expires_at, updated_by_account_uuid, updated_by_admin_id, updated_at
      ) VALUES (?, ?, ?, ?, NULL, ?, ?)
      ON CONFLICT(account_uuid) DO UPDATE SET
        status = excluded.status,
        reason = excluded.reason,
        expires_at = excluded.expires_at,
        updated_by_account_uuid = NULL,
        updated_by_admin_id = excluded.updated_by_admin_id,
        updated_at = excluded.updated_at
    `).bind(accountUuid, status, reason, expiresAt, actor.adminId, Date.now()).run();
    if (status !== "active") {
      await db.prepare("DELETE FROM sessions WHERE account_uuid = ?").bind(accountUuid).run();
    }
    changed.push("account_status");
    auditDetails.status = status;
    auditDetails.reason = reason;
    auditDetails.expiresAt = expiresAt;
  }

  if (changed.length === 0) return fail(400, "no_changes", "Не указаны изменения для сохранения.");
  await audit(db, actor, "user.updated", "account", accountUuid, {
    changed,
    ...auditDetails,
  });
  if (previousSkyId !== null) {
    try {
      const friends = await db.prepare(`
        SELECT CASE WHEN requester_uuid = ? THEN recipient_uuid ELSE requester_uuid END AS account_uuid
        FROM contact_requests
        WHERE status = 'accepted' AND (requester_uuid = ? OR recipient_uuid = ?)
      `).bind(accountUuid, accountUuid, accountUuid).all<{ account_uuid: string }>();
      await publishLiveEvent(env, (friends.results ?? []).map((row) => row.account_uuid), {
        type: "conversation.changed",
        conversationId: null,
        createdAt: Date.now(),
      });
    } catch {
      // The persisted change remains valid; clients receive the new ID on their next refresh.
    }
  }
  return json({ ok: true, accountId: accountUuid, changed });
}

async function listAdminInvitations(db: D1Database): Promise<Response> {
  const now = Date.now();
  const [admins, invitations] = await Promise.all([
    db.prepare(`
      SELECT admin_id, display_name, role, created_at, disabled_at
      FROM admin_principals
      ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'moderator' THEN 2 ELSE 3 END,
        created_at ASC
    `).all<{
      admin_id: string; display_name: string; role: "owner" | "admin" | "moderator" | "support";
      created_at: number | string; disabled_at: number | string | null;
    }>(),
    db.prepare(`
      SELECT invitation.admin_id, invitation.display_name, invitation.role,
        invitation.created_at, invitation.expires_at, creator.display_name AS created_by_name
      FROM admin_registration_invites invitation
      LEFT JOIN admin_principals creator ON creator.admin_id = invitation.created_by_admin_id
      WHERE invitation.role <> 'owner' AND invitation.expires_at > ?
      ORDER BY invitation.created_at DESC
    `).bind(now).all<{
      admin_id: string; display_name: string; role: "admin" | "moderator" | "support";
      created_at: number | string; expires_at: number | string; created_by_name: string | null;
    }>(),
  ]);
  return json({
    ok: true,
    administrators: (admins.results ?? []).map((row) => ({
      id: row.admin_id,
      displayName: row.display_name,
      role: row.role,
      createdAt: Number(row.created_at),
      disabledAt: row.disabled_at === null ? null : Number(row.disabled_at),
    })),
    invitations: (invitations.results ?? []).map((row) => ({
      id: row.admin_id,
      displayName: row.display_name,
      role: row.role,
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      createdBy: row.created_by_name,
    })),
  });
}

async function createAdminInvitation(
  request: Request,
  db: D1Database,
  actor: AuthenticatedAdmin,
  env: Env,
): Promise<Response> {
  const body = await readJsonObject(request, 8 * 1024);
  if (!body) return fail(400, "invalid_request", "Проверь данные приглашения.");
  const login = normalizeLogin(body.login);
  const displayName = normalizeDisplayName(body.displayName);
  const role = body.role;
  if (!login || !displayName ||
      (role !== "admin" && role !== "moderator" && role !== "support")) {
    return fail(
      400,
      "invalid_invitation",
      "Укажи имя, логин и роль: администратор, модератор или поддержка.",
    );
  }
  if (!env.AUTH_INDEX_SECRET) {
    return fail(503, "admin_auth_not_configured", "Система административных учётных записей не настроена.");
  }

  const loginDigest = await keyedDigest(
    env.AUTH_INDEX_SECRET, "sky-login-index-v1", login,
  );
  const [existingAdmin, existingInvite] = await Promise.all([
    db.prepare(
      "SELECT 1 AS present FROM admin_principals WHERE login_digest = ? LIMIT 1",
    ).bind(loginDigest).first<{ present: number }>(),
    db.prepare(
      "SELECT 1 AS present FROM admin_registration_invites WHERE login_digest = ? AND expires_at > ? LIMIT 1",
    ).bind(loginDigest, Date.now()).first<{ present: number }>(),
  ]);
  if (existingAdmin || existingInvite) {
    return fail(409, "admin_login_unavailable", "Этот логин уже занят в административной системе.");
  }

  const invitationToken = randomToken();
  const invitationHash = await sha256Base64Url(invitationToken);
  const adminId = crypto.randomUUID();
  const opaqueUserIdentifier = crypto.randomUUID();
  const now = Date.now();
  const expiresAt = now + 24 * 60 * 60 * 1000;
  try {
    const result = await db.prepare(`
      INSERT INTO admin_registration_invites (
        invite_token_hash, admin_id, opaque_user_identifier, login_digest,
        display_name, role, created_by_admin_id, created_at, expires_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      invitationHash, adminId, opaqueUserIdentifier, loginDigest,
      displayName, role, actor.adminId, now, expiresAt,
    ).run();
    if (result.meta.changes !== 1) {
      return fail(409, "admin_invitation_conflict", "Не удалось создать приглашение. Попробуй ещё раз.");
    }
  } catch {
    return fail(409, "admin_invitation_conflict", "Приглашение для этого логина уже существует.");
  }

  await audit(db, actor, "admin.invitation.created", "admin", adminId, {
    displayName, role, expiresAt,
  });
  const invitationUrl = new URL("/admin/register", request.url);
  invitationUrl.hash = new URLSearchParams({ token: invitationToken, login }).toString();
  return json({
    ok: true,
    invitation: {
      id: adminId,
      displayName,
      role,
      expiresAt,
      registrationUrl: invitationUrl.toString(),
    },
  }, 201);
}

async function revokeAdminInvitation(
  db: D1Database,
  actor: AuthenticatedAdmin,
  adminId: string,
): Promise<Response> {
  if (!UUID_PATTERN.test(adminId)) return fail(400, "invalid_invitation_id", "Некорректный ID приглашения.");
  const result = await db.prepare(`
    DELETE FROM admin_registration_invites
    WHERE admin_id = ? AND role <> 'owner' AND expires_at > ?
  `).bind(adminId, Date.now()).run();
  if (result.meta.changes !== 1) {
    return fail(404, "invitation_not_found", "Активное приглашение не найдено.");
  }
  await audit(db, actor, "admin.invitation.revoked", "admin", adminId);
  return json({ ok: true, invitationId: adminId, revoked: true });
}

async function updateAdminPrincipal(
  request: Request,
  db: D1Database,
  actor: AuthenticatedAdmin,
  adminId: string,
): Promise<Response> {
  if (!UUID_PATTERN.test(adminId)) {
    return fail(400, "invalid_admin_id", "Некорректный ID административной учётной записи.");
  }
  if (adminId === actor.adminId) {
    return fail(409, "cannot_manage_self", "Нельзя менять собственную административную роль или отключать свой доступ.");
  }
  const body = await readJsonObject(request, 8 * 1024);
  if (!body) return fail(400, "invalid_request", "Проверь изменения административной учётной записи.");

  const role = body.role;
  if (role !== undefined && role !== "admin" && role !== "moderator" && role !== "support") {
    return fail(400, "invalid_admin_role", "Допустимые роли: администратор, модератор или поддержка. Владельца назначить нельзя.");
  }
  const disabled = body.disabled;
  if (disabled !== undefined && typeof disabled !== "boolean") {
    return fail(400, "invalid_admin_status", "Поле disabled должно быть логическим.");
  }
  if (role === undefined && disabled === undefined) {
    return fail(400, "no_changes", "Не указаны изменения роли или статуса.");
  }

  const target = await db.prepare(`
    SELECT admin_id, display_name, role, disabled_at
    FROM admin_principals
    WHERE admin_id = ?
  `).bind(adminId).first<{
    admin_id: string;
    display_name: string;
    role: "owner" | "admin" | "moderator" | "support";
    disabled_at: number | string | null;
  }>();
  if (!target) return fail(404, "admin_not_found", "Административная учётная запись не найдена.");
  if (target.role === "owner") {
    return fail(403, "owner_protected", "Роль владельца нельзя изменить или отключить.");
  }

  const nextRole = role ?? target.role;
  const nextDisabledAt = disabled === true ? Date.now()
    : disabled === false ? null
      : target.disabled_at === null ? null : Number(target.disabled_at);
  const result = await db.prepare(`
    UPDATE admin_principals
    SET role = ?, disabled_at = ?
    WHERE admin_id = ? AND role <> 'owner'
  `).bind(nextRole, nextDisabledAt, adminId).run();
  if (result.meta.changes !== 1) {
    return fail(409, "admin_update_conflict", "Административная учётная запись уже изменилась.");
  }
  if (disabled === true) {
    await db.prepare("DELETE FROM admin_sessions WHERE admin_id = ?").bind(adminId).run();
  }
  await audit(db, actor, "admin.updated", "admin", adminId, {
    role: nextRole,
    disabled: nextDisabledAt !== null,
  });
  return json({
    ok: true,
    admin: {
      id: target.admin_id,
      displayName: target.display_name,
      role: nextRole,
      disabledAt: nextDisabledAt,
    },
  });
}

async function listDevices(db: D1Database, accountUuid: string): Promise<Response> {
  if (!UUID_PATTERN.test(accountUuid)) return fail(400, "invalid_account_id", "Некорректный ID аккаунта.");
  const account = await getAccount(db, accountUuid);
  if (!account) return fail(404, "account_not_found", "Аккаунт не найден.");
  if (account.role !== "user") return fail(409, "admin_identity_has_no_devices", "У административной учётной записи нет пользовательских устройств.");
  const result = await db.prepare(`
    SELECT device_uuid, signing_key_fingerprint, created_at, last_seen_at, revoked_at
    FROM account_devices WHERE account_uuid = ?
    ORDER BY created_at DESC
  `).bind(accountUuid).all<{
    device_uuid: string; signing_key_fingerprint: string; created_at: number;
    last_seen_at: number; revoked_at: number | null;
  }>();
  return json({
    ok: true,
    accountId: accountUuid,
    devices: (result.results ?? []).map((device) => ({
      id: device.device_uuid, fingerprint: device.signing_key_fingerprint,
      createdAt: device.created_at, lastSeenAt: device.last_seen_at,
      revokedAt: device.revoked_at, active: device.revoked_at === null,
    })),
  });
}

async function revokeDevice(
  db: D1Database,
  actor: AuthenticatedAdmin,
  accountUuid: string,
  deviceUuid: string,
): Promise<Response> {
  if (!UUID_PATTERN.test(accountUuid) || !UUID_PATTERN.test(deviceUuid)) {
    return fail(400, "invalid_device_id", "Некорректный ID аккаунта или устройства.");
  }
  const ownerTarget = await getAccount(db, accountUuid);
  if (!ownerTarget) return fail(404, "account_not_found", "Аккаунт не найден.");
  if (ownerTarget.role !== "user") return fail(409, "admin_identity_has_no_devices", "У административной учётной записи нет пользовательских устройств.");

  const target = await db.prepare(`
    SELECT device_uuid, created_at, revoked_at
    FROM account_devices WHERE account_uuid = ? AND device_uuid = ?
  `).bind(accountUuid, deviceUuid).first<{
    device_uuid: string; created_at: number; revoked_at: number | null;
  }>();
  if (!target) return fail(404, "device_not_found", "Устройство не найдено.");
  if (target.revoked_at !== null) return json({ ok: true, revoked: false, alreadyRevoked: true });
  const activeCount = await db.prepare(`
    SELECT COUNT(*) AS count FROM account_devices
    WHERE account_uuid = ? AND revoked_at IS NULL
  `).bind(accountUuid).first<{ count: number }>();
  if ((activeCount?.count ?? 0) <= 1) {
    return fail(409, "last_active_device", "Нельзя отзывать последнее активное устройство аккаунта.");
  }
  const revokedAt = Math.max(Date.now(), target.created_at);
  const result = await db.prepare(`
    UPDATE account_devices SET revoked_at = ?
    WHERE account_uuid = ? AND device_uuid = ? AND revoked_at IS NULL
      AND (
        SELECT COUNT(*) FROM account_devices active_device
        WHERE active_device.account_uuid = ? AND active_device.revoked_at IS NULL
      ) > 1
  `).bind(revokedAt, accountUuid, deviceUuid, accountUuid).run();
  if (result.meta.changes !== 1) return fail(409, "device_revoke_conflict", "Устройство уже изменило статус.");
  await db.prepare("DELETE FROM mls_key_packages WHERE account_uuid = ? AND device_uuid = ?")
    .bind(accountUuid, deviceUuid).run();
  await audit(db, actor, "device.revoked", "device", deviceUuid, { accountId: accountUuid });
  return json({ ok: true, revoked: true, deviceId: deviceUuid, revokedAt });
}

async function listReports(db: D1Database, url: URL): Promise<Response> {
  const status = url.searchParams.get("status");
  const validStatus = status === "new" || status === "reviewing" ||
    status === "resolved" || status === "rejected" ? status : null;
  const limit = safeLimit(url.searchParams.get("limit"), 50, 100);
  const result = await db.prepare(`
    SELECT
      report.report_uuid, report.category, report.details, report.status,
      report.resolution_note, report.created_at, report.updated_at,
      reporter.public_id AS reporter_sky_id, reporter.display_name AS reporter_name,
      target.public_id AS target_sky_id, target.display_name AS target_name,
      assignee.display_name AS assigned_admin_name
    FROM abuse_reports report
    INNER JOIN accounts reporter ON reporter.account_uuid = report.reporter_account_uuid
    INNER JOIN accounts target ON target.account_uuid = report.target_account_uuid
    LEFT JOIN admin_principals assignee ON assignee.admin_id = report.assigned_to_admin_id
    WHERE COALESCE(?, '') = '' OR report.status = ?
      AND NOT EXISTS (
        SELECT 1 FROM admin_principals principal
        WHERE principal.opaque_user_identifier = report.reporter_account_uuid
      )
      AND NOT EXISTS (
        SELECT 1 FROM admin_principals principal
        WHERE principal.opaque_user_identifier = report.target_account_uuid
      )
    ORDER BY CASE report.status WHEN 'new' THEN 0 WHEN 'reviewing' THEN 1 ELSE 2 END,
      report.created_at DESC
    LIMIT ?
  `).bind(validStatus, validStatus, limit).all<{
    report_uuid: string; category: string; details: string; status: string;
    resolution_note: string | null; created_at: number; updated_at: number;
    reporter_sky_id: string; reporter_name: string; target_sky_id: string;
    target_name: string; assigned_admin_name: string | null;
  }>();
  return json({
    ok: true,
    reports: (result.results ?? []).map((report) => ({
      id: report.report_uuid, category: report.category, details: report.details,
      status: report.status, resolutionNote: report.resolution_note,
      createdAt: report.created_at, updatedAt: report.updated_at,
      reporter: { skyId: report.reporter_sky_id, displayName: report.reporter_name },
      target: { skyId: report.target_sky_id, displayName: report.target_name },
      assignedAdminName: report.assigned_admin_name,
    })),
  });
}

async function updateReport(
  request: Request,
  db: D1Database,
  actor: AuthenticatedAdmin,
  reportUuid: string,
): Promise<Response> {
  if (!UUID_PATTERN.test(reportUuid)) return fail(400, "invalid_report_id", "Некорректный ID жалобы.");
  const body = await readJsonObject(request, 8 * 1024);
  if (!body) return fail(400, "invalid_request", "Проверь данные запроса.");
  const status = body.status;
  if (status !== "reviewing" && status !== "resolved" && status !== "rejected") {
    return fail(400, "invalid_report_status", "Неизвестный статус жалобы.");
  }
  const note = typeof body.resolutionNote === "string" ? body.resolutionNote.trim().slice(0, 1000) : "";
  if ((status === "resolved" || status === "rejected") && note.length < 3) {
    return fail(400, "resolution_note_required", "Добавь комментарий к решению.");
  }
  const now = Date.now();
  const result = await db.prepare(`
    UPDATE abuse_reports
    SET status = ?, resolution_note = ?, assigned_to_account_uuid = NULL, assigned_to_admin_id = ?,
        updated_at = ?, resolved_at = ?
    WHERE report_uuid = ? AND status IN ('new', 'reviewing')
  `).bind(
    status, note || null, actor.adminId, now,
    status === "resolved" || status === "rejected" ? now : null,
    reportUuid,
  ).run();
  if (result.meta.changes !== 1) return fail(404, "report_not_found_or_closed", "Жалоба не найдена или уже закрыта.");
  await audit(db, actor, "report.updated", "report", reportUuid, { status });
  return json({ ok: true, reportId: reportUuid, status });
}

async function listAudit(db: D1Database, url: URL): Promise<Response> {
  const limit = safeLimit(url.searchParams.get("limit"), 100, 200);
  const result = await db.prepare(`
    SELECT log.event_id, log.action, log.target_type, log.target_id,
      log.details_json, log.created_at,
      '' AS actor_sky_id, actor.display_name AS actor_name
    FROM admin_identity_audit_log log
    INNER JOIN admin_principals actor ON actor.admin_id = log.actor_admin_id
    ORDER BY log.event_id DESC LIMIT ?
  `).bind(limit).all<{
    event_id: number; action: string; target_type: string; target_id: string;
    details_json: string; created_at: number; actor_sky_id: string; actor_name: string;
  }>();
  return json({
    ok: true,
    events: (result.results ?? []).map((event) => {
      let details: Record<string, unknown> = {};
      try {
        const value: unknown = JSON.parse(event.details_json);
        if (value && typeof value === "object" && !Array.isArray(value)) details = value as Record<string, unknown>;
      } catch { /* malformed legacy audit data remains non-fatal */ }
      return {
        id: event.event_id, action: event.action, targetType: event.target_type,
        targetId: event.target_id, details, createdAt: event.created_at,
        actor: { skyId: "", displayName: event.actor_name },
      };
    }),
  });
}

async function listBots(db: D1Database): Promise<Response> {
  const result = await db.prepare(`
    SELECT bot.bot_uuid, bot.bot_id, bot.bot_username, bot.display_name, bot.description,
      bot.status, bot.visibility, bot.catalog_published, bot.commands_json, bot.permissions_json,
      bot.rate_limit_per_minute, bot.created_at, bot.updated_at,
      COALESCE(creator.display_name, account_creator.display_name) AS creator_name
    FROM managed_bots bot
    LEFT JOIN admin_principals creator ON creator.admin_id = bot.created_by_admin_id
    LEFT JOIN accounts account_creator ON account_creator.account_uuid = bot.created_by_account_uuid
    ORDER BY bot.created_at DESC
  `).all<{
    bot_uuid: string; bot_id: string; bot_username: string | null; display_name: string; description: string;
    status: string; visibility: "private" | "public"; catalog_published: number;
    commands_json: string; permissions_json: string;
    rate_limit_per_minute: number; created_at: number; updated_at: number;
    creator_name: string | null;
  }>();
  return json({
    ok: true,
    bots: (result.results ?? []).map((bot) => ({
      id: bot.bot_uuid, botId: bot.bot_id, username: bot.bot_username, name: bot.display_name,
      description: bot.description, status: bot.status,
      visibility: bot.visibility, catalogPublished: bot.catalog_published === 1,
      commands: JSON.parse(bot.commands_json) as string[],
      permissions: JSON.parse(bot.permissions_json) as string[],
      rateLimitPerMinute: bot.rate_limit_per_minute,
      createdAt: bot.created_at, updatedAt: bot.updated_at,
      createdByName: bot.creator_name ?? 'Администратор',
    })),
  });
}

async function createBot(
  request: Request,
  db: D1Database,
  actor: AuthenticatedAdmin,
): Promise<Response> {
  const body = await readJsonObject(request, 16 * 1024);
  if (!body) return fail(400, "invalid_request", "Проверь данные запроса.");
  const name = normalizeDisplayName(body.name);
  const description = typeof body.description === "string" ? body.description.trim() : "";
  if (!name || name.length > 64 || description.length > 500) {
    return fail(400, "invalid_bot_profile", "Проверь имя и описание бота.");
  }
  const commands = Array.isArray(body.commands) ? body.commands : [];
  if (commands.length > 40 || commands.some((item) => typeof item !== "string" || !BOT_COMMAND_PATTERN.test(item))) {
    return fail(400, "invalid_bot_commands", "Команды должны быть короткими латинскими идентификаторами.");
  }
  const visibility = body.visibility === undefined ? "public" : body.visibility;
  if (visibility !== "private" && visibility !== "public") {
    return fail(400, "invalid_bot_visibility", "Выбери личный или общедоступный доступ.");
  }
  const permissions = Array.isArray(body.permissions) ? body.permissions : [];
  const allowedPermissions = new Set(["messages:read", "messages:send", "groups:read", "contacts:read"]);
  if (permissions.length > 10 || permissions.some((item) => typeof item !== "string" || !allowedPermissions.has(item))) {
    return fail(400, "invalid_bot_permissions", "Запрошено неподдерживаемое разрешение бота.");
  }
  // New administrative identities are independent from messenger accounts.
  // The legacy account creator reference is nullable after migration 0035; the
  // authoritative creator is the separate admin principal ID.
  const botUuid = crypto.randomUUID();
  const botId = "skybot_" + crypto.randomUUID().replace(/-/gu, "").slice(0, 12);
  const botUsername = "sky_" + botId.slice("skybot_".length) + "_bot";
  const token = randomToken();
  const tokenDigest = await sha256Base64Url(token);
  const now = Date.now();
  await db.prepare(`
    INSERT INTO managed_bots (
      bot_uuid, bot_id, bot_username, display_name, description, status, visibility, catalog_published, token_digest,
      commands_json, permissions_json, rate_limit_per_minute,
      created_by_account_uuid, created_by_admin_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'disabled', ?, 0, ?, ?, ?, 30, ?, ?, ?, ?)
  `).bind(
    botUuid, botId, botUsername, name, description, visibility, tokenDigest,
    JSON.stringify([...new Set(commands)]),
    JSON.stringify([...new Set(permissions)]),
    null, actor.adminId, now, now,
  ).run();
  await audit(db, actor, "bot.created", "bot", botUuid, { botId, name });
  // The token is returned once and never stored or listed in plaintext.
  return json({ ok: true, bot: { id: botUuid, botId, username: botUsername, name, status: "disabled", visibility }, token }, 201);
}

async function updateBot(
  request: Request,
  db: D1Database,
  actor: AuthenticatedAdmin,
  botUuid: string,
): Promise<Response> {
  if (!UUID_PATTERN.test(botUuid)) return fail(400, "invalid_bot_id", "Некорректный ID бота.");
  const body = await readJsonObject(request, 16 * 1024);
  if (!body) return fail(400, "invalid_request", "Проверь данные запроса.");
  const current = await db.prepare("SELECT bot_uuid, status, visibility FROM managed_bots WHERE bot_uuid = ?")
    .bind(botUuid).first<{ bot_uuid: string; status: string; visibility: "private" | "public" }>();
  if (!current) return fail(404, "bot_not_found", "Бот не найден.");
  const changed: string[] = [];
  if ("name" in body) {
    const name = normalizeDisplayName(body.name);
    if (!name || name.length > 64) return fail(400, "invalid_bot_name", "Имя бота должно быть от 1 до 64 символов.");
    await db.prepare("UPDATE managed_bots SET display_name = ?, updated_at = ? WHERE bot_uuid = ?")
      .bind(name, Date.now(), botUuid).run();
    changed.push("name");
  }
  if ("description" in body) {
    if (typeof body.description !== "string" || body.description.length > 500) {
      return fail(400, "invalid_bot_description", "Описание не должно превышать 500 символов.");
    }
    await db.prepare("UPDATE managed_bots SET description = ?, updated_at = ? WHERE bot_uuid = ?")
      .bind(body.description.trim(), Date.now(), botUuid).run();
    changed.push("description");
  }
  if ("status" in body) {
    if (body.status !== "active" && body.status !== "disabled" && body.status !== "blocked") {
      return fail(400, "invalid_bot_status", "Неизвестный статус бота.");
    }
    await db.prepare("UPDATE managed_bots SET status = ?, updated_at = ? WHERE bot_uuid = ?")
      .bind(body.status, Date.now(), botUuid).run();
    changed.push("status");
  }
  if ("catalogPublished" in body) {
    if (typeof body.catalogPublished !== "boolean") {
      return fail(400, "invalid_catalog_publication", "Некорректный статус публикации.");
    }
    if (body.catalogPublished && (current.visibility !== "public" || current.status !== "active")) {
      return fail(409, "bot_not_publishable", "В каталог можно публиковать только активного общедоступного бота.");
    }
    await db.prepare("UPDATE managed_bots SET catalog_published = ?, updated_at = ? WHERE bot_uuid = ?")
      .bind(body.catalogPublished ? 1 : 0, Date.now(), botUuid).run();
    changed.push("catalogPublished");
  }
  if (changed.length === 0) return fail(400, "no_changes", "Не указаны изменения для сохранения.");
  await audit(db, actor, "bot.updated", "bot", botUuid, { changed });
  return json({ ok: true, botId: botUuid, changed });
}

async function submitReport(request: Request, env: Env): Promise<Response> {
  if (!originIsAllowed(request)) return fail(403, "origin_not_allowed", "Запрос отклонён политикой безопасности.");
  if (!env.DB) return fail(503, "database_not_configured", "База данных недоступна.");
  const reporter = await resolveAuthenticatedAccount(request, env);
  if (!reporter) return fail(401, "not_authenticated", "Войди в аккаунт, чтобы отправить жалобу.");
  const body = await readJsonObject(request, 8 * 1024);
  if (!body) return fail(400, "invalid_request", "Проверь данные жалобы.");
  const targetSkyId = typeof body.targetSkyId === "string" ? body.targetSkyId.trim() : "";
  const category = body.category;
  const allowedCategories = ["spam", "harassment", "impersonation", "scam", "inappropriate", "other"] as const;
  if (!SKY_ID_PATTERN.test(targetSkyId) ||
      typeof category !== "string" ||
      !allowedCategories.includes(category as typeof allowedCategories[number])) {
    return fail(400, "invalid_report", "Укажи SKY ID, категорию и описание от 10 до 2000 символов.");
  }
  const details = typeof body.details === "string" ? body.details.trim() : "";
  if (details.length < 10 || details.length > 2000) {
    return fail(400, "invalid_report", "Описание жалобы должно содержать от 10 до 2000 символов.");
  }
  const safeCategory = category as typeof allowedCategories[number];
  const target = await env.DB.prepare(`
    SELECT account.account_uuid
    FROM accounts account
    WHERE account.public_id = ?
      AND NOT EXISTS (
        SELECT 1 FROM admin_principals principal
        WHERE principal.opaque_user_identifier = account.account_uuid
      )
    UNION ALL
    SELECT alias.account_uuid
    FROM account_public_id_aliases alias
    WHERE alias.alias_public_id = ?
      AND NOT EXISTS (
        SELECT 1 FROM admin_principals principal
        WHERE principal.opaque_user_identifier = alias.account_uuid
      )
    LIMIT 1
  `).bind(targetSkyId, targetSkyId).first<{ account_uuid: string }>();
  if (!target) return fail(404, "target_not_found", "Пользователь не найден.");
  if (target.account_uuid === reporter.accountUuid) return fail(400, "self_report", "Нельзя пожаловаться на собственный аккаунт.");
  const duplicate = await env.DB.prepare(`
    SELECT report_uuid FROM abuse_reports
    WHERE reporter_account_uuid = ? AND target_account_uuid = ?
      AND created_at >= ? AND status IN ('new', 'reviewing')
    LIMIT 1
  `).bind(reporter.accountUuid, target.account_uuid, Date.now() - 3_600_000)
    .first<{ report_uuid: string }>();
  if (duplicate) return fail(429, "duplicate_report", "Недавно отправленная жалоба уже находится на рассмотрении.");
  const recentCount = await env.DB.prepare(`
    SELECT COUNT(*) AS count FROM abuse_reports
    WHERE reporter_account_uuid = ? AND created_at >= ?
  `).bind(reporter.accountUuid, Date.now() - 3_600_000).first<{ count: number }>();
  if ((recentCount?.count ?? 0) >= 20) {
    return fail(429, "report_rate_limited", "За час можно отправить не более 20 жалоб.");
  }
  const reportId = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(`
    INSERT INTO abuse_reports (
      report_uuid, reporter_account_uuid, target_account_uuid, category,
      details, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'new', ?, ?)
  `).bind(reportId, reporter.accountUuid, target.account_uuid, safeCategory, details, now, now).run();
  await env.DB.prepare(`
    INSERT INTO admin_audit_log (
      actor_account_uuid, action, target_type, target_id, details_json, created_at
    ) VALUES (?, 'report.submitted', 'report', ?, ?, ?)
  `).bind(reporter.accountUuid, reportId, JSON.stringify({
    targetSkyId, category: safeCategory,
  }).slice(0, 4000), now).run();
  return json({ ok: true, reportId, message: "Жалоба отправлена модераторам." }, 201);
}

export async function handleAdminConsoleRequest(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response | null> {
  if (url.pathname === "/api/v1/reports") {
    if (request.method !== "POST") return fail(405, "method_not_allowed", "Метод запроса не поддерживается.");
    return submitReport(request, env);
  }
  if (url.pathname !== PREFIX && !url.pathname.startsWith(PREFIX + "/")) return null;

  const path = url.pathname.slice(PREFIX.length).replace(/\/$/u, "");
  const permission: Permission =
    path === "/overview" ? "stats:read" :
    path === "/runtime" ? "stats:read" :
    path === "/users" ? (request.method === "GET" ? "users:read" : "users:manage") :
    /^\/users\/[0-9a-f-]+$/iu.test(path) && request.method === "PATCH" ? "users:manage" :
    path.startsWith("/users/") ? "users:read" :
    path === "/reports" ? "reports:read" :
    path.startsWith("/reports/") ? "reports:manage" :
    path === "/audit" ? "audit:read" :
    path === "/admin-invitations" || path.startsWith("/admin-invitations/") ? "roles:manage" :
    path.startsWith("/admin-principals/") ? "roles:manage" :
    path === "/bots" ? (request.method === "GET" ? "bots:read" : "bots:manage") :
    path.startsWith("/bots/") ? "bots:manage" : "stats:read";
  const authorized = await authorize(request, env, permission);
  if ("response" in authorized) return authorized.response;
  const { db, actor } = authorized.context;

  if (path === "/overview" && request.method === "GET") return overview(db);
  if (path === "/runtime" && request.method === "GET") {
    if (!env.RUNTIME_METRICS) return fail(503, "runtime_metrics_unavailable", "Метрики VDS пока не подключены.");
    return json(await env.RUNTIME_METRICS.snapshot());
  }
  if (path === "/users" && request.method === "GET") return listUsers(db, url);

  const devicesMatch = path.match(/^\/users\/([0-9a-f-]+)\/devices$/iu);
  if (devicesMatch && request.method === "GET") {
    if (!can(actor, "devices:read")) return fail(403, "permission_denied", "Нет прав на просмотр устройств.");
    return listDevices(db, devicesMatch[1]!);
  }
  const revokeMatch = path.match(/^\/users\/([0-9a-f-]+)\/devices\/([0-9a-f-]+)\/revoke$/iu);
  if (revokeMatch && request.method === "POST") {
    if (!can(actor, "devices:manage")) return fail(403, "permission_denied", "Нет прав на отзыв устройств.");
    return revokeDevice(db, actor, revokeMatch[1]!, revokeMatch[2]!);
  }
  const userMatch = path.match(/^\/users\/([0-9a-f-]+)$/iu);
  if (userMatch && request.method === "PATCH") return updateUser(request, db, actor, userMatch[1]!, env);

  if (path === "/reports" && request.method === "GET") {
    if (!can(actor, "reports:read")) return fail(403, "permission_denied", "Нет прав на просмотр жалоб.");
    return listReports(db, url);
  }
  const reportMatch = path.match(/^\/reports\/([0-9a-f-]+)$/iu);
  if (reportMatch && request.method === "PATCH") return updateReport(request, db, actor, reportMatch[1]!);

  if (path === "/audit" && request.method === "GET") return listAudit(db, url);
  if (path === "/admin-invitations" && request.method === "GET") {
    return listAdminInvitations(db);
  }
  if (path === "/admin-invitations" && request.method === "POST") {
    return createAdminInvitation(request, db, actor, env);
  }
  const invitationMatch = path.match(/^\/admin-invitations\/([0-9a-f-]+)$/iu);
  if (invitationMatch && request.method === "DELETE") {
    return revokeAdminInvitation(db, actor, invitationMatch[1]!);
  }
  const adminPrincipalMatch = path.match(/^\/admin-principals\/([0-9a-f-]+)$/iu);
  if (adminPrincipalMatch && request.method === "PATCH") {
    return updateAdminPrincipal(request, db, actor, adminPrincipalMatch[1]!);
  }
  if (path === "/bots" && request.method === "GET") return listBots(db);
  if (path === "/bots" && request.method === "POST") return createBot(request, db, actor);
  const botMatch = path.match(/^\/bots\/([0-9a-f-]+)$/iu);
  if (botMatch && request.method === "PATCH") return updateBot(request, db, actor, botMatch[1]!);

  if (!["GET", "POST", "PATCH"].includes(request.method)) {
    return fail(405, "method_not_allowed", "Метод запроса не поддерживается.");
  }
  return fail(404, "admin_route_not_found", "Раздел администрирования не найден.");
}
