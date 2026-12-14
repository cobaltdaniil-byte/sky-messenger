import {
  ciphersuites,
  type SignatureKeyPair,
} from "ts-mls";
import {
  createNativeEd25519SignatureProvider,
} from "../../src/client/mls-native-signature-provider.js";
import {
  encodeNativeMlsKeyHandle,
  type NativeMlsKeyBridge,
  type NativeMlsKeyHandle,
  type NativeMlsKeyScope,
} from "../../src/client/mls-native-key-handles.js";
import type { ActiveDeviceSession } from "../../src/client/device-registration.js";
import {
  createMlsGroupManager,
  loadMlsConversationGroup,
  type MlsGroupManager,
  type MlsStoredApplicationMessage,
} from "../../src/client/mls-group-manager.js";
import {
  canInitializeCreatorOnlyMlsGroup,
  ensureMlsConversationGroup,
  flushMlsConversationOutbox,
  prepareMlsConversationInvitation,
  queueMlsConversationMessage,
  syncMlsConversation,
} from "../../src/client/mls-conversation-service.js";
import { createMlsTransportApi } from "../../src/client/mls-transport-api.js";
import { mlsHistoryBackupApi } from "../../src/client/mls-history-backup-api.js";
import { createIndexedDbMlsHistoryArchiveStore } from "../../src/client/mls-history-archive-store.js";
import { decodeMlsHistoryArchiveMessages, wipeMlsHistoryArchiveMap } from "../../src/client/mls-history-view.js";

const CIPHERSUITE_NAME = "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519";
const KEY_PACKAGE_POOL_TARGET = 3;
const MAX_MESSAGE_BYTES = 16 * 1024;
const ACCOUNT_ID = /^(?:1|[0-9]{9})$/u;
const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const UUID = DEVICE_ID;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

type ChatMessage = {
  id: string;
  direction: "inbound" | "outbound";
  createdAt: number;
  text: string;
  archived: boolean;
};

type ChatStatus =
  | "ready"
  | "waiting_for_welcome"
  | "waiting_for_source"
  | "waiting_for_peer_package"
  | "local_state_missing";

type NativeBootstrap = {
  accountPublicId: string;
  deviceId: string;
  fingerprint: string;
  publicKeyBase64Url: string;
  handleId: string;
  masterKeyBase64Url: string;
};

type NativeBridgeWindow = Window & {
  SkyNativeBridge?: {
    signMls(requestId: string, payloadBase64Url: string): void;
    onResult(requestId: string, responseJson: string): void;
  };
  SkyMlsEngine?: {
    dispatch(requestId: string, action: string, argsJson: string): void;
    onNativeSignResult(requestId: string, signatureBase64Url: string | null, errorCode: string | null): void;
  };
};

let activeSession: ActiveDeviceSession | null = null;
let manager: MlsGroupManager | null = null;
let transport: ReturnType<typeof createMlsTransportApi> | null = null;
let archiveMessages = new Map<string, ChatMessage[]>();
let initialized = false;
let activeMasterKey: CryptoKey | null = null;

const pendingNativeSigns = new Map<string, {
  resolve(value: Uint8Array): void;
  reject(error: Error): void;
}>();

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return globalThis.btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

function decodeBase64Url(value: string, expectedLength?: number): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/u.test(value) || value.length % 4 === 1) {
    throw new Error("native_mls_invalid_base64url");
  }
  const normalized = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const binary = globalThis.atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  const result = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if ((expectedLength !== undefined && result.length !== expectedLength) ||
      encodeBase64Url(result) !== value) {
    result.fill(0);
    throw new Error("native_mls_invalid_base64url_length");
  }
  return result;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requireReady(): {
  session: ActiveDeviceSession;
  groupManager: MlsGroupManager;
  mlsTransport: ReturnType<typeof createMlsTransportApi>;
} {
  if (!initialized || !activeSession || !manager || !transport) {
    throw new Error("native_mls_engine_not_ready");
  }
  return { session: activeSession, groupManager: manager, mlsTransport: transport };
}

