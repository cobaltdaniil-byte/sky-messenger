import * as opaqueModule from "@serenity-kit/opaque";

interface OpaqueServerRuntime {
  getPublicKey(serverSetup: string): string;
  createRegistrationResponse(input: {
    serverSetup: string;
    userIdentifier: string;
    registrationRequest: unknown;
  }): { registrationResponse: unknown };
  startLogin(input: {
    serverSetup: string;
    userIdentifier: string;
    registrationRecord: unknown;
    startLoginRequest: unknown;
  }): { loginResponse: unknown; serverLoginState: unknown };
  finishLogin(input: {
    finishLoginRequest: unknown;
    serverLoginState: unknown;
  }): { sessionKey: string };
}

interface OpaqueRuntime {
  ready: Promise<unknown>;
  server: OpaqueServerRuntime;
}

export const opaque = opaqueModule as unknown as OpaqueRuntime;

export async function ensureOpaqueReady(): Promise<void> {
  await opaque.ready;
}
