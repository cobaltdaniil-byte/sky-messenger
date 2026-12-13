import {
  protocolVersions,
  wireformats,
  type KeyPackage,
  type MlsMessage,
} from "ts-mls";
import { toBase64Url } from "../auth/encoding.js";
import { decodeBase64Url, deviceRequestProofPayload } from "../device-identity.js";
import type { ActiveDeviceSession } from "./device-registration.js";

const KEY_PACKAGE_PATH = "/api/v1/mls/key-packages";
import { decodeMlsWireMessage, encodeMlsWireMessage } from "./mls-wire.js";

export type MlsPacketType = "proposal" | "commit" | "welcome" | "application";

export interface AvailableMlsKeyPackage {
  packageId: string;
  ownerPublicId: string;
  deviceId: string;
  signingKeyFingerprint: string;
  signingPublicKey: string;
  digest: string;
  createdAt: number;
  expiresAt: number;
  directDeviceJoinRequested: boolean;
  groupDeviceJoinRequested: boolean;
}

export interface ClaimedMlsKeyPackage extends AvailableMlsKeyPackage {
  publicPackage: KeyPackage;
}

export interface MlsUnreadConversationCount {
  conversationId: string;
  unreadCount: number;
}

export interface MlsMessageReceiptSummary {
  clientMessageId: string;
  recipientCount: number;
  deliveredCount: number;
  readCount: number;
}

export interface MlsDeviceRevocationClaim {
  status: "claimed" | "owned_elsewhere" | "committed";
  claimGeneration: number;
  deliveryId?: string;
  coordinatorIsCurrent?: boolean;
}

export interface MlsGroupMemberRemovalClaim {
  status: "claimed" | "committed";
  conversationId: string;
  memberPublicId: string;
  targetDeviceId: string;
  claimGeneration: number;
  deliveryId?: string;
}

export interface GroupInvitationFinalizationResult {
  group: boolean;
  finalized: boolean;
  duplicate: boolean;
  targetDeviceId?: string;
}

export interface PolledMlsDelivery {
  deliveryId: string;
  clientMessageId: string;
  type: MlsPacketType;
  senderPublicId: string;
  keyPackageId: string | null;
  digest: string;
  bytes: Uint8Array;
  message: MlsMessage;
  createdAt: number;
  expiresAt: number;
}

export interface MlsTransportApi {
  getAvailableKeyPackageCount(session: ActiveDeviceSession): Promise<number>;
  publishKeyPackage(
    packageId: string,
    session: ActiveDeviceSession,
    publicPackage: KeyPackage,
  ): Promise<{ packageId: string; digest: string; createdAt: number; expiresAt: number }>;
  listKeyPackages(conversationId: string, limit?: number): Promise<AvailableMlsKeyPackage[]>;
  claimKeyPackage(conversationId: string, packageId: string): Promise<ClaimedMlsKeyPackage>;
  requestGroupDeviceJoin(conversationId: string): Promise<{ status: "pending" | "joined"; duplicate: boolean }>;
  requestDirectDeviceJoin(conversationId: string): Promise<{
    status: "pending" | "joined" | "source_required";
    duplicate: boolean;
  }>;
  claimDeviceRevocation(
    conversationId: string,
    targetDeviceId: string,
  ): Promise<MlsDeviceRevocationClaim>;
  claimGroupMemberRemoval(
    conversationId: string,
    memberPublicId: string,
  ): Promise<MlsGroupMemberRemovalClaim>;
  sendDelivery(
    conversationId: string,
    type: MlsPacketType,
    bytes: Uint8Array,
    clientMessageId: string,
    recipientPublicId?: string,
    keyPackageId?: string,
    excludedRecipientPublicId?: string,
    deviceRevocationTargetId?: string,
    groupMemberRemovalTargetPublicId?: string,
  ): Promise<{ deliveryId: string; digest: string; createdAt: number; duplicate: boolean }>;
  finalizeGroupInvitation(
    conversationId: string,
    input: {
      keyPackageId: string;
      commitClientMessageId: string;
      welcomeClientMessageId: string;
    },
  ): Promise<GroupInvitationFinalizationResult>;
  pollDeliveries(
    conversationId: string,
    after?: string,
    limit?: number,
    packetType?: MlsPacketType,
  ): Promise<{ deliveries: PolledMlsDelivery[]; nextCursor: string | null }>;
  acknowledgeDelivery(conversationId: string, deliveryId: string): Promise<void>;
  markConversationRead(conversationId: string): Promise<{ readAt: number; marked: number }>;
  getMessageReceiptSummaries(conversationId: string, clientMessageIds: string[]): Promise<MlsMessageReceiptSummary[]>;
  getUnreadConversationCounts(): Promise<MlsUnreadConversationCount[]>;
}