function nativeSign(message: Uint8Array): Promise<Uint8Array> {
  const native = (window as NativeBridgeWindow).SkyNativeBridge;
  if (!native) return Promise.reject(new Error("native_mls_signer_unavailable"));
  if (!(message instanceof Uint8Array) || message.length > 64 * 1024) {
    return Promise.reject(new Error("native_mls_signing_payload_invalid"));
  }
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    pendingNativeSigns.set(requestId, { resolve, reject });
    try {
      native.signMls(requestId, encodeBase64Url(message));
    } catch {
      pendingNativeSigns.delete(requestId);
      reject(new Error("native_mls_signing_failed"));
    }
  });
}

function createNativeBridge(scope: NativeMlsKeyScope, handle: NativeMlsKeyHandle): NativeMlsKeyBridge {
  return {
    async generateKeyPair() {
      throw new Error("native_mls_registered_device_key_is_required");
    },
    async sign(input) {
      if (input.scope.accountPublicId !== scope.accountPublicId ||
          input.scope.deviceId !== scope.deviceId ||
          input.handle.handleId !== handle.handleId ||
          input.handle.algorithm !== "Ed25519" ||
          input.handle.purpose !== "device-signing") {
        throw new Error("native_mls_signing_scope_mismatch");
      }
      try {
        return await nativeSign(input.message);
      } finally {
        input.message.fill(0);
      }
    },
    async inspect() {
      return {
        algorithm: "Ed25519",
        purpose: "device-signing",
        securityLevel: "unknown",
        hardwareBacked: false,
      };
    },
    async delete() {
      throw new Error("native_mls_registered_device_key_cannot_be_deleted_by_runtime");
    },
  };
}

function toChatMessage(message: MlsStoredApplicationMessage, archived: boolean): ChatMessage {
  let text: string;
  try {
    text = decoder.decode(message.message);
  } catch {
    text = "[Сообщение не удалось прочитать: неподдерживаемый формат]";
  }
  return {
    id: message.deliveryId,
    direction: message.direction,
    createdAt: message.createdAt,
    text,
    archived,
  };
}

function mergedMessages(
  conversationId: string,
  liveMessages: MlsStoredApplicationMessage[],
): ChatMessage[] {
  const merged = new Map<string, ChatMessage>();
  for (const item of archiveMessages.get(conversationId) ?? []) {
    merged.set(item.id, item);
  }
  for (const item of liveMessages) {
    merged.set(item.deliveryId, toChatMessage(item, false));
  }
  return [...merged.values()].sort((left, right) =>
    left.createdAt - right.createdAt || left.id.localeCompare(right.id),
  );
}

async function restoreHistory(): Promise<{ restoredMessages: number; backupAvailable: boolean }> {
  const current = requireReady();
  const masterKey = activeMasterKey;
  if (!masterKey) throw new Error("native_mls_master_key_unavailable");
  const archiveStore = createIndexedDbMlsHistoryArchiveStore();
  const remote = await mlsHistoryBackupApi.download({
    accountPublicId: current.session.accountPublicId,
    masterKey,
    archiveStore,
  });
  if (!remote) {
    archiveMessages = new Map();
    return { restoredMessages: 0, backupAvailable: false };
  }
  try {
    const decoded = decodeMlsHistoryArchiveMessages(remote.records);
    const mapped = new Map<string, ChatMessage[]>();
    let count = 0;
    for (const [conversationId, messages] of decoded) {
      const converted = messages.map((message) => toChatMessage(message, true));
      mapped.set(conversationId, converted);
      count += converted.length;
    }
    wipeMlsHistoryArchiveMap(decoded);
    archiveMessages = mapped;
    return { restoredMessages: count, backupAvailable: true };
  } finally {
    for (const record of remote.records) record.payload.fill(0);
  }
}

async function replenishKeyPackagePool(): Promise<number> {
  const current = requireReady();
  let available = await current.mlsTransport.getAvailableKeyPackageCount(current.session);
  while (available < KEY_PACKAGE_POOL_TARGET) {
    await current.groupManager.publishKeyPackage(crypto.randomUUID());
    available += 1;
  }
  return available;
}

