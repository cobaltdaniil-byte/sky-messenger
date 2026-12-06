import {
  generateSignatureKeyPair,
  getCiphersuiteImpl,
  type SignatureKeyPair,
} from "ts-mls";
import { toBase64Url } from "../auth/encoding.js";
import { deviceRegistrationPayload } from "../device-identity.js";
import {
  decryptDeviceSigningKey,
  encryptDeviceSigningKey,
} from "./key-envelopes.js";
import {
  createIndexedDbDeviceKeyStore,
  type DeviceKeyStore,
} from "./device-key-store.js";

const CIPHERSUITE_NAME = "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519";

type CipherSuite = Awaited<ReturnType<typeof getCiphersuiteImpl>>;

interface JsonRecord {
  [key: string]: unknown;
}

export interface ActiveDeviceSession {
  accountPublicId: string;
  deviceId: string;
  fingerprint: string;
  cipherSuite: CipherSuite;
  signatureKeyPair: SignatureKeyPair;
  dispose(): void;
}

export class DeviceRegistrationError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "DeviceRegistrationError";
    this.code = code;
    this.status = status;
  }
}

interface DeviceRegistrationDependencies {
  fetcher: typeof fetch;
  store: DeviceKeyStore;
  getCipherSuite: typeof getCiphersuiteImpl;
  generateKeyPair: typeof generateSignatureKeyPair;
}

const defaultDependencies: DeviceRegistrationDependencies = {
  fetcher: fetch,
  store: createIndexedDbDeviceKeyStore(),
  getCipherSuite: getCiphersuiteImpl,
  generateKeyPair: generateSignatureKeyPair,
};

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function isAccountPublicId(value: string): boolean {
  return /^(?:1|[0-9]{9})$/u.test(value);
}

function asRecord(value: unknown): JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DeviceRegistrationError("invalid_server_response", 502, "Сервер вернул некорректный ответ регистрации устройства.");
  }
  return value as JsonRecord;
}