const MAX_OPAQUE_PAYLOAD_BYTES = 256 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLIENT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;
const PACKET_TYPES = new Set<MlsPacketType>(["proposal", "commit", "welcome", "application"]);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = bytes.slice();
  return copy.buffer as ArrayBuffer;
}

async function digestBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(bytes));
  return toBase64Url(new Uint8Array(digest));
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) {
    difference |= left[index]! ^ right[index]!;
  }
  return difference === 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    if (!response.ok) {
      throw new Error("mls_http_" + response.status + "_non_json_response");
    }
    throw new Error("Сервер вернул некорректный ответ MLS-транспорта.");
  }
  if (!isRecord(payload)) {
    if (!response.ok) {
      throw new Error("mls_http_" + response.status + "_invalid_response");
    }
    throw new Error("Сервер вернул некорректный ответ MLS-транспорта.");
  }
  if (!response.ok) {
    const code = typeof payload.error === "string" ? payload.error : "mls_transport_failed";
    throw new Error("mls_http_" + response.status + "_" + code);
  }
  return payload;
}

function conversationPath(conversationId: string, suffix: string): string {
  if (!UUID_PATTERN.test(conversationId)) throw new Error("Invalid MLS conversation ID");
  return `/api/v1/conversations/${encodeURIComponent(conversationId)}/mls/${suffix}`;
}

function keyPackageAttestationPayload(
  accountPublicId: string,
  deviceId: string,
  packageId: string,
  digest: string,
): Uint8Array {
  return encoder.encode([
    "SKY-MLS-KEYPACKAGE-ATTESTATION-v1",
    accountPublicId,
    deviceId,
    packageId,
    digest,
  ].join("\n"));
}

async function validateKeyPackageIdentity(
  publicPackage: KeyPackage,
  ownerPublicId: string,
  deviceId: string,
  signingKeyFingerprint: string,
  signingPublicKey: string,
): Promise<void> {
  const credential = publicPackage.leafNode.credential;
  if (!("identity" in credential) || !(credential.identity instanceof Uint8Array)) {
    throw new Error("MLS KeyPackage does not contain a Basic Credential identity");
  }

  let identity: unknown;
  try {
    identity = JSON.parse(decoder.decode(credential.identity));
  } catch {
    throw new Error("MLS KeyPackage credential identity is malformed");
  }
  if (!isRecord(identity) ||
      identity.version !== 1 ||
      identity.accountPublicId !== ownerPublicId ||
      identity.deviceId !== deviceId ||
      identity.signingKeyFingerprint !== signingKeyFingerprint) {
    throw new Error("MLS KeyPackage identity does not match the registered sender device");
  }

  const expectedPublicKey = decodeBase64Url(signingPublicKey);
  const actualPublicKey = publicPackage.leafNode.signaturePublicKey;
  if (!expectedPublicKey || expectedPublicKey.byteLength !== 32 ||
      !equalBytes(expectedPublicKey, actualPublicKey)) {
    throw new Error("MLS KeyPackage signing key does not match the registered device");
  }
  if (await digestBytes(expectedPublicKey) !== signingKeyFingerprint) {
    throw new Error("MLS KeyPackage fingerprint does not match its public signing key");
  }
}

function packetWireFormatMatches(type: MlsPacketType, message: MlsMessage): boolean {
  const format = message.wireformat;
  if (type === "welcome") return format === wireformats.mls_welcome;
  if (type === "application") return format === wireformats.mls_private_message;
  // MLS handshake proposals/commits may be encoded as PublicMessage or
  // encrypted PrivateMessage; the receiver authenticates the actual content.
  return format === wireformats.mls_public_message ||
    format === wireformats.mls_private_message;
}