async function bootstrap(input: NativeBootstrap): Promise<Record<string, unknown>> {
  if (!isRecord(input) ||
      typeof input.accountPublicId !== "string" || !ACCOUNT_ID.test(input.accountPublicId) ||
      typeof input.deviceId !== "string" || !DEVICE_ID.test(input.deviceId) ||
      typeof input.fingerprint !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(input.fingerprint) ||
      typeof input.publicKeyBase64Url !== "string" ||
      typeof input.handleId !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(input.handleId) ||
      typeof input.masterKeyBase64Url !== "string") {
    throw new Error("native_mls_bootstrap_invalid");
  }
  if (initialized) return { ready: true };

  const publicKey = decodeBase64Url(input.publicKeyBase64Url, 32);
  const masterBytes = decodeBase64Url(input.masterKeyBase64Url, 32);
  const scope: NativeMlsKeyScope = {
    accountPublicId: input.accountPublicId,
    deviceId: input.deviceId,
  };
  const handle: NativeMlsKeyHandle = {
    version: 1,
    algorithm: "Ed25519",
    purpose: "device-signing",
    handleId: input.handleId,
  };
  const bridge = createNativeBridge(scope, handle);
  const signatureProvider = createNativeEd25519SignatureProvider({ bridge, scope });
  const cipherSuite = await signatureProvider.getCiphersuiteImpl(
    ciphersuites.MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519,
  );
  const masterKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(masterBytes),
    { name: "HKDF" },
    false,
    ["deriveKey"],
  );
  masterBytes.fill(0);

  const signatureKeyPair: SignatureKeyPair = {
    signKey: encodeNativeMlsKeyHandle(handle),
    publicKey,
  };
  activeMasterKey = masterKey;
  const session: ActiveDeviceSession = {
    accountPublicId: input.accountPublicId,
    deviceId: input.deviceId,
    fingerprint: input.fingerprint,
    cipherSuite,
    signatureKeyPair,
    signingKeyFormat: "native-handle",
    dispose() {
      signatureKeyPair.signKey.fill(0);
      signatureKeyPair.publicKey.fill(0);
    },
  };

  activeSession = session;
  manager = createMlsGroupManager({ session, masterKey });
  transport = createMlsTransportApi(fetch, session);
  initialized = true;

  let keyPackages = 0;
  let keyPackagePoolError: string | null = null;
  try {
    keyPackages = await replenishKeyPackagePool();
  } catch (error) {
    keyPackagePoolError = error instanceof Error ? error.message : "mls_key_package_pool_failed";
  }

  let history: { restoredMessages: number; backupAvailable: boolean } = {
    restoredMessages: 0,
    backupAvailable: false,
  };
  let historyError: string | null = null;
  try {
    history = await restoreHistory();
  } catch (error) {
    historyError = error instanceof Error ? error.message : "mls_history_backup_restore_failed";
  }

  return {
    ready: true,
    keyPackages,
    keyPackagePoolError,
    restoredMessages: history.restoredMessages,
    backupAvailable: history.backupAvailable,
    historyError,
  };
}

type NativeGroupRoster = {
  conversationId: string;
  isCreatorDevice: boolean;
  isJoinedDevice: boolean;
  isJoinedAccount: boolean;
  pendingInvite: {
    publicId: string;
    stage: "waiting_for_key_package" | "waiting_for_welcome_ack";
  } | null;
  members: Array<{
    public_id: string;
    status: "joined" | "pending" | "not_joined";
  }>;
};

