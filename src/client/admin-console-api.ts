export type AdminRole = "owner" | "admin" | "moderator" | "support" | "user";
export type AdminAccountStatus = "active" | "suspended" | "banned";
export type AdminBotStatus = "active" | "disabled" | "blocked";
export type AdminReportStatus = "new" | "reviewing" | "resolved" | "rejected";

export interface AdminOverview {
  ok: true;
  asOf: string;
  stats: {
    accounts: number; verified: number; unverified: number;
    signupsToday: number; signups7d: number; activeDevices: number;
    groups: number; reports: number; openReports: number;
    administrators: number; bots: number; activeBots: number;
    restrictedAccounts: number;
  };
}
export interface AdminRuntimeCounters {
  requests: number;
  httpRequestBytes: number;
  httpResponseBytes: number;
  websocketInBytes: number;
  websocketOutBytes: number;
  clientErrors: number;
  serverErrors: number;
  durationMsTotal: number;
  durationMsMax: number;
}
export interface AdminRuntimeMetrics {
  ok: true;
  asOf: string;
  dayStartAt: number;
  today: AdminRuntimeCounters;
  lifetime: AdminRuntimeCounters;
  process: {
    startedAt: number;
    uptimeSeconds: number;
    cpuUserMs: number;
    cpuSystemMs: number;
    memoryRssBytes: number;
  };
  database: {
    activeConnections: number;
    idleConnections: number;
    waitingConnections: number;
    maxConnections: number;
  };
}
export interface AdminUser {
  id: string;
  skyId: string;
  displayName: string;
  verified: boolean;
  role: AdminRole;
  status: AdminAccountStatus;
  statusReason: string | null;
  statusExpiresAt: number | null;
  createdAt: number;
  activeDevices: number;
  lastSeenAt: number | null;
}
export interface AdminDevice {
  id: string;
  fingerprint: string;
  createdAt: number;
  lastSeenAt: number;
  revokedAt: number | null;
  active: boolean;
}
export interface AdminReport {
  id: string;
  category: string;
  details: string;
  status: AdminReportStatus;
  resolutionNote: string | null;
  createdAt: number;
  updatedAt: number;
  reporter: { skyId: string; displayName: string };
  target: { skyId: string; displayName: string };
  assignedAdminName: string | null;
}
export interface AdminAuditEvent {
  id: number;
  action: string;
  targetType: string;
  targetId: string;
  details: Record<string, unknown>;
  createdAt: number;
  actor: { skyId: string; displayName: string };
}
export interface AdminBot {
  id: string;
  botId: string;
  username?: string | null;
  name: string;
  description: string;
  status: AdminBotStatus;
  visibility: "private" | "public";
  catalogPublished: boolean;
  commands: string[];
  permissions: string[];
  rateLimitPerMinute: number;
  createdAt: number;
  updatedAt: number;
  createdByName: string;
}
export interface AdminBotCreated {
  ok: true;
  bot: { id: string; botId: string; username?: string; name: string; status: "disabled"; visibility: "private" | "public" };
  token: string;
}

export interface AdminPrincipalSummary {
  id: string;
  displayName: string;
  role: Exclude<AdminRole, "user">;
  createdAt: number;
  disabledAt: number | null;
}
export interface AdminPendingInvitation {
  id: string;
  displayName: string;
  role: Exclude<AdminRole, "owner" | "user">;
  createdAt: number;
  expiresAt: number;
  createdBy: string | null;
}
export interface AdminInvitationsResult {
  ok: true;
  administrators: AdminPrincipalSummary[];
  invitations: AdminPendingInvitation[];
}
export interface AdminInvitationCreated {
  ok: true;
  invitation: {
    id: string;
    displayName: string;
    role: Exclude<AdminRole, "owner" | "user">;
    expiresAt: number;
    registrationUrl: string;
  };
}
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "same-origin",
    cache: "no-store",
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const record = payload && typeof payload === "object"
      ? payload as Record<string, unknown> : {};
    throw new Error(typeof record.message === "string"
      ? record.message : "Не удалось выполнить запрос администрирования.");
  }
  if (!payload || typeof payload !== "object") throw new Error("Сервер вернул некорректный ответ.");
  return payload as T;
}

const root = "/api/v1/admin/console";
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const patch = (body: unknown): RequestInit => ({ method: "PATCH", body: JSON.stringify(body) });

export async function submitUserReport(input: {
  targetSkyId: string;
  category: "spam" | "harassment" | "impersonation" | "scam" | "inappropriate" | "other";
  details: string;
}): Promise<{ ok: true; reportId: string; message: string }> {
  return request("/api/v1/reports", { method: "POST", body: JSON.stringify(input) });
}

export const adminConsoleApi = {
  overview: () => request<AdminOverview>(root + "/overview"),
  runtime: () => request<AdminRuntimeMetrics>(root + "/runtime"),
  users: (query = "") => request<{ ok: true; users: AdminUser[] }>(
    root + "/users?q=" + encodeURIComponent(query) + "&limit=80",
  ),
  updateUser: (accountId: string, changes: Record<string, unknown>) =>
    request<{ ok: true; changed: string[] }>(root + "/users/" + encodeURIComponent(accountId), patch(changes)),
  devices: (accountId: string) =>
    request<{ ok: true; devices: AdminDevice[] }>(root + "/users/" + encodeURIComponent(accountId) + "/devices"),
  revokeDevice: (accountId: string, deviceId: string) =>
    request<{ ok: true; revoked: boolean }>(
      root + "/users/" + encodeURIComponent(accountId) + "/devices/" + encodeURIComponent(deviceId) + "/revoke",
      post({}),
    ),
  reports: (status = "") => request<{ ok: true; reports: AdminReport[] }>(
    root + "/reports" + (status ? "?status=" + encodeURIComponent(status) : ""),
  ),
  updateReport: (reportId: string, changes: { status: AdminReportStatus; resolutionNote?: string }) =>
    request<{ ok: true; status: AdminReportStatus }>(
      root + "/reports/" + encodeURIComponent(reportId), patch(changes),
    ),
  audit: () => request<{ ok: true; events: AdminAuditEvent[] }>(root + "/audit?limit=120"),
  administrators: () => request<AdminInvitationsResult>(root + "/admin-invitations"),
  createAdminInvitation: (body: {
    displayName: string;
    login: string;
    role: Exclude<AdminRole, "owner" | "user">;
  }) => request<AdminInvitationCreated>(root + "/admin-invitations", post(body)),
  revokeAdminInvitation: (id: string) =>
    request<{ ok: true; invitationId: string; revoked: true }>(
      root + "/admin-invitations/" + encodeURIComponent(id), { method: "DELETE" },
    ),
  updateAdminPrincipal: (id: string, changes: {
    role?: Exclude<AdminRole, "owner" | "user">;
    disabled?: boolean;
  }) => request<{ ok: true; admin: AdminPrincipalSummary }>(
    root + "/admin-principals/" + encodeURIComponent(id), patch(changes),
  ),
  bots: () => request<{ ok: true; bots: AdminBot[] }>(root + "/bots"),
  createBot: (body: { name: string; description: string; commands: string[]; permissions: string[]; visibility: "private" | "public" }) =>
    request<AdminBotCreated>(root + "/bots", post(body)),
  updateBot: (botId: string, changes: Partial<Pick<AdminBot, "name" | "description" | "status" | "catalogPublished">>) =>
    request<{ ok: true; changed: string[] }>(root + "/bots/" + encodeURIComponent(botId), patch(changes)),
};
