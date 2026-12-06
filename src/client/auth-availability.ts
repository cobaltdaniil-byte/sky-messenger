import type { AuthApiStatus } from "./auth-api.js";

export interface AuthAvailability {
  canRegister: boolean;
  canLogin: boolean;
  reason: "opaque_key_unpinned" | "server_not_configured" | "features_disabled" | "ready";
}

/**
 * A single fail-closed decision boundary shared by the UI and its tests.
 * A feature is available only when both the server and this build are configured.
 */
export function getAuthAvailability(
  status: AuthApiStatus | null,
  opaqueClientConfigured: boolean,
): AuthAvailability {
  if (!opaqueClientConfigured) {
    return { canRegister: false, canLogin: false, reason: "opaque_key_unpinned" };
  }

  if (!status?.authenticationConfigured) {
    return { canRegister: false, canLogin: false, reason: "server_not_configured" };
  }

  const canRegister = status.features.registration === true;
  const canLogin = status.features.authentication === true;

  return {
    canRegister,
    canLogin,
    reason: canRegister || canLogin ? "ready" : "features_disabled",
  };
}