async function loadGroupRoster(conversationId: string): Promise<NativeGroupRoster> {
  const response = await fetch(
    `/api/v1/conversations/${encodeURIComponent(conversationId)}/members`,
    {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    },
  );
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("native_mls_group_roster_invalid");
  }
  if (!response.ok) {
    const code = isRecord(payload) && typeof payload.error === "string"
      ? payload.error
      : "native_mls_group_roster_unavailable";
    throw new Error(code);
  }
  if (!isRecord(payload) ||
      payload.ok !== true ||
      payload.conversationId !== conversationId ||
      typeof payload.isCreatorDevice !== "boolean" ||
      typeof payload.isJoinedDevice !== "boolean" ||
      typeof payload.isJoinedAccount !== "boolean" ||
      !Array.isArray(payload.members)) {
    throw new Error("native_mls_group_roster_invalid");
  }

  const members: NativeGroupRoster["members"] = [];
  for (const raw of payload.members) {
    if (!isRecord(raw) ||
        typeof raw.public_id !== "string" ||
        (raw.status !== "joined" && raw.status !== "pending" && raw.status !== "not_joined")) {
      throw new Error("native_mls_group_roster_invalid");
    }
    members.push({
      public_id: raw.public_id,
      status: raw.status,
    });
  }

  let pendingInvite: NativeGroupRoster["pendingInvite"] = null;
  if (payload.pendingInvite !== null) {
    if (!isRecord(payload.pendingInvite) ||
        typeof payload.pendingInvite.publicId !== "string" ||
        (payload.pendingInvite.stage !== "waiting_for_key_package" &&
          payload.pendingInvite.stage !== "waiting_for_welcome_ack")) {
      throw new Error("native_mls_group_roster_invalid");
    }
    pendingInvite = {
      publicId: payload.pendingInvite.publicId,
      stage: payload.pendingInvite.stage,
    };
  }

  return {
    conversationId,
    isCreatorDevice: payload.isCreatorDevice,
    isJoinedDevice: payload.isJoinedDevice,
    isJoinedAccount: payload.isJoinedAccount,
    pendingInvite,
    members,
  };
}

function waitingForGroupSource(
  conversationId: string,
  detail: string,
): Record<string, unknown> {
  return {
    status: "waiting_for_source",
    messages: archiveMessages.get(conversationId) ?? [],
    detail,
    processed: 0,
    acknowledged: 0,
  };
}

async function requestGroupDeviceJoinSafely(
  groupManager: MlsGroupManager,
  conversationId: string,
): Promise<"pending" | "joined" | "waiting"> {
  try {
    const result = await groupManager.requestGroupDeviceJoin(conversationId);
    return result.status === "joined" ? "joined" : "pending";
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code.includes("source_required") ||
        code.includes("invitation_pending") ||
        code.includes("group_operation_pending") ||
        code.includes("invitation_recovery_unavailable")) {
      return "waiting";
    }
    throw error;
  }
}

