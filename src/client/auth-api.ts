import type { EncryptedEnvelope } from "../auth/validation.js";

export interface PublicAccount {
  id: string;
  name: string;
  role: "owner" | "admin" | "moderator" | "support" | "user";
  verified: boolean;
}

export interface AuthApiStatus {
  service: string;
  apiVersion: string;
  stage: string;
  authenticationConfigured: boolean;
  features: {
    registration: boolean;
    authentication: boolean;
    privateMessaging: boolean;
    endToEndEncryption: boolean;
    contacts: boolean;
    stories: boolean;
    calls: boolean;
    bots: boolean;
  };
}

export interface RegistrationStartInput {
  login: string;
  displayName: string;
  registrationRequest: string;
}

export interface RegistrationStartResult {
  registrationTicket: string;
  registrationResponse: string;
  serverStaticPublicKey: string;
  firstAccountSetup: boolean;
  expiresInSeconds: number;
}

export interface RegistrationFinishInput {
  registrationTicket: string;
  registrationRecord: string;
  passwordKeyEnvelope: EncryptedEnvelope;
  recoveryKeyEnvelope: EncryptedEnvelope;
  privateProfileEnvelope: EncryptedEnvelope;
  recoveryPublicKey: string;
  phoneSource: "manual" | "android_hint";
}

export interface RegistrationFinishResult {
  ok: true;
  account: PublicAccount;
  message: string;
}

export interface LoginStartInput {
  login: string;
  startLoginRequest: string;
}

export interface LoginStartResult {
  loginId: string;
  loginResponse: string;
  serverStaticPublicKey: string;
  expiresInSeconds: number;
}

export interface LoginFinishInput {
  loginId: string;
  finishLoginRequest: string;
}

export interface LoginFinishResult {
  account: PublicAccount;
  /** Server currently stores the serialized JSON envelope in a TEXT column. */
  passwordKeyEnvelope: string;
  recoveryKeyEnvelope: string;
  /** Optional for compatibility with API servers deployed before private-profile login support. */
  privateProfileEnvelope?: string;
  recoveryConfigured: boolean;
}

export interface CurrentAccount extends PublicAccount {
  /** Optional encrypted private profile returned only with the authenticated session. */
  privateProfileEnvelope?: string;
}

export interface RecoveryStartInput {
  login: string;
}

export interface RecoveryStartResult {
  challengeId: string;
  challengeNonce: string;
  expiresInSeconds: number;
}

export interface RecoveryFinishInput {
  challengeId: string;
  signature: string;
}

export interface RecoveryFinishResult {
  account: PublicAccount;
  recoveryKeyEnvelope: string;
  privateProfileEnvelope: string;
}

export interface RecoveryEnrollStartResult {
  enrollmentId: string;
  challengeNonce: string;
  expiresInSeconds: number;
}

export interface RecoveryEnrollFinishInput {
  enrollmentId: string;
  recoveryPublicKey: string;
  signature: string;
}

export interface RecoveryEnrollFinishResult {
  ok: true;
  alreadyEnrolled: boolean;
}

interface ApiErrorBody {
  error?: string;
  message?: string;
}

export class AuthApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AuthApiError";
    this.status = status;
    this.code = code;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid API response");
  }
  return value as Record<string, unknown>;
}