async function postJson(
  fetcher: typeof fetch,
  path: string,
  payload?: unknown,
): Promise<{ response: Response; body: JsonRecord }> {
  let response: Response;
  try {
    response = await fetcher(path, {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Cache-Control": "no-store",
        ...(payload === undefined ? {} : { "Content-Type": "application/json; charset=utf-8" }),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
  } catch {
    throw new DeviceRegistrationError(
      "device_api_unavailable",
      0,
      "Не удалось связаться с сервером для подтверждения устройства.",
    );
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new DeviceRegistrationError(
      "invalid_server_response",
      response.status,
      "Сервер вернул некорректный ответ регистрации устройства.",
    );
  }

  return { response, body: asRecord(parsed) };
}

/**
 * Restores or creates one device signing key, stores only its account-master-key
 * encrypted envelope in IndexedDB, then proves possession using a fresh
 * server challenge. A revoked or conflicting device is never silently replaced.
 */
export function createDeviceRegistrationManager(
  overrides: Partial<DeviceRegistrationDependencies> = {},
) {
  const dependencies = { ...defaultDependencies, ...overrides };

  return {
    async ensureRegistered(
      accountPublicId: string,
      masterKey: CryptoKey,
    ): Promise<ActiveDeviceSession> {
      if (!isAccountPublicId(accountPublicId)) {
        throw new DeviceRegistrationError("invalid_account_id", 400, "Идентификатор аккаунта некорректен.");
      }

      const cipherSuite = await dependencies.getCipherSuite(CIPHERSUITE_NAME);
      const stored = await dependencies.store.get(accountPublicId);
      let signatureKeyPair: SignatureKeyPair;
      let deviceId: string;
      let shouldClearKeyOnExit = true;

      if (stored) {
        const material = await decryptDeviceSigningKey(masterKey, stored.envelope);
        if (material.accountPublicId !== accountPublicId) {
          material.signingPrivateKey.fill(0);
          material.signingPublicKey.fill(0);
          throw new DeviceRegistrationError(
            "device_key_account_mismatch",
            400,
            "Локальный ключ устройства принадлежит другому аккаунту.",
          );
        }
        deviceId = material.deviceId;
        signatureKeyPair = {
          signKey: material.signingPrivateKey,
          publicKey: material.signingPublicKey,
        };
      } else {
        deviceId = crypto.randomUUID();
        signatureKeyPair = await dependencies.generateKeyPair(cipherSuite);
        try {
          const envelope = await encryptDeviceSigningKey(masterKey, {
            accountPublicId,
            deviceId,
            signingPublicKey: signatureKeyPair.publicKey,
            signingPrivateKey: signatureKeyPair.signKey,
          });
          await dependencies.store.put({ accountPublicId, envelope });
        } catch (error) {
          // A storage or encryption failure must not leave a generated signing key in memory.
          signatureKeyPair.signKey.fill(0);
          throw error;
        }
      }

      try {
        const challengeResult = await postJson(
          dependencies.fetcher,
          "/api/v1/devices/challenge",
        );
        if (!challengeResult.response.ok) {
          throw new DeviceRegistrationError(
            typeof challengeResult.body.error === "string" ? challengeResult.body.error : "device_challenge_failed",
            challengeResult.response.status,
            "Не удалось получить подтверждение для этого устройства.",
          );
        }

        const challenge = challengeResult.body.challenge;
        const expiresAt = challengeResult.body.expiresAt;
        if (
          typeof challenge !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/u.test(challenge) ||
          typeof expiresAt !== "number" ||
          !Number.isFinite(expiresAt) ||
          expiresAt <= Date.now()
        ) {
          throw new DeviceRegistrationError(
            "invalid_device_challenge",
            502,
            "Сервер выдал некорректное или просроченное подтверждение устройства.",
          );
        }

        const publicKey = toBase64Url(signatureKeyPair.publicKey);
        const payload = deviceRegistrationPayload(accountPublicId, deviceId, publicKey, challenge);
        const signature = toBase64Url(await cipherSuite.signature.sign(signatureKeyPair.signKey, payload));

        const registration = await postJson(
          dependencies.fetcher,
          "/api/v1/devices/register",
          { deviceId, publicKey, challenge, signature },
        );

        if (!registration.response.ok) {
          const code = typeof registration.body.error === "string"
            ? registration.body.error
            : "device_registration_failed";
          const message = code === "device_revoked"
            ? "Это устройство ранее было отозвано. Для защиты аккаунта оно не будет восстановлено автоматически."
            : code === "device_key_conflict"
              ? "На сервере уже зарегистрирован другой ключ для этого устройства."
              : "Не удалось зарегистрировать или подтвердить это устройство.";

          throw new DeviceRegistrationError(code, registration.response.status, message);
        }

        const device = asRecord(registration.body.device);
        const expectedDigest = await crypto.subtle.digest("SHA-256", toArrayBuffer(signatureKeyPair.publicKey));
        const expectedFingerprint = toBase64Url(new Uint8Array(expectedDigest));
        if (
          registration.body.ok !== true ||
          device.id !== deviceId ||
          device.fingerprint !== expectedFingerprint
        ) {
          throw new DeviceRegistrationError(
            "device_registration_response_mismatch",
            502,
            "Ответ сервера не соответствует ключу текущего устройства.",
          );
        }

        shouldClearKeyOnExit = false;
        let disposed = false;
        return {
          accountPublicId,
          deviceId,
          fingerprint: expectedFingerprint,
          cipherSuite,
          signatureKeyPair,
          dispose() {
            if (disposed) return;
            disposed = true;
            signatureKeyPair.signKey.fill(0);
          },
        };
      } finally {
        if (shouldClearKeyOnExit) {
          signatureKeyPair.signKey.fill(0);
        }
      }
    },
  };
}

export const deviceRegistration = createDeviceRegistrationManager();