async function syncGroupConversation(
  conversationId: string,
): Promise<Record<string, unknown>> {
  const { session, groupManager } = requireReady();
  const roster = await loadGroupRoster(conversationId);
  const ownPendingInvite = roster.pendingInvite?.publicId === session.accountPublicId;
  const otherPendingInvite = roster.pendingInvite !== null && !ownPendingInvite;
  const mustAcceptWelcome = !roster.isJoinedDevice;

  const localGroup = await loadMlsConversationGroup(groupManager, conversationId);
  const hadLocalGroup = localGroup !== null;
  await localGroup?.close();

  if (!hadLocalGroup) {
    const safeCreatorBootstrap = canInitializeCreatorOnlyMlsGroup({
      isCreatorDevice: roster.isCreatorDevice,
      activeAccountPublicId: session.accountPublicId,
      pendingInviteStage: roster.pendingInvite?.stage ?? null,
      members: roster.members,
    });

    if (safeCreatorBootstrap && roster.isJoinedDevice) {
      // Only the original creator device may create the initial, still-empty
      // MLS epoch. An advanced group with lost state is never recreated.
      await ensureMlsConversationGroup(groupManager, conversationId);
    } else if (roster.isJoinedDevice) {
      return {
        status: "local_state_missing",
        messages: archiveMessages.get(conversationId) ?? [],
        detail: "Сервер подтверждает членство этого устройства, но локальное MLS-состояние отсутствует. Создавать новую группу поверх существующей запрещено.",
        processed: 0,
        acknowledged: 0,
      };
    } else if (otherPendingInvite) {
      return waitingForGroupSource(
        conversationId,
        "Группа сейчас подключает другого участника. Дождись его защищённого Welcome, затем это устройство сможет присоединиться.",
      );
    } else if (roster.isJoinedAccount && !roster.pendingInvite) {
      // A member's new/returned device must be invited from an already joined
      // source device. Server serialization arbitrates concurrent epoch changes.
      const joinStatus = await requestGroupDeviceJoinSafely(groupManager, conversationId);
      if (joinStatus === "waiting") {
        return waitingForGroupSource(
          conversationId,
          "Подключение пока невозможно: другой участник должен передать этому устройству персональный Welcome.",
        );
      }
      if (joinStatus === "joined") {
        return {
          status: "local_state_missing",
          messages: archiveMessages.get(conversationId) ?? [],
          detail: "Сервер уже считает это устройство подключённым, но его локального MLS-состояния нет. Нужен персональный Welcome; новая группа не создаётся.",
          processed: 0,
          acknowledged: 0,
        };
      }
      await replenishKeyPackagePool();
    } else if (ownPendingInvite) {
      // An invited account must wait for the targeted Welcome; it cannot start
      // a fresh MLS epoch or ask to rejoin as an existing group member.
      await replenishKeyPackagePool();
    } else {
      return waitingForGroupSource(
        conversationId,
        "Для этой группы пока нет подтверждённого приглашения или локального членства. Дождись приглашения от участника.",
      );
    }
  } else if (mustAcceptWelcome) {
    if (otherPendingInvite) {
      return waitingForGroupSource(
        conversationId,
        "Сейчас выполняется защищённое подключение другого участника. Старое состояние этой группы не используется для отправки.",
      );
    }
    if (!roster.pendingInvite) {
      const joinStatus = await requestGroupDeviceJoinSafely(groupManager, conversationId);
      if (joinStatus === "waiting") {
        return waitingForGroupSource(
          conversationId,
          "Группа завершает другое изменение состава или пока не имеет активного устройства-источника. Повторим синхронизацию после события сервера.",
        );
      }
      if (joinStatus === "joined") {
        return {
          status: "local_state_missing",
          messages: archiveMessages.get(conversationId) ?? [],
          detail: "Сервер подтвердил членство, но этому устройству всё ещё требуется персональный Welcome для восстановления актуального MLS-состояния.",
          processed: 0,
          acknowledged: 0,
        };
      }
      await replenishKeyPackagePool();
    }
  }

  const synced = await syncMlsConversation(groupManager, conversationId, {
    deliveryLimit: 50,
    messageLimit: 200,
    // The device-scoped roster is authoritative. Old local state never
    // unlocks a device that has been removed or is waiting for its own Welcome.
    requireFreshWelcome: mustAcceptWelcome,
  });
  if (!synced.joined) {
    for (const message of synced.messages) {
      message.message.fill(0);
      message.authenticatedData.fill(0);
    }
    return {
      status: ownPendingInvite || mustAcceptWelcome ? "waiting_for_welcome" : "waiting_for_source",
      messages: archiveMessages.get(conversationId) ?? [],
      detail: mustAcceptWelcome
        ? "Ожидаем персональный Welcome от устройства, уже подключённого к этой группе. Старый ключ не используется для отправки."
        : "Ожидаем защищённое подключение участника группы.",
      processed: synced.processed,
      acknowledged: synced.acknowledged,
    };
  }

  const messages = mergedMessages(conversationId, synced.messages);
  for (const message of synced.messages) {
    message.message.fill(0);
    message.authenticatedData.fill(0);
  }
  return {
    status: "ready",
    messages,
    processed: synced.processed,
    acknowledged: synced.acknowledged,
    nextCursor: synced.nextCursor,
  };
}

