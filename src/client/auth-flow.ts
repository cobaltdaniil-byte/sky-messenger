import type { EncryptedEnvelope } from "../auth/validation.js";
import {
  authApi,
  type AuthApiStatus,
  type LoginFinishResult,
  type LoginStartResult,
  type PublicAccount,
  type RecoveryFinishResult,
  type RecoveryStartResult,
  type RegistrationFinishResult,
  type RegistrationStartResult,
} from "./auth-api.js";
import {
  finishOpaqueLogin,
  finishOpaqueRegistration,
  isOpaqueClientConfigured,
  startOpaqueLogin,
  startOpaqueRegistration,
  type OpaqueLoginFinish,
  type OpaqueRegistrationFinish,
  type OpaqueRegistrationStart,
} from "./opaque-client.js";
import {
  createAccountKeyMaterial,
  decryptPrivateProfile,
  masterKeysMatch,
  restoreMasterKeyFromPassword,
  restoreMasterKeyFromRecovery,
  type AccountKeyMaterial,
} from "./key-envelopes.js";
import { validateRecoveryPhrase } from "./recovery.js";
import { deriveRecoveryAuthPublicKey, signRecoveryChallenge } from "./recovery-auth.js";

export class AuthFlowError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AuthFlowError";
    this.code = code;
  }
}

export interface BeginRegistrationInput {
  login: string;
  displayName: string;
  password: string;
  phoneSource: "manual" | "android_hint";
  privateProfile: Record<string, unknown>;
}

export interface BeginOwnerRegistrationInput extends BeginRegistrationInput {
  ownerBootstrapToken: string;
}

export interface CompletedRegistration {
  account: PublicAccount;
  masterKey: CryptoKey;
  privateProfile: Record<string, unknown>;
  message: string;
}

export interface PendingRegistration {
  readonly firstAccountSetup: boolean;
  readonly expiresInSeconds: number;
  complete(recoveryPhrase: string): Promise<CompletedRegistration>;
  dispose(): void;
}

export interface LoginInput {
  login: string;
  password: string;
}

export interface AuthenticatedClient {
  account: PublicAccount;
  masterKey: CryptoKey;
  recoveryKeyEnvelope: string;
  recoveryConfigured: boolean;
  /** Decrypted locally with the account master key; never fetched as plaintext. */
  privateProfile: Record<string, unknown>;
}

export interface RecoveredClient extends AuthenticatedClient {
  privateProfile: Record<string, unknown>;
}

export interface RecoveryInput {
  login: string;
  recoveryPhrase: string;
}

interface AuthApiPort {
  getStatus(): Promise<AuthApiStatus>;
  startRegistration(input: {
    login: string;
    displayName: string;
    registrationRequest: string;
  }): Promise<RegistrationStartResult>;
  startOwnerRegistration(input: {
    login: string;
    displayName: string;
    registrationRequest: string;
    ownerBootstrapToken: string;
  }): Promise<RegistrationStartResult>;
  finishOwnerRegistration(input: {
    registrationTicket: string;
    registrationRecord: string;
    passwordKeyEnvelope: EncryptedEnvelope;
    recoveryKeyEnvelope: EncryptedEnvelope;
    privateProfileEnvelope: EncryptedEnvelope;
    recoveryPublicKey: string;
    phoneSource: "manual" | "android_hint";
  }): Promise<RegistrationFinishResult>;
  finishRegistration(input: {
    registrationTicket: string;
    registrationRecord: string;
    passwordKeyEnvelope: EncryptedEnvelope;
    recoveryKeyEnvelope: EncryptedEnvelope;
    privateProfileEnvelope: EncryptedEnvelope;
    recoveryPublicKey: string;
    phoneSource: "manual" | "android_hint";
  }): Promise<RegistrationFinishResult>;
  startLogin(input: {
    login: string;
    startLoginRequest: string;
  }): Promise<LoginStartResult>;
  finishLogin(input: {
    loginId: string;
    finishLoginRequest: string;
  }): Promise<LoginFinishResult>;
  startRecovery(input: { login: string }): Promise<RecoveryStartResult>;
  finishRecovery(input: {
    challengeId: string;
    signature: string;
  }): Promise<RecoveryFinishResult>;
  startRecoveryEnrollment(): Promise<{
    enrollmentId: string;
    challengeNonce: string;
    expiresInSeconds: number;
  }>;
  finishRecoveryEnrollment(input: {
    enrollmentId: string;
    recoveryPublicKey: string;
    signature: string;
  }): Promise<{ ok: true; alreadyEnrolled: boolean }>;
}

