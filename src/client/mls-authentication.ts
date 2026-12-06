import { toBase64Url } from "../auth/encoding.js";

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
export function createMlsAuthenticationService(fetcher: typeof fetch = fetch) {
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
          const response = await fetcher("/api/v1/mls/credentials/validate-batch", {
            method: "POST",
            cache: "no-store",
            credentials: "same-origin",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
            body: JSON.stringify({ credentials }),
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
        } catch {
          return { kind: "error", error: "mls_authentication_service_unavailable" };
        }
      }

      return { kind: "ok" };
    },
  };
}
