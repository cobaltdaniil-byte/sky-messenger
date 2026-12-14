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
  type DeviceSigningKeyFormat,
} from "./key-envelopes.js";
import {
  decodeNativeMlsKeyHandle,
  type NativeMlsKeyBridge,
  type NativeMlsKeyScope,
} from "./mls-native-key-handles.js";
import { createNativeEd25519SignatureProvider } from "./mls-native-signature-provider.js";
import { androidNativeMlsKeyBridge } from "./android-native-runtime.js";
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
  signingKeyFormat: DeviceSigningKeyFormat;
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
  getCipherSuite: (
    name: typeof CIPHERSUITE_NAME,
    scope: NativeMlsKeyScope,
    keyFormat: DeviceSigningKeyFormat,
  ) => Promise<CipherSuite>;
  preferredKeyFormat: DeviceSigningKeyFormat;
  generateKeyPair: typeof generateSignatureKeyPair;
  deleteKeyPair: (
    scope: NativeMlsKeyScope,
    keyPair: SignatureKeyPair,
    keyFormat: DeviceSigningKeyFormat,
  ) => Promise<void>;
}

const defaultDependencies: DeviceRegistrationDependencies = {
  fetcher: fetch,
  store: createIndexedDbDeviceKeyStore(),
  getCipherSuite: async (name, _scope, keyFormat) => {
    if (keyFormat === "native-handle") {
      throw new DeviceRegistrationError(
        "native_device_key_requires_native_provider",
        409,
        "Ключ этого устройства доступен только в приложении с нативным хранилищем ключей.",
      );
    }
    return getCiphersuiteImpl(name);
  },
  preferredKeyFormat: "software",
  generateKeyPair: generateSignatureKeyPair,
  deleteKeyPair: async () => {},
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
 * Restores or creates one device signing key and proves it with a fresh server
 * challenge. If the server confirms that the stored identity was revoked, one
 * replacement identity is created for the freshly authenticated session. The
 * old server record remains revoked; key conflicts are never auto-replaced.
 */
export function createDeviceRegistrationManager(
  overrides: Partial<DeviceRegistrationDependencies> = {},
) {
  const dependencies = { ...defaultDependencies, ...overrides };

  async function ensureRegistered(
    accountPublicId: string,
    masterKey: CryptoKey,
    allowRevokedIdentityReplacement: boolean,
  ): Promise<ActiveDeviceSession> {
      if (!isAccountPublicId(accountPublicId)) {
        throw new DeviceRegistrationError("invalid_account_id", 400, "Идентификатор аккаунта некорректен.");
      }

      const stored = await dependencies.store.get(accountPublicId);
      let signatureKeyPair: SignatureKeyPair | undefined;
      let deviceId: string;
      let keyFormat: DeviceSigningKeyFormat;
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
        keyFormat = material.keyFormat;
        signatureKeyPair = {
          signKey: material.signingPrivateKey,
          publicKey: material.signingPublicKey,
        };
      } else {
        deviceId = crypto.randomUUID();
        keyFormat = dependencies.preferredKeyFormat;
      }

      const scope: NativeMlsKeyScope = { accountPublicId, deviceId };
      let cipherSuite: CipherSuite;
      try {
        cipherSuite = await dependencies.getCipherSuite(CIPHERSUITE_NAME, scope, keyFormat);
      } catch (error) {
        if (stored) signatureKeyPair?.signKey.fill(0);
        throw error;
      }

      if (!stored) {
        signatureKeyPair = await dependencies.generateKeyPair(cipherSuite);
        try {
          const envelope = await encryptDeviceSigningKey(masterKey, {
            accountPublicId,
            deviceId,
            signingPublicKey: signatureKeyPair.publicKey,
            signingPrivateKey: signatureKeyPair.signKey,
            keyFormat,
          });
          await dependencies.store.put({ accountPublicId, envelope });
        } catch (error) {
          try {
            await dependencies.deleteKeyPair(scope, signatureKeyPair, keyFormat);
          } catch {
            // Preserve the original storage error; no signing handle is returned.
          }
          signatureKeyPair.signKey.fill(0);
          throw error;
        }
      }

      if (!signatureKeyPair) {
        throw new DeviceRegistrationError(
          "device_signing_key_unavailable",
          500,
          "Не удалось восстановить ключ подписи устройства.",
        );
      }
      const activeSignatureKeyPair = signatureKeyPair;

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

        const publicKey = toBase64Url(activeSignatureKeyPair.publicKey);
        const payload = deviceRegistrationPayload(accountPublicId, deviceId, publicKey, challenge);
        const signature = toBase64Url(await cipherSuite.signature.sign(activeSignatureKeyPair.signKey, payload));

        const registration = await postJson(
          dependencies.fetcher,
          "/api/v1/devices/register",
          { deviceId, publicKey, challenge, signature },
        );

        if (!registration.response.ok) {
          const code = typeof registration.body.error === "string"
            ? registration.body.error
            : "device_registration_failed";

          if (code === "device_revoked" && allowRevokedIdentityReplacement) {
            // The account session has already authenticated successfully. Keep
            // the revoked server-side identity revoked, retire only this local
            // signing key, and register one fresh device UUID/key pair instead.
            await dependencies.store.remove(accountPublicId);
            try {
              await dependencies.deleteKeyPair(scope, activeSignatureKeyPair, keyFormat);
            } catch {
              // An orphaned native alias is unusable without its removed envelope.
              // Do not block a fresh identity from being registered.
            }
            return await ensureRegistered(accountPublicId, masterKey, false);
          }

          const message = code === "device_revoked"
            ? "Старое устройство отозвано. Не удалось подтвердить новую идентичность устройства."
            : code === "device_key_conflict"
              ? "На сервере уже зарегистрирован другой ключ для этого устройства."
              : "Не удалось зарегистрировать или подтвердить это устройство.";

          throw new DeviceRegistrationError(code, registration.response.status, message);
        }

        const device = asRecord(registration.body.device);
        const expectedDigest = await crypto.subtle.digest("SHA-256", toArrayBuffer(activeSignatureKeyPair.publicKey));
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
          signatureKeyPair: activeSignatureKeyPair,
          signingKeyFormat: keyFormat,
          dispose() {
            if (disposed) return;
            disposed = true;
            activeSignatureKeyPair.signKey.fill(0);
          },
        };
      } finally {
        if (shouldClearKeyOnExit) {
          activeSignatureKeyPair.signKey.fill(0);
        }
      }
  }

  return {
    ensureRegistered(accountPublicId: string, masterKey: CryptoKey) {
      return ensureRegistered(accountPublicId, masterKey, true);
    },
  };
}

/**
 * Android-specific device manager. New devices use the native Ed25519
 * handle provider; legacy software-key records keep using the normal provider.
 * Browser/PWA code must continue using createDeviceRegistrationManager().
 */
export function createNativeDeviceRegistrationManager(
  bridge: NativeMlsKeyBridge,
  overrides: Partial<Pick<DeviceRegistrationDependencies, "fetcher" | "store">> = {},
) {
  return createDeviceRegistrationManager({
    ...overrides,
    preferredKeyFormat: "native-handle",
    getCipherSuite: async (name, scope, keyFormat) => {
      if (keyFormat === "software") return getCiphersuiteImpl(name);
      return getCiphersuiteImpl(
        name,
        createNativeEd25519SignatureProvider({ bridge, scope }),
      );
    },
    deleteKeyPair: async (scope, keyPair, keyFormat) => {
      if (keyFormat !== "native-handle") return;
      const handle = decodeNativeMlsKeyHandle(keyPair.signKey);
      await bridge.delete({ scope, handle });
    },
  });
}

export const deviceRegistration = androidNativeMlsKeyBridge
  ? createNativeDeviceRegistrationManager(androidNativeMlsKeyBridge)
  : createDeviceRegistrationManager();