interface OpaquePort {
  isConfigured(): boolean;
  startRegistration(password: string): Promise<OpaqueRegistrationStart>;
  finishRegistration(input: {
    password: string;
    clientRegistrationState: unknown;
    registrationResponse: string;
    responseServerStaticPublicKey: string;
  }): Promise<OpaqueRegistrationFinish>;
  startLogin(password: string): Promise<{ clientLoginState: unknown; startLoginRequest: string }>;
  finishLogin(input: {
    password: string;
    clientLoginState: unknown;
    loginResponse: string;
    responseServerStaticPublicKey: string;
  }): Promise<OpaqueLoginFinish>;
}

interface EnvelopePort {
  createAccountKeyMaterial(
    opaqueExportKey: string,
    recoveryPhrase: string,
    privateProfile: Record<string, unknown>,
  ): Promise<AccountKeyMaterial>;
  restoreMasterKeyFromPassword(
    opaqueExportKey: string,
    envelope: EncryptedEnvelope,
  ): Promise<CryptoKey>;
  restoreMasterKeyFromRecovery(
    recoveryPhrase: string,
    envelope: EncryptedEnvelope,
  ): Promise<CryptoKey>;
  decryptPrivateProfile(
    masterKey: CryptoKey,
    envelope: EncryptedEnvelope,
  ): Promise<Record<string, unknown>>;
  masterKeysMatch(referenceMasterKey: CryptoKey, candidateMasterKey: CryptoKey): Promise<boolean>;
}

interface RecoveryPort {
  validatePhrase(phrase: string): boolean;
  derivePublicKey(phrase: string): Promise<string>;
  signChallenge(phrase: string, challengeId: string, challengeNonce: string): Promise<string>;
}

export interface AuthFlowDependencies {
  api: AuthApiPort;
  opaque: OpaquePort;
  envelopes: EnvelopePort;
  recovery: RecoveryPort;
}

const defaultDependencies: AuthFlowDependencies = {
  api: authApi,
  opaque: {
    isConfigured: isOpaqueClientConfigured,
    startRegistration: startOpaqueRegistration,
    finishRegistration: finishOpaqueRegistration,
    startLogin: startOpaqueLogin,
    finishLogin: finishOpaqueLogin,
  },
  envelopes: {
    createAccountKeyMaterial,
    decryptPrivateProfile,
    masterKeysMatch,
    restoreMasterKeyFromPassword,
    restoreMasterKeyFromRecovery,
  },
  recovery: {
    validatePhrase: validateRecoveryPhrase,
    derivePublicKey: deriveRecoveryAuthPublicKey,
    signChallenge: signRecoveryChallenge,
  },
};

function requirePinnedClient(dependencies: AuthFlowDependencies): void {
  if (!dependencies.opaque.isConfigured()) {
    throw new AuthFlowError(
      "opaque_server_key_not_pinned",
      "Защищённая авторизация пока недоступна: публичный ключ сервера не закреплён в приложении.",
    );
  }
}

async function requireFeature(
  dependencies: AuthFlowDependencies,
  feature: "registration" | "authentication",
): Promise<AuthApiStatus> {
  const status = await dependencies.api.getStatus();
  if (!status.authenticationConfigured || !status.features[feature]) {
    throw new AuthFlowError(
      `${feature}_disabled`,
      feature === "registration"
        ? "Регистрация пока закрыта. Сервер ещё не настроен."
        : "Вход пока недоступен. Сервер ещё не настроен.",
    );
  }
  return status;
}

