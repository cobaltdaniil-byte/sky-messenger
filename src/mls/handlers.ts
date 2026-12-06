import type { Env } from "../env.js";
import { decodeBase64Url } from "../device-identity.js";
import { originIsAllowed, resolveAuthenticatedAccount } from "../auth/handlers.js";
import { readJsonObject } from "../auth/validation.js";
import { createMlsDeviceAuthenticationService } from "./authentication-service.js";

const VALIDATE_CREDENTIALS_PATH = "/api/v1/mls/credentials/validate-batch";
const MAX_BATCH_SIZE = 32;
const MAX_REQUEST_BYTES = 32 * 1024;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
  },
});

interface CredentialWithKey {
  credential: {
    credentialType: 1;
    identity: Uint8Array;
  };
  signaturePublicKey: Uint8Array;
}

interface CredentialBatchItem extends CredentialWithKey {
  oldCredential?: CredentialWithKey;
}

function hasExactKeys(value: Record<string, unknown>, expected: string[]): boolean {
  const keys = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return keys.length === sortedExpected.length &&
    keys.every((key, index) => key === sortedExpected[index]);
}

function decodeCredentialWithKey(value: unknown): CredentialWithKey | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (!hasExactKeys(item, ["credential", "signaturePublicKey"])) return null;
  if (!item.credential || typeof item.credential !== "object" || Array.isArray(item.credential)) return null;

  const credential = item.credential as Record<string, unknown>;
  if (
    !hasExactKeys(credential, ["credentialType", "identity"]) ||
    credential.credentialType !== 1 ||
    typeof credential.identity !== "string" ||
    credential.identity.length === 0 ||
    credential.identity.length > 8192 ||
    typeof item.signaturePublicKey !== "string"
  ) {
    return null;
  }

  const identity = decodeBase64Url(credential.identity);
  const signaturePublicKey = decodeBase64Url(item.signaturePublicKey);
  if (!identity || identity.byteLength === 0 || !signaturePublicKey || signaturePublicKey.byteLength !== 32) {
    return null;
  }

  return {
    credential: { credentialType: 1, identity },
    signaturePublicKey,
  };
}

function decodeBatchItem(value: unknown): CredentialBatchItem | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const hasPrevious = Object.prototype.hasOwnProperty.call(item, "oldCredential");
  if (!hasExactKeys(item, hasPrevious
    ? ["credential", "signaturePublicKey", "oldCredential"]
    : ["credential", "signaturePublicKey"])) return null;

  const current = decodeCredentialWithKey({
    credential: item.credential,
    signaturePublicKey: item.signaturePublicKey,
  });
  if (!current) return null;

  if (!hasPrevious) return current;
  const previous = decodeCredentialWithKey(item.oldCredential);
  return previous ? { ...current, oldCredential: previous } : null;
}

export async function handleMlsRequest(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response | null> {
  if (url.pathname !== VALIDATE_CREDENTIALS_PATH) return null;
  if (!originIsAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!env.DB) return json({ error: "database_not_configured" }, 503);

  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) return json({ error: "not_authenticated" }, 401);

  const body = await readJsonObject(request, MAX_REQUEST_BYTES);
  if (!body || !Array.isArray(body.credentials) ||
      body.credentials.length === 0 || body.credentials.length > MAX_BATCH_SIZE) {
    return json({ error: "invalid_credential_batch" }, 400);
  }

  const credentials = body.credentials.map(decodeBatchItem);
  if (credentials.some((item) => item === null)) {
    return json({ error: "invalid_credential_batch" }, 400);
  }

  const service = createMlsDeviceAuthenticationService(env.DB);
  const result = await service.validateCredentialBatch([credentials as CredentialBatchItem[]]);
  if (result.kind === "ok") return json({ valid: true });

  if (result.error === "device_registry_unavailable") {
    return json({ error: "device_registry_unavailable" }, 503);
  }

  // Keep the response uniform so callers cannot distinguish unknown vs revoked devices.
  return json({ valid: false, error: "credential_rejected" });
}
