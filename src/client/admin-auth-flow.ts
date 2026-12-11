import { adminAuthApi, type AdminIdentity } from "./admin-auth-api.js";
import { finishOpaqueLogin, isOpaqueClientConfigured, startOpaqueLogin } from "./opaque-client.js";

export class AdminAuthError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "AdminAuthError";
    this.code = code;
  }
}

export const adminAuthFlow = {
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
