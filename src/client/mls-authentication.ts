import { toBase64Url } from "../auth/encoding.js";
import { deviceRequestProofPayload } from "../device-identity.js";
import type { ActiveDeviceSession } from "./device-registration.js";

const CREDENTIAL_VALIDATION_PATH = "/api/v1/mls/credentials/validate-batch";
const encoder = new TextEncoder();

export interface HistoricalMlsDeliveryContext {
  conversationId: string;
  deliveryId: string;
  messageDigest: string;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

async function signedHistoricalValidationHeaders(
  session: ActiveDeviceSession,
  body: Uint8Array,
): Promise<Record<string, string>> {
  const bodyDigestBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", toArrayBuffer(body)));
  const bodyDigest = toBase64Url(bodyDigestBytes);
  const timestamp = String(Date.now());
  const nonce = crypto.randomUUID();
  const proof = deviceRequestProofPayload(
    session.accountPublicId,
    session.deviceId,
    "POST",
    CREDENTIAL_VALIDATION_PATH,
    timestamp,
    nonce,
    bodyDigest,
  );
  try {
    const signature = await session.cipherSuite.signature.sign(
      session.signatureKeyPair.signKey,
      proof,
    );
    try {
      return {
        "X-SKY-Device-ID": session.deviceId,
        "X-SKY-Device-Timestamp": timestamp,
        "X-SKY-Device-Nonce": nonce,
        "X-SKY-Device-Signature": toBase64Url(signature),
      };
    } finally {
      signature.fill(0);
    }
  } finally {
    bodyDigestBytes.fill(0);
    proof.fill(0);
  }
}

const BASIC_CREDENTIAL_TYPE = 1;
const MAX_BATCH_SIZE = 32;

interface MlsCredential {
  credentialType: number;
  identity?: Uint8Array;
}

interface CredentialWithKey {
  credential: MlsCredential;
  signaturePublicKey: Uint8Array;
}

interface CredentialBatchItem extends CredentialWithKey {
  oldCredential?: CredentialWithKey;
}

export type MlsAuthenticationResult =
  | { kind: "ok" }
  | { kind: "error"; error: string };

function serializeCredential(item: CredentialWithKey): {
  credential: { credentialType: 1; identity: string };
  signaturePublicKey: string;
} {
  if (
    item.credential?.credentialType !== BASIC_CREDENTIAL_TYPE ||
    !(item.credential.identity instanceof Uint8Array) ||
    item.credential.identity.byteLength === 0 ||
    item.credential.identity.byteLength > 6144 ||
    !(item.signaturePublicKey instanceof Uint8Array) ||
    item.signaturePublicKey.byteLength !== 32
  ) {
    throw new Error("unsupported_or_malformed_mls_credential");
  }

  return {
    credential: {
      credentialType: BASIC_CREDENTIAL_TYPE,
      identity: toBase64Url(item.credential.identity),
    },
    signaturePublicKey: toBase64Url(item.signaturePublicKey),
  };
}

function serializeBatchItem(item: CredentialBatchItem) {
  const current = serializeCredential(item);
  if (item.oldCredential === undefined) return current;

  return {
    ...current,
    oldCredential: serializeCredential(item.oldCredential),
  };
}

/**
 * Remote ts-mls AuthenticationService implementation.
 * The Worker validates credentials against the authenticated account-device
 * registry; browser code never treats a locally cached identity as trusted.
 */
export function createMlsAuthenticationService(
  fetcher: typeof fetch = fetch,
  deviceSession?: ActiveDeviceSession,
  historicalDelivery?: HistoricalMlsDeliveryContext,
) {
  return {
    batchSize: MAX_BATCH_SIZE,

    async validateCredentialBatch(
      batches: CredentialBatchItem[][],
    ): Promise<MlsAuthenticationResult> {
      for (const batch of batches) {
        if (!Array.isArray(batch) || batch.length > MAX_BATCH_SIZE) {
          return { kind: "error", error: "invalid_credential_batch" };
        }

        let credentials: ReturnType<typeof serializeBatchItem>[];
        try {
          credentials = batch.map(serializeBatchItem);
        } catch {
          return { kind: "error", error: "invalid_mls_credential" };
        }

        try {
          const requestBody = JSON.stringify({
            credentials,
            ...(historicalDelivery === undefined ? {} : {
              historicalDeliveryId: historicalDelivery.deliveryId,
              historicalConversationId: historicalDelivery.conversationId,
              messageDigest: historicalDelivery.messageDigest,
            }),
          });
          const bodyBytes = encoder.encode(requestBody);
          try {
            let deviceHeaders: Record<string, string> = {};
            if (historicalDelivery !== undefined) {
              if (!deviceSession ||
                  !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(historicalDelivery.deliveryId) ||
                  !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(historicalDelivery.conversationId) ||
                  !/^[A-Za-z0-9_-]{43}$/u.test(historicalDelivery.messageDigest)) {
                return { kind: "error", error: "invalid_historical_delivery_context" };
              }
              deviceHeaders = await signedHistoricalValidationHeaders(deviceSession, bodyBytes);
            }
            const response = await fetcher(CREDENTIAL_VALIDATION_PATH, {
              method: "POST",
              cache: "no-store",
              credentials: "same-origin",
              headers: {
                Accept: "application/json",
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
                ...deviceHeaders,
              },
              body: requestBody,
            });

            if (!response.ok) {
              return { kind: "error", error: "mls_authentication_service_unavailable" };
            }

            const payload: unknown = await response.json();
            if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
              return { kind: "error", error: "invalid_mls_authentication_response" };
            }

            if ((payload as Record<string, unknown>).valid !== true) {
              return { kind: "error", error: "mls_credential_rejected" };
            }
          } finally {
            bodyBytes.fill(0);
          }
        } catch {
          return { kind: "error", error: "mls_authentication_service_unavailable" };
        }
      }

      return { kind: "ok" };
    },
  };
}