async function syncDirectConversation(
  conversationId: string,
  options: { isCreator: boolean; peerPublicId: string | null },
): Promise<Record<string, unknown>> {
  const { groupManager, session } = requireReady();
  const beforeJoin = await syncMlsConversation(groupManager, conversationId, {
    deliveryLimit: 50,
    messageLimit: 200,
  });
  if (beforeJoin.joined) {
    // A prior Commit/Welcome may be persisted locally while its exact
    // ciphertext remains in the durable outbox. Flush it before declaring
    // this device ready, so the browser/peer can finish the same MLS epoch.
    const deliveredPackets = await flushMlsConversationOutbox(groupManager, conversationId);
    const synced = deliveredPackets > 0
      ? await syncMlsConversation(groupManager, conversationId, {
          deliveryLimit: 50,
          messageLimit: 200,
        })
      : beforeJoin;
    const messages = mergedMessages(conversationId, synced.messages);
    for (const message of synced.messages) {
      message.message.fill(0);
      message.authenticatedData.fill(0);
    }
    return {
      status: "ready",
      messages,
      processed: synced.processed,
      acknowledged: synced.acknowledged,
      deliveredPackets,
      nextCursor: synced.nextCursor,
    };
  }
  for (const message of beforeJoin.messages) {
    message.message.fill(0);
    message.authenticatedData.fill(0);
  }

  let joinStatus: "pending" | "source_required" | "joined" | null = null;
  try {
    // Match the browser's direct-chat handshake: publish a fresh device
    // KeyPackage before asking the existing sibling for a targeted Welcome.
    const availableKeyPackages = await replenishKeyPackagePool();
    if (availableKeyPackages < 1) {
      throw new Error("native_mls_key_package_pool_empty");
    }
    const join = await groupManager.requestDirectDeviceJoin(conversationId);
    joinStatus = join.status;
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code.includes("source_required")) {
      joinStatus = "source_required";
    } else if (code.includes("invitation_pending")) {
      // A serialized same-account invitation already exists. Never start a
      // second peer epoch while that exact Welcome is still being delivered.
      joinStatus = "pending";
    } else {
      throw error;
    }
  }

  if (joinStatus === "joined") {
    return {
      status: "local_state_missing",
      messages: archiveMessages.get(conversationId) ?? [],
      detail: "Сервер подтверждает членство устройства, но локальное MLS-состояние отсутствует. Нужен персональный Welcome с другого сохранённого устройства.",
      processed: 0,
      acknowledged: 0,
    };
  }

  if (joinStatus === "source_required" && options.isCreator &&
      options.peerPublicId && ACCOUNT_ID.test(options.peerPublicId) &&
      options.peerPublicId !== session.accountPublicId) {
    // This is the first active device for the account in this direct chat.
    // The conversation owner follows the same peer KeyPackage -> Commit +
    // Welcome path as the browser client. Non-owners must wait for the owner;
    // they must never create a competing MLS group.
    const packages = await groupManager.listKeyPackages(conversationId, 20);
    const peerPackage = packages.find((item) => item.ownerPublicId === options.peerPublicId);
    if (!peerPackage) {
      return {
        status: "waiting_for_peer_package",
        messages: archiveMessages.get(conversationId) ?? [],
        detail: "Ожидаем ключевой пакет собеседника. Когда его устройство откроет эту переписку, SKY автоматически отправит защищённое приглашение.",
        processed: 0,
        acknowledged: 0,
      };
    }

    await prepareMlsConversationInvitation(
      groupManager,
      conversationId,
      peerPackage.ownerPublicId,
      peerPackage.packageId,
      crypto.randomUUID(),
    );
    const deliveredPackets = await flushMlsConversationOutbox(groupManager, conversationId);
    const invitedSync = await syncMlsConversation(groupManager, conversationId, {
      deliveryLimit: 50,
      messageLimit: 200,
    });
    if (!invitedSync.joined) {
      for (const message of invitedSync.messages) {
        message.message.fill(0);
        message.authenticatedData.fill(0);
      }
      return {
        status: "waiting_for_welcome",
        messages: archiveMessages.get(conversationId) ?? [],
        detail: "Защищённое приглашение собеседнику создано. Завершаем синхронизацию MLS-состояния этого устройства.",
        processed: invitedSync.processed,
        acknowledged: invitedSync.acknowledged,
        deliveredPackets,
      };
    }
    const messages = mergedMessages(conversationId, invitedSync.messages);
    for (const message of invitedSync.messages) {
      message.message.fill(0);
      message.authenticatedData.fill(0);
    }
    return {
      status: "ready",
      messages,
      processed: invitedSync.processed,
      acknowledged: invitedSync.acknowledged,
      deliveredPackets,
      nextCursor: invitedSync.nextCursor,
    };
  }

  if (joinStatus === "source_required") {
    return {
      status: "waiting_for_welcome",
      messages: archiveMessages.get(conversationId) ?? [],
      detail: "Ключ этого устройства подготовлен. Ожидаем защищённый Welcome от устройства, которое уже состоит в личной переписке. Новая MLS-группа без подтверждённого источника не создаётся.",
      processed: 0,
      acknowledged: 0,
    };
  }

  const synced = await syncMlsConversation(groupManager, conversationId, {
    deliveryLimit: 50,
    messageLimit: 200,
  });
  if (!synced.joined) {
    for (const message of synced.messages) {
      message.message.fill(0);
      message.authenticatedData.fill(0);
    }
    return {
      status: "waiting_for_welcome",
      messages: archiveMessages.get(conversationId) ?? [],
      detail: "Ожидаем защищённый Welcome от уже подключённого устройства этого аккаунта.",
      processed: synced.processed,
      acknowledged: synced.acknowledged,
    };
  }
  const messages = mergedMessages(conversationId, synced.messages);
  for (const message of synced.messages) {
    message.message.fill(0);
    message.authenticatedData.fill(0);
  }
  return {
    status: "ready",
    messages,
    processed: synced.processed,
    acknowledged: synced.acknowledged,
    nextCursor: synced.nextCursor,
  };
}
async function syncConversation(args: {
  conversationId: string;
  kind: "direct" | "group";
  isCreator?: boolean;
  peerPublicId?: string | null;
}): Promise<Record<string, unknown>> {
  if (!UUID.test(args.conversationId)) throw new Error("native_mls_conversation_id_invalid");
  return args.kind === "group"
    ? syncGroupConversation(args.conversationId)
    : syncDirectConversation(args.conversationId, {
        isCreator: args.isCreator === true,
        peerPublicId: typeof args.peerPublicId === "string" ? args.peerPublicId : null,
      });
}

