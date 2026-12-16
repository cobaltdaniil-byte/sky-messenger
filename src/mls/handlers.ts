import type { Env } from "../env.js";
import { decodeBase64Url } from "../device-identity.js";
import { originIsAllowed, resolveAuthenticatedAccount } from "../auth/handlers.js";
import { readJsonObject } from "../auth/validation.js";
import { createMlsDeviceAuthenticationService } from "./authentication-service.js";
import {
  digestMlsRequestBody,
  verifyMlsDeviceRequest,
  type MlsTransportAccount,
} from "./transport.js";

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

  // Preserve a clone before readJsonObject consumes the body. The parser
  // enforces MAX_REQUEST_BYTES on the original request; the clone is read only
  // after that bound has been checked and only for the signed historical path.
  const rawBodyRequest = request.clone();
  const body = await readJsonObject(request, MAX_REQUEST_BYTES);
  if (!body || !Array.isArray(body.credentials) ||
      body.credentials.length === 0 || body.credentials.length > MAX_BATCH_SIZE) {
    return json({ error: "invalid_credential_batch" }, 400);
  }

  const hasHistoricalDelivery = Object.prototype.hasOwnProperty.call(body, "historicalDeliveryId");
  const historicalDeliveryId = typeof body.historicalDeliveryId === "string"
    ? body.historicalDeliveryId
    : null;
  const historicalConversationId = typeof body.historicalConversationId === "string"
    ? body.historicalConversationId
    : null;
  const messageDigest = typeof body.messageDigest === "string"
    ? body.messageDigest
    : null;
  if (hasHistoricalDelivery &&
      (!hasExactKeys(body, ["credentials", "historicalDeliveryId", "historicalConversationId", "messageDigest"]) ||
       historicalDeliveryId === null ||
       historicalConversationId === null ||
       messageDigest === null ||
       !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(historicalDeliveryId) ||
       !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(historicalConversationId) ||
       !/^[A-Za-z0-9_-]{43}$/u.test(messageDigest))) {
    return json({ error: "invalid_historical_delivery_context" }, 400);
  }
  if (!hasHistoricalDelivery && !hasExactKeys(body, ["credentials"])) {
    return json({ error: "invalid_credential_batch" }, 400);
  }

  const credentials = body.credentials.map(decodeBatchItem);
  if (credentials.some((item) => item === null)) {
    return json({ error: "invalid_credential_batch" }, 400);
  }

  let allowedHistoricalDeviceId: string | null = null;
  if (hasHistoricalDelivery) {
    const bodyBytes = new Uint8Array(await rawBodyRequest.arrayBuffer());
    let bodyDigest: string;
    try {
      bodyDigest = await digestMlsRequestBody(bodyBytes);
    } finally {
      bodyBytes.fill(0);
    }
    const requester = await verifyMlsDeviceRequest(
      request, url, account as MlsTransportAccount, env.DB, bodyDigest,
    );
    if ("response" in requester) return requester.response;

    // A revoked credential may be validated only when this active device is
    // processing the exact pre-revocation Commit which invited that device.
    // The target UUID is derived from immutable server-side exclusion metadata,
    // never from a client-supplied device ID.
    allowedHistoricalDeviceId = await env.DB.prepare(`
      SELECT target.device_uuid
      FROM mls_deliveries delivery
      INNER JOIN mls_delivery_exclusions exclusion
        ON exclusion.delivery_uuid = delivery.delivery_uuid
      INNER JOIN account_devices target
        ON target.device_uuid = exclusion.excluded_device_uuid
      INNER JOIN mls_device_delivery_receipts receipt
        ON receipt.delivery_uuid = delivery.delivery_uuid
      INNER JOIN conversation_members member
        ON member.conversation_uuid = delivery.conversation_uuid
       AND member.account_uuid = target.account_uuid
      WHERE delivery.delivery_uuid = ?
        AND delivery.conversation_uuid = ?
        AND delivery.payload_sha256 = ?
        AND delivery.packet_type = 'commit'
        AND delivery.created_at <= target.revoked_at
        AND target.revoked_at IS NOT NULL
        AND target.account_uuid = exclusion.excluded_account_uuid
        AND receipt.account_uuid = ?
        AND receipt.device_uuid = ?
        AND delivery.expires_at > ?
      LIMIT 1
    `).bind(
      historicalDeliveryId,
      historicalConversationId,
      messageDigest,
      account.accountUuid,
      requester.deviceId,
      Date.now(),
    ).first<{ device_uuid: string }>().then((row) => row?.device_uuid ?? null);
    // No matching revoked invitee means this is an ordinary delivery; validate
    // every credential through the active-only path below. A revoked credential
    // is allowed only if the exact signed message digest matches the pre-revoke
    // invitation Commit and the current device had a receipt for that delivery.
  }

  const service = createMlsDeviceAuthenticationService(env.DB, allowedHistoricalDeviceId);
  const result = await service.validateCredentialBatch([credentials as CredentialBatchItem[]]);
  if (result.kind === "ok") return json({ valid: true });

  if (result.error === "device_registry_unavailable") {
    return json({ error: "device_registry_unavailable" }, 503);
  }

  // Keep the response uniform so callers cannot distinguish unknown vs revoked devices.
  return json({ valid: false, error: "credential_rejected" });
}
