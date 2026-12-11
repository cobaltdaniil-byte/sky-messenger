export interface AdminIdentity {
  id: string;
  displayName: string;
  role: "owner" | "admin" | "moderator" | "support";
}

export interface AdminRegistrationStartInput {
  login: string;
  displayName: string;
  registrationRequest: string;
  ownerBootstrapToken: string;
}
export interface AdminRegistrationStartResult {
  registrationTicket: string;
  registrationResponse: string;
  serverStaticPublicKey: string;
  expiresInSeconds: number;
}
export interface AdminRegistrationFinishInput {
  registrationTicket: string;
  login: string;
  registrationRecord: string;
}
export interface AdminInvitationDetails {
  displayName: string;
  role: "admin" | "moderator" | "support";
  expiresAt: number;
}
export interface InvitedAdminRegistrationStartInput {
  token: string;
  login: string;
  registrationRequest: string;
}
export interface InvitedAdminRegistrationStartResult {
  registrationResponse: string;
  serverStaticPublicKey: string;
}
export interface InvitedAdminRegistrationFinishInput {
  token: string;
  login: string;
  registrationRecord: string;
}
interface LoginStartInput {
  login: string;
  startLoginRequest: string;
}
interface LoginStartResult {
  loginId: string;
  loginResponse: string;
  serverStaticPublicKey: string;
  expiresInSeconds: number;
}
interface LoginFinishInput {
  loginId: string;
  finishLoginRequest: string;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Сервер вернул некорректный ответ.");
  }
  return value as Record<string, unknown>;
}
function stringField(value: Record<string, unknown>, key: string): string {
  const result = value[key];
  if (typeof result !== "string" || !result) throw new Error("Некорректный ответ сервера: " + key);
  return result;
}
function parseAdmin(value: unknown): AdminIdentity {
  const item = record(value);
  const role = item.role;
  if (role !== "owner" && role !== "admin" && role !== "moderator" && role !== "support") {
    throw new Error("Сервер вернул неизвестную административную роль.");
  }
  return { id: stringField(item, "id"), displayName: stringField(item, "displayName"), role };
}

async function request<T>(path: string, init: RequestInit, parse: (value: unknown) => T): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(path, {
    ...init, headers, credentials: "same-origin", cache: "no-store",
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const body = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    const error = new Error(typeof body.message === "string"
      ? body.message : "Не удалось выполнить вход администратора.");
    Object.assign(error, { status: response.status, code: body.error });
    throw error;
  }
  return parse(payload);
}

const root = "/api/v1/admin/auth";
export const adminAuthApi = {
  async getOwnerSetupStatus(): Promise<{ available: boolean }> {
    return request(root + "/setup/status", { method: "GET" }, (value) => {
      const body = record(value);
      if (typeof body.available !== "boolean") {
        throw new Error("Сервер вернул некорректный статус первичной настройки.");
      }
      return { available: body.available };
    });
  },
  startOwnerRegistration(input: AdminRegistrationStartInput): Promise<AdminRegistrationStartResult> {
    return request(root + "/setup/start", {
      method: "POST", body: JSON.stringify(input),
    }, (value) => {
      const body = record(value);
      const expiresInSeconds = body.expiresInSeconds;
      if (typeof expiresInSeconds !== "number" || !Number.isFinite(expiresInSeconds)) {
        throw new Error("Сервер вернул некорректный срок регистрации.");
      }
      return {
        registrationTicket: stringField(body, "registrationTicket"),
        registrationResponse: stringField(body, "registrationResponse"),
        serverStaticPublicKey: stringField(body, "serverStaticPublicKey"),
        expiresInSeconds,
      };
    });
  },
  finishOwnerRegistration(input: AdminRegistrationFinishInput): Promise<AdminIdentity> {
    return request(root + "/setup/finish", {
      method: "POST", body: JSON.stringify(input),
    }, (value) => {
      const body = record(value);
      if (body.ok !== true) throw new Error("Не удалось создать административную личность.");
      return parseAdmin(body.admin);
    });
  },
  inspectInvitation(token: string): Promise<AdminInvitationDetails> {
    return request(root + "/registration/check", {
      method: "POST", body: JSON.stringify({ token }),
    }, (value) => {
      const body = record(value);
      if (body.ok !== true) throw new Error("Приглашение администратора недействительно.");
      const invitation = record(body.invitation);
      const role = invitation.role;
      if (role !== "admin" && role !== "moderator" && role !== "support") {
        throw new Error("Приглашение содержит недопустимую административную роль.");
      }
      const expiresAt = invitation.expiresAt;
      if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) {
        throw new Error("Сервер вернул некорректный срок приглашения.");
      }
      return {
        displayName: stringField(invitation, "displayName"),
        role,
        expiresAt,
      };
    });
  },
  startInvitedRegistration(input: InvitedAdminRegistrationStartInput): Promise<InvitedAdminRegistrationStartResult> {
    return request(root + "/registration/start", {
      method: "POST", body: JSON.stringify(input),
    }, (value) => {
      const body = record(value);
      const expiresInSeconds = body.expiresInSeconds;
      if (typeof expiresInSeconds !== "number" || !Number.isFinite(expiresInSeconds)) {
        throw new Error("Сервер вернул некорректный срок регистрации.");
      }
      return {
        registrationResponse: stringField(body, "registrationResponse"),
        serverStaticPublicKey: stringField(body, "serverStaticPublicKey"),
      };
    });
  },
  finishInvitedRegistration(input: InvitedAdminRegistrationFinishInput): Promise<AdminIdentity> {
    return request(root + "/registration/finish", {
      method: "POST", body: JSON.stringify(input),
    }, (value) => {
      const body = record(value);
      if (body.ok !== true) throw new Error("Не удалось создать административную учётную запись.");
      return parseAdmin(body.admin);
    });
  },
  startLogin(input: LoginStartInput): Promise<LoginStartResult> {
    return request(root + "/login/start", {
      method: "POST", body: JSON.stringify(input),
    }, (value) => {
      const body = record(value);
      const expiresInSeconds = body.expiresInSeconds;
      if (typeof expiresInSeconds !== "number" || !Number.isFinite(expiresInSeconds)) {
        throw new Error("Сервер вернул некорректный срок действия входа.");
      }
      return {
        loginId: stringField(body, "loginId"),
        loginResponse: stringField(body, "loginResponse"),
        serverStaticPublicKey: stringField(body, "serverStaticPublicKey"),
        expiresInSeconds,
      };
    });
  },
  finishLogin(input: LoginFinishInput): Promise<AdminIdentity> {
    return request(root + "/login/finish", {
      method: "POST", body: JSON.stringify(input),
    }, (value) => {
      const body = record(value);
      if (body.ok !== true) throw new Error("Не удалось завершить вход администратора.");
      return parseAdmin(body.admin);
    });
  },
  getCurrentAdmin(): Promise<AdminIdentity> {
    return request(root + "/me", { method: "GET" }, (value) => {
      const body = record(value);
      if (body.ok !== true) throw new Error("Сессия администратора недействительна.");
      return parseAdmin(body.admin);
    });
  },
  async logout(): Promise<void> {
    await request(root + "/logout", {
      method: "POST", body: JSON.stringify({}),
    }, (value) => {
      const body = record(value);
      if (body.ok !== true) throw new Error("Не удалось завершить сессию администратора.");
      return undefined;
    });
  },
};
