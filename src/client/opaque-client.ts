import * as opaqueModule from "@serenity-kit/opaque";
import { constantTimeEqual } from "../auth/encoding.js";

interface OpaqueClientRuntime {
  startRegistration(input: { password: string }): {
    clientRegistrationState: unknown;
    registrationRequest: string;
  };
  finishRegistration(input: {
    clientRegistrationState: unknown;
    registrationResponse: string;
    password: string;
  }): {
    registrationRecord: string;
    exportKey: string;
    serverStaticPublicKey: string;
  };
  startLogin(input: { password: string }): {
    clientLoginState: unknown;
    startLoginRequest: string;
  };
  finishLogin(input: {
    clientLoginState: unknown;
    loginResponse: string;
    password: string;
  }): {
    finishLoginRequest: string;
    sessionKey: string;
    exportKey: string;
    serverStaticPublicKey: string;
  } | null;
}

interface OpaqueBrowserRuntime {
  ready: Promise<unknown>;
  client: OpaqueClientRuntime;
}

const opaque = opaqueModule as unknown as OpaqueBrowserRuntime;

function buildTimePinnedKey(): string | null {
  const configured = import.meta.env?.VITE_OPAQUE_SERVER_PUBLIC_KEY;
  return typeof configured === "string" && configured.trim().length > 0
    ? configured.trim()
    : null;
}

/**
 * Refuses to start OPAQUE unless the application has an independently pinned key.
 * The key is public; it must be set at build time and must never be learned only
 * from the same API response that is being authenticated.
 */
export function assertPinnedOpaqueServerKey(
  receivedKey: unknown,
  pinnedKey: string | null = buildTimePinnedKey(),
): asserts receivedKey is string {
  if (
    !pinnedKey ||
    typeof receivedKey !== "string" ||
    !constantTimeEqual(receivedKey, pinnedKey)
  ) {
    throw new Error("OPAQUE server identity could not be verified");
  }
}

export function isOpaqueClientConfigured(): boolean {
  return buildTimePinnedKey() !== null;
}

export interface OpaqueRegistrationStart {
  clientRegistrationState: unknown;
  registrationRequest: string;
}

export interface OpaqueRegistrationFinish {
  registrationRecord: string;
  exportKey: string;
}

export interface OpaqueLoginStart {
  clientLoginState: unknown;
  startLoginRequest: string;
}

export interface OpaqueLoginFinish {
  finishLoginRequest: string;
  sessionKey: string;
  exportKey: string;
}

export async function startOpaqueRegistration(
  password: string,
  pinnedKey: string | null = buildTimePinnedKey(),
): Promise<OpaqueRegistrationStart> {
  assertPinnedOpaqueServerKey(pinnedKey, pinnedKey);
  if (!password) throw new Error("A password is required");

  await opaque.ready;
  return opaque.client.startRegistration({ password });
}

export async function finishOpaqueRegistration(input: {
  password: string;
  clientRegistrationState: unknown;
  registrationResponse: string;
  responseServerStaticPublicKey: string;
  pinnedKey?: string | null;
}): Promise<OpaqueRegistrationFinish> {
  assertPinnedOpaqueServerKey(input.responseServerStaticPublicKey, input.pinnedKey ?? buildTimePinnedKey());
  await opaque.ready;

  const result = opaque.client.finishRegistration({
    clientRegistrationState: input.clientRegistrationState,
    registrationResponse: input.registrationResponse,
    password: input.password,
  });

  assertPinnedOpaqueServerKey(result.serverStaticPublicKey, input.pinnedKey ?? buildTimePinnedKey());

  if (!result.registrationRecord || !result.exportKey) {
    throw new Error("OPAQUE registration returned incomplete client material");
  }

  return {
    registrationRecord: result.registrationRecord,
    exportKey: result.exportKey,
  };
}

export async function startOpaqueLogin(
  password: string,
  pinnedKey: string | null = buildTimePinnedKey(),
): Promise<OpaqueLoginStart> {
  assertPinnedOpaqueServerKey(pinnedKey, pinnedKey);
  if (!password) throw new Error("A password is required");

  await opaque.ready;
  return opaque.client.startLogin({ password });
}

export async function finishOpaqueLogin(input: {
  password: string;
  clientLoginState: unknown;
  loginResponse: string;
  responseServerStaticPublicKey: string;
  pinnedKey?: string | null;
}): Promise<OpaqueLoginFinish> {
  const pinnedKey = input.pinnedKey ?? buildTimePinnedKey();
  assertPinnedOpaqueServerKey(input.responseServerStaticPublicKey, pinnedKey);
  await opaque.ready;

  const result = opaque.client.finishLogin({
    clientLoginState: input.clientLoginState,
    loginResponse: input.loginResponse,
    password: input.password,
  });

  if (!result) throw new Error("OPAQUE login failed");
  assertPinnedOpaqueServerKey(result.serverStaticPublicKey, pinnedKey);

  if (!result.finishLoginRequest || !result.sessionKey || !result.exportKey) {
    throw new Error("OPAQUE login returned incomplete client material");
  }

  return {
    finishLoginRequest: result.finishLoginRequest,
    sessionKey: result.sessionKey,
    exportKey: result.exportKey,
  };
}
