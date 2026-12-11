import type { D1Database } from "../env.js";
import { toBase64Url } from "../auth/encoding.js";
import { parseMlsDeviceIdentity, type MlsDeviceIdentity } from "./device-identity.js";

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

type AuthenticationResult =
  | { kind: "ok" }
  | { kind: "error"; error: string };

const REGISTERED_DEVICE_QUERY = `
  SELECT d.device_uuid, d.revoked_at
  FROM account_devices AS d
  INNER JOIN accounts AS a ON a.account_uuid = d.account_uuid
  WHERE a.public_id = ?
    AND d.device_uuid = ?
    AND d.signing_key_fingerprint = ?
    AND d.signing_public_key = ?
  LIMIT 1
`;

interface RegisteredCredential {
  identity: MlsDeviceIdentity;
  revokedAt: number | null;
}

async function findRegisteredDevice(
  db: D1Database,
  item: CredentialWithKey,
): Promise<RegisteredCredential | null> {
  if (
    !item ||
    item.credential?.credentialType !== BASIC_CREDENTIAL_TYPE ||
    !(item.credential.identity instanceof Uint8Array) ||
    !(item.signaturePublicKey instanceof Uint8Array)
  ) {
    return null;
  }

  const identity = await parseMlsDeviceIdentity(
    item.credential.identity,
    item.signaturePublicKey,
  );
  if (!identity) return null;

  const registered = await db.prepare(REGISTERED_DEVICE_QUERY)
    .bind(
      identity.accountPublicId,
      identity.deviceId,
      identity.signingKeyFingerprint,
      toBase64Url(item.signaturePublicKey),
    )
    .first<{ device_uuid: string; revoked_at: number | null }>();

  return registered?.device_uuid === identity.deviceId
    ? { identity, revokedAt: registered.revoked_at }
    : null;
}

/**
 * Builds the ts-mls AuthenticationService contract without importing ts-mls
 * into the Worker runtime. It accepts only Basic Credentials that match a
 * registered signing key. Revoked credentials are rejected except for one
 * server-authorized device whose exact pre-revocation invitation Commit is
 * being processed by a device that received that delivery.
 *
 * Credential updates remain conservative: oldCredential must still resolve
 * to the same active device identity and signing key.
 */
export function createMlsDeviceAuthenticationService(
  db: D1Database,
  allowedHistoricalDeviceId: string | null = null,
) {
  return {
    batchSize: MAX_BATCH_SIZE,

    async validateCredentialBatch(
      batches: CredentialBatchItem[][],
    ): Promise<AuthenticationResult> {
      try {
        for (const batch of batches) {
          if (!Array.isArray(batch) || batch.length > MAX_BATCH_SIZE) {
            return { kind: "error", error: "invalid_credential_batch" };
          }

          for (const item of batch) {
            const current = await findRegisteredDevice(db, item);
            if (!current ||
                (current.revokedAt !== null &&
                 current.identity.deviceId !== allowedHistoricalDeviceId)) {
              return { kind: "error", error: "device_not_registered_or_revoked" };
            }

            if (item.oldCredential !== undefined) {
              const previous = await findRegisteredDevice(db, item.oldCredential);
              if (
                !previous ||
                previous.revokedAt !== null ||
                previous.identity.accountPublicId !== current.identity.accountPublicId ||
                previous.identity.deviceId !== current.identity.deviceId
              ) {
                return { kind: "error", error: "previous_device_credential_not_active" };
              }
            }
          }
        }

        return { kind: "ok" };
      } catch {
        // Registry outages must fail closed; never accept an unverified MLS identity.
        return { kind: "error", error: "device_registry_unavailable" };
      }
    },
  };
}
