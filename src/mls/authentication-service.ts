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

const ACTIVE_DEVICE_QUERY = `
  SELECT d.device_uuid
  FROM account_devices AS d
  INNER JOIN accounts AS a ON a.account_uuid = d.account_uuid
  WHERE a.public_id = ?
    AND d.device_uuid = ?
    AND d.signing_key_fingerprint = ?
    AND d.signing_public_key = ?
    AND d.revoked_at IS NULL
  LIMIT 1
`;

async function isActiveRegisteredDevice(
  db: D1Database,
  item: CredentialWithKey,
): Promise<MlsDeviceIdentity | null> {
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

  const registered = await db.prepare(ACTIVE_DEVICE_QUERY)
    .bind(
      identity.accountPublicId,
      identity.deviceId,
      identity.signingKeyFingerprint,
      toBase64Url(item.signaturePublicKey),
    )
    .first<{ device_uuid: string }>();

  return registered?.device_uuid === identity.deviceId ? identity : null;
}

/**
 * Builds the ts-mls AuthenticationService contract without importing ts-mls
 * into the Worker runtime. It accepts only Basic Credentials that resolve to
 * a non-revoked row in account_devices and match the registered signing key.
 *
 * Credential updates are conservative: until the device registry supports
 * key-history/rotation records, oldCredential must still resolve to the same
 * active device identity and signing key.
 */
export function createMlsDeviceAuthenticationService(db: D1Database) {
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
            const current = await isActiveRegisteredDevice(db, item);
            if (!current) {
              return { kind: "error", error: "device_not_registered_or_revoked" };
            }

            if (item.oldCredential !== undefined) {
              const previous = await isActiveRegisteredDevice(db, item.oldCredential);
              if (
                !previous ||
                previous.accountPublicId !== current.accountPublicId ||
                previous.deviceId !== current.deviceId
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
