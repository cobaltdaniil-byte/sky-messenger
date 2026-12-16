import * as opaqueModule from "@serenity-kit/opaque";
import { constantTimeEqual } from "../auth/encoding.js";

interface OpaqueClientRuntime {
  startRegistration(input: { password: string; keyStretching: "memory-constrained" }): {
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
  startLogin(input: { password: string; keyStretching: "memory-constrained" }): {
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

function requirePinnedKey(): string {
  const pinned = buildTimePinnedKey();
  if (!pinned) {
    throw new Error("OPAQUE server identity is not pinned in this build");
  }
  return pinned;
}

/**
 * Constant-time comparison of the received public key against an independently
 * configured pin. This helper never discovers or learns the pin from the API.
 */
export function assertPinnedOpaqueServerKey(receivedKey: unknown, pinnedKey: string): asserts receivedKey is string {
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

export async function startOpaqueRegistration(password: string): Promise<OpaqueRegistrationStart> {
  requirePinnedKey();
  if (!password) throw new Error("A password is required");

  await opaque.ready;
  return opaque.client.startRegistration({ password, keyStretching: "memory-constrained" });
}

export async function finishOpaqueRegistration(input: {
  password: string;
  clientRegistrationState: unknown;
  registrationResponse: string;
  responseServerStaticPublicKey: string;
}): Promise<OpaqueRegistrationFinish> {
  const pinnedKey = requirePinnedKey();
  assertPinnedOpaqueServerKey(input.responseServerStaticPublicKey, pinnedKey);
  await opaque.ready;

  const result = opaque.client.finishRegistration({
    clientRegistrationState: input.clientRegistrationState,
    registrationResponse: input.registrationResponse,
    password: input.password,
  });

  assertPinnedOpaqueServerKey(result.serverStaticPublicKey, pinnedKey);

  if (!result.registrationRecord || !result.exportKey) {
    throw new Error("OPAQUE registration returned incomplete client material");
  }

  return {
    registrationRecord: result.registrationRecord,
    exportKey: result.exportKey,
  };
}

export async function startOpaqueLogin(password: string): Promise<OpaqueLoginStart> {
  requirePinnedKey();
  if (!password) throw new Error("A password is required");

  await opaque.ready;
  return opaque.client.startLogin({ password, keyStretching: "memory-constrained" });
}

export async function finishOpaqueLogin(input: {
  password: string;
  clientLoginState: unknown;
  loginResponse: string;
  responseServerStaticPublicKey: string;
}): Promise<OpaqueLoginFinish> {
  const pinnedKey = requirePinnedKey();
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