function parseStoredEnvelope(serialized: string): EncryptedEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new AuthFlowError("invalid_key_envelope", "Сервер вернул некорректный ключевой конверт.");
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AuthFlowError("invalid_key_envelope", "Сервер вернул некорректный ключевой конверт.");
  }

  const envelope = value as Record<string, unknown>;
  if (
    envelope.version !== 1 ||
    typeof envelope.salt !== "string" ||
    !/^[A-Za-z0-9_-]{22}$/u.test(envelope.salt) ||
    typeof envelope.nonce !== "string" ||
    !/^[A-Za-z0-9_-]{16}$/u.test(envelope.nonce) ||
    typeof envelope.ciphertext !== "string" ||
    !/^[A-Za-z0-9_-]{22,90000}$/u.test(envelope.ciphertext)
  ) {
    throw new AuthFlowError("invalid_key_envelope", "Сервер вернул некорректный ключевой конверт.");
  }

  return envelope as unknown as EncryptedEnvelope;
}

export function createAuthFlow(overrides: Partial<AuthFlowDependencies> = {}) {
  const dependencies: AuthFlowDependencies = {
    ...defaultDependencies,
    ...overrides,
  };

  const beginRegistration = async (
    input: BeginRegistrationInput,
    ownerBootstrapToken?: string,
  ): Promise<PendingRegistration> => {
      requirePinnedClient(dependencies);
      await requireFeature(dependencies, "registration");

      const opaqueStart = await dependencies.opaque.startRegistration(input.password);
      const serverStart = ownerBootstrapToken
        ? await dependencies.api.startOwnerRegistration({
            login: input.login,
            displayName: input.displayName,
            registrationRequest: opaqueStart.registrationRequest,
            ownerBootstrapToken: ownerBootstrapToken,
          })
        : await dependencies.api.startRegistration({
            login: input.login,
            displayName: input.displayName,
            registrationRequest: opaqueStart.registrationRequest,
          });

      const opaqueFinish = await dependencies.opaque.finishRegistration({
        password: input.password,
        clientRegistrationState: opaqueStart.clientRegistrationState,
        registrationResponse: serverStart.registrationResponse,
        responseServerStaticPublicKey: serverStart.serverStaticPublicKey,
      });

      let active = true;
      const registrationExpiresAt = Date.now() + Math.max(0, serverStart.expiresInSeconds) * 1000;
      let registrationTicket: string | null = serverStart.registrationTicket;
      let registrationRecord: string | null = opaqueFinish.registrationRecord;
      let exportKey: string | null = opaqueFinish.exportKey;
      let privateProfile: Record<string, unknown> | null = input.privateProfile;
      let keyMaterial: AccountKeyMaterial | null = null;
      let completing = false;

      function dispose(): void {
        active = false;
        registrationTicket = null;
        registrationRecord = null;
        exportKey = null;
        privateProfile = null;
        keyMaterial = null;
      }

      return {
        firstAccountSetup: serverStart.firstAccountSetup,
        expiresInSeconds: serverStart.expiresInSeconds,

        async complete(recoveryPhrase: string): Promise<CompletedRegistration> {
          if (!active || !registrationTicket || !registrationRecord || !exportKey || !privateProfile) {
            throw new AuthFlowError("registration_session_closed", "Сеанс регистрации завершён или отменён.");
          }
          if (Date.now() >= registrationExpiresAt) {
            dispose();
            throw new AuthFlowError("registration_ticket_expired", "Время регистрации истекло. Начни регистрацию заново.");
          }
          if (completing) {
            throw new AuthFlowError("registration_in_progress", "Регистрация уже завершается.");
          }

          completing = true;
          try {
            if (!keyMaterial) {
              const prepared = await dependencies.envelopes.createAccountKeyMaterial(
                exportKey,
                recoveryPhrase,
                privateProfile,
              );
              // Cancellation may happen while the local KDF/encryption work is pending.
              // Never submit a registration after its owning UI session has been disposed.
              if (!active || !registrationTicket || !registrationRecord) {
                throw new AuthFlowError("registration_session_closed", "Сеанс регистрации завершён или отменён.");
              }
              keyMaterial = prepared;
            }

            if (!active || !registrationTicket || !registrationRecord || !keyMaterial) {
              throw new AuthFlowError("registration_session_closed", "Сеанс регистрации завершён или отменён.");
            }

            const finishInput = {
              registrationTicket,
              registrationRecord,
              passwordKeyEnvelope: keyMaterial.passwordKeyEnvelope,
              recoveryKeyEnvelope: keyMaterial.recoveryKeyEnvelope,
              privateProfileEnvelope: keyMaterial.privateProfileEnvelope,
              recoveryPublicKey: keyMaterial.recoveryPublicKey,
              phoneSource: input.phoneSource,
            };
            const result = ownerBootstrapToken
              ? await dependencies.api.finishOwnerRegistration(finishInput)
              : await dependencies.api.finishRegistration(finishInput);

            const masterKey = keyMaterial.masterKey;
            const registeredPrivateProfile = privateProfile;
            dispose();

            return {
              account: result.account,
              masterKey,
              privateProfile: registeredPrivateProfile,
              message: result.message,
            };
          } finally {
            completing = false;
          }
        },

        dispose,
      };
    };

  return {
    readPrivateProfile(masterKey: CryptoKey, serializedEnvelope: string): Promise<Record<string, unknown>> {
      return dependencies.envelopes.decryptPrivateProfile(
        masterKey,
        parseStoredEnvelope(serializedEnvelope),
      );
    },

    beginRegistration(input: BeginRegistrationInput): Promise<PendingRegistration> {
      return beginRegistration(input);
    },

    beginOwnerRegistration(input: BeginOwnerRegistrationInput): Promise<PendingRegistration> {
      return beginRegistration(input, input.ownerBootstrapToken);
    },

    async login(input: LoginInput): Promise<AuthenticatedClient> {
      requirePinnedClient(dependencies);
      await requireFeature(dependencies, "authentication");

      const opaqueStart = await dependencies.opaque.startLogin(input.password);
      const serverStart = await dependencies.api.startLogin({
        login: input.login,
        startLoginRequest: opaqueStart.startLoginRequest,
      });

      const opaqueFinish = await dependencies.opaque.finishLogin({
        password: input.password,
        clientLoginState: opaqueStart.clientLoginState,
        loginResponse: serverStart.loginResponse,
        responseServerStaticPublicKey: serverStart.serverStaticPublicKey,
      });

      const serverFinish = await dependencies.api.finishLogin({
        loginId: serverStart.loginId,
        finishLoginRequest: opaqueFinish.finishLoginRequest,
      });

      const envelope = parseStoredEnvelope(serverFinish.passwordKeyEnvelope);
      const masterKey = await dependencies.envelopes.restoreMasterKeyFromPassword(
        opaqueFinish.exportKey,
        envelope,
      );
      // The private profile envelope is optional only for backwards
      // compatibility with API servers that have not deployed the matching
      // response field yet. When present it is decrypted locally; phone data
      // is never returned by a public profile endpoint or stored in plaintext.
      const privateProfile = serverFinish.privateProfileEnvelope
        ? await dependencies.envelopes.decryptPrivateProfile(
            masterKey,
            parseStoredEnvelope(serverFinish.privateProfileEnvelope),
          )
        : {};

      return {
        account: serverFinish.account,
        masterKey,
        recoveryKeyEnvelope: serverFinish.recoveryKeyEnvelope,
        recoveryConfigured: serverFinish.recoveryConfigured,
        privateProfile,
      };
    },

    async enrollRecoveryPhrase(
      recoveryPhrase: string,
      currentMasterKey: CryptoKey,
      recoveryKeyEnvelope: string,
    ): Promise<{ ok: true; alreadyEnrolled: boolean }> {
      if (!dependencies.recovery.validatePhrase(recoveryPhrase)) {
        throw new AuthFlowError(
          "invalid_recovery_phrase",
          "Проверь все 12 слов и их порядок.",
        );
      }

      // Legacy accounts already have an encrypted recovery envelope. Enrollment
      // must use the original phrase that opens that envelope; a newly generated
      // phrase would create a verifier that cannot recover this account's key.
      let phraseMasterKey: CryptoKey | null = null;
      try {
        phraseMasterKey = await dependencies.envelopes.restoreMasterKeyFromRecovery(
          recoveryPhrase,
          parseStoredEnvelope(recoveryKeyEnvelope),
        );
        if (!(await dependencies.envelopes.masterKeysMatch(currentMasterKey, phraseMasterKey))) {
          throw new Error("Recovery key does not match the active account master key");
        }
      } catch {
        throw new AuthFlowError(
          "recovery_phrase_mismatch",
          "Эта фраза не подходит к текущему аккаунту. Введи прежние 12 слов, сохранённые при создании аккаунта.",
        );
      } finally {
        phraseMasterKey = null;
      }

      const recoveryPublicKey = await dependencies.recovery.derivePublicKey(recoveryPhrase);
      const challenge = await dependencies.api.startRecoveryEnrollment();
      const challengeExpiresAt = Date.now() + Math.max(0, challenge.expiresInSeconds) * 1000;
      let signature: string | null = null;

      try {
        if (Date.now() >= challengeExpiresAt) {
          throw new AuthFlowError(
            "recovery_enrollment_expired",
            "Время настройки кода восстановления истекло. Начни заново.",
          );
        }

        signature = await dependencies.recovery.signChallenge(
          recoveryPhrase,
          challenge.enrollmentId,
          challenge.challengeNonce,
        );

        if (Date.now() >= challengeExpiresAt) {
          throw new AuthFlowError(
            "recovery_enrollment_expired",
            "Время настройки кода восстановления истекло. Начни заново.",
          );
        }

        return await dependencies.api.finishRecoveryEnrollment({
          enrollmentId: challenge.enrollmentId,
          recoveryPublicKey,
          signature,
        });
      } finally {
        signature = null;
      }
    },

    async recover(input: RecoveryInput): Promise<RecoveredClient> {
      // Validate the full mnemonic and checksum locally before making any request.
      if (!dependencies.recovery.validatePhrase(input.recoveryPhrase)) {
        throw new AuthFlowError(
          "invalid_recovery_phrase",
          "Проверь все 12 слов и их порядок.",
        );
      }

      requirePinnedClient(dependencies);
      await requireFeature(dependencies, "authentication");

      const challenge = await dependencies.api.startRecovery({ login: input.login });
      let signature: string | null = null;
      try {
        signature = await dependencies.recovery.signChallenge(
          input.recoveryPhrase,
          challenge.challengeId,
          challenge.challengeNonce,
        );

        const serverResult = await dependencies.api.finishRecovery({
          challengeId: challenge.challengeId,
          signature,
        });

        const recoveryEnvelope = parseStoredEnvelope(serverResult.recoveryKeyEnvelope);
        const privateProfileEnvelope = parseStoredEnvelope(serverResult.privateProfileEnvelope);
        const masterKey = await dependencies.envelopes.restoreMasterKeyFromRecovery(
          input.recoveryPhrase,
          recoveryEnvelope,
        );
        const privateProfile = await dependencies.envelopes.decryptPrivateProfile(
          masterKey,
          privateProfileEnvelope,
        );

        return {
          account: serverResult.account,
          masterKey,
          recoveryKeyEnvelope: serverResult.recoveryKeyEnvelope,
          recoveryConfigured: true,
          privateProfile,
        };
      } finally {
        // Signature is public challenge proof; drop its reference as soon as the call ends.
        signature = null;
      }
    },
  };
}

export const authFlow = createAuthFlow();