function parsePackageMetadata(value: unknown): AvailableMlsKeyPackage {
  if (!isRecord(value) ||
      typeof value.packageId !== "string" || !UUID_PATTERN.test(value.packageId) ||
      typeof value.ownerPublicId !== "string" ||
      !/^(?:1|[0-9]{9})$/.test(value.ownerPublicId) ||
      typeof value.deviceId !== "string" || !UUID_PATTERN.test(value.deviceId) ||
      typeof value.signingKeyFingerprint !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.signingKeyFingerprint) ||
      typeof value.signingPublicKey !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.signingPublicKey) ||
      typeof value.digest !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value.digest) ||
      typeof value.createdAt !== "number" || !Number.isSafeInteger(value.createdAt) ||
      typeof value.expiresAt !== "number" || !Number.isSafeInteger(value.expiresAt)) {
    throw new Error("Сервер вернул некорректные данные MLS KeyPackage.");
  }
  if ((value.directDeviceJoinRequested !== undefined &&
       typeof value.directDeviceJoinRequested !== "boolean") ||
      (value.groupDeviceJoinRequested !== undefined &&
       typeof value.groupDeviceJoinRequested !== "boolean")) {
    throw new Error("Сервер вернул некорректный статус подключения устройства.");
  }
  return {
    packageId: value.packageId,
    ownerPublicId: value.ownerPublicId,
    deviceId: value.deviceId,
    signingKeyFingerprint: value.signingKeyFingerprint,
    signingPublicKey: value.signingPublicKey,
    digest: value.digest,
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    directDeviceJoinRequested: value.directDeviceJoinRequested === true,
    groupDeviceJoinRequested: value.groupDeviceJoinRequested === true,
  };
}