async function sendMessage(args: { conversationId: string; kind: "direct" | "group"; text: string }): Promise<Record<string, unknown>> {
  const { groupManager } = requireReady();
  if (typeof args.text !== "string" || args.text.trim().length === 0) {
    throw new Error("native_mls_message_empty");
  }
  const message = encoder.encode(args.text);
  if (message.length > MAX_MESSAGE_BYTES) {
    message.fill(0);
    throw new Error("native_mls_message_too_large");
  }
  try {
    const current = await syncConversation({
      conversationId: args.conversationId,
      kind: args.kind,
    });
    if (current.status !== "ready") {
      throw new Error(current.status === "local_state_missing"
        ? "native_mls_local_state_missing"
        : "native_mls_waiting_for_welcome");
    }
    await queueMlsConversationMessage(groupManager, args.conversationId, message);
    let deliveredPackets: number;
    try {
      deliveredPackets = await flushMlsConversationOutbox(groupManager, args.conversationId);
    } catch (error) {
      const cause = error instanceof Error &&
        /^[A-Za-z0-9_.:-]{1,100}$/u.test(error.message)
        ? error.message.slice(0, 70)
        : "mls_delivery_failed";
      throw new Error("native_mls_outbox_delivery_pending:" + cause);
    }
    if (deliveredPackets === 0) {
      throw new Error("native_mls_outbox_delivery_pending:delivery_not_confirmed");
    }
    try {
      const afterSend = await syncConversation({
        conversationId: args.conversationId,
        kind: args.kind,
      });
      return { ...afterSend, deliveredPackets };
    } catch {
      if (deliveredPackets === 0) {
        throw new Error("native_mls_outbox_delivery_pending:delivery_not_confirmed");
      }
      // The server already accepted the durable outbox packet(s). Do not report
      // this as an unsent draft and let the user create a duplicate message.
      return {
        status: "ready",
        messages: archiveMessages.get(args.conversationId) ?? [],
        detail: "Сообщение принято сервером. История обновится после восстановления соединения.",
        processed: 0,
        acknowledged: 0,
        deliveredPackets,
      };
    }
  } finally {
    message.fill(0);
  }
}


