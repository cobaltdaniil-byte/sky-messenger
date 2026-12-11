import { adminAuthApi, type AdminIdentity } from "./admin-auth-api.js";
import {
  finishOpaqueLogin,
  finishOpaqueRegistration,
  isOpaqueClientConfigured,
  startOpaqueLogin,
  startOpaqueRegistration,
} from "./opaque-client.js";

export class AdminAuthError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "AdminAuthError";
    this.code = code;
  }
}

export const adminAuthFlow = {
  getOwnerSetupStatus: () => adminAuthApi.getOwnerSetupStatus(),
  async registerOwner(input: {
    login: string;
    displayName: string;
    password: string;
    ownerBootstrapToken: string;
  }): Promise<AdminIdentity> {
    if (!isOpaqueClientConfigured()) {
      throw new AdminAuthError(
        "opaque_server_key_not_pinned",
        "Защищённая регистрация администратора пока не доступна в этой сборке.",
      );
    }
    const login = input.login.trim();
    const displayName = input.displayName.trim();
    if (!login || !displayName || !input.password || !input.ownerBootstrapToken) {
      throw new AdminAuthError("invalid_registration", "Заполни имя, логин и пароль администратора.");
    }

    const opaqueStart = await startOpaqueRegistration(input.password);
    const serverStart = await adminAuthApi.startOwnerRegistration({
      login,
      displayName,
      ownerBootstrapToken: input.ownerBootstrapToken,
      registrationRequest: opaqueStart.registrationRequest,
    });
    const opaqueFinish = await finishOpaqueRegistration({
      password: input.password,
      clientRegistrationState: opaqueStart.clientRegistrationState,
      registrationResponse: serverStart.registrationResponse,
      responseServerStaticPublicKey: serverStart.serverStaticPublicKey,
    });
    // The administrative principal never receives a messenger master key,
    // recovery phrase, profile envelope, device identity or MLS state.
    return adminAuthApi.finishOwnerRegistration({
      registrationTicket: serverStart.registrationTicket,
      login,
      registrationRecord: opaqueFinish.registrationRecord,
    });
  },
  async inspectInvitation(token: string) {
    if (!token) throw new AdminAuthError("invitation_missing", "В ссылке нет кода приглашения.");
    return adminAuthApi.inspectInvitation(token);
  },
  async registerInvitedAdmin(input: {
    token: string;
    login: string;
    password: string;
  }): Promise<AdminIdentity> {
    if (!isOpaqueClientConfigured()) {
      throw new AdminAuthError(
        "opaque_server_key_not_pinned",
        "Защищённая регистрация администратора пока не доступна в этой сборке.",
      );
    }
    const token = input.token.trim();
    const login = input.login.trim();
    if (!token || !login || !input.password) {
      throw new AdminAuthError("invalid_registration", "Проверь ссылку приглашения, логин и пароль.");
    }
    const opaqueStart = await startOpaqueRegistration(input.password);
    const serverStart = await adminAuthApi.startInvitedRegistration({
      token,
      login,
      registrationRequest: opaqueStart.registrationRequest,
    });
    const opaqueFinish = await finishOpaqueRegistration({
      password: input.password,
      clientRegistrationState: opaqueStart.clientRegistrationState,
      registrationResponse: serverStart.registrationResponse,
      responseServerStaticPublicKey: serverStart.serverStaticPublicKey,
    });
    // Invitation redemption creates only admin_principals/admin_sessions.
    return adminAuthApi.finishInvitedRegistration({
      token,
      login,
      registrationRecord: opaqueFinish.registrationRecord,
    });
  },
  async login(input: { login: string; password: string }): Promise<AdminIdentity> {
    if (!isOpaqueClientConfigured()) {
      throw new AdminAuthError(
        "opaque_server_key_not_pinned",
        "Защищённый вход администратора пока не доступен в этой сборке.",
      );
    }
    const login = input.login.trim();
    if (!login || !input.password) {
      throw new AdminAuthError("invalid_login", "Введи логин и пароль администратора.");
    }

    const opaqueStart = await startOpaqueLogin(input.password);
    const serverStart = await adminAuthApi.startLogin({
      login,
      startLoginRequest: opaqueStart.startLoginRequest,
    });
    const opaqueFinish = await finishOpaqueLogin({
      password: input.password,
      clientLoginState: opaqueStart.clientLoginState,
      loginResponse: serverStart.loginResponse,
      responseServerStaticPublicKey: serverStart.serverStaticPublicKey,
    });
    return adminAuthApi.finishLogin({
      loginId: serverStart.loginId,
      finishLoginRequest: opaqueFinish.finishLoginRequest,
    });
  },
  getCurrentAdmin: () => adminAuthApi.getCurrentAdmin(),
  logout: () => adminAuthApi.logout(),
};