function expectString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid API response: ${key}`);
  }
  return value;
}

function expectBoolean(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") {
    throw new Error(`Invalid API response: ${key}`);
  }
  return value;
}

function parseAccount(value: unknown): PublicAccount {
  const account = asRecord(value);
  const role = account.role;
  if (role !== "owner" && role !== "admin" && role !== "moderator" &&
      role !== "support" && role !== "user") {
    throw new Error("Invalid API response: account role");
  }
  return {
    id: expectString(account, "id"),
    name: expectString(account, "name"),
    role,
    verified: expectBoolean(account, "verified"),
  };
}

async function parseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new AuthApiError(response.status, "invalid_response", "Сервер вернул некорректный ответ.");
  }
}

async function handleResponse<T>(
  response: Response,
  parse: (value: unknown) => T,
): Promise<T> {
  const payload = await parseJson(response);

  if (!response.ok) {
    const body = payload && typeof payload === "object"
      ? payload as ApiErrorBody
      : {};
    const errorCode = typeof body.error === "string" ? body.error : "request_failed";
    const errorMessage = typeof body.message === "string"
      ? body.message
      : "Сервер отклонил запрос (HTTP " + response.status + ", код: " + errorCode + ").";
    throw new AuthApiError(response.status, errorCode, errorMessage);
  }

  return parse(payload);
}

function requestHeaders(): Headers {
  return new Headers({
    Accept: "application/json",
    "Cache-Control": "no-store",
  });
}

/**
 * Thin same-origin API adapter. Request/response payloads are explicit, and
 * the registration DTO deliberately has no recoveryPhrase or plaintext phone field.
 */
export function createAuthApi(fetcher: typeof fetch = fetch) {
  async function get<T>(path: string, parse: (value: unknown) => T): Promise<T> {
    const response = await fetcher(path, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: requestHeaders(),
    });
    return handleResponse(response, parse);
  }

  async function post<T>(
    path: string,
    payload: unknown,
    parse: (value: unknown) => T,
  ): Promise<T> {
    const headers = requestHeaders();
    headers.set("Content-Type", "application/json; charset=utf-8");
    const response = await fetcher(path, {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers,
      body: JSON.stringify(payload),
    });
    return handleResponse(response, parse);
  }

  return {
    getStatus(): Promise<AuthApiStatus> {
      return get("/api/v1/status", (value) => {
        const body = asRecord(value);
        const features = asRecord(body.features);
        return {
          service: expectString(body, "service"),
          apiVersion: expectString(body, "apiVersion"),
          stage: expectString(body, "stage"),
          authenticationConfigured: expectBoolean(body, "authenticationConfigured"),
          features: {
            registration: expectBoolean(features, "registration"),
            authentication: expectBoolean(features, "authentication"),
            privateMessaging: expectBoolean(features, "privateMessaging"),
            endToEndEncryption: expectBoolean(features, "endToEndEncryption"),
            contacts: expectBoolean(features, "contacts"),
            stories: expectBoolean(features, "stories"),
            calls: expectBoolean(features, "calls"),
            bots: expectBoolean(features, "bots"),
          },
        };
      });
    },

    startRegistration(input: RegistrationStartInput): Promise<RegistrationStartResult> {
      return post("/api/v1/auth/registration/start", input, (value) => {
        const body = asRecord(value);
        const expiresInSeconds = body.expiresInSeconds;
        if (typeof expiresInSeconds !== "number" || !Number.isFinite(expiresInSeconds)) {
          throw new Error("Invalid API response: expiresInSeconds");
        }
        return {
          registrationTicket: expectString(body, "registrationTicket"),
          registrationResponse: expectString(body, "registrationResponse"),
          serverStaticPublicKey: expectString(body, "serverStaticPublicKey"),
          firstAccountSetup: expectBoolean(body, "firstAccountSetup"),
          expiresInSeconds,
        };
      });
    },

    async getAdminRegistrationStatus(): Promise<{ available: boolean }> {
      return get("/api/v1/auth/admin-registration/status", (value) => {
        const body = asRecord(value);
        return { available: expectBoolean(body, "available") };
      });
    },

    startOwnerRegistration(input: RegistrationStartInput & { ownerBootstrapToken: string }): Promise<RegistrationStartResult> {
      return post("/api/v1/auth/admin-registration/start", input, (value) => {
        const body = asRecord(value);
        const expiresInSeconds = body.expiresInSeconds;
        if (typeof expiresInSeconds !== "number" || !Number.isFinite(expiresInSeconds)) {
          throw new Error("Invalid API response: expiresInSeconds");
        }
        return {
          registrationTicket: expectString(body, "registrationTicket"),
          registrationResponse: expectString(body, "registrationResponse"),
          serverStaticPublicKey: expectString(body, "serverStaticPublicKey"),
          firstAccountSetup: expectBoolean(body, "firstAccountSetup"),
          expiresInSeconds,
        };
      });
    },

    finishOwnerRegistration(input: RegistrationFinishInput): Promise<RegistrationFinishResult> {
      return post("/api/v1/auth/admin-registration/finish", input, (value) => {
        const body = asRecord(value);
        if (body.ok !== true) throw new Error("Invalid API response: ok");
        return {
          ok: true,
          account: parseAccount(body.account),
          message: expectString(body, "message"),
        };
      });
    },

    finishRegistration(input: RegistrationFinishInput): Promise<RegistrationFinishResult> {
      return post("/api/v1/auth/registration/finish", input, (value) => {
        const body = asRecord(value);
        if (body.ok !== true) throw new Error("Invalid API response: ok");
        return {
          ok: true,
          account: parseAccount(body.account),
          message: expectString(body, "message"),
        };
      });
    },

    startLogin(input: LoginStartInput): Promise<LoginStartResult> {
      return post("/api/v1/auth/login/start", input, (value) => {
        const body = asRecord(value);
        const expiresInSeconds = body.expiresInSeconds;
        if (typeof expiresInSeconds !== "number" || !Number.isFinite(expiresInSeconds)) {
          throw new Error("Invalid API response: expiresInSeconds");
        }
        return {
          loginId: expectString(body, "loginId"),
          loginResponse: expectString(body, "loginResponse"),
          serverStaticPublicKey: expectString(body, "serverStaticPublicKey"),
          expiresInSeconds,
        };
      });
    },

    finishLogin(input: LoginFinishInput): Promise<LoginFinishResult> {
      return post("/api/v1/auth/login/finish", input, (value) => {
        const body = asRecord(value);
        return {
          account: parseAccount(body.account),
          passwordKeyEnvelope: expectString(body, "passwordKeyEnvelope"),
          recoveryKeyEnvelope: expectString(body, "recoveryKeyEnvelope"),
          ...(typeof body.privateProfileEnvelope === "string"
            ? { privateProfileEnvelope: body.privateProfileEnvelope }
            : {}),
          recoveryConfigured: expectBoolean(body, "recoveryConfigured"),
        };
      });
    },

    startRecovery(input: RecoveryStartInput): Promise<RecoveryStartResult> {
      return post("/api/v1/auth/recovery/start", input, (value) => {
        const body = asRecord(value);
        const expiresInSeconds = body.expiresInSeconds;
        if (typeof expiresInSeconds !== "number" || !Number.isFinite(expiresInSeconds)) {
          throw new Error("Invalid API response: expiresInSeconds");
        }
        return {
          challengeId: expectString(body, "challengeId"),
          challengeNonce: expectString(body, "challengeNonce"),
          expiresInSeconds,
        };
      });
    },

    finishRecovery(input: RecoveryFinishInput): Promise<RecoveryFinishResult> {
      return post("/api/v1/auth/recovery/finish", input, (value) => {
        const body = asRecord(value);
        if (body.ok !== true) throw new Error("Invalid API response: ok");
        return {
          account: parseAccount(body.account),
          recoveryKeyEnvelope: expectString(body, "recoveryKeyEnvelope"),
          privateProfileEnvelope: expectString(body, "privateProfileEnvelope"),
        };
      });
    },

    startRecoveryEnrollment(): Promise<RecoveryEnrollStartResult> {
      return post("/api/v1/auth/recovery/enroll/start", {}, (value) => {
        const body = asRecord(value);
        const expiresInSeconds = body.expiresInSeconds;
        if (typeof expiresInSeconds !== "number" || !Number.isFinite(expiresInSeconds)) {
          throw new Error("Invalid API response: expiresInSeconds");
        }
        return {
          enrollmentId: expectString(body, "enrollmentId"),
          challengeNonce: expectString(body, "challengeNonce"),
          expiresInSeconds,
        };
      });
    },

    finishRecoveryEnrollment(input: RecoveryEnrollFinishInput): Promise<RecoveryEnrollFinishResult> {
      return post("/api/v1/auth/recovery/enroll/finish", input, (value) => {
        const body = asRecord(value);
        if (body.ok !== true) throw new Error("Invalid API response: ok");
        return {
          ok: true,
          alreadyEnrolled: expectBoolean(body, "alreadyEnrolled"),
        };
      });
    },

    getCurrentAccount(): Promise<CurrentAccount> {
      return get("/api/v1/auth/me", (value) => {
        const body = asRecord(value);
        return {
          ...parseAccount(body.account),
          ...(typeof body.privateProfileEnvelope === "string"
            ? { privateProfileEnvelope: body.privateProfileEnvelope }
            : {}),
        };
      });
    },

    async logout(): Promise<void> {
      await post("/api/v1/auth/logout", {}, (value) => {
        const body = asRecord(value);
        if (body.ok !== true) throw new Error("Invalid API response: logout");
        return undefined;
      });
    },
  };
}

export const authApi = createAuthApi();