export function createMlsTransportApi(
  fetcher: typeof fetch = fetch,
  deviceSession?: ActiveDeviceSession,
): MlsTransportApi {
  async function signedDeviceHeaders(
    method: string,
    path: string,
    bodyDigest: string,
    requestBinding = "",
  ): Promise<Record<string, string>> {
    if (!deviceSession) {
      throw new Error("An active registered device session is required for MLS delivery transport");
    }
    const timestamp = String(Date.now());
    const nonce = crypto.randomUUID();
    const payload = deviceRequestProofPayload(
      deviceSession.accountPublicId,
      deviceSession.deviceId,
      method,
      path,
      timestamp,
      nonce,
      bodyDigest,
      requestBinding,
    );
    try {
      const signature = await deviceSession.cipherSuite.signature.sign(
        deviceSession.signatureKeyPair.signKey,
        payload,
      );
      return {
        "X-SKY-Device-ID": deviceSession.deviceId,
        "X-SKY-Device-Timestamp": timestamp,
        "X-SKY-Device-Nonce": nonce,
        "X-SKY-Device-Signature": toBase64Url(signature),
      };
    } finally {
      payload.fill(0);
    }
  }
  return {
    async getAvailableKeyPackageCount(session) {
      const response = await fetcher(KEY_PACKAGE_PATH, {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "X-SKY-Device-ID": session.deviceId,
        },
      });
      const payload = await readJson(response);
      if (typeof payload.availableCount !== "number" ||
          !Number.isSafeInteger(payload.availableCount) ||
          payload.availableCount < 0 || payload.availableCount > 20) {
        throw new Error("MLS KeyPackage pool count response is malformed");
      }
      return payload.availableCount;
    },

    async publishKeyPackage(packageId, session, publicPackage) {
      if (!UUID_PATTERN.test(packageId)) throw new Error("Invalid MLS KeyPackage ID");
      const bytes = encodeMlsWireMessage({
        version: protocolVersions.mls10,
        wireformat: wireformats.mls_key_package,
        keyPackage: publicPackage,
      });
      if (bytes.byteLength > MAX_OPAQUE_PAYLOAD_BYTES) {
        throw new Error("MLS KeyPackage exceeds the transport size limit");
      }
      const digest = await digestBytes(bytes);
      const signatureBytes = await session.cipherSuite.signature.sign(
        session.signatureKeyPair.signKey,
        keyPackageAttestationPayload(session.accountPublicId, session.deviceId, packageId, digest),
      );
      const signature = toBase64Url(signatureBytes);

      let response: Response;
      try {
        response = await fetcher(KEY_PACKAGE_PATH, {
          method: "POST",
          cache: "no-store",
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/octet-stream",
            "X-SKY-Package-ID": packageId,
            "X-SKY-Device-ID": session.deviceId,
            "X-SKY-Attestation": signature,
          },
          body: toArrayBuffer(bytes),
        });
      } catch (error) {
        // Keep the original Fetch/Service Worker failure visible for diagnostics.
        // The encrypted outbox still makes the same immutable packet safe to retry.
        if (error instanceof Error) {
          throw new Error("mls_transport_unavailable: " + error.message, { cause: error });
        }
        throw new Error("mls_transport_unavailable", { cause: error });
      }
      const payload = await readJson(response);
      if (payload.packageId !== packageId || payload.digest !== digest ||
          typeof payload.createdAt !== "number" || typeof payload.expiresAt !== "number") {
        throw new Error("MLS KeyPackage publication response mismatch");
      }
      return {
        packageId,
        digest,
        createdAt: payload.createdAt,
        expiresAt: payload.expiresAt,
      };
    },

    async listKeyPackages(conversationId, limit = 20) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error("Invalid KeyPackage page size");
      const response = await fetcher(
        conversationPath(conversationId, `key-packages?limit=${limit}`),
        { method: "GET", cache: "no-store", credentials: "same-origin", headers: { Accept: "application/json" } },
      );
      const payload = await readJson(response);
      if (!Array.isArray(payload.keyPackages)) throw new Error("MLS KeyPackage list response is malformed");
      return payload.keyPackages.map(parsePackageMetadata);
    },

    async claimKeyPackage(conversationId, packageId) {
      if (!UUID_PATTERN.test(packageId)) throw new Error("Invalid MLS KeyPackage ID");
      const claimPath = conversationPath(conversationId, `key-packages/${encodeURIComponent(packageId)}/claim`);
      const emptyBodyDigest = await digestBytes(new Uint8Array(0));
      const deviceHeaders = await signedDeviceHeaders("POST", claimPath, emptyBodyDigest);
      const response = await fetcher(claimPath, {
        method: "POST", cache: "no-store", credentials: "same-origin",
        headers: { Accept: "application/json", ...deviceHeaders },
      });
      const payload = await readJson(response);
      const keyPackagePayload = payload.keyPackage;
      if (!isRecord(keyPackagePayload) || typeof keyPackagePayload.payload !== "string") {
        throw new Error("MLS KeyPackage claim response is malformed");
      }
      const raw = parsePackageMetadata(keyPackagePayload);
      if (raw.packageId !== packageId) {
        throw new Error("MLS KeyPackage claim response is malformed");
      }
      const bytes = decodeBase64Url(keyPackagePayload.payload);
      if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_OPAQUE_PAYLOAD_BYTES) {
        throw new Error("MLS KeyPackage payload is invalid or oversized");
      }
      if (await digestBytes(bytes) !== raw.digest) throw new Error("MLS KeyPackage digest mismatch");

      const decoded = decodeMlsWireMessage(bytes);
      const framed = decoded as unknown as { wireformat: number; keyPackage?: KeyPackage };
      if (framed.wireformat !== wireformats.mls_key_package || !framed.keyPackage) {
        throw new Error("Claimed MLS payload is not a KeyPackage");
      }
      await validateKeyPackageIdentity(
        framed.keyPackage,
        raw.ownerPublicId,
        raw.deviceId,
        raw.signingKeyFingerprint,
        raw.signingPublicKey,
      );
      return { ...raw, publicPackage: framed.keyPackage };
    },

    async requestGroupDeviceJoin(conversationId) {
      const joinPath = conversationPath(conversationId, "device-join");
      const emptyBodyDigest = await digestBytes(new Uint8Array(0));
      const deviceHeaders = await signedDeviceHeaders("POST", joinPath, emptyBodyDigest);
      const response = await fetcher(joinPath, {
        method: "POST", cache: "no-store", credentials: "same-origin",
        headers: { Accept: "application/json", ...deviceHeaders },
      });
      const payload = await readJson(response);
      if ((payload.status !== "pending" && payload.status !== "joined") ||
          typeof payload.duplicate !== "boolean") {
        throw new Error("MLS same-account device join response is malformed");
      }
      return { status: payload.status, duplicate: payload.duplicate };
    },

    async requestDirectDeviceJoin(conversationId) {
      const joinPath = conversationPath(conversationId, "direct-device-join");
      const emptyBodyDigest = await digestBytes(new Uint8Array(0));
      const deviceHeaders = await signedDeviceHeaders("POST", joinPath, emptyBodyDigest);
      const response = await fetcher(joinPath, {
        method: "POST", cache: "no-store", credentials: "same-origin",
        headers: { Accept: "application/json", ...deviceHeaders },
      });
      const payload = await readJson(response);
      if ((payload.status !== "pending" && payload.status !== "joined" &&
           payload.status !== "source_required") ||
          typeof payload.duplicate !== "boolean") {
        throw new Error("MLS direct-chat device join response is malformed");
      }
      return { status: payload.status, duplicate: payload.duplicate };
    },

    async claimDeviceRevocation(conversationId, targetDeviceId) {
      if (!UUID_PATTERN.test(targetDeviceId)) throw new Error("Invalid MLS revocation target device ID");
      const claimPath = conversationPath(
        conversationId,
        `device-revocations/${encodeURIComponent(targetDeviceId)}/claim`,
      );
      const emptyBodyDigest = await digestBytes(new Uint8Array(0));
      const deviceHeaders = await signedDeviceHeaders("POST", claimPath, emptyBodyDigest);
      const response = await fetcher(claimPath, {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json", ...deviceHeaders },
      });
      const payload = await readJson(response);
      if ((payload.status !== "claimed" && payload.status !== "owned_elsewhere" &&
           payload.status !== "committed") ||
          typeof payload.claimGeneration !== "number" ||
          !Number.isSafeInteger(payload.claimGeneration) || payload.claimGeneration < 1) {
        throw new Error("MLS device revocation claim response is malformed");
      }
      if (payload.status === "committed") {
        if (typeof payload.deliveryId !== "string" || !UUID_PATTERN.test(payload.deliveryId) ||
            typeof payload.coordinatorIsCurrent !== "boolean") {
          throw new Error("MLS committed device revocation response is malformed");
        }
        return {
          status: "committed" as const,
          claimGeneration: payload.claimGeneration,
          deliveryId: payload.deliveryId,
          coordinatorIsCurrent: payload.coordinatorIsCurrent,
        };
      }
      if (payload.deliveryId !== undefined || payload.coordinatorIsCurrent !== undefined) {
        throw new Error("MLS pending device revocation response contains unexpected commit metadata");
      }
      return {
        status: payload.status,
        claimGeneration: payload.claimGeneration,
      };
    },

    async claimGroupMemberRemoval(conversationId, memberPublicId) {
      if (!/^(?:1|[0-9]{9})$/.test(memberPublicId)) {
        throw new Error("Invalid MLS group member removal account ID");
      }
      const claimPath = conversationPath(
        conversationId,
        `group-member-removals/${encodeURIComponent(memberPublicId)}/claim`,
      );
      const emptyBodyDigest = await digestBytes(new Uint8Array(0));
      const deviceHeaders = await signedDeviceHeaders("POST", claimPath, emptyBodyDigest);
      const response = await fetcher(claimPath, {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json", ...deviceHeaders },
      });
      const payload = await readJson(response);
      if ((payload.status !== "claimed" && payload.status !== "committed") ||
          payload.conversationId !== conversationId.toLowerCase() ||
          payload.memberPublicId !== memberPublicId ||
          typeof payload.targetDeviceId !== "string" ||
          !UUID_PATTERN.test(payload.targetDeviceId) ||
          typeof payload.claimGeneration !== "number" ||
          !Number.isSafeInteger(payload.claimGeneration) || payload.claimGeneration < 1) {
        throw new Error("MLS group member removal claim response is malformed");
      }
      if (payload.status === "committed") {
        if (typeof payload.deliveryId !== "string" || !UUID_PATTERN.test(payload.deliveryId)) {
          throw new Error("MLS committed group member removal response is malformed");
        }
        return {
          status: "committed" as const,
          conversationId,
          memberPublicId,
          targetDeviceId: payload.targetDeviceId,
          claimGeneration: payload.claimGeneration,
          deliveryId: payload.deliveryId,
        };
      }
      if (payload.deliveryId !== undefined) {
        throw new Error("Pending MLS group member removal response contains unexpected delivery metadata");
      }
      return {
        status: "claimed" as const,
        conversationId,
        memberPublicId,
        targetDeviceId: payload.targetDeviceId,
        claimGeneration: payload.claimGeneration,
      };
    },

    async sendDelivery(
      conversationId, type, bytes, clientMessageId,
      recipientPublicId, keyPackageId, excludedRecipientPublicId, deviceRevocationTargetId,
      groupMemberRemovalTargetPublicId,
    ) {
      if (!PACKET_TYPES.has(type)) throw new Error("Invalid MLS delivery type");
      if (!CLIENT_MESSAGE_ID_PATTERN.test(clientMessageId)) throw new Error("Invalid MLS idempotency key");
      if (type === "welcome") {
        if (typeof recipientPublicId !== "string" || !/^(?:1|[0-9]{9})$/.test(recipientPublicId)) {
          throw new Error("MLS Welcome requires a valid recipient public ID");
        }
        if (typeof keyPackageId !== "string" || !UUID_PATTERN.test(keyPackageId) ||
            excludedRecipientPublicId !== undefined) {
          throw new Error("MLS Welcome requires the claimed KeyPackage ID and no Commit exclusion");
        }
      } else if (type === "commit" && excludedRecipientPublicId !== undefined) {
        if (recipientPublicId !== undefined ||
            typeof excludedRecipientPublicId !== "string" ||
            !/^(?:1|[0-9]{9})$/.test(excludedRecipientPublicId) ||
            typeof keyPackageId !== "string" || !UUID_PATTERN.test(keyPackageId)) {
          throw new Error("MLS Commit exclusion requires one recipient SKY ID and its claimed KeyPackage ID");
        }
      } else if (recipientPublicId !== undefined || keyPackageId !== undefined ||
                 excludedRecipientPublicId !== undefined) {
        throw new Error("MLS recipient routing and exclusions are supported only for Welcome or Commit deliveries");
      }
      if (deviceRevocationTargetId !== undefined &&
          (type !== "commit" || !UUID_PATTERN.test(deviceRevocationTargetId) ||
           recipientPublicId !== undefined || keyPackageId !== undefined ||
           excludedRecipientPublicId !== undefined)) {
        throw new Error("MLS device revocation routing requires a broadcast Commit and a valid target device ID");
      }
      if (groupMemberRemovalTargetPublicId !== undefined &&
          (type !== "commit" || !/^(?:1|[0-9]{9})$/u.test(groupMemberRemovalTargetPublicId) ||
           recipientPublicId !== undefined || keyPackageId !== undefined ||
           excludedRecipientPublicId !== undefined || deviceRevocationTargetId !== undefined)) {
        throw new Error("MLS group-member removal routing requires a broadcast Commit and a valid target account ID");
      }
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 ||
          bytes.byteLength > MAX_OPAQUE_PAYLOAD_BYTES) {
        throw new Error("Invalid or oversized MLS delivery payload");
      }
      const decoded = decodeMlsWireMessage(bytes);
      if (!packetWireFormatMatches(type, decoded)) {
        throw new Error("MLS delivery type does not match the serialized wire format");
      }
      const deliveryPath = conversationPath(conversationId, "deliveries");
      const bodyDigest = await digestBytes(bytes);
      const requestBinding = [
        type,
        clientMessageId,
        recipientPublicId ?? "",
        keyPackageId ?? "",
        excludedRecipientPublicId ?? "",
        deviceRevocationTargetId ?? "",
        groupMemberRemovalTargetPublicId ?? "",
      ].join("\n");
      const deviceHeaders = await signedDeviceHeaders(
        "POST", deliveryPath, bodyDigest, requestBinding,
      );
      let response: Response;
      try {
        response = await fetcher(
          deliveryPath,
          {
          method: "POST",
          cache: "no-store",
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/octet-stream",
            ...deviceHeaders,
            "X-SKY-MLS-Type": type,
            "Idempotency-Key": clientMessageId,
            ...(recipientPublicId === undefined ? {} : { "X-SKY-Recipient-ID": recipientPublicId }),
            ...(keyPackageId === undefined ? {} : { "X-SKY-KeyPackage-ID": keyPackageId }),
            ...(excludedRecipientPublicId === undefined ? {} : {
              "X-SKY-Exclude-Recipient-ID": excludedRecipientPublicId,
            }),
            ...(deviceRevocationTargetId === undefined ? {} : {
              "X-SKY-MLS-Revocation-Target-ID": deviceRevocationTargetId,
            }),
            ...(groupMemberRemovalTargetPublicId === undefined ? {} : {
              "X-SKY-MLS-Group-Removal-Target-ID": groupMemberRemovalTargetPublicId,
            }),
          },
            body: toArrayBuffer(bytes),
          },
        );
      } catch (error) {
        // Preserve the actual fetch failure; retry reuses this exact encrypted
        // outbox record and idempotency key rather than generating a new message.
        if (error instanceof Error) {
          throw new Error("mls_transport_unavailable: " + error.message, { cause: error });
        }
        throw new Error("mls_transport_unavailable", { cause: error });
      }
      const payload = await readJson(response);
      if (typeof payload.deliveryId !== "string" || !UUID_PATTERN.test(payload.deliveryId) ||
          typeof payload.digest !== "string" || typeof payload.createdAt !== "number") {
        throw new Error("MLS delivery send response is malformed");
      }
      return {
        deliveryId: payload.deliveryId,
        digest: payload.digest,
        createdAt: payload.createdAt,
        duplicate: payload.duplicate === true,
      };
    },

    async finalizeGroupInvitation(conversationId, input) {
      if (!UUID_PATTERN.test(input.keyPackageId) ||
          !CLIENT_MESSAGE_ID_PATTERN.test(input.commitClientMessageId) ||
          !CLIENT_MESSAGE_ID_PATTERN.test(input.welcomeClientMessageId) ||
          input.commitClientMessageId === input.welcomeClientMessageId) {
        throw new Error("Invalid MLS group invitation finalization");
      }
      const finalizationPath = conversationPath(conversationId, "group-invitations/finalize");
      const body = JSON.stringify(input);
      const bodyBytes = encoder.encode(body);
      const bodyDigest = await digestBytes(bodyBytes);
      const deviceHeaders = await signedDeviceHeaders("POST", finalizationPath, bodyDigest);
      try {
        const response = await fetcher(finalizationPath, {
          method: "POST",
          cache: "no-store",
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            ...deviceHeaders,
          },
          body,
        });
        const payload = await readJson(response);
        if (payload.ok !== true ||
            typeof payload.group !== "boolean" ||
            typeof payload.finalized !== "boolean" ||
            typeof payload.duplicate !== "boolean" ||
            (payload.targetDeviceId !== undefined &&
              (typeof payload.targetDeviceId !== "string" || !UUID_PATTERN.test(payload.targetDeviceId)))) {
          throw new Error("MLS group invitation finalization response is malformed");
        }
        return {
          group: payload.group,
          finalized: payload.finalized,
          duplicate: payload.duplicate,
          ...(payload.targetDeviceId === undefined ? {} : {
            targetDeviceId: payload.targetDeviceId,
          }),
        };
      } finally {
        bodyBytes.fill(0);
      }
    },

    async pollDeliveries(conversationId, after, limit = 25, packetType) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("Invalid MLS delivery page size");
      if (packetType !== undefined && !PACKET_TYPES.has(packetType)) {
        throw new Error("Invalid MLS delivery packet type filter");
      }
      const query = new URLSearchParams({ limit: String(limit) });
      if (after !== undefined) query.set("after", after);
      if (packetType !== undefined) query.set("type", packetType);
      const deliveryPath = conversationPath(conversationId, `deliveries?${query.toString()}`);
      const emptyBodyDigest = await digestBytes(new Uint8Array(0));
      const deviceHeaders = await signedDeviceHeaders("GET", deliveryPath, emptyBodyDigest);
      const response = await fetcher(
        deliveryPath,
        {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
          headers: { Accept: "application/json", ...deviceHeaders },
        },
      );
      const payload = await readJson(response);
      if (!Array.isArray(payload.deliveries) ||
          (payload.nextCursor !== null && typeof payload.nextCursor !== "string")) {
        throw new Error("MLS delivery poll response is malformed");
      }

      const deliveries: PolledMlsDelivery[] = [];
      for (const value of payload.deliveries) {
        if (!isRecord(value) ||
            typeof value.deliveryId !== "string" || !UUID_PATTERN.test(value.deliveryId) ||
            typeof value.clientMessageId !== "string" ||
            typeof value.type !== "string" || !PACKET_TYPES.has(value.type as MlsPacketType) ||
            typeof value.senderPublicId !== "string" ||
            (value.type === "welcome"
              ? typeof value.keyPackageId !== "string" || !UUID_PATTERN.test(value.keyPackageId)
              : value.keyPackageId !== null) ||
            typeof value.digest !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value.digest) ||
            typeof value.payload !== "string" ||
            typeof value.createdAt !== "number" || typeof value.expiresAt !== "number") {
          throw new Error("MLS delivery item is malformed");
        }
        const bytes = decodeBase64Url(value.payload);
        if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_OPAQUE_PAYLOAD_BYTES) {
          throw new Error("MLS delivery payload is invalid or oversized");
        }
        if (await digestBytes(bytes) !== value.digest) throw new Error("MLS delivery digest mismatch");
        const message = decodeMlsWireMessage(bytes);
        if (!packetWireFormatMatches(value.type as MlsPacketType, message)) {
          throw new Error("MLS delivery type does not match the serialized wire format");
        }
        deliveries.push({
          deliveryId: value.deliveryId,
          clientMessageId: value.clientMessageId,
          type: value.type as MlsPacketType,
          senderPublicId: value.senderPublicId,
          keyPackageId: value.keyPackageId as string | null,
          digest: value.digest,
          bytes,
          message,
          createdAt: value.createdAt,
          expiresAt: value.expiresAt,
        });
      }
      return { deliveries, nextCursor: payload.nextCursor as string | null };
    },

    async acknowledgeDelivery(conversationId, deliveryId) {
      if (!UUID_PATTERN.test(deliveryId)) throw new Error("Invalid MLS delivery ID");
      const deliveryPath = conversationPath(
        conversationId,
        `deliveries/${encodeURIComponent(deliveryId)}/ack`,
      );
      const emptyBodyDigest = await digestBytes(new Uint8Array(0));
      const deviceHeaders = await signedDeviceHeaders("POST", deliveryPath, emptyBodyDigest);
      const response = await fetcher(
        deliveryPath,
        {
          method: "POST",
          cache: "no-store",
          credentials: "same-origin",
          headers: { Accept: "application/json", ...deviceHeaders },
        },
      );
      await readJson(response);
    },

    async markConversationRead(conversationId) {
      const readPath = conversationPath(conversationId, "read");
      const emptyBodyDigest = await digestBytes(new Uint8Array(0));
      const deviceHeaders = await signedDeviceHeaders("POST", readPath, emptyBodyDigest);
      const response = await fetcher(readPath, {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json", ...deviceHeaders },
      });
      const payload = await readJson(response);
      if (payload.ok !== true ||
          typeof payload.readAt !== "number" || !Number.isSafeInteger(payload.readAt) ||
          typeof payload.marked !== "number" || !Number.isSafeInteger(payload.marked) ||
          payload.marked < 0) throw new Error("MLS read receipt response is malformed");
      return { readAt: payload.readAt, marked: payload.marked };
    },

    async getMessageReceiptSummaries(conversationId, clientMessageIds) {
      if (!Array.isArray(clientMessageIds) || clientMessageIds.length > 100 ||
          clientMessageIds.some((id) => !UUID_PATTERN.test(id)) ||
          new Set(clientMessageIds).size !== clientMessageIds.length) {
        throw new Error("Invalid MLS message receipt ID list");
      }
      if (clientMessageIds.length === 0) return [];
      const receiptsPath = conversationPath(
        conversationId,
        "message-receipts?ids=" + encodeURIComponent(clientMessageIds.join(",")),
      );
      const emptyBodyDigest = await digestBytes(new Uint8Array(0));
      const deviceHeaders = await signedDeviceHeaders("GET", receiptsPath, emptyBodyDigest);
      const response = await fetcher(receiptsPath, {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json", ...deviceHeaders },
      });
      const payload = await readJson(response);
      if (!Array.isArray(payload.receipts)) throw new Error("MLS message receipt response is malformed");
      return payload.receipts.map((value) => {
        if (!isRecord(value) ||
            typeof value.clientMessageId !== "string" || !UUID_PATTERN.test(value.clientMessageId) ||
            typeof value.recipientCount !== "number" || !Number.isSafeInteger(value.recipientCount) || value.recipientCount < 1 ||
            typeof value.deliveredCount !== "number" || !Number.isSafeInteger(value.deliveredCount) ||
            value.deliveredCount < 0 || value.deliveredCount > value.recipientCount ||
            typeof value.readCount !== "number" || !Number.isSafeInteger(value.readCount) ||
            value.readCount < 0 || value.readCount > value.deliveredCount) {
          throw new Error("MLS message receipt item is malformed");
        }
        return {
          clientMessageId: value.clientMessageId,
          recipientCount: value.recipientCount,
          deliveredCount: value.deliveredCount,
          readCount: value.readCount,
        };
      });
    },

    async getUnreadConversationCounts() {
      const unreadPath = "/api/v1/mls/unread-counts";
      const emptyBodyDigest = await digestBytes(new Uint8Array(0));
      const deviceHeaders = await signedDeviceHeaders("GET", unreadPath, emptyBodyDigest);
      const response = await fetcher(unreadPath, {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json", ...deviceHeaders },
      });
      const payload = await readJson(response);
      if (!Array.isArray(payload.conversations)) {
        throw new Error("MLS unread conversation response is malformed");
      }
      const seen = new Set<string>();
      return payload.conversations.map((value) => {
        if (!isRecord(value) ||
            typeof value.conversationId !== "string" || !UUID_PATTERN.test(value.conversationId) ||
            seen.has(value.conversationId) ||
            typeof value.unreadCount !== "number" || !Number.isSafeInteger(value.unreadCount) ||
            value.unreadCount < 1) {
          throw new Error("MLS unread conversation item is malformed");
        }
        seen.add(value.conversationId);
        return { conversationId: value.conversationId, unreadCount: value.unreadCount };
      });
    },
  };
}

export const mlsTransportApi = createMlsTransportApi();