async function retryPendingMessages(args: {
  conversationId: string;
  kind: "direct" | "group";
}): Promise<Record<string, unknown>> {
  const { groupManager } = requireReady();
  if (!UUID.test(args.conversationId)) throw new Error("native_mls_conversation_id_invalid");
  // This only flushes the exact ciphertext already persisted in the MLS outbox.
  // It never creates a second application message.
  const deliveredPackets = await flushMlsConversationOutbox(groupManager, args.conversationId);
  try {
    const afterRetry = await syncConversation({
      conversationId: args.conversationId,
      kind: args.kind,
    });
    return { ...afterRetry, deliveredPackets };
  } catch {
    if (deliveredPackets === 0) {
      throw new Error("native_mls_outbox_delivery_pending:delivery_not_confirmed");
    }
    return {
      status: "ready",
      messages: archiveMessages.get(args.conversationId) ?? [],
      detail: "Сохранённое сообщение принято сервером. История обновится после восстановления соединения.",
      processed: 0,
      acknowledged: 0,
      deliveredPackets,
    };
  }
}

async function dispatch(action: string, args: Record<string, unknown>): Promise<unknown> {
  if (action === "bootstrap") return bootstrap(args as unknown as NativeBootstrap);
  if (action === "sync") {
    const kind = args.kind === "group" ? "group" : args.kind === "direct" ? "direct" : null;
    if (!kind || typeof args.conversationId !== "string") throw new Error("native_mls_sync_request_invalid");
    return syncConversation({
      conversationId: args.conversationId,
      kind,
      isCreator: args.isCreator === true,
      peerPublicId: typeof args.peerPublicId === "string" ? args.peerPublicId : null,
    });
  }
  if (action === "send") {
    const kind = args.kind === "group" ? "group" : args.kind === "direct" ? "direct" : null;
    if (!kind || typeof args.conversationId !== "string" || typeof args.text !== "string") {
      throw new Error("native_mls_send_request_invalid");
    }
    return sendMessage({ conversationId: args.conversationId, kind, text: args.text });
  }
  if (action === "retry") {
    const kind = args.kind === "group" ? "group" : args.kind === "direct" ? "direct" : null;
    if (!kind || typeof args.conversationId !== "string") {
      throw new Error("native_mls_retry_request_invalid");
    }
    return retryPendingMessages({ conversationId: args.conversationId, kind });
  }
  if (action === "close") {
    if (activeSession) activeSession.dispose();
    activeSession = null;
    manager = null;
    transport = null;
    activeMasterKey = null;
    initialized = false;
    for (const messages of archiveMessages.values()) {
      // Strings cannot be zeroed; release all retained account history references.
      messages.length = 0;
    }
    archiveMessages.clear();
    return { closed: true };
  }
  throw new Error("native_mls_action_unknown");
}

const bridgeWindow = window as NativeBridgeWindow;
bridgeWindow.SkyMlsEngine = {
  dispatch(requestId, action, argsJson) {
    void (async () => {
      try {
        const args = JSON.parse(argsJson) as Record<string, unknown>;
        const result = await dispatch(action, args);
        bridgeWindow.SkyNativeBridge?.onResult(
          requestId,
          JSON.stringify({ ok: true, result }),
        );
      } catch (error) {
        const code = error instanceof Error &&
          /^[A-Za-z0-9_.:-]{1,120}$/u.test(error.message)
          ? error.message
          : "native_mls_operation_failed";
        bridgeWindow.SkyNativeBridge?.onResult(
          requestId,
          JSON.stringify({ ok: false, error: code }),
        );
      }
    })();
  },
  onNativeSignResult(requestId, signatureBase64Url, errorCode) {
    const pending = pendingNativeSigns.get(requestId);
    if (!pending) return;
    pendingNativeSigns.delete(requestId);
    if (errorCode) {
      pending.reject(new Error(errorCode));
      return;
    }
    try {
      if (!signatureBase64Url) throw new Error("native_mls_signature_missing");
      pending.resolve(decodeBase64Url(signatureBase64Url, 64));
    } catch (error) {
      pending.reject(error instanceof Error ? error : new Error("native_mls_signature_invalid"));
    }
  },
};
