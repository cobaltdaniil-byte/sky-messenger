import test from "node:test";
import assert from "node:assert/strict";
import {
  canRetargetUnadvancedDirectDeviceInvite,
  handleMlsTransportRequest,
} from "../.test-build/src/mls/transport.js";
import { deviceRequestProofPayload } from "../.test-build/src/device-identity.js";
import { defaultCredentialTypes, getCiphersuiteImpl, generateSignatureKeyPair } from "ts-mls";
import { createDeviceKeyPackage } from "../.test-build/src/client/mls-key-package.js";
import { createMlsTransportApi } from "../.test-build/src/client/mls-transport-api.js";
import { createMlsGroupManager } from "../.test-build/src/client/mls-group-manager.js";
import { createMlsStateVault } from "../.test-build/src/client/mls-vault.js";
import { createAccountKeyMaterial } from "../.test-build/src/client/key-envelopes.js";
import {
  ensureMlsConversationGroup,
  flushMlsConversationOutbox,
  prepareMlsConversationInvitation,
  sendMlsConversationMessage,
  syncMlsConversation,
} from "../.test-build/src/client/mls-conversation-service.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const account = {
  accountUuid: "account-uuid",
  publicId: "123456789",
  displayName: "Test",
};
const conversationId = "123e4567-e89b-42d3-a456-426614174000";
const deviceId = "123e4567-e89b-42d3-a456-426614174001";
const packageId = "123e4567-e89b-42d3-a456-426614174002";

function baseHeaders(extra = {}) {
  const headers = new Headers({
    Origin: "https://sky.test",
    Cookie: `__Host-sky_session=${"s".repeat(43)}`,
  });
  for (const [name, value] of Object.entries(extra)) {
    headers.set(name, String(value));
  }
  return headers;
}

function makeRequest(path, options = {}) {
  const headers = baseHeaders(options.headers);
  if (options.origin) headers.set("Origin", options.origin);
  return new Request("https://sky.test" + path, {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined ? {} : { body: options.body }),
  });
}

async function makeRegisteredTestDevice(accountData, id) {
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
  const digest = await crypto.subtle.digest("SHA-256", signatureKeyPair.publicKey);
  const fingerprint = Buffer.from(digest).toString("base64url");
  const session = {
    accountPublicId: accountData.publicId,
    deviceId: id,
    fingerprint,
    cipherSuite,
    signatureKeyPair,
    dispose() { signatureKeyPair.signKey.fill(0); },
  };
  return {
    session,
    device: {
      deviceId: id,
      accountUuid: accountData.accountUuid,
      publicKey: Buffer.from(signatureKeyPair.publicKey).toString("base64url"),
      fingerprint,
      active: true,
    },
  };
}

function activateTestDevice(db, accountData, record) {
  db.currentAccount = { ...accountData, deviceId: record.device.deviceId };
  db.device = record.device;
  db.devices.set(record.device.deviceId, record.device);
}

async function makeSignedDeviceRequest(path, session, options = {}) {
  const method = options.method ?? "GET";
  const body = options.body;
  const bodyBytes = body === undefined
    ? new Uint8Array(0)
    : body instanceof Uint8Array
      ? body
      : body instanceof ArrayBuffer
        ? new Uint8Array(body)
        : new TextEncoder().encode(String(body));
  const bodyDigest = Buffer.from(
    await crypto.subtle.digest("SHA-256", bodyBytes),
  ).toString("base64url");
  const timestamp = String(Date.now());
  const nonce = crypto.randomUUID();
  const url = new URL(path, "https://sky.test");
  const requestHeaders = options.headers ?? {};
  const requestBinding = method === "POST" && url.pathname.endsWith("/mls/deliveries")
    ? [
        requestHeaders["X-SKY-MLS-Type"] ?? "",
        requestHeaders["Idempotency-Key"] ?? "",
        requestHeaders["X-SKY-Recipient-ID"] ?? "",
        requestHeaders["X-SKY-KeyPackage-ID"] ?? "",
        requestHeaders["X-SKY-Exclude-Recipient-ID"] ?? "",
        requestHeaders["X-SKY-MLS-Revocation-Target-ID"] ?? "",
        requestHeaders["X-SKY-MLS-Group-Removal-Target-ID"] ?? "",
      ].join("\n")
    : "";
  const proofPayload = deviceRequestProofPayload(
    session.accountPublicId,
    session.deviceId,
    method,
    url.pathname + url.search,
    timestamp,
    nonce,
    bodyDigest,
    requestBinding,
  );
  let signature;
  try {
    signature = await session.cipherSuite.signature.sign(
      session.signatureKeyPair.signKey,
      proofPayload,
    );
  } finally {
    proofPayload.fill(0);
  }
  return makeRequest(path, {
    ...options,
    headers: {
      ...requestHeaders,
      "X-SKY-Device-ID": session.deviceId,
      "X-SKY-Device-Timestamp": timestamp,
      "X-SKY-Device-Nonce": nonce,
      "X-SKY-Device-Signature": Buffer.from(signature).toString("base64url"),
    },
  });
}

class MemoryTransportDb {
  constructor() {
    this.authenticated = true;
    this.currentAccount = account;
    this.members = new Set([
      conversationId + ":" + account.accountUuid,
      conversationId + ":recipient-uuid",
    ]);
    this.device = null;
    this.devices = new Map();
    this.liveSessions = new Map();
    this.nonces = new Map();
    this.packages = new Map();
    this.deliveries = new Map();
    this.deviceWelcomeDeliveries = new Map();
    this.exclusions = new Map();
    this.coordinators = new Map();
    this.groupMemberRemovalCoordinators = new Map();
    this.groupCreators = new Map();
    this.groupCreatorDevices = new Map();
    this.receipts = new Map();
    this.rates = new Map();
    this.deviceRates = new Map();
    this.groupSchemaAvailable = false;
    this.groupMemberRemovalSchemaAvailable = true;
    this.groupConversations = new Set();
    this.groupPendingInvites = new Map();
    this.groupDevices = new Set();
    this.directDeviceMemberships = new Set();
    this.directDevicePendingInvites = new Map();
    this.failGroupDeviceInsertOnce = false;
    this.publicIds = new Map([
      [account.publicId, account.accountUuid],
      ["987654321", "recipient-uuid"],
    ]);
  }

  prepare(query) {
    const sql = query.replace(/\s+/g, " ").trim();
    let values = [];
    const db = this;
    return {
      bind(...args) {
        values = args;
        return this;
      },
      async first() {
        if (!db.groupMemberRemovalSchemaAvailable &&
            sql.includes("mls_group_member_removal_coordinators")) {
          throw new Error("no such table: mls_group_member_removal_coordinators");
        }
        if (sql.includes("FROM sqlite_master") && sql.includes("conversation_group_pending_invites")) {
          return { installed: db.groupSchemaAvailable ? 2 : 0 };
        }
        if (sql.includes("FROM sessions")) {
          return db.authenticated ? {
            account_uuid: db.currentAccount.accountUuid,
            public_id: db.currentAccount.publicId,
            display_name: db.currentAccount.displayName,
            device_uuid: db.currentAccount.deviceId ?? null,
          } : null;
        }
        if (sql.includes("FROM mls_device_welcome_deliveries") &&
            sql.includes("WHERE sender_uuid = ? AND client_message_id = ?")) {
          const [senderUuid, clientMessageId] = values;
          const item = [...db.deviceWelcomeDeliveries.values()].find((row) =>
            row.senderUuid === senderUuid && row.clientMessageId === clientMessageId);
          return item ? {
            delivery_uuid: item.deliveryId,
            conversation_uuid: item.conversationId,
            sender_device_uuid: item.senderDeviceId,
            recipient_device_uuid: item.recipientDeviceId,
            key_package_uuid: item.keyPackageUuid,
            payload_sha256: item.digest,
            created_at: item.createdAt,
          } : null;
        }
        if (sql.includes("FROM mls_device_welcome_deliveries welcome") &&
            sql.includes("WHERE delivery_uuid = ?") &&
            sql.includes("recipient_device_uuid = ?")) {
          const [deliveryId, conversation, recipientUuid, recipientDeviceId, now] = values;
          const item = db.deviceWelcomeDeliveries.get(deliveryId);
          return item && item.conversationId === conversation &&
            item.recipientUuid === recipientUuid && item.recipientDeviceId === recipientDeviceId &&
            item.expiresAt > now ? {
              sender_uuid: item.senderUuid,
              sender_device_uuid: item.senderDeviceId,
              recipient_uuid: item.recipientUuid,
              recipient_device_uuid: item.recipientDeviceId,
              key_package_uuid: item.keyPackageUuid,
              delivered_at: item.deliveredAt,
            } : null;
        }
        if (sql.includes("FROM mls_device_welcome_deliveries") &&
            sql.includes("WHERE delivery_uuid = ?") &&
            sql.includes("recipient_device_uuid = ?")) {
          const [deliveryId, conversation, recipientUuid, recipientDeviceId, now] = values;
          const item = db.deviceWelcomeDeliveries.get(deliveryId);
          return item && item.conversationId === conversation &&
            item.recipientUuid === recipientUuid && item.recipientDeviceId === recipientDeviceId &&
            item.expiresAt > now ? {
              sender_uuid: item.senderUuid,
              sender_device_uuid: item.senderDeviceId,
              recipient_uuid: item.recipientUuid,
              recipient_device_uuid: item.recipientDeviceId,
              key_package_uuid: item.keyPackageUuid,
              delivered_at: item.deliveredAt,
            } : null;
        }
        if (sql.includes("SELECT welcome.delivered_at") &&
            sql.includes("FROM mls_device_welcome_deliveries welcome")) {
          const [deliveryId, conversation, recipientUuid, recipientDeviceId] = values;
          const item = db.deviceWelcomeDeliveries.get(deliveryId);
          const joined = db.directDeviceMemberships.has(
            conversation + ":" + recipientUuid + ":" + recipientDeviceId,
          );
          return item && item.conversationId === conversation &&
            item.recipientUuid === recipientUuid && item.recipientDeviceId === recipientDeviceId
            ? { delivered_at: item.deliveredAt, joined: joined ? 1 : 0 }
            : null;
        }
        if (sql.startsWith("SELECT 1 AS pending FROM mls_direct_device_pending_invites")) {
          if (sql.includes("FROM mls_key_packages package")) {
            const [conversation, recipientUuid, recipientDeviceId, packageId, senderUuid, senderDeviceId] = values;
            const pending = db.directDevicePendingInvites.get(conversation);
            const pkg = db.packages.get(packageId);
            return pending && pkg && pending.accountUuid === recipientUuid &&
              pending.deviceId === recipientDeviceId && pending.sourceDeviceId === null &&
              pending.keyPackageId === null && pending.commitDeliveryId === null &&
              pending.welcomeDeliveryId === null && pkg.accountUuid === recipientUuid &&
              pkg.deviceId === recipientDeviceId && pkg.claimedBy === senderUuid &&
              pkg.claimedByDeviceId === senderDeviceId && pkg.claimedAt !== null
              ? { pending: 1 } : null;
          }
          if (sql.includes("AND commit_delivery_uuid IS NOT NULL")) {
            const [conversation, recipientUuid, recipientDeviceId, sourceDeviceId, packageId] = values;
            const pending = db.directDevicePendingInvites.get(conversation);
            return pending && pending.accountUuid === recipientUuid &&
              pending.deviceId === recipientDeviceId && pending.sourceDeviceId === sourceDeviceId &&
              pending.keyPackageId === packageId && pending.commitDeliveryId !== null
              ? { pending: 1 } : null;
          }
        }
        if (sql.includes("SELECT kp.account_uuid, kp.device_uuid, kp.claimed_by_device_uuid FROM mls_key_packages kp")) {
          const [conversation, recipientPublicId, wantedPackageId, sender, senderDeviceId] = values;
          const recipientUuid = db.publicIds.get(recipientPublicId);
          const pkg = db.packages.get(wantedPackageId);
          return pkg && recipientUuid &&
            pkg.accountUuid === recipientUuid &&
            pkg.claimedBy === sender &&
            pkg.claimedByDeviceId === senderDeviceId &&
            pkg.claimedAt !== null &&
            pkg.activeDevice &&
            db.members.has(conversation + ":" + recipientUuid)
            ? {
                account_uuid: recipientUuid,
                device_uuid: pkg.deviceId,
                claimed_by_device_uuid: pkg.claimedByDeviceId,
              }
            : null;
        }
        if (sql.includes("SELECT kp.account_uuid, kp.device_uuid FROM mls_key_packages kp")) {
          const [
            conversation, recipientPublicId, wantedPackageId, sender, senderDeviceId,
            now, senderDeviceForExclusion, requesterAccountUuid, pendingConversation,
            directPendingConversation, directSourceDeviceId,
            groupConversation, pendingGroupConversation,
          ] = values;
          const recipientUuid = db.publicIds.get(recipientPublicId);
          const pkg = db.packages.get(wantedPackageId);
          const pending = db.groupPendingInvites.get(pendingConversation) ??
            db.groupPendingInvites.get(requesterAccountUuid);
          const pendingGroupInvite = db.groupPendingInvites.get(pendingGroupConversation);
          const pendingDirectInvite = db.directDevicePendingInvites.get(directPendingConversation);
          const directSourceJoined = db.directDeviceMemberships.has(
            directPendingConversation + ":" + requesterAccountUuid + ":" + directSourceDeviceId,
          );
          const queryConditions = {
            packageFound: Boolean(pkg),
            recipientFound: Boolean(recipientUuid),
            packageOwnerMatches: pkg?.accountUuid === recipientUuid,
            packageNotSenderDevice: pkg?.deviceId !== senderDeviceForExclusion,
            claimAccountMatches: pkg?.claimedBy === sender,
            claimDeviceMatches: pkg?.claimedByDeviceId === senderDeviceId,
            packageClaimed: pkg?.claimedAt !== null,
            packageDeviceActive: Boolean(pkg?.activeDevice),
            packageFresh: pkg ? (now === undefined || pkg.expiresAt > now) : false,
            requesterMember: db.members.has(conversation + ":" + requesterAccountUuid),
            recipientMember: db.members.has(conversation + ":" + recipientUuid),
            groupInviteMatches: !db.groupConversations.has(groupConversation) ||
              (pendingGroupInvite?.accountUuid === recipientUuid && pendingGroupInvite.deviceId === null),
            directInviteMatches: pkg?.accountUuid !== requesterAccountUuid ||
              (pendingDirectInvite?.accountUuid === requesterAccountUuid &&
                pendingDirectInvite.deviceId === pkg.deviceId &&
                pendingDirectInvite.sourceDeviceId === directSourceDeviceId && directSourceJoined),
          };
          const valid = pkg && recipientUuid &&
            (now === undefined || pkg.expiresAt > now) &&
            pkg.accountUuid === recipientUuid &&
            pkg.deviceId !== senderDeviceForExclusion &&
            pkg.claimedBy === sender &&
            pkg.claimedByDeviceId === senderDeviceId &&
            pkg.claimedAt !== null &&
            pkg.activeDevice &&
            pkg.deviceId !== senderDeviceId &&
            (pkg.accountUuid !== requesterAccountUuid ||
              (pending?.accountUuid === requesterAccountUuid && pending.deviceId === null) ||
              (pendingDirectInvite?.accountUuid === requesterAccountUuid &&
                pendingDirectInvite.deviceId === pkg.deviceId &&
                pendingDirectInvite.sourceDeviceId === directSourceDeviceId && directSourceJoined)) &&
            (!db.groupConversations.has(groupConversation) ||
              (pendingGroupInvite?.accountUuid === recipientUuid &&
                pendingGroupInvite.deviceId === null)) &&
            db.members.has(conversation + ":" + recipientUuid);
          if (!valid && pkg) console.error("[MLS TEST] commit exclusion package mismatch", {
            values,
            packageId: wantedPackageId,
            package: {
              accountUuid: pkg.accountUuid, deviceId: pkg.deviceId,
              claimedBy: pkg.claimedBy, claimedByDeviceId: pkg.claimedByDeviceId,
              claimedAt: pkg.claimedAt, expiresAt: pkg.expiresAt, activeDevice: pkg.activeDevice,
            },
            recipientUuid,
            sender,
            senderDeviceId,
            senderDeviceForExclusion,
            requesterAccountUuid,
            pending: pending ?? null,
            pendingGroupInvite: pendingGroupInvite ?? null,
            queryConditions,
          });
          return valid ? { account_uuid: recipientUuid, device_uuid: pkg.deviceId } : null;
        }
        if (sql.includes("SELECT 1 AS ok FROM conversation_members")) {
          return db.members.has(values[0] + ":" + values[1]) ? { ok: 1 } : null;
        }
        if (sql.includes("FROM conversations conversation") &&
            sql.includes("INNER JOIN conversation_groups group_info") &&
            sql.includes("creator_device_active")) {
          const [conversation] = values;
          if (!db.groupConversations.has(conversation)) return null;
          const creatorAccountUuid = db.groupCreators.get(conversation) ?? account.accountUuid;
          const creatorDeviceId = db.groupCreatorDevices.get(conversation) ?? deviceId;
          const creatorDevice = db.devices.get(creatorDeviceId);
          return {
            created_by: creatorAccountUuid,
            created_by_device_uuid: creatorDeviceId,
            creator_device_active: creatorDevice?.active ? 1 : 0,
            creator_device_joined: db.groupDevices.has(
              conversation + ":" + creatorAccountUuid + ":" + creatorDeviceId,
            ) ? 1 : 0,
          };
        }
        if (sql.startsWith("SELECT account_uuid FROM accounts WHERE public_id")) {
          return db.publicIds.has(values[0]) ? { account_uuid: db.publicIds.get(values[0]) } : null;
        }
        if (sql.includes("SELECT joined.device_uuid") &&
            sql.includes("FROM conversation_group_devices joined")) {
          const [conversation, targetAccountUuid] = values;
          for (const targetDevice of db.devices.values()) {
            if (targetDevice.active && targetDevice.accountUuid === targetAccountUuid &&
                db.groupDevices.has(conversation + ":" + targetAccountUuid + ":" + targetDevice.deviceId) &&
                db.members.has(conversation + ":" + targetAccountUuid)) {
              return { device_uuid: targetDevice.deviceId };
            }
          }
          return null;
        }
        if (sql.includes("COALESCE(pending.device_uuid, '')") &&
            sql.includes("FROM conversation_group_pending_invites pending")) {
          const [conversation, accountUuid, targetDeviceId] = values;
          const pendingInvitation = [...db.groupPendingInvites.values()].some((item) =>
            item.conversationId === conversation &&
            !(item.accountUuid === accountUuid && item.deviceId === targetDeviceId)
          );
          const pendingMemberRemoval = [...db.groupMemberRemovalCoordinators.values()].some((item) =>
            item.conversationId === conversation && item.deliveryId === null
          );
          const pendingDeviceRemoval = [...db.coordinators.values()].some((item) =>
            item.conversationId === conversation && item.targetDeviceId !== targetDeviceId &&
            item.deliveryId === null
          );
          return pendingInvitation || pendingMemberRemoval || pendingDeviceRemoval
            ? { pending: 1 } : null;
        }
        if (sql.startsWith("SELECT 1 AS pending FROM conversation_group_pending_invites")) {
          return [...db.groupPendingInvites.values()].some((item) =>
            item.conversationId === values[0]
          ) ? { pending: 1 } : null;
        }
        if (sql.includes("FROM mls_device_revocation_coordinators") && sql.includes("UNION ALL") &&
            sql.includes("FROM mls_group_member_removal_coordinators")) {
          const [conversation, , excludedAccountUuid] = values;
          const pendingDeviceRemoval = [...db.coordinators.values()].some((item) =>
            item.conversationId === conversation && item.deliveryId === null
          );
          const pendingMemberRemoval = [...db.groupMemberRemovalCoordinators.values()].some((item) =>
            item.conversationId === conversation && item.removedAccountUuid !== excludedAccountUuid &&
            item.deliveryId === null
          );
          return pendingDeviceRemoval || pendingMemberRemoval ? { pending: 1 } : null;
        }
        if (sql.includes("SELECT removed_device_uuid, coordinator_account_uuid")) {
          const [conversation, removedAccountUuid] = values;
          const item = db.groupMemberRemovalCoordinators.get(conversation + ":" + removedAccountUuid);
          return item ? {
            removed_device_uuid: item.removedDeviceId,
            coordinator_account_uuid: item.coordinatorAccountUuid,
            coordinator_device_uuid: item.coordinatorDeviceId,
            delivery_uuid: item.deliveryId,
            claim_generation: item.generation,
          } : null;
        }
        if (sql.startsWith("SELECT kind FROM conversations")) {
          return { kind: db.groupConversations.has(values[0]) ? "group" : "direct" };
        }
        if (sql.startsWith("SELECT 1 AS ok FROM conversation_group_devices")) {
          return db.groupDevices.has(values[0] + ":" + values[1] + ":" + values[2])
            ? { ok: 1 } : null;
        }
        if (sql.startsWith("SELECT 1 AS ok FROM mls_direct_device_memberships")) {
          return db.directDeviceMemberships.has(values[0] + ":" + values[1] + ":" + values[2])
            ? { ok: 1 } : null;
        }
        if (sql.includes("SELECT membership.device_uuid") &&
            sql.includes("FROM mls_direct_device_memberships membership")) {
          const [conversation, targetAccountUuid, requesterDeviceId] = values;
          for (const targetDevice of db.devices.values()) {
            if (targetDevice.active && targetDevice.accountUuid === targetAccountUuid &&
                targetDevice.deviceId !== requesterDeviceId &&
                db.directDeviceMemberships.has(
                  conversation + ":" + targetAccountUuid + ":" + targetDevice.deviceId,
                )) {
              return { device_uuid: targetDevice.deviceId };
            }
          }
          return null;
        }
        if (sql.includes("SELECT account_uuid, device_uuid, created_at, source_device_uuid") &&
            sql.includes("FROM mls_direct_device_pending_invites")) {
          const pending = db.directDevicePendingInvites.get(values[0]);
          return pending ? {
            account_uuid: pending.accountUuid,
            device_uuid: pending.deviceId,
            created_at: pending.createdAt,
            source_device_uuid: pending.sourceDeviceId,
            key_package_uuid: pending.keyPackageId,
            commit_delivery_uuid: pending.commitDeliveryId,
            device_welcome_delivery_uuid: pending.welcomeDeliveryId,
          } : null;
        }
        if (sql.startsWith("SELECT account_uuid, device_uuid FROM conversation_group_pending_invites")) {
          const pending = db.groupPendingInvites.get(values[0]);
          return pending ? {
            account_uuid: pending.accountUuid,
            device_uuid: pending.deviceId ?? null,
          } : null;
        }
        if (sql.startsWith("SELECT 1 AS ok FROM mls_direct_device_memberships")) {
          return db.directDeviceMemberships.has(values[0] + ":" + values[1] + ":" + values[2])
            ? { ok: 1 } : null;
        }
        if (sql.includes("SELECT membership.device_uuid") &&
            sql.includes("FROM mls_direct_device_memberships membership")) {
          const [conversation, targetAccountUuid, requesterDeviceId] = values;
          for (const targetDevice of db.devices.values()) {
            if (targetDevice.active && targetDevice.accountUuid === targetAccountUuid &&
                targetDevice.deviceId !== requesterDeviceId &&
                db.directDeviceMemberships.has(
                  conversation + ":" + targetAccountUuid + ":" + targetDevice.deviceId,
                )) {
              return { device_uuid: targetDevice.deviceId };
            }
          }
          return null;
        }
        if (sql.includes("SELECT account_uuid, device_uuid, created_at, source_device_uuid") &&
            sql.includes("FROM mls_direct_device_pending_invites")) {
          const pending = db.directDevicePendingInvites.get(values[0]);
          return pending ? {
            account_uuid: pending.accountUuid,
            device_uuid: pending.deviceId,
            created_at: pending.createdAt,
            source_device_uuid: pending.sourceDeviceId,
            key_package_uuid: pending.keyPackageId,
            commit_delivery_uuid: pending.commitDeliveryId,
            device_welcome_delivery_uuid: pending.welcomeDeliveryId,
          } : null;
        }
        if (sql.includes("SELECT device_uuid FROM account_devices") &&
            sql.includes("revoked_at IS NULL") && sql.includes("account_uuid = ?")) {
          const device = db.devices.get(values[0]) ??
            (db.device?.deviceId === values[0] ? db.device : null);
          return device && device.accountUuid === values[1] && device.active
            ? { device_uuid: device.deviceId }
            : null;
        }
        if (sql.includes("SELECT COUNT(*) AS available FROM mls_key_packages")) {
          const [accountUuid, requestedDeviceId, now] = values;
          const available = [...db.packages.values()].filter((item) =>
            item.accountUuid === accountUuid && item.deviceId === requestedDeviceId &&
            item.claimedAt === null && item.expiresAt > now
          ).length;
          return { available };
        }
        if (sql.includes("SELECT signing_public_key FROM account_devices")) {
          const device = db.devices.get(values[0]) ??
            (db.device?.deviceId === values[0] ? db.device : null);
          return device && device.accountUuid === values[1] && device.active
            ? { signing_public_key: device.publicKey }
            : null;
        }
        if (sql.includes("SELECT device_uuid FROM account_devices") &&
            sql.includes("revoked_at IS NOT NULL")) {
          const [deviceId, accountUuid] = values;
          const device = db.devices.get(deviceId);
          return device && device.accountUuid === accountUuid && !device.active
            ? { device_uuid: deviceId }
            : null;
        }
        if (sql.includes("SELECT coordinator_device_uuid, delivery_uuid, claim_generation")) {
          const [conversation, accountUuid, targetDeviceId] = values;
          const item = db.coordinators.get(conversation + ":" + targetDeviceId);
          return item && item.accountUuid === accountUuid ? {
            coordinator_device_uuid: item.coordinatorDeviceId,
            delivery_uuid: item.deliveryId,
            claim_generation: item.generation,
          } : null;
        }
        if (sql.includes("SELECT delivery_uuid FROM mls_device_revocation_coordinators")) {
          const [conversation, accountUuid, targetDeviceId, coordinatorDeviceId, deliveryId] = values;
          const item = db.coordinators.get(conversation + ":" + targetDeviceId);
          return item && item.accountUuid === accountUuid &&
            item.coordinatorDeviceId === coordinatorDeviceId && item.deliveryId === deliveryId
            ? { delivery_uuid: deliveryId }
            : null;
        }
        if (sql.includes("SELECT account_uuid, device_uuid, payload_sha256, attestation_signature") &&
            sql.includes("FROM mls_key_packages WHERE package_uuid")) {
          const item = db.packages.get(values[0]);
          return item ? {
            account_uuid: item.accountUuid,
            device_uuid: item.deviceId,
            payload_sha256: item.digest,
            attestation_signature: item.signature,
            created_at: item.createdAt,
            expires_at: item.expiresAt,
          } : null;
        }
        if (sql.includes("SELECT COUNT(*) AS total FROM mls_key_packages")) {
          const total = [...db.packages.values()].filter((item) =>
            item.deviceId === values[0] &&
            item.claimedAt === null &&
            item.expiresAt > values[1]
          ).length;
          return { total };
        }
        if (sql.includes("FROM mls_deliveries") && sql.includes("client_message_id")) {
          const [senderUuid, clientMessageId] = values;
          const found = [...db.deliveries.values()].find((item) =>
            item.senderUuid === senderUuid && item.clientMessageId === clientMessageId
          );
          const exclusion = found ? db.exclusions.get(found.deliveryId) : null;
          const coordinator = found
            ? [...db.coordinators.values()].find((item) => item.deliveryId === found.deliveryId)
            : null;
          const excludedPublicId = exclusion
            ? [...db.publicIds.entries()].find(([, uuid]) => uuid === exclusion.excludedAccountUuid)?.[0] ?? null
            : null;
          return found ? {
            delivery_uuid: found.deliveryId,
            sender_device_uuid: found.senderDeviceId ?? null,
            payload_sha256: found.digest,
            created_at: found.createdAt,
            conversation_uuid: found.conversationId,
            packet_type: found.packetType,
            recipient_uuid: found.recipientUuid ?? null,
            key_package_uuid: found.keyPackageUuid ?? null,
            excluded_account_uuid: exclusion?.excludedAccountUuid ?? null,
            excluded_key_package_uuid: exclusion?.keyPackageUuid ?? null,
            excluded_device_uuid: exclusion?.excludedDeviceUuid ?? null,
            excluded_public_id: excludedPublicId,
            revocation_target_device_uuid: coordinator?.targetDeviceId ?? null,
            revocation_coordinator_device_uuid: coordinator?.coordinatorDeviceId ?? null,
          } : null;
        }
        if (sql.includes("SELECT kp.payload, kp.payload_sha256, kp.created_at, kp.expires_at")) {
          const [conversation, wantedPackage, claimer, claimerDeviceId, now] = values;
          const item = db.packages.get(wantedPackage);
          if (!item || item.claimedBy !== claimer ||
              item.claimedByDeviceId !== claimerDeviceId ||
              item.expiresAt <= now ||
              !db.members.has(conversation + ":" + claimer) ||
              !db.members.has(conversation + ":" + item.accountUuid) ||
              !item.activeDevice) return null;
          return {
            payload: Array.from(item.payload),
            payload_sha256: item.digest,
            created_at: item.createdAt,
            expires_at: item.expiresAt,
            owner_public_id: item.ownerPublicId,
            device_uuid: item.deviceId,
            signing_key_fingerprint: item.signingKeyFingerprint,
            signing_public_key: item.signingPublicKey,
          };
        }
        if (sql.includes("SELECT delivered_at FROM mls_device_delivery_receipts")) {
          const [deliveryId, accountUuid, deviceId, conversation, expiresAt] = values;
          const receipt = db.receipts.get(deliveryId + ":" + deviceId);
          const delivery = db.deliveries.get(deliveryId);
          if (!receipt || receipt.accountUuid !== accountUuid || !delivery ||
              delivery.conversationId !== conversation || delivery.expiresAt <= expiresAt) return null;
          return { delivered_at: receipt.deliveredAt };
        }
        return null;
      },
      async all() {
        if (sql.includes("FROM conversation_group_pending_invites pending") &&
            sql.includes("INNER JOIN conversation_group_devices source_membership") &&
            sql.includes("UNION")) {
          const [creatorPendingAccount, creatorExcludedAccount, sourcePendingAccount, publishingDeviceId] = values;
          const results = [];
          for (const [id, pending] of db.groupPendingInvites) {
            if (pending.deviceId !== null) continue;
            const creatorAccountUuid = db.groupCreators.get(id) ?? account.accountUuid;
            const creatorDeviceId = db.groupCreatorDevices.get(id) ?? deviceId;
            const creatorDevice = db.devices.get(creatorDeviceId);
            if (pending.accountUuid === creatorPendingAccount &&
                creatorAccountUuid !== creatorExcludedAccount &&
                creatorDevice?.active) {
              results.push({
                account_uuid: creatorAccountUuid,
                device_uuid: creatorDeviceId,
                conversation_uuid: id,
              });
            }
            if (pending.accountUuid === sourcePendingAccount) {
              const prefix = id + ":" + pending.accountUuid + ":";
              for (const entry of db.groupDevices) {
                if (!entry.startsWith(prefix)) continue;
                const sourceDeviceId = entry.slice(prefix.length);
                const sourceDevice = db.devices.get(sourceDeviceId);
                if (sourceDeviceId !== publishingDeviceId && sourceDevice?.active) {
                  results.push({
                    account_uuid: pending.accountUuid,
                    device_uuid: sourceDeviceId,
                    conversation_uuid: id,
                  });
                }
              }
            }
          }
          return { results };
        }
        if (sql.includes("FROM mls_direct_device_pending_invites pending") &&
            sql.includes("INNER JOIN mls_direct_device_memberships source_membership")) {
          const [pendingAccountUuid] = values;
          const results = [];
          for (const [id, pending] of db.directDevicePendingInvites) {
            if (pending.accountUuid !== pendingAccountUuid ||
                pending.sourceDeviceId !== null ||
                pending.commitDeliveryId !== null ||
                pending.welcomeDeliveryId !== null) continue;
            const prefix = id + ":" + pending.accountUuid + ":";
            for (const entry of db.directDeviceMemberships) {
              if (!entry.startsWith(prefix)) continue;
              const sourceDeviceId = entry.slice(prefix.length);
              const sourceDevice = db.devices.get(sourceDeviceId);
              if (sourceDeviceId !== pending.deviceId && sourceDevice?.active) {
                results.push({
                  account_uuid: pending.accountUuid,
                  device_uuid: sourceDeviceId,
                  conversation_uuid: id,
                });
              }
            }
          }
          return { results };
        }
        if (sql.includes("SELECT DISTINCT account_uuid") &&
            sql.includes("FROM conversation_members") &&
            sql.includes("WHERE conversation_uuid = ?")) {
          const [conversation] = values;
          const results = [...db.members]
            .filter((entry) => entry.startsWith(conversation + ":"))
            .map((entry) => ({ account_uuid: entry.slice(conversation.length + 1) }));
          return { results };
        }
        if (sql.includes("FROM conversations conversation") &&
            sql.includes("INNER JOIN conversation_members mine") &&
            sql.includes("INNER JOIN conversation_members peer") &&
            sql.includes("conversation.kind = 'direct'")) {
          const [senderAccountUuid] = values;
          const conversationIds = new Set(
            [...db.members]
              .filter((entry) => entry.endsWith(":" + senderAccountUuid))
              .map((entry) => entry.slice(0, entry.lastIndexOf(":"))),
          );
          const results = [];
          for (const id of conversationIds) {
            if (db.groupConversations.has(id)) continue;
            for (const entry of db.members) {
              if (!entry.startsWith(id + ":")) continue;
              const peerAccountUuid = entry.slice(id.length + 1);
              if (peerAccountUuid !== senderAccountUuid) {
                results.push({ account_uuid: peerAccountUuid, conversation_uuid: id });
              }
            }
          }
          return { results };
        }
        if (sql.includes("FROM account_devices device") &&
            sql.includes("INNER JOIN sessions session") &&
            sql.includes("WHERE device.device_uuid IN")) {
          const now = values[values.length - 1];
          const deviceIds = new Set(values.slice(0, -1));
          return {
            results: [...db.devices.values()]
              .filter((device) => deviceIds.has(device.deviceId) &&
                device.active && (db.liveSessions.get(device.deviceId) ?? 0) > now)
              .map((device) => ({
                account_uuid: device.accountUuid,
                device_uuid: device.deviceId,
              })),
          };
        }
        if (sql.includes("FROM account_devices device") &&
            sql.includes("INNER JOIN sessions session") &&
            sql.includes("WHERE device.account_uuid IN")) {
          const now = values[values.length - 1];
          const accountUuids = new Set(values.slice(0, -1));
          return {
            results: [...db.devices.values()]
              .filter((device) => accountUuids.has(device.accountUuid) &&
                device.active && (db.liveSessions.get(device.deviceId) ?? 0) > now)
              .map((device) => ({
                account_uuid: device.accountUuid,
                device_uuid: device.deviceId,
              })),
          };
        }
        if (sql.includes("AS unread_count") && sql.includes("FROM mls_deliveries d")) {
          const [senderUuid, now, memberAccount, deliveredAccount, readAccount] = values;
          const counts = new Map();
          for (const delivery of db.deliveries.values()) {
            if (delivery.senderUuid === senderUuid || delivery.packetType !== "application" ||
                delivery.expiresAt <= now ||
                !db.members.has(delivery.conversationId + ":" + memberAccount)) continue;
            const receipts = [...db.receipts.values()].filter((receipt) =>
              receipt.deliveryId === delivery.deliveryId && receipt.accountUuid === deliveredAccount &&
              db.devices.get(receipt.deviceId)?.active === true
            );
            if ([...db.receipts.values()].some((receipt) =>
              receipt.deliveryId === delivery.deliveryId && receipt.accountUuid === readAccount &&
              receipt.readAt !== null && db.devices.get(receipt.deviceId)?.active === true
            )) continue;
            counts.set(delivery.conversationId, (counts.get(delivery.conversationId) ?? 0) + 1);
          }
          return { results: [...counts.entries()].map(([conversation_uuid, unread_count]) => ({
            conversation_uuid, unread_count,
          })) };
        }
        if (sql.includes("FROM mls_deliveries d") && sql.includes("client_message_id IN (")) {
          const [conversation, senderUuid, now, ...clientMessageIds] = values;
          const wantedIds = new Set(clientMessageIds);
          const results = [];
          for (const delivery of db.deliveries.values()) {
            if (delivery.conversationId !== conversation || delivery.senderUuid !== senderUuid ||
                delivery.packetType !== "application" || delivery.expiresAt <= now ||
                !wantedIds.has(delivery.clientMessageId)) continue;
            const recipientAccounts = new Set([...db.members]
              .filter((entry) => entry.startsWith(conversation + ":"))
              .map((entry) => entry.slice(conversation.length + 1))
              .filter((id) => id !== delivery.senderUuid));
            const deliveredAccounts = new Set();
            const readAccounts = new Set();
            for (const receipt of db.receipts.values()) {
              if (receipt.deliveryId !== delivery.deliveryId ||
                  receipt.accountUuid === delivery.senderUuid ||
                  !recipientAccounts.has(receipt.accountUuid)) continue;
              const device = db.devices.get(receipt.deviceId);
              if (!device || !device.active) continue;
              if (receipt.deliveredAt !== null) deliveredAccounts.add(receipt.accountUuid);
              if (receipt.readAt !== null) readAccounts.add(receipt.accountUuid);
            }
            results.push({
              client_message_id: delivery.clientMessageId,
              recipient_count: recipientAccounts.size,
              delivered_count: deliveredAccounts.size,
              read_count: readAccounts.size,
            });
          }
          return { results };
        }
        if (sql.includes("FROM mls_key_packages kp") &&
            sql.includes("kp.claimed_at IS NULL") && sql.includes("kp.expires_at > ?")) {
          const groupQuery = db.groupSchemaAvailable;
          const conversation = groupQuery ? values[6] : values[4];
          const requester = groupQuery ? values[9] : values[5];
          const now = groupQuery ? values[7] : values[6];
          const currentDeviceId = groupQuery ? values[8] : values[3];
          const groupMarkerRequester = groupQuery ? values[1] : null;
          const markerRequester = groupQuery ? values[3] : values[1];
          const markerDevice = groupQuery ? values[5] : values[3];
          const isGroupConversation = groupQuery && db.groupConversations.has(conversation);
          const pending = db.groupPendingInvites.get(conversation) ??
            db.groupPendingInvites.get(requester) ?? null;
          const sourceDeviceJoined = db.groupDevices.has(
            conversation + ":" + requester + ":" + currentDeviceId,
          );
          const directPending = db.directDevicePendingInvites.get(conversation) ?? null;
          const limit = values[values.length - 1];
          const packages = [...db.packages.values()]
            .filter((item) =>
              item.claimedAt === null && item.expiresAt > now && item.activeDevice &&
              item.deviceId !== currentDeviceId &&
              db.members.has(conversation + ":" + item.accountUuid) &&
              (!isGroupConversation || sourceDeviceJoined) &&
              (item.accountUuid !== requester ||
                (pending?.accountUuid === requester && pending.deviceId === null &&
                  !db.groupDevices.has(conversation + ":" + requester + ":" + item.deviceId))) &&
              (!isGroupConversation ||
                (pending?.accountUuid === item.accountUuid && pending.deviceId === null)))
            .map((item) => ({
              ...item,
              directDeviceJoinRequested: Boolean(
                directPending &&
                directPending.accountUuid === item.accountUuid &&
                directPending.deviceId === item.deviceId &&
                directPending.sourceDeviceId === null &&
                directPending.keyPackageId === null &&
                directPending.commitDeliveryId === null &&
                directPending.welcomeDeliveryId === null &&
                item.accountUuid !== markerRequester &&
                db.directDeviceMemberships.has(
                  conversation + ":" + markerRequester + ":" + markerDevice,
                )
              ),
              groupDeviceJoinRequested: Boolean(
                groupQuery &&
                pending?.accountUuid === item.accountUuid &&
                pending.deviceId === null &&
                item.accountUuid !== groupMarkerRequester &&
                [...db.groupDevices].some((entry) =>
                  entry.startsWith(conversation + ":" + item.accountUuid + ":") &&
                  !entry.endsWith(":" + item.deviceId)
                )
              ),
            }))
            .sort((a, b) =>
              Number(b.groupDeviceJoinRequested) - Number(a.groupDeviceJoinRequested) ||
              Number(b.directDeviceJoinRequested) - Number(a.directDeviceJoinRequested) ||
              (sql.includes("kp.created_at DESC")
                ? b.createdAt - a.createdAt || b.packageId.localeCompare(a.packageId)
                : a.createdAt - b.createdAt || a.packageId.localeCompare(b.packageId)));
          return {
            results: packages.slice(0, limit).map((item) => ({
              package_uuid: item.packageId,
              public_id: item.ownerPublicId,
              device_uuid: item.deviceId,
              signing_key_fingerprint: item.signingKeyFingerprint,
              signing_public_key: item.signingPublicKey,
              payload_sha256: item.digest,
              created_at: item.createdAt,
              expires_at: item.expiresAt,
              direct_device_join_requested: item.directDeviceJoinRequested ? 1 : 0,
              group_device_join_requested: item.groupDeviceJoinRequested ? 1 : 0,
            })),
          };
        }
        if (sql.includes("FROM mls_device_welcome_deliveries welcome")) {
          const [conversation, recipientUuid, recipientDeviceId, now, afterAt, sameAt, afterId, limit] = values;
          return {
            results: [...db.deviceWelcomeDeliveries.values()]
              .filter((item) => {
                const pending = db.directDevicePendingInvites.get(item.conversationId);
                const after = item.createdAt > afterAt ||
                  (item.createdAt === sameAt && item.deliveryId > afterId);
                return item.conversationId === conversation &&
                  item.recipientUuid === recipientUuid &&
                  item.recipientDeviceId === recipientDeviceId &&
                  item.deliveredAt === null &&
                  item.expiresAt > now &&
                  pending?.accountUuid === recipientUuid &&
                  pending.deviceId === recipientDeviceId &&
                  pending.keyPackageId === item.keyPackageUuid &&
                  pending.welcomeDeliveryId === item.deliveryId &&
                  after;
              })
              .sort((a, b) => a.createdAt - b.createdAt || a.deliveryId.localeCompare(b.deliveryId))
              .slice(0, limit)
              .map((item) => ({
                delivery_uuid: item.deliveryId,
                client_message_id: item.clientMessageId,
                packet_type: "welcome",
                payload: Array.from(item.payload),
                payload_sha256: item.digest,
                created_at: item.createdAt,
                expires_at: item.expiresAt,
                key_package_uuid: item.keyPackageUuid,
                sender_public_id: [...db.publicIds.entries()].find(([, uuid]) => uuid === item.senderUuid)?.[0] ?? account.publicId,
              })),
          };
        }
        if (sql.includes("FROM mls_deliveries d") && sql.includes("receipt.device_uuid = ?")) {
          const hasPacketTypeFilter = sql.includes("d.packet_type = ?");
          const [conversation, accountUuid, deviceId, now] = values;
          const packetType = hasPacketTypeFilter ? values[4] : null;
          const [afterAt, sameAt, afterId, limit] = values.slice(hasPacketTypeFilter ? 5 : 4);
          return {
            results: [...db.deliveries.values()]
              .filter((item) => {
                const receipt = db.receipts.get(item.deliveryId + ":" + deviceId);
                const after = item.createdAt > afterAt ||
                  (item.createdAt === sameAt && item.deliveryId > afterId);
                return item.conversationId === conversation &&
                  receipt && receipt.accountUuid === accountUuid && receipt.deliveredAt === null &&
                  item.expiresAt > now && after &&
                  (packetType === null || item.packetType === packetType);
              })
              .sort((a, b) => a.createdAt - b.createdAt || a.deliveryId.localeCompare(b.deliveryId))
              .slice(0, limit)
              .map((item) => ({
                delivery_uuid: item.deliveryId,
                client_message_id: item.clientMessageId,
                packet_type: item.packetType,
                payload: Array.from(item.payload),
                payload_sha256: item.digest,
                created_at: item.createdAt,
                expires_at: item.expiresAt,
                key_package_uuid: item.keyPackageUuid ?? null,
                sender_public_id: [...db.publicIds.entries()].find(([, uuid]) => uuid === item.senderUuid)?.[0] ?? account.publicId,
              })),
          };
        }
        return { results: [] };
      },
      async run() {
        if (sql.startsWith("INSERT INTO mls_device_rate_limits")) {
          const [accountUuid, deviceUuid, windowStart, limit] = values;
          const key = accountUuid + ":" + deviceUuid + ":key-package-publish:" + windowStart;
          const hits = db.deviceRates.get(key) ?? 0;
          if (hits >= limit) return { success: true, meta: { changes: 0 } };
          db.deviceRates.set(key, hits + 1);
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT INTO mls_rate_limits")) {
          const [accountUuid, action, windowStart, limit] = values;
          const key = accountUuid + ":" + action + ":" + windowStart;
          const hits = db.rates.get(key) ?? 0;
          if (hits >= limit) return { success: true, meta: { changes: 0 } };
          db.rates.set(key, hits + 1);
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("DELETE FROM mls_device_request_nonces WHERE")) {
          const [deviceId, before] = values;
          for (const [key, createdAt] of db.nonces) {
            if (key.startsWith(deviceId + ":") && createdAt < before) db.nonces.delete(key);
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (sql.startsWith("INSERT OR IGNORE INTO mls_device_request_nonces")) {
          const [deviceId, nonce, createdAt] = values;
          const key = deviceId + ":" + nonce;
          if (db.nonces.has(key)) return { success: true, meta: { changes: 0 } };
          db.nonces.set(key, createdAt);
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT OR IGNORE INTO mls_group_member_removal_coordinators")) {
          const [conversation, removedAccountUuid, removedDeviceId,
            coordinatorAccountUuid, coordinatorDeviceId, createdAt] = values;
          const key = conversation + ":" + removedAccountUuid;
          const existing = db.groupMemberRemovalCoordinators.get(key);
          const creatorAccountUuid = db.groupCreators.get(conversation) ?? account.accountUuid;
          const creatorDeviceId = db.groupCreatorDevices.get(conversation) ?? deviceId;
          const coordinator = db.devices.get(coordinatorDeviceId);
          const removed = db.devices.get(removedDeviceId);
          const hasOtherPendingRemoval = [...db.groupMemberRemovalCoordinators.values()].some((item) =>
            item.conversationId === conversation && item.removedAccountUuid !== removedAccountUuid &&
            item.deliveryId === null
          );
          const hasPendingDeviceRemoval = [...db.coordinators.values()].some((item) =>
            item.conversationId === conversation && item.deliveryId === null
          );
          if (existing || db.groupPendingInvites.size > 0 && [...db.groupPendingInvites.values()].some((item) =>
                item.conversationId === conversation) ||
              hasOtherPendingRemoval || hasPendingDeviceRemoval ||
              coordinatorAccountUuid !== creatorAccountUuid || coordinatorDeviceId !== creatorDeviceId ||
              !coordinator || !coordinator.active || coordinator.accountUuid !== coordinatorAccountUuid ||
              !removed || !removed.active || removed.accountUuid !== removedAccountUuid ||
              !db.groupDevices.has(conversation + ":" + coordinatorAccountUuid + ":" + coordinatorDeviceId) ||
              !db.groupDevices.has(conversation + ":" + removedAccountUuid + ":" + removedDeviceId) ||
              !db.members.has(conversation + ":" + removedAccountUuid)) {
            return { success: true, meta: { changes: 0 } };
          }
          db.groupMemberRemovalCoordinators.set(key, {
            conversationId: conversation,
            removedAccountUuid,
            removedDeviceId,
            coordinatorAccountUuid,
            coordinatorDeviceId,
            generation: 1,
            deliveryId: null,
            committedAt: null,
            createdAt,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT OR IGNORE INTO mls_device_revocation_coordinators")) {
          const [conversation, accountUuid, targetDeviceId, coordinatorDeviceId, createdAt,
            requesterId, requesterAccount, targetId, targetAccount, memberConversation, memberAccount] = values;
          const requester = db.devices.get(requesterId);
          const target = db.devices.get(targetId);
          const key = conversation + ":" + targetDeviceId;
          if (conversation !== memberConversation || accountUuid !== requesterAccount ||
              accountUuid !== targetAccount || accountUuid !== memberAccount ||
              !requester || !requester.active || requester.accountUuid !== accountUuid ||
              !target || target.active || target.accountUuid !== accountUuid ||
              !db.members.has(conversation + ":" + accountUuid)) {
            return { success: true, meta: { changes: 0 } };
          }
          if (db.coordinators.has(key)) return { success: true, meta: { changes: 0 } };
          db.coordinators.set(key, {
            conversationId: conversation,
            accountUuid,
            targetDeviceId,
            coordinatorDeviceId,
            generation: 1,
            deliveryId: null,
            committedAt: null,
            createdAt,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE mls_device_revocation_coordinators SET coordinator_device_uuid = ?")) {
          const [coordinatorDeviceId, conversation, accountUuid, targetDeviceId,
            requesterId, requesterAccount, targetId, targetAccount, memberConversation, memberAccount] = values;
          const item = db.coordinators.get(conversation + ":" + targetDeviceId);
          const requester = db.devices.get(requesterId);
          const target = db.devices.get(targetId);
          if (!item || item.accountUuid !== accountUuid || item.coordinatorDeviceId !== null ||
              item.deliveryId !== null || requesterId !== coordinatorDeviceId ||
              requesterAccount !== accountUuid || targetAccount !== accountUuid ||
              memberConversation !== conversation || memberAccount !== accountUuid ||
              !requester || !requester.active || requester.accountUuid !== accountUuid ||
              !target || target.active || target.accountUuid !== accountUuid ||
              !db.members.has(conversation + ":" + accountUuid)) {
            return { success: true, meta: { changes: 0 } };
          }
          item.coordinatorDeviceId = coordinatorDeviceId;
          item.generation += 1;
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE mls_device_revocation_coordinators SET delivery_uuid = ?")) {
          const [deliveryId, committedAt, conversation, accountUuid, targetDeviceId,
            coordinatorDeviceId, requiredDeliveryId, deliveryConversation, deliverySender] = values;
          const item = db.coordinators.get(conversation + ":" + targetDeviceId);
          const delivery = db.deliveries.get(requiredDeliveryId);
          const coordinator = db.devices.get(coordinatorDeviceId);
          const target = db.devices.get(targetDeviceId);
          if (!item || item.accountUuid !== accountUuid ||
              item.coordinatorDeviceId !== coordinatorDeviceId || item.deliveryId !== null ||
              requiredDeliveryId !== deliveryId || deliveryConversation !== conversation ||
              deliverySender !== accountUuid || !delivery ||
              delivery.conversationId !== conversation || delivery.senderUuid !== accountUuid ||
              delivery.packetType !== "commit" || !coordinator || !coordinator.active ||
              coordinator.accountUuid !== accountUuid || !target || target.active ||
              target.accountUuid !== accountUuid) {
            return { success: true, meta: { changes: 0 } };
          }
          item.deliveryId = deliveryId;
          item.committedAt = committedAt;
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("DELETE FROM conversation_group_pending_invites") && sql.includes("mls_device_revocation_coordinators")) {
          const [conversation, accountUuid, targetDeviceId,
            coordinatorConversation, coordinatorAccount, coordinatorTarget, coordinatorDeviceId] = values;
          const item = db.coordinators.get(conversation + ":" + targetDeviceId);
          const pending = db.groupPendingInvites.get(conversation);
          if (item && item.accountUuid === coordinatorAccount &&
              item.coordinatorDeviceId === coordinatorDeviceId && item.deliveryId === null &&
              conversation === coordinatorConversation && accountUuid === coordinatorAccount &&
              coordinatorTarget === targetDeviceId && pending &&
              pending.accountUuid === accountUuid && pending.deviceId === targetDeviceId) {
            db.groupPendingInvites.delete(conversation);
          }
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("DELETE FROM mls_direct_device_pending_invites") && sql.includes("mls_device_revocation_coordinators")) {
          const [conversation, accountUuid, targetDeviceId,
            coordinatorConversation, coordinatorAccount, coordinatorTarget, coordinatorDeviceId] = values;
          const item = db.coordinators.get(conversation + ":" + targetDeviceId);
          const pending = db.directDevicePendingInvites.get(conversation);
          if (item && item.accountUuid === coordinatorAccount &&
              item.coordinatorDeviceId === coordinatorDeviceId && item.deliveryId === null &&
              conversation === coordinatorConversation && accountUuid === coordinatorAccount &&
              coordinatorTarget === targetDeviceId && pending &&
              pending.accountUuid === accountUuid && pending.deviceId === targetDeviceId) {
            db.directDevicePendingInvites.delete(conversation);
          }
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("DELETE FROM conversation_group_devices") && sql.includes("mls_device_revocation_coordinators")) {
          const [conversation, accountUuid, targetDeviceId,
            coordinatorConversation, coordinatorAccount, coordinatorTarget, coordinatorDeviceId, deliveryId] = values;
          const item = db.coordinators.get(conversation + ":" + targetDeviceId);
          if (item && item.accountUuid === coordinatorAccount &&
              item.coordinatorDeviceId === coordinatorDeviceId && item.deliveryId === deliveryId &&
              conversation === coordinatorConversation && accountUuid === coordinatorAccount &&
              coordinatorTarget === targetDeviceId) {
            db.groupDevices.delete(conversation + ":" + accountUuid + ":" + targetDeviceId);
          }
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("DELETE FROM mls_direct_device_memberships") && sql.includes("mls_device_revocation_coordinators")) {
          const [conversation, accountUuid, targetDeviceId,
            coordinatorConversation, coordinatorAccount, coordinatorTarget, coordinatorDeviceId, deliveryId] = values;
          const item = db.coordinators.get(conversation + ":" + targetDeviceId);
          if (item && item.accountUuid === coordinatorAccount &&
              item.coordinatorDeviceId === coordinatorDeviceId && item.deliveryId === deliveryId &&
              conversation === coordinatorConversation && accountUuid === coordinatorAccount &&
              coordinatorTarget === targetDeviceId) {
            db.directDeviceMemberships.delete(conversation + ":" + accountUuid + ":" + targetDeviceId);
          }
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("DELETE FROM mls_device_rate_limits")) {
          const [accountUuid, deviceUuid, before] = values;
          for (const [key] of db.deviceRates) {
            const prefix = accountUuid + ":" + deviceUuid + ":key-package-publish:";
            if (!key.startsWith(prefix)) continue;
            const windowStart = Number(key.slice(prefix.length));
            if (windowStart < before) db.deviceRates.delete(key);
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (sql.startsWith("DELETE FROM mls_rate_limits")) {
          return { success: true, meta: { changes: 0 } };
        }
        if (sql.startsWith("DELETE FROM mls_key_packages")) {
          const [now] = values;
          for (const [id, item] of db.packages) {
            if (item.expiresAt <= now) db.packages.delete(id);
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (sql.startsWith("DELETE FROM mls_deliveries")) {
          const [conversation, now] = values;
          for (const [id, item] of db.deliveries) {
            if (item.conversationId === conversation && item.expiresAt <= now) {
              db.deliveries.delete(id);
              db.exclusions.delete(id);
              for (const key of db.receipts.keys()) {
                if (key.startsWith(id + ":")) db.receipts.delete(key);
              }
            }
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (sql.startsWith("INSERT INTO mls_key_packages")) {
          const [id, accountUuid, deviceUuid, payload, digest, signature, createdAt, expiresAt] = values;
          if (db.packages.has(id)) throw new Error("duplicate key package");
          db.packages.set(id, {
            packageId: id,
            accountUuid,
            deviceId: deviceUuid,
            payload: new Uint8Array(payload),
            digest,
            signature,
            createdAt,
            expiresAt,
            claimedBy: null,
            claimedAt: null,
            activeDevice: true,
            ownerPublicId: db.currentAccount.publicId,
            signingKeyFingerprint: db.device?.fingerprint ?? "",
            signingPublicKey: db.device?.publicKey ?? "",
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE mls_key_packages SET claimed_by_account_uuid")) {
          const [
            claimer, claimerDeviceId, claimedAt, id, now, excludedDeviceId,
            requesterAccountUuid, pendingConversation, pendingAccountUuid,
            directPendingConversation, directSourceDeviceId,
            requesterConversation, requesterAccountForMembership,
            groupConversation, requesterJoinedConversation, requesterJoinedAccount, requesterJoinedDevice,
            ownerConversation,
          ] = values;
          const item = db.packages.get(id);
          const pending = db.groupPendingInvites.get(pendingConversation) ??
            db.groupPendingInvites.get(pendingAccountUuid);
          const directPending = db.directDevicePendingInvites.get(directPendingConversation);
          const groupRequiresJoinedSource = db.groupConversations.has(groupConversation);
          const sourceDeviceJoined = db.groupDevices.has(
            requesterJoinedConversation + ":" + requesterJoinedAccount + ":" + requesterJoinedDevice,
          );
          const directSourceJoined = db.directDeviceMemberships.has(
            directPendingConversation + ":" + requesterAccountUuid + ":" + directSourceDeviceId,
          );
          const groupSameAccountJoinAllowed =
            pending?.accountUuid === pendingAccountUuid && pending.deviceId === null &&
            !db.groupDevices.has(pendingConversation + ":" + pendingAccountUuid + ":" + item?.deviceId);
          const directSameAccountJoinAllowed =
            directPending?.accountUuid === requesterAccountUuid &&
            directPending.deviceId === item?.deviceId &&
            directPending.sourceDeviceId === directSourceDeviceId &&
            directSourceJoined;
          const canClaim = item &&
            item.claimedAt === null &&
            item.expiresAt > now &&
            item.deviceId !== excludedDeviceId &&
            item.deviceId !== claimerDeviceId &&
            (item.accountUuid !== requesterAccountUuid ||
              groupSameAccountJoinAllowed ||
              directSameAccountJoinAllowed) &&
            requesterAccountForMembership === claimer &&
            ownerConversation === requesterConversation &&
            db.members.has(requesterConversation + ":" + requesterAccountForMembership) &&
            db.members.has(ownerConversation + ":" + item.accountUuid) &&
            (!groupRequiresJoinedSource || sourceDeviceJoined) &&
            item.activeDevice;
          if (!canClaim) return { success: true, meta: { changes: 0 } };
          item.claimedBy = claimer;
          item.claimedByDeviceId = claimerDeviceId;
          item.claimedAt = claimedAt;
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT INTO mls_direct_device_pending_invites")) {
          const [conversation, accountUuid, deviceUuid, createdAt, sourceConversation, sourceAccountUuid, sourceDeviceId] = values;
          if (!db.directDeviceMemberships.has(
            sourceConversation + ":" + sourceAccountUuid + ":" + sourceDeviceId,
          )) return { success: true, meta: { changes: 0 } };
          const existing = db.directDevicePendingInvites.get(conversation);
          if (existing) return { success: true, meta: { changes: 0 } };
          db.directDevicePendingInvites.set(conversation, {
            conversationId: conversation,
            accountUuid,
            deviceId: deviceUuid,
            createdAt,
            sourceDeviceId: null,
            keyPackageId: null,
            commitDeliveryId: null,
            welcomeDeliveryId: null,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE mls_direct_device_pending_invites") &&
            sql.includes("SET source_device_uuid = ?")) {
          const [sourceDeviceId, keyPackageId, commitDeliveryId, conversation,
            accountUuid, deviceUuid] = values;
          const pending = db.directDevicePendingInvites.get(conversation);
          const pkg = db.packages.get(keyPackageId);
          const delivery = db.deliveries.get(commitDeliveryId);
          const exclusion = db.exclusions.get(commitDeliveryId);
          if (!pending || pending.accountUuid !== accountUuid || pending.deviceId !== deviceUuid ||
              pending.sourceDeviceId !== null || pending.keyPackageId !== null ||
              pending.commitDeliveryId !== null || !pkg || pkg.accountUuid !== accountUuid ||
              pkg.deviceId !== deviceUuid || pkg.claimedBy !== db.currentAccount.accountUuid &&
                pkg.claimedBy !== delivery?.senderUuid ||
              pkg.claimedByDeviceId !== sourceDeviceId || pkg.claimedAt === null ||
              !delivery || delivery.packetType !== "commit" ||
              delivery.senderDeviceId !== sourceDeviceId ||
              !exclusion || exclusion.excludedAccountUuid !== accountUuid ||
              exclusion.excludedDeviceUuid !== deviceUuid || exclusion.keyPackageUuid !== keyPackageId) {
            return { success: true, meta: { changes: 0 } };
          }
          pending.sourceDeviceId = sourceDeviceId;
          pending.keyPackageId = keyPackageId;
          pending.commitDeliveryId = commitDeliveryId;
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT INTO mls_device_welcome_deliveries")) {
          const [deliveryId, conversation, senderUuid, senderDeviceId,
            recipientUuid, recipientDeviceId, keyPackageUuid, clientMessageId,
            payload, digest, createdAt, expiresAt] = values;
          const pending = db.directDevicePendingInvites.get(conversation);
          const commit = pending ? db.deliveries.get(pending.commitDeliveryId) : null;
          if (!pending || pending.accountUuid !== recipientUuid ||
              pending.deviceId !== recipientDeviceId || pending.sourceDeviceId !== senderDeviceId ||
              pending.keyPackageId !== keyPackageUuid || pending.commitDeliveryId === null ||
              !commit || commit.senderUuid !== senderUuid || commit.senderDeviceId !== senderDeviceId ||
              commit.packetType !== "commit" || commit.conversationId !== conversation) {
            return { success: true, meta: { changes: 0 } };
          }
          db.deviceWelcomeDeliveries.set(deliveryId, {
            deliveryId,
            conversationId: conversation,
            senderUuid,
            senderDeviceId,
            recipientUuid,
            recipientDeviceId,
            keyPackageUuid,
            clientMessageId,
            payload: new Uint8Array(payload),
            digest,
            createdAt,
            expiresAt,
            deliveredAt: null,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE mls_direct_device_pending_invites") &&
            sql.includes("SET device_welcome_delivery_uuid = ?")) {
          const [deliveryId, conversation, accountUuid, deviceUuid, sourceDeviceId,
            keyPackageId] = values;
          const pending = db.directDevicePendingInvites.get(conversation);
          const welcome = db.deviceWelcomeDeliveries.get(deliveryId);
          if (!pending || !welcome || pending.accountUuid !== accountUuid ||
              pending.deviceId !== deviceUuid || pending.sourceDeviceId !== sourceDeviceId ||
              pending.keyPackageId !== keyPackageId || pending.commitDeliveryId === null ||
              pending.welcomeDeliveryId !== null || welcome.recipientUuid !== accountUuid ||
              welcome.recipientDeviceId !== deviceUuid || welcome.senderDeviceId !== sourceDeviceId ||
              welcome.keyPackageUuid !== keyPackageId) {
            return { success: true, meta: { changes: 0 } };
          }
          pending.welcomeDeliveryId = deliveryId;
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE mls_device_welcome_deliveries SET delivered_at")) {
          const [now, deliveryId, conversation, accountUuid, deviceUuid,
            pendingConversation, pendingAccountUuid, pendingDeviceUuid] = values;
          const item = db.deviceWelcomeDeliveries.get(deliveryId);
          const pending = db.directDevicePendingInvites.get(conversation);
          if (!item || item.conversationId !== conversation ||
              item.recipientUuid !== accountUuid || item.recipientDeviceId !== deviceUuid ||
              !pending || pending.conversationId !== pendingConversation ||
              pending.accountUuid !== pendingAccountUuid || pending.deviceId !== pendingDeviceUuid ||
              pending.keyPackageId !== item.keyPackageUuid ||
              pending.sourceDeviceId !== item.senderDeviceId ||
              pending.commitDeliveryId === null || pending.welcomeDeliveryId !== deliveryId) {
            return { success: true, meta: { changes: 0 } };
          }
          item.deliveredAt ??= now;
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT OR IGNORE INTO mls_direct_device_memberships")) {
          const [joinedAt, conversation, accountUuid, deviceUuid, deliveryId] = values;
          const item = db.deviceWelcomeDeliveries.get(deliveryId);
          const pending = db.directDevicePendingInvites.get(conversation);
          if (!item || item.deliveredAt === null || !pending ||
              pending.accountUuid !== accountUuid || pending.deviceId !== deviceUuid ||
              pending.welcomeDeliveryId !== deliveryId) {
            return { success: true, meta: { changes: 0 } };
          }
          const key = conversation + ":" + accountUuid + ":" + deviceUuid;
          const added = !db.directDeviceMemberships.has(key);
          db.directDeviceMemberships.add(key);
          return { success: true, meta: { changes: added ? 1 : 0 } };
        }
        if (sql.startsWith("INSERT OR IGNORE INTO mls_device_delivery_receipts") &&
            sql.includes("INNER JOIN mls_device_welcome_deliveries welcome")) {
          return { success: true, meta: { changes: 0 } };
        }
        if (sql.startsWith("DELETE FROM mls_direct_device_pending_invites") &&
            !sql.includes("mls_device_revocation_coordinators")) {
          const [conversation, accountUuid, deviceUuid, deliveryId] = values;
          const pending = db.directDevicePendingInvites.get(conversation);
          if (pending && pending.accountUuid === accountUuid && pending.deviceId === deviceUuid &&
              pending.welcomeDeliveryId === deliveryId &&
              db.directDeviceMemberships.has(conversation + ":" + accountUuid + ":" + deviceUuid)) {
            db.directDevicePendingInvites.delete(conversation);
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (sql.startsWith("INSERT INTO mls_deliveries")) {
          const [deliveryId, conversation, sender, senderDeviceId, recipientUuid, keyPackageUuid,
            clientMessageId, packetType, payload, digest, createdAt, expiresAt] = values;
          if ([...db.deliveries.values()].some((item) =>
            item.senderUuid === sender && item.clientMessageId === clientMessageId
          )) throw new Error("duplicate idempotency key");
          if (sql.includes("FROM mls_device_revocation_coordinators coordination")) {
            const [claimConversation, claimAccount, targetDeviceId, coordinatorDeviceId] = values.slice(12);
            const item = db.coordinators.get(claimConversation + ":" + targetDeviceId);
            const coordinator = db.devices.get(coordinatorDeviceId);
            const target = db.devices.get(targetDeviceId);
            if (!item || item.accountUuid !== claimAccount ||
                item.coordinatorDeviceId !== coordinatorDeviceId || item.deliveryId !== null ||
                claimConversation !== conversation || claimAccount !== sender ||
                coordinatorDeviceId !== senderDeviceId ||
                !coordinator || !coordinator.active || coordinator.accountUuid !== sender ||
                !target || target.active || target.accountUuid !== sender) {
              return { success: true, meta: { changes: 0 } };
            }
          }
          db.deliveries.set(deliveryId, {
            deliveryId,
            conversationId: conversation,
            senderUuid: sender,
            senderDeviceId,
            recipientUuid,
            keyPackageUuid,
            clientMessageId,
            packetType,
            payload: new Uint8Array(payload),
            digest,
            createdAt,
            expiresAt,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT INTO mls_delivery_exclusions")) {
          const [deliveryId, excludedAccountUuid, excludedDeviceUuid, keyPackageUuid, createdAt] = values;
          const delivery = db.deliveries.get(deliveryId);
          const pkg = db.packages.get(keyPackageUuid);
          const targetDevice = db.devices.get(excludedDeviceUuid);
          if (!delivery || delivery.packetType !== "commit" ||
              delivery.recipientUuid !== null || delivery.keyPackageUuid !== null ||
              !pkg || pkg.accountUuid !== excludedAccountUuid || pkg.deviceId !== excludedDeviceUuid ||
              pkg.claimedBy !== delivery.senderUuid ||
              pkg.claimedByDeviceId !== delivery.senderDeviceId || pkg.claimedAt === null ||
              pkg.expiresAt <= createdAt || !pkg.activeDevice ||
              !targetDevice || !targetDevice.active || targetDevice.accountUuid !== excludedAccountUuid ||
              !db.members.has(delivery.conversationId + ":" + excludedAccountUuid)) {
            throw new Error("invalid MLS delivery exclusion");
          }
          db.exclusions.set(deliveryId, {
            excludedAccountUuid,
            excludedDeviceUuid,
            keyPackageUuid,
            createdAt,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT INTO mls_device_delivery_receipts")) {
          // A direct-chat Welcome is delivered only to the exact device whose
          // claimed KeyPackage it contains.
          if (sql.includes("FROM conversation_members member") &&
              sql.includes("AND device.device_uuid = ?")) {
            const [deliveryId, conversation, senderDeviceId, targetDeviceId] = values;
            const target = db.devices.get(targetDeviceId);
            if (target && target.active && target.deviceId !== senderDeviceId &&
                db.members.has(conversation + ":" + target.accountUuid)) {
              db.receipts.set(deliveryId + ":" + targetDeviceId, {
                deliveryId,
                accountUuid: target.accountUuid,
                deviceId: targetDeviceId,
                deliveredAt: null,
                readAt: null,
              });
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }

          // Direct-chat Commit/application receipts go only to known MLS leaves.
          if (sql.includes("FROM mls_direct_device_memberships member")) {
            const [deliveryId, conversation, senderDeviceId, excludedDeviceId, excludedDeviceIdAgain] = values;
            if (excludedDeviceId !== excludedDeviceIdAgain || !db.deliveries.has(deliveryId)) {
              return { success: true, meta: { changes: 0 } };
            }
            if (sql.includes("mls_device_revocation_coordinators")) {
              const [
                claimConversation, claimAccountUuid, targetDeviceId,
                coordinatorDeviceId, requiredDeliveryId,
              ] = values.slice(5);
              const coordinator = db.coordinators.get(claimConversation + ":" + targetDeviceId);
              if (!coordinator ||
                  coordinator.accountUuid !== claimAccountUuid ||
                  coordinator.coordinatorDeviceId !== coordinatorDeviceId ||
                  coordinator.deliveryId !== requiredDeliveryId ||
                  requiredDeliveryId !== deliveryId ||
                  claimConversation !== conversation ||
                  coordinatorDeviceId !== senderDeviceId) {
                return { success: true, meta: { changes: 0 } };
              }
            }
            let changes = 0;
            for (const device of db.devices.values()) {
              if (device.active &&
                  db.members.has(conversation + ":" + device.accountUuid) &&
                  db.directDeviceMemberships.has(
                    conversation + ":" + device.accountUuid + ":" + device.deviceId,
                  ) &&
                  device.deviceId !== senderDeviceId &&
                  (excludedDeviceId === null || device.deviceId !== excludedDeviceId)) {
                db.receipts.set(deliveryId + ":" + device.deviceId, {
                  deliveryId,
                  accountUuid: device.accountUuid,
                  deviceId: device.deviceId,
                  deliveredAt: null,
                  readAt: null,
                });
                changes += 1;
              }
            }
            return { success: true, meta: { changes } };
          }

          // A normal group Commit/application receipt is created only for
          // device rows already admitted to the MLS epoch. Account-level
          // conversation membership alone must not receive group ciphertext.
          if (sql.includes("FROM conversation_group_devices member") &&
              !sql.includes("mls_group_member_removal_coordinators")) {
            const [
              deliveryId, conversation, senderDeviceId, excludedDeviceId, excludedDeviceIdAgain,
            ] = values;
            if (excludedDeviceId !== excludedDeviceIdAgain) {
              return { success: true, meta: { changes: 0 } };
            }
            for (const device of db.devices.values()) {
              if (device.active &&
                  db.members.has(conversation + ":" + device.accountUuid) &&
                  db.groupDevices.has(conversation + ":" + device.accountUuid + ":" + device.deviceId) &&
                  device.deviceId !== senderDeviceId &&
                  (excludedDeviceId === null || device.deviceId !== excludedDeviceId)) {
                db.receipts.set(deliveryId + ":" + device.deviceId, {
                  deliveryId,
                  accountUuid: device.accountUuid,
                  deviceId: device.deviceId,
                  deliveredAt: null,
                  readAt: null,
                });
              }
            }
            return { success: true, meta: { changes: 1 } };
          }

          const [
            deliveryId, conversation, senderDeviceId, recipientDeviceId, recipientDeviceIdAgain,
            excludedDeviceId, excludedDeviceIdAgain,
          ] = values;
          if (sql.includes("mls_device_revocation_coordinators")) {
            const [claimConversation, claimAccount, targetDeviceId, coordinatorDeviceId, requiredDeliveryId] = values.slice(7);
            const item = db.coordinators.get(claimConversation + ":" + targetDeviceId);
            if (!item || item.accountUuid !== claimAccount ||
                item.coordinatorDeviceId !== coordinatorDeviceId ||
                item.deliveryId !== requiredDeliveryId || requiredDeliveryId !== deliveryId ||
                claimConversation !== conversation || coordinatorDeviceId !== senderDeviceId) {
              return { success: true, meta: { changes: 0 } };
            }
          }
          for (const device of db.devices.values()) {
            if (device.active &&
                db.members.has(conversation + ":" + device.accountUuid) &&
                device.deviceId !== senderDeviceId &&
                (recipientDeviceId === null || device.deviceId === recipientDeviceId) &&
                recipientDeviceId === recipientDeviceIdAgain &&
                (excludedDeviceId === null || device.deviceId !== excludedDeviceId) &&
                excludedDeviceId === excludedDeviceIdAgain) {
              db.receipts.set(deliveryId + ":" + device.deviceId, {
                deliveryId,
                accountUuid: device.accountUuid,
                deviceId: device.deviceId,
                deliveredAt: null,
                readAt: null,
              });
            }
          }
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE mls_device_delivery_receipts SET read_at")) {
          const [readAt, accountUuid, deviceId, conversation, senderUuid, expiresAt] = values;
          let changes = 0;
          for (const receipt of db.receipts.values()) {
            const delivery = db.deliveries.get(receipt.deliveryId);
            if (receipt.accountUuid === accountUuid && receipt.deviceId === deviceId &&
                receipt.deliveredAt !== null && receipt.readAt === null &&
                delivery && delivery.conversationId === conversation &&
                delivery.senderUuid !== senderUuid && delivery.packetType === "application" &&
                delivery.expiresAt > expiresAt) {
              receipt.readAt = readAt;
              changes += 1;
            }
          }
          return { success: true, meta: { changes } };
        }
        if (sql.startsWith("INSERT OR IGNORE INTO conversation_group_devices")) {
          if (db.failGroupDeviceInsertOnce) {
            db.failGroupDeviceInsertOnce = false;
            throw new Error("simulated group join transaction failure");
          }
          const [joinedAt, conversation, accountUuid, deviceId, deliveryId] = values;
          const pending = db.groupPendingInvites.get(accountUuid) ??
            db.groupPendingInvites.get(conversation + ":" + accountUuid);
          const receipt = db.receipts.get(deliveryId + ":" + deviceId);
          if (pending && pending.conversationId === conversation &&
              pending.accountUuid === accountUuid && pending.deviceId === deviceId &&
              pending.welcomeDeliveryId === deliveryId && receipt &&
              receipt.accountUuid === accountUuid && receipt.deliveredAt !== null) {
            db.groupDevices.add(conversation + ":" + accountUuid + ":" + deviceId);
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (sql.startsWith("DELETE FROM conversation_group_pending_invites")) {
          const [conversation, accountUuid, deviceId, deliveryId] = values;
          const key = db.groupPendingInvites.has(accountUuid)
            ? accountUuid : conversation + ":" + accountUuid;
          const pending = db.groupPendingInvites.get(key);
          if (pending && pending.conversationId === conversation &&
              pending.deviceId === deviceId && pending.welcomeDeliveryId === deliveryId &&
              db.groupDevices.has(conversation + ":" + accountUuid + ":" + deviceId)) {
            db.groupPendingInvites.delete(key);
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        }
        if (sql.startsWith("UPDATE mls_device_delivery_receipts SET delivered_at")) {
          const [now, deliveryId, accountUuid, deviceId, conversation, expiresAt] = values;
          const delivery = db.deliveries.get(deliveryId);
          const receipt = db.receipts.get(deliveryId + ":" + deviceId);
          const groupWelcomeGuard = sql.includes("pending.welcome_delivery_uuid = d.delivery_uuid");
          if (delivery && receipt && receipt.accountUuid === accountUuid &&
              delivery.conversationId === conversation && delivery.expiresAt > expiresAt) {
            if (groupWelcomeGuard && delivery.packetType === "welcome") {
              const pending = [...db.groupPendingInvites.values()].some((item) =>
                item.conversationId === conversation &&
                item.accountUuid === accountUuid &&
                item.deviceId === deviceId &&
                item.welcomeDeliveryId === deliveryId
              );
              const alreadyJoined = db.groupDevices.has(conversation + ":" + accountUuid + ":" + deviceId);
              if (!pending && !alreadyJoined) return { success: true, meta: { changes: 0 } };
            }
            const wasDelivered = receipt.deliveredAt !== null;
            receipt.deliveredAt ??= now;
            if (!wasDelivered && !db.groupConversations.has(conversation)) {
              // Mirror migration 0032: ACKing a direct MLS delivery records
              // this exact registered device as an admitted MLS leaf.
              db.directDeviceMemberships.add(
                conversation + ":" + accountUuid + ":" + deviceId,
              );
            }
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        }
        throw new Error("Unexpected SQL in test database: " + sql);
      },
    };
  }

  async batch(statements) {
    // D1.batch is atomic. Mirror rollback semantics for the transport route tests.
    const snapshot = {
      receipts: structuredClone(this.receipts),
      groupDevices: structuredClone(this.groupDevices),
      groupPendingInvites: structuredClone(this.groupPendingInvites),
      directDeviceMemberships: structuredClone(this.directDeviceMemberships),
      directDevicePendingInvites: structuredClone(this.directDevicePendingInvites),
      deviceWelcomeDeliveries: structuredClone(this.deviceWelcomeDeliveries),
      deliveries: structuredClone(this.deliveries),
      exclusions: structuredClone(this.exclusions),
    };
    const result = [];
    try {
      for (const statement of statements) result.push(await statement.run());
      return result;
    } catch (error) {
      this.receipts = snapshot.receipts;
      this.groupDevices = snapshot.groupDevices;
      this.groupPendingInvites = snapshot.groupPendingInvites;
      this.directDeviceMemberships = snapshot.directDeviceMemberships;
      this.directDevicePendingInvites = snapshot.directDevicePendingInvites;
      this.deviceWelcomeDeliveries = snapshot.deviceWelcomeDeliveries;
      this.deliveries = snapshot.deliveries;
      this.exclusions = snapshot.exclusions;
      throw error;
    }
  }
}

async function makeDevice() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKeyBytes = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateKey = pair.privateKey;
  const publicKey = Buffer.from(publicKeyBytes).toString("base64url");
  return { privateKey, publicKey };
}

async function attestationFor(
  privateKey,
  rawPayload,
  attestedDeviceId = deviceId,
  attestedPackageId = packageId,
) {
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", rawPayload)).toString("base64url");
  const payload = encoder.encode([
    "SKY-MLS-KEYPACKAGE-ATTESTATION-v1",
    account.publicId,
    attestedDeviceId,
    attestedPackageId,
    digest,
  ].join("\n"));
  const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, payload));
  return { digest, signature: Buffer.from(signature).toString("base64url") };
}

test("revoked-device MLS coordinator elects one sender and accepts exactly one Remove Commit", async () => {
  const db = new MemoryTransportDb();
  const coordinatorA = await makeRegisteredTestDevice(account, deviceId);
  const coordinatorB = await makeRegisteredTestDevice(
    account,
    "123e4567-e89b-42d3-a456-426614174010",
  );
  const target = await makeRegisteredTestDevice(
    account,
    "123e4567-e89b-42d3-a456-426614174011",
  );
  target.device.active = false;
  activateTestDevice(db, account, coordinatorA);
  db.devices.set(coordinatorB.device.deviceId, coordinatorB.device);
  db.devices.set(target.device.deviceId, target.device);
  db.directDeviceMemberships.add(conversationId + ":" + account.accountUuid + ":" + coordinatorA.device.deviceId);
  db.directDeviceMemberships.add(conversationId + ":" + account.accountUuid + ":" + coordinatorB.device.deviceId);
  db.directDeviceMemberships.add(conversationId + ":" + account.accountUuid + ":" + target.device.deviceId);
  db.directDevicePendingInvites.set(conversationId, {
    conversationId,
    accountUuid: account.accountUuid,
    deviceId: target.device.deviceId,
    sourceDeviceId: coordinatorA.device.deviceId,
    keyPackageId: packageId,
    commitDeliveryId: "stale-remove-me",
    welcomeDeliveryId: "stale-welcome",
    createdAt: Date.now(),
  });

  const claimPath = `${CONVERSATION_PREFIX}${conversationId}/mls/device-revocations/${target.device.deviceId}/claim`;
  const claim = async (record) => {
    activateTestDevice(db, account, record);
    const request = await makeSignedDeviceRequest(claimPath, record.session, { method: "POST" });
    return handleMlsTransportRequest(request, new URL(request.url), { DB: db });
  };

  try {
    const firstClaim = await claim(coordinatorA);
    assert.equal(firstClaim.status, 200);
    assert.equal((await firstClaim.json()).status, "claimed");
    assert.equal(db.directDevicePendingInvites.has(conversationId), false,
      "Revoking a lost install must cancel its unaccepted direct Welcome so a replacement can request one.");

    const competingClaim = await claim(coordinatorB);
    assert.equal(competingClaim.status, 200);
    assert.equal((await competingClaim.json()).status, "owned_elsewhere");

    const path = `${CONVERSATION_PREFIX}${conversationId}/mls/deliveries`;
    const payload = Uint8Array.from([0x91, 0x22, 0x37, 0x44]);
    const clientMessageId = "revocation-remove-commit-0001";
    const send = async (record, body = payload, id = clientMessageId) => {
      activateTestDevice(db, account, record);
      return makeSignedDeviceRequest(path, record.session, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-SKY-MLS-Type": "commit",
          "Idempotency-Key": id,
          "X-SKY-MLS-Revocation-Target-ID": target.device.deviceId,
        },
        body,
      });
    };

    const blockedRequest = await send(coordinatorB);
    const blocked = await handleMlsTransportRequest(
      blockedRequest, new URL(blockedRequest.url), { DB: db },
    );
    assert.equal(blocked.status, 409);
    assert.equal((await blocked.json()).error, "device_revocation_coordinator_required");
    assert.equal(db.deliveries.size, 0);
    assert.equal(db.receipts.size, 0);

    const acceptedRequest = await send(coordinatorA);
    const accepted = await handleMlsTransportRequest(
      acceptedRequest, new URL(acceptedRequest.url), { DB: db },
    );
    assert.equal(accepted.status, 201);
    const acceptedBody = await accepted.json();
    assert.equal(db.deliveries.size, 1);
    assert.equal(db.coordinators.get(conversationId + ":" + target.device.deviceId).deliveryId, acceptedBody.deliveryId);
    assert.equal(db.receipts.has(acceptedBody.deliveryId + ":" + coordinatorB.device.deviceId), true);
    assert.equal(db.receipts.has(acceptedBody.deliveryId + ":" + target.device.deviceId), false);
    assert.equal(db.directDeviceMemberships.has(
      conversationId + ":" + account.accountUuid + ":" + target.device.deviceId,
    ), false, "A committed Remove must remove the revoked device from direct MLS membership.");

    const repeatedRequest = await send(coordinatorA);
    const repeated = await handleMlsTransportRequest(
      repeatedRequest, new URL(repeatedRequest.url), { DB: db },
    );
    assert.equal(repeated.status, 200);
    assert.equal((await repeated.json()).duplicate, true);
    assert.equal(db.deliveries.size, 1);

    const competingCommitRequest = await send(
      coordinatorA,
      Uint8Array.from([0x12, 0x23, 0x34, 0x45]),
      "revocation-remove-commit-0002",
    );
    const competingCommit = await handleMlsTransportRequest(
      competingCommitRequest, new URL(competingCommitRequest.url), { DB: db },
    );
    assert.equal(competingCommit.status, 409);
    assert.equal(db.deliveries.size, 1);

    const committedClaim = await claim(coordinatorB);
    assert.equal(committedClaim.status, 200);
    assert.equal((await committedClaim.json()).status, "committed");
  } finally {
    coordinatorA.session.signatureKeyPair.signKey.fill(0);
    coordinatorB.session.signatureKeyPair.signKey.fill(0);
    target.session.signatureKeyPair.signKey.fill(0);
  }
});

test("a revoked target can cancel its own pending group Welcome without disturbing other epoch changes", async () => {
  const db = new MemoryTransportDb();
  db.groupSchemaAvailable = true;
  const groupConversationId = "123e4567-e89b-42d3-a456-426614174030";
  db.groupConversations.add(groupConversationId);
  db.members.add(groupConversationId + ":" + account.accountUuid);

  const coordinator = await makeRegisteredTestDevice(account, "123e4567-e89b-42d3-a456-426614174031");
  const target = await makeRegisteredTestDevice(account, "123e4567-e89b-42d3-a456-426614174032");
  target.device.active = false;
  activateTestDevice(db, account, coordinator);
  db.devices.set(target.device.deviceId, target.device);
  db.groupDevices.add(groupConversationId + ":" + account.accountUuid + ":" + coordinator.device.deviceId);
  db.groupPendingInvites.set(groupConversationId, {
    conversationId: groupConversationId,
    accountUuid: account.accountUuid,
    deviceId: target.device.deviceId,
    keyPackageId: packageId,
    commitDeliveryId: "stale-group-commit",
    welcomeDeliveryId: "stale-group-welcome",
    createdAt: Date.now(),
  });

  const claimPath = `${CONVERSATION_PREFIX}${groupConversationId}/mls/device-revocations/${target.device.deviceId}/claim`;
  try {
    const request = await makeSignedDeviceRequest(claimPath, coordinator.session, { method: "POST" });
    const response = await handleMlsTransportRequest(request, new URL(request.url), { DB: db });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, "claimed");
    assert.equal(db.groupPendingInvites.has(groupConversationId), false,
      "The revoked device's unaccepted group Welcome must not block a replacement device.");
    assert.equal(
      db.coordinators.get(groupConversationId + ":" + target.device.deviceId)?.coordinatorDeviceId,
      coordinator.device.deviceId,
    );
  } finally {
    coordinator.session.signatureKeyPair.signKey.fill(0);
    target.session.signatureKeyPair.signKey.fill(0);
  }
});

test("group member removal claim is restricted to the original creator device and serializes epoch changes", async () => {
  const db = new MemoryTransportDb();
  db.groupSchemaAvailable = true;
  db.groupConversations.add(conversationId);

  const ownerDevice = await makeRegisteredTestDevice(account, deviceId);
  const siblingCreatorDevice = await makeRegisteredTestDevice(
    account,
    "123e4567-e89b-42d3-a456-426614174010",
  );
  const targetAccount = {
    accountUuid: "recipient-uuid",
    publicId: "987654321",
    displayName: "Target",
  };
  const targetDevice = await makeRegisteredTestDevice(
    targetAccount,
    "123e4567-e89b-42d3-a456-426614174011",
  );
  const secondTargetAccount = {
    accountUuid: "third-account-uuid",
    publicId: "222222222",
    displayName: "Second target",
  };
  const secondTargetDevice = await makeRegisteredTestDevice(
    secondTargetAccount,
    "123e4567-e89b-42d3-a456-426614174012",
  );

  db.groupCreators.set(conversationId, account.accountUuid);
  db.groupCreatorDevices.set(conversationId, ownerDevice.device.deviceId);
  db.groupDevices.add(conversationId + ":" + account.accountUuid + ":" + ownerDevice.device.deviceId);
  db.groupDevices.add(conversationId + ":" + targetAccount.accountUuid + ":" + targetDevice.device.deviceId);
  db.groupDevices.add(conversationId + ":" + secondTargetAccount.accountUuid + ":" + secondTargetDevice.device.deviceId);
  db.members.add(conversationId + ":" + secondTargetAccount.accountUuid);
  db.publicIds.set(secondTargetAccount.publicId, secondTargetAccount.accountUuid);
  db.devices.set(siblingCreatorDevice.device.deviceId, siblingCreatorDevice.device);
  db.devices.set(targetDevice.device.deviceId, targetDevice.device);
  db.devices.set(secondTargetDevice.device.deviceId, secondTargetDevice.device);

  const createApiFor = (record) => createMlsTransportApi(async (input, init = {}) => {
    activateTestDevice(db, account, record);
    const url = new URL(String(input), "https://sky.test");
    const headers = new Headers(init.headers);
    headers.set("Origin", "https://sky.test");
    headers.set("Cookie", `__Host-sky_session=${"s".repeat(43)}`);
    const request = new Request(url, {
      method: init.method ?? "GET",
      headers,
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    return handleMlsTransportRequest(request, url, { DB: db });
  }, record.session);

  try {
    const siblingApi = createApiFor(siblingCreatorDevice);
    await assert.rejects(
      () => siblingApi.claimGroupMemberRemoval(conversationId, targetAccount.publicId),
      /group_creator_device_required/u,
    );
    assert.equal(db.groupMemberRemovalCoordinators.size, 0);

    const ownerApi = createApiFor(ownerDevice);
    const creatorBody = await ownerApi.claimGroupMemberRemoval(
      conversationId, targetAccount.publicId,
    );
    assert.equal(creatorBody.status, "claimed");
    assert.equal(creatorBody.conversationId, conversationId);
    assert.equal(creatorBody.memberPublicId, targetAccount.publicId);
    assert.equal(creatorBody.targetDeviceId, targetDevice.device.deviceId);

    const duplicateClaim = await ownerApi.claimGroupMemberRemoval(
      conversationId, targetAccount.publicId,
    );
    assert.equal(duplicateClaim.status, "claimed");
    assert.equal(duplicateClaim.targetDeviceId, targetDevice.device.deviceId);
    assert.equal(db.groupMemberRemovalCoordinators.size, 1);

    await assert.rejects(
      () => ownerApi.claimGroupMemberRemoval(conversationId, secondTargetAccount.publicId),
      /group_operation_pending/u,
    );
    assert.equal(db.groupMemberRemovalCoordinators.size, 1);
  } finally {
    ownerDevice.session.signatureKeyPair.signKey.fill(0);
    siblingCreatorDevice.session.signatureKeyPair.signKey.fill(0);
    targetDevice.session.signatureKeyPair.signKey.fill(0);
    secondTargetDevice.session.signatureKeyPair.signKey.fill(0);
  }
});

test("a registered device can count only its own unclaimed, unexpired MLS KeyPackages", async () => {
  const db = new MemoryTransportDb();
  const ownerDevice = await makeRegisteredTestDevice(account, deviceId);
  activateTestDevice(db, account, ownerDevice);
  const now = Date.now();
  db.packages.set("available-1", {
    accountUuid: account.accountUuid, deviceId, claimedAt: null, expiresAt: now + 60_000,
  });
  db.packages.set("claimed-1", {
    accountUuid: account.accountUuid, deviceId, claimedAt: now - 1, expiresAt: now + 60_000,
  });
  db.packages.set("expired-1", {
    accountUuid: account.accountUuid, deviceId, claimedAt: null, expiresAt: now - 1,
  });
  db.packages.set("other-device", {
    accountUuid: account.accountUuid, deviceId: "123e4567-e89b-42d3-a456-426614174099",
    claimedAt: null, expiresAt: now + 60_000,
  });

  const request = makeRequest(KEY_PACKAGE_PATH, {
    headers: { "X-SKY-Device-ID": deviceId },
  });
  const response = await handleMlsTransportRequest(
    request, new URL(request.url), { DB: db },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { availableCount: 1 });
});

test("KeyPackage publishing requires an active registered device and a valid Ed25519 attestation", async () => {
  const db = new MemoryTransportDb();
  const signing = await makeDevice();
  db.device = {
    deviceId,
    accountUuid: account.accountUuid,
    publicKey: signing.publicKey,
    active: true,
  };
  const payload = Uint8Array.from([1, 2, 3, 4, 5]);
  const signed = await attestationFor(signing.privateKey, payload);
  const headers = {
    "Content-Type": "application/octet-stream",
    "X-SKY-Package-ID": packageId,
    "X-SKY-Device-ID": deviceId,
    "X-SKY-Attestation": signed.signature,
  };
  const request = makeRequest("/api/v1/mls/key-packages", {
    method: "POST",
    headers,
    body: payload,
  });
  const response = await handleMlsTransportRequest(
    request,
    new URL(request.url),
    { DB: db },
  );

  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.packageId, packageId);
  assert.equal(result.digest, signed.digest);
  assert.equal(db.packages.size, 1);
  assert.deepEqual(db.packages.get(packageId).payload, payload);

  const invalidHeaders = {
    ...headers,
    "X-SKY-Package-ID": "123e4567-e89b-42d3-a456-426614174099",
    "X-SKY-Attestation": Buffer.alloc(64).toString("base64url"),
  };
  const invalidRequest = makeRequest("/api/v1/mls/key-packages", {
    method: "POST",
    headers: invalidHeaders,
    body: payload,
  });
  const invalidResponse = await handleMlsTransportRequest(
    invalidRequest,
    new URL(invalidRequest.url),
    { DB: db },
  );
  assert.equal(invalidResponse.status, 401);
  assert.equal(db.packages.size, 1);

  const repeatedRequest = makeRequest("/api/v1/mls/key-packages", {
    method: "POST",
    headers,
    body: payload,
  });
  const repeatedResponse = await handleMlsTransportRequest(
    repeatedRequest,
    new URL(repeatedRequest.url),
    { DB: db },
  );
  assert.equal(repeatedResponse.status, 200);
  const repeated = await repeatedResponse.json();
  assert.equal(repeated.duplicate, true);
  assert.equal(repeated.packageId, packageId);
  assert.equal(repeated.digest, signed.digest);
  assert.equal(db.packages.size, 1, "an exact retry must not create another package");

  const changedPayload = Uint8Array.from([5, 4, 3, 2, 1]);
  const changedSignature = await attestationFor(signing.privateKey, changedPayload);
  const changedRequest = makeRequest("/api/v1/mls/key-packages", {
    method: "POST",
    headers: { ...headers, "X-SKY-Attestation": changedSignature.signature },
    body: changedPayload,
  });
  const changedResponse = await handleMlsTransportRequest(
    changedRequest,
    new URL(changedRequest.url),
    { DB: db },
  );
  assert.equal(changedResponse.status, 409);
  assert.deepEqual(db.packages.get(packageId).payload, payload);
});

test("publishing a direct-chat KeyPackage notifies the other active conversation member", async () => {
  const db = new MemoryTransportDb();
  const peerAccount = {
    accountUuid: "recipient-uuid",
    publicId: "987654321",
    displayName: "Peer",
  };
  const senderDeviceId = deviceId;
  const peerDeviceId = "123e4567-e89b-42d3-a456-426614174003";
  const peerDevice = await makeRegisteredTestDevice(peerAccount, peerDeviceId);
  const signing = await makeDevice();
  db.currentAccount = account;
  db.device = {
    deviceId: senderDeviceId,
    accountUuid: account.accountUuid,
    publicKey: signing.publicKey,
    active: true,
  };
  db.devices.set(peerDeviceId, peerDevice.device);
  db.liveSessions.set(peerDeviceId, Date.now() + 60_000);

  const notifications = [];
  const env = {
    DB: db,
    LIVE_EVENTS: {
      idFromName: (name) => name,
      get: (name) => ({
        async fetch(request) {
          notifications.push({ room: name, event: await request.json() });
          return Response.json({ ok: true, delivered: 1 });
        },
      }),
    },
  };
  const payload = Uint8Array.from([9, 8, 7, 6]);
  const signed = await attestationFor(signing.privateKey, payload);
  const request = makeRequest("/api/v1/mls/key-packages", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-SKY-Package-ID": packageId,
      "X-SKY-Device-ID": senderDeviceId,
      "X-SKY-Attestation": signed.signature,
    },
    body: payload,
  });

  try {
    const response = await handleMlsTransportRequest(request, new URL(request.url), env);
    assert.equal(response.status, 201);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].room, peerAccount.accountUuid + ":" + peerDeviceId);
    assert.deepEqual(
      { ...notifications[0].event, createdAt: 0 },
      { type: "conversation.changed", conversationId, createdAt: 0 },
    );
    assert.ok(notifications[0].event.createdAt > 0);
  } finally {
    // WebCrypto CryptoKey objects are non-exportable handles, not byte arrays;
    // they are released with the test scope and cannot be zero-filled directly.
    peerDevice.session.dispose();
  }
});

test("publishing a same-account group rejoin KeyPackage wakes the already-joined sibling device", async () => {
  const db = new MemoryTransportDb();
  const creatorAccount = {
    accountUuid: "group-creator-account",
    publicId: "555444333",
    displayName: "Group creator",
  };
  const siblingDeviceId = "623e4567-e89b-42d3-a456-426614174103";
  const creatorDeviceId = "623e4567-e89b-42d3-a456-426614174104";
  const sibling = await makeRegisteredTestDevice(account, siblingDeviceId);
  const creator = await makeRegisteredTestDevice(creatorAccount, creatorDeviceId);
  const signing = await makeDevice();
  const notifications = [];
  db.currentAccount = { ...account, deviceId };
  db.device = {
    deviceId,
    accountUuid: account.accountUuid,
    publicKey: signing.publicKey,
    active: true,
  };
  db.devices.set(deviceId, db.device);
  db.devices.set(siblingDeviceId, sibling.device);
  db.devices.set(creatorDeviceId, creator.device);
  db.liveSessions.set(siblingDeviceId, Date.now() + 60_000);
  db.liveSessions.set(creatorDeviceId, Date.now() + 60_000);
  db.groupSchemaAvailable = true;
  db.groupConversations.add(conversationId);
  db.members.add(conversationId + ":" + creatorAccount.accountUuid);
  db.groupCreators.set(conversationId, creatorAccount.accountUuid);
  db.groupCreatorDevices.set(conversationId, creatorDeviceId);
  db.groupDevices.add(conversationId + ":" + account.accountUuid + ":" + siblingDeviceId);
  db.groupPendingInvites.set(conversationId, {
    conversationId,
    accountUuid: account.accountUuid,
    deviceId: null,
  });

  const env = {
    DB: db,
    LIVE_EVENTS: {
      idFromName: (name) => name,
      get: (name) => ({
        async fetch(request) {
          notifications.push({ room: name, event: await request.json() });
          return Response.json({ ok: true, delivered: 1 });
        },
      }),
    },
  };
  const payload = Uint8Array.from([1, 3, 5, 7, 9]);
  const signed = await attestationFor(signing.privateKey, payload);
  const request = makeRequest("/api/v1/mls/key-packages", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-SKY-Package-ID": packageId,
      "X-SKY-Device-ID": deviceId,
      "X-SKY-Attestation": signed.signature,
    },
    body: payload,
  });

  try {
    const response = await handleMlsTransportRequest(request, new URL(request.url), env);
    assert.equal(response.status, 201);
    assert.deepEqual(
      notifications.map((item) => item.room).sort(),
      [
        creatorAccount.accountUuid + ":" + creatorDeviceId,
        account.accountUuid + ":" + siblingDeviceId,
      ].sort(),
      "both the group creator and the already-joined sibling device must be woken",
    );
    for (const item of notifications) {
      assert.deepEqual(
        { ...item.event, createdAt: 0 },
        { type: "conversation.changed", conversationId, createdAt: 0 },
      );
      assert.ok(item.event.createdAt > 0);
    }
  } finally {
    sibling.session.dispose();
    creator.session.dispose();
  }
});

test("a stale unadvanced direct-device invite can be safely retargeted to a new device", () => {
  const base = {
    pendingAccountUuid: account.accountUuid,
    pendingDeviceId: "623e4567-e89b-42d3-a456-426614174103",
    pendingCreatedAt: 1_000,
    pendingSourceDeviceId: null,
    pendingKeyPackageId: null,
    pendingCommitDeliveryId: null,
    pendingWelcomeDeliveryId: null,
    requesterAccountUuid: account.accountUuid,
    requesterDeviceId: "623e4567-e89b-42d3-a456-426614174104",
    requesterHasFreshKeyPackage: true,
    now: 62_000,
  };
  assert.equal(canRetargetUnadvancedDirectDeviceInvite(base), true);
  assert.equal(canRetargetUnadvancedDirectDeviceInvite({ ...base, now: 61_000 }), true);
  assert.equal(canRetargetUnadvancedDirectDeviceInvite({ ...base, now: 60_999 }), false);
  // A package claim alone does not advance the server MLS epoch. Until the
  // source device submits its Commit, an abandoned claim may be retargeted.
  assert.equal(canRetargetUnadvancedDirectDeviceInvite(base), true);
  assert.equal(canRetargetUnadvancedDirectDeviceInvite({
    ...base, pendingCommitDeliveryId: "123e4567-e89b-42d3-a456-426614174099",
  }), false);
  assert.equal(canRetargetUnadvancedDirectDeviceInvite({
    ...base, pendingSourceDeviceId: "623e4567-e89b-42d3-a456-426614174105",
  }), false);
  assert.equal(canRetargetUnadvancedDirectDeviceInvite({
    ...base, requesterHasFreshKeyPackage: false,
  }), false);
  assert.equal(canRetargetUnadvancedDirectDeviceInvite({
    ...base, requesterAccountUuid: "different-account",
  }), false);
});

test("a retried pending direct-device join wakes the source sibling again", async () => {
  const db = new MemoryTransportDb();
  const source = await makeRegisteredTestDevice(
    account,
    "723e4567-e89b-42d3-a456-426614174211",
  );
  const requester = await makeRegisteredTestDevice(
    account,
    "723e4567-e89b-42d3-a456-426614174212",
  );
  const notifications = [];
  activateTestDevice(db, account, requester);
  db.devices.set(source.device.deviceId, source.device);
  db.liveSessions.set(source.device.deviceId, Date.now() + 60_000);
  db.directDeviceMemberships.add(
    conversationId + ":" + account.accountUuid + ":" + source.device.deviceId,
  );
  db.directDevicePendingInvites.set(conversationId, {
    conversationId,
    accountUuid: account.accountUuid,
    deviceId: requester.device.deviceId,
    sourceDeviceId: null,
    keyPackageId: null,
    commitDeliveryId: null,
    welcomeDeliveryId: null,
    createdAt: Date.now() - 10_000,
  });

  const env = {
    DB: db,
    LIVE_EVENTS: {
      idFromName: (name) => name,
      get: (name) => ({
        async fetch(request) {
          notifications.push({ room: name, event: await request.json() });
          return Response.json({ ok: true, delivered: 1 });
        },
      }),
    },
  };
  const path = `${CONVERSATION_PREFIX}${conversationId}/mls/direct-device-join`;

  try {
    const request = await makeSignedDeviceRequest(path, requester.session, { method: "POST" });
    const response = await handleMlsTransportRequest(request, new URL(request.url), env);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "pending", duplicate: true });
    assert.ok(
      notifications.some((item) =>
        item.room === account.accountUuid + ":" + source.device.deviceId &&
        item.event.type === "conversation.changed" &&
        item.event.conversationId === conversationId
      ),
      "a repeated pending request must wake the sibling that can issue the targeted Welcome",
    );
  } finally {
    source.session.dispose();
    requester.session.dispose();
  }
});

test("a retried pending group-device join wakes the source sibling again", async () => {
  const db = new MemoryTransportDb();
  db.groupConversations.add(conversationId);
  db.groupSchemaAvailable = true;
  const source = await makeRegisteredTestDevice(
    account,
    "723e4567-e89b-42d3-a456-426614174221",
  );
  const requester = await makeRegisteredTestDevice(
    account,
    "723e4567-e89b-42d3-a456-426614174222",
  );
  const notifications = [];
  activateTestDevice(db, account, requester);
  db.devices.set(source.device.deviceId, source.device);
  db.liveSessions.set(source.device.deviceId, Date.now() + 60_000);
  db.groupDevices.add(
    conversationId + ":" + account.accountUuid + ":" + source.device.deviceId,
  );
  db.groupPendingInvites.set(conversationId, {
    conversationId,
    accountUuid: account.accountUuid,
    deviceId: null,
  });

  const env = {
    DB: db,
    LIVE_EVENTS: {
      idFromName: (name) => name,
      get: (name) => ({
        async fetch(request) {
          notifications.push({ room: name, event: await request.json() });
          return Response.json({ ok: true, delivered: 1 });
        },
      }),
    },
  };
  const path = `${CONVERSATION_PREFIX}${conversationId}/mls/device-join`;

  try {
    const request = await makeSignedDeviceRequest(path, requester.session, { method: "POST" });
    const response = await handleMlsTransportRequest(request, new URL(request.url), env);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, status: "pending", duplicate: true });
    assert.ok(
      notifications.some((item) =>
        item.room === account.accountUuid + ":" + source.device.deviceId &&
        item.event.type === "conversation.changed" &&
        item.event.conversationId === conversationId
      ),
      "a repeated pending request must wake the sibling that can issue the group Welcome",
    );
  } finally {
    source.session.dispose();
    requester.session.dispose();
  }
});

test("publishing a KeyPackage wakes the source device for an existing direct-device Welcome", async () => {
  const db = new MemoryTransportDb();
  const sourceDeviceId = "623e4567-e89b-42d3-a456-426614174103";
  const oldTargetDeviceId = "623e4567-e89b-42d3-a456-426614174104";
  const publishingDeviceId = "623e4567-e89b-42d3-a456-426614174105";
  const source = await makeRegisteredTestDevice(account, sourceDeviceId);
  const oldTarget = await makeRegisteredTestDevice(account, oldTargetDeviceId);
  const signing = await makeDevice();
  const notifications = [];
  db.currentAccount = { ...account, deviceId: publishingDeviceId };
  db.device = {
    deviceId: publishingDeviceId,
    accountUuid: account.accountUuid,
    publicKey: signing.publicKey,
    active: true,
  };
  db.devices.set(sourceDeviceId, source.device);
  db.devices.set(oldTargetDeviceId, oldTarget.device);
  db.devices.set(publishingDeviceId, db.device);
  db.liveSessions.set(sourceDeviceId, Date.now() + 60_000);
  db.directDeviceMemberships.add(conversationId + ":" + account.accountUuid + ":" + sourceDeviceId);
  db.directDevicePendingInvites.set(conversationId, {
    conversationId,
    accountUuid: account.accountUuid,
    deviceId: oldTargetDeviceId,
    sourceDeviceId: null,
    keyPackageId: null,
    commitDeliveryId: null,
    welcomeDeliveryId: null,
    createdAt: Date.now() - 120_000,
  });

  const env = {
    DB: db,
    LIVE_EVENTS: {
      idFromName: (name) => name,
      get: (name) => ({
        async fetch(request) {
          notifications.push({ room: name, event: await request.json() });
          return Response.json({ ok: true, delivered: 1 });
        },
      }),
    },
  };
  const payload = Uint8Array.from([2, 4, 6, 8]);
  const signed = await attestationFor(signing.privateKey, payload, publishingDeviceId, packageId);
  const request = makeRequest("/api/v1/mls/key-packages", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-SKY-Package-ID": packageId,
      "X-SKY-Device-ID": publishingDeviceId,
      "X-SKY-Attestation": signed.signature,
    },
    body: payload,
  });

  try {
    const response = await handleMlsTransportRequest(request, new URL(request.url), env);
    assert.equal(response.status, 201);
    assert.ok(
      notifications.some((item) => item.room === account.accountUuid + ":" + sourceDeviceId),
      "the already-joined sibling device must receive a conversation.changed wake-up",
    );
    assert.ok(
      notifications.every((item) => item.event.type === "conversation.changed" &&
        item.event.conversationId === conversationId),
    );
  } finally {
    source.session.dispose();
    oldTarget.session.dispose();
  }
});

test("KeyPackage and delivery endpoints enforce the 256 KiB binary body limit", async () => {
  const db = new MemoryTransportDb();
  const oversized = new Uint8Array(256 * 1024 + 1);
  const packageRequest = makeRequest("/api/v1/mls/key-packages", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-SKY-Package-ID": packageId,
      "X-SKY-Device-ID": deviceId,
      "X-SKY-Attestation": "A".repeat(86),
    },
    body: oversized,
  });
  const packageResponse = await handleMlsTransportRequest(
    packageRequest,
    new URL(packageRequest.url),
    { DB: db },
  );
  assert.equal(packageResponse.status, 413);

  const deliveryRequest = makeRequest(`${CONVERSATION_PREFIX}${conversationId}/mls/deliveries`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-SKY-MLS-Type": "application",
      "Idempotency-Key": "client-message-id-oversized",
    },
    body: oversized,
  });
  const deliveryResponse = await handleMlsTransportRequest(
    deliveryRequest,
    new URL(deliveryRequest.url),
    { DB: db },
  );
  assert.equal(deliveryResponse.status, 413);
});

const CONVERSATION_PREFIX = "/api/v1/conversations/";
const KEY_PACKAGE_PATH = "/api/v1/mls/key-packages";

// Regression: ordinary direct delivery must stay usable before group-only migration 0016.
test("MLS delivery send is idempotent and polling works before group-removal migration 0016", async () => {
  const db = new MemoryTransportDb();
  // Preview had migrations 0001-0013 applied while later group migrations
  // were still pending. Ordinary direct messages must not query migration 0016.
  db.groupMemberRemovalSchemaAvailable = false;
  const recipientAccount = { accountUuid: "recipient-uuid", publicId: "987654321", displayName: "Recipient" };
  const sender = await makeRegisteredTestDevice(account, deviceId);
  const recipient = await makeRegisteredTestDevice(recipientAccount, "123e4567-e89b-42d3-a456-426614174005");
  activateTestDevice(db, account, sender);
  activateTestDevice(db, recipientAccount, recipient);
  // This scenario covers an existing direct MLS session. The exact registered
  // devices below have already joined and may receive application ciphertext.
  db.directDeviceMemberships.add(
    conversationId + ":" + account.accountUuid + ":" + sender.device.deviceId,
  );
  db.directDeviceMemberships.add(
    conversationId + ":" + recipientAccount.accountUuid + ":" + recipient.device.deviceId,
  );
  const payload = Uint8Array.from([7, 9, 11, 13]);
  const path = `${CONVERSATION_PREFIX}${conversationId}/mls/deliveries`;
  const send = (body = payload, packetType = "application") => {
    activateTestDevice(db, account, sender);
    return makeSignedDeviceRequest(path, sender.session, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-SKY-MLS-Type": packetType,
        "Idempotency-Key": "client-message-id-0001",
      },
      body,
    });
  };

  try {
    const replayRequest = await send();
    const replayCopy = replayRequest.clone();
    const first = await handleMlsTransportRequest(replayRequest, new URL(replayRequest.url), { DB: db });
    assert.equal(first.status, 201);
    const replayed = await handleMlsTransportRequest(replayCopy, new URL(replayCopy.url), { DB: db });
    assert.equal(replayed.status, 409);
    assert.equal(await replayed.json().then(value => value.error), "device_request_replayed");
    const firstBody = await first.json();
    assert.equal(firstBody.duplicate, false);
    assert.equal(db.deliveries.size, 1);
    assert.equal(db.receipts.has(firstBody.deliveryId + ":" + sender.device.deviceId), false);
    assert.equal(db.receipts.has(firstBody.deliveryId + ":" + recipient.device.deviceId), true);

    const tamperSource = await send();
    const tamperedHeaders = Object.fromEntries(tamperSource.headers.entries());
    tamperedHeaders["x-sky-mls-type"] = "commit";
    const tamperedRequest = makeRequest(path, { method: "POST", headers: tamperedHeaders, body: payload });
    const tampered = await handleMlsTransportRequest(tamperedRequest, new URL(tamperedRequest.url), { DB: db });
    assert.equal(tampered.status, 401);
    assert.equal(await tampered.json().then(value => value.error), "invalid_device_request_signature");

    const repeatedRequest = await send();
    const repeated = await handleMlsTransportRequest(
      repeatedRequest, new URL(repeatedRequest.url), { DB: db },
    );
    assert.equal(repeated.status, 200);
    assert.equal((await repeated.json()).duplicate, true);
    assert.equal(db.deliveries.size, 1);

    const conflictRequest = await send(Uint8Array.from([99, 98, 97]));
    const conflict = await handleMlsTransportRequest(
      conflictRequest, new URL(conflictRequest.url), { DB: db },
    );
    assert.equal(conflict.status, 409);
    const wrongTypeRequest = await send(payload, "proposal");
    const wrongType = await handleMlsTransportRequest(
      wrongTypeRequest, new URL(wrongTypeRequest.url), { DB: db },
    );
    assert.equal(wrongType.status, 409);

    activateTestDevice(db, recipientAccount, recipient);
    const pollRequest = await makeSignedDeviceRequest(path + "?limit=10", recipient.session);
    const polled = await handleMlsTransportRequest(pollRequest, new URL(pollRequest.url), { DB: db });
    assert.equal(polled.status, 200);
    const pollBody = await polled.json();
    assert.equal(pollBody.deliveries.length, 1);
    assert.equal(pollBody.deliveries[0].keyPackageId, null);
    assert.deepEqual(Buffer.from(pollBody.deliveries[0].payload, "base64url"), Buffer.from(payload));

    const deliveryId = pollBody.deliveries[0].deliveryId;
    const ackRequest = await makeSignedDeviceRequest(`${path}/${deliveryId}/ack`, recipient.session, { method: "POST" });
    const ack = await handleMlsTransportRequest(ackRequest, new URL(ackRequest.url), { DB: db });
    assert.equal(ack.status, 200);
    const afterAck = await makeSignedDeviceRequest(path, recipient.session);
    const afterAckResponse = await handleMlsTransportRequest(afterAck, new URL(afterAck.url), { DB: db });
    assert.equal((await afterAckResponse.json()).deliveries.length, 0);
  } finally {
    sender.session.dispose();
    recipient.session.dispose();
  }
});

test("group Welcome receipt and device membership commit atomically and remain retryable", async () => {
  const db = new MemoryTransportDb();
  db.groupSchemaAvailable = true;
  db.groupConversations.add(conversationId);
  const recipientAccount = {
    accountUuid: "recipient-uuid",
    publicId: "987654321",
    displayName: "Recipient",
  };
  const sender = await makeRegisteredTestDevice(account, deviceId);
  const recipient = await makeRegisteredTestDevice(
    recipientAccount, "123e4567-e89b-42d3-a456-426614174006",
  );
  activateTestDevice(db, account, sender);
  db.devices.set(recipient.device.deviceId, recipient.device);
  db.members.add(conversationId + ":" + recipientAccount.accountUuid);

  const deliveryId = "323e4567-e89b-42d3-a456-426614174099";
  const now = Date.now();
  const payload = Uint8Array.from([0x92, 0x11, 0x37, 0x44]);
  db.deliveries.set(deliveryId, {
    deliveryId,
    conversationId,
    senderUuid: account.accountUuid,
    recipientUuid: recipientAccount.accountUuid,
    keyPackageUuid: packageId,
    clientMessageId: "group-welcome-atomic-ack-0001",
    packetType: "welcome",
    payload,
    digest: Buffer.from(await crypto.subtle.digest("SHA-256", payload)).toString("base64url"),
    createdAt: now,
    expiresAt: now + 60_000,
  });
  const receiptKey = deliveryId + ":" + recipient.device.deviceId;
  db.receipts.set(receiptKey, {
    deliveryId,
    accountUuid: recipientAccount.accountUuid,
    deviceId: recipient.device.deviceId,
    deliveredAt: null,
    readAt: null,
  });
  db.groupPendingInvites.set(recipientAccount.accountUuid, {
    conversationId,
    accountUuid: recipientAccount.accountUuid,
    deviceId: recipient.device.deviceId,
    keyPackageId: packageId,
    welcomeDeliveryId: deliveryId,
  });

  const deliveryPath = `${CONVERSATION_PREFIX}${conversationId}/mls/deliveries`;
  const ackPath = deliveryPath + "/" + deliveryId + "/ack";
  try {

    const orphanAccount = {
      accountUuid: "orphan-recipient-uuid",
      publicId: "112233445",
      displayName: "Uninvited recipient",
    };
    const orphanDevice = await makeRegisteredTestDevice(
      orphanAccount, "123e4567-e89b-42d3-a456-426614174097",
    );
    db.devices.set(orphanDevice.device.deviceId, orphanDevice.device);
    db.members.add(conversationId + ":" + orphanAccount.accountUuid);
    const orphanDeliveryId = "323e4567-e89b-42d3-a456-426614174098";
    db.deliveries.set(orphanDeliveryId, {
      deliveryId: orphanDeliveryId,
      conversationId,
      senderUuid: account.accountUuid,
      recipientUuid: orphanAccount.accountUuid,
      keyPackageUuid: packageId,
      clientMessageId: "group-welcome-without-pending-invite",
      packetType: "welcome",
      payload: Uint8Array.from([0x71, 0x22, 0x33]),
      digest: "A".repeat(43),
      createdAt: now,
      expiresAt: now + 60_000,
    });
    db.receipts.set(orphanDeliveryId + ":" + orphanDevice.device.deviceId, {
      deliveryId: orphanDeliveryId,
      accountUuid: orphanAccount.accountUuid,
      deviceId: orphanDevice.device.deviceId,
      deliveredAt: null,
      readAt: null,
    });
    activateTestDevice(db, orphanAccount, orphanDevice);
    const orphanAckPath = deliveryPath + "/" + orphanDeliveryId + "/ack";
    const orphanAck = await handleMlsTransportRequest(
      await makeSignedDeviceRequest(orphanAckPath, orphanDevice.session, { method: "POST" }),
      new URL("https://sky.test" + orphanAckPath),
      { DB: db },
    );
    assert.equal(orphanAck.status, 409);
    assert.equal((await orphanAck.json()).error, "group_welcome_not_pending_or_joined");
    assert.equal(db.receipts.get(orphanDeliveryId + ":" + orphanDevice.device.deviceId).deliveredAt, null);
    assert.equal(db.groupDevices.has(
      conversationId + ":" + orphanAccount.accountUuid + ":" + orphanDevice.device.deviceId,
    ), false);
    orphanDevice.session.dispose();

    activateTestDevice(db, recipientAccount, recipient);
    const firstPoll = await handleMlsTransportRequest(
      await makeSignedDeviceRequest(deliveryPath + "?limit=10", recipient.session),
      new URL("https://sky.test" + deliveryPath + "?limit=10"),
      { DB: db },
    );
    assert.equal(firstPoll.status, 200);
    assert.equal((await firstPoll.json()).deliveries.length, 1);

    // Fail after the receipt UPDATE would have run. The whole D1 batch must
    // roll it back so the recipient can poll and retry the same Welcome.
    db.failGroupDeviceInsertOnce = true;
    const failedAck = await handleMlsTransportRequest(
      await makeSignedDeviceRequest(ackPath, recipient.session, { method: "POST" }),
      new URL("https://sky.test" + ackPath),
      { DB: db },
    );
    assert.equal(failedAck.status, 503);
    assert.equal(db.receipts.get(receiptKey).deliveredAt, null);
    assert.equal(db.groupDevices.has(
      conversationId + ":" + recipientAccount.accountUuid + ":" + recipient.device.deviceId,
    ), false);
    assert.equal(db.groupPendingInvites.has(recipientAccount.accountUuid), true);

    const retryPoll = await handleMlsTransportRequest(
      await makeSignedDeviceRequest(deliveryPath + "?limit=10", recipient.session),
      new URL("https://sky.test" + deliveryPath + "?limit=10"),
      { DB: db },
    );
    assert.equal(retryPoll.status, 200);
    assert.equal((await retryPoll.json()).deliveries.length, 1,
      "A failed group join must leave the exact Welcome visible for retry");

    const acceptedAck = await handleMlsTransportRequest(
      await makeSignedDeviceRequest(ackPath, recipient.session, { method: "POST" }),
      new URL("https://sky.test" + ackPath),
      { DB: db },
    );
    assert.equal(acceptedAck.status, 200);
    assert.equal((await acceptedAck.json()).groupJoined, true);
    assert.notEqual(db.receipts.get(receiptKey).deliveredAt, null);
    assert.equal(db.groupDevices.has(
      conversationId + ":" + recipientAccount.accountUuid + ":" + recipient.device.deviceId,
    ), true);
    assert.equal(db.groupPendingInvites.has(recipientAccount.accountUuid), false);

    const repeatedAck = await handleMlsTransportRequest(
      await makeSignedDeviceRequest(ackPath, recipient.session, { method: "POST" }),
      new URL("https://sky.test" + ackPath),
      { DB: db },
    );
    assert.equal(repeatedAck.status, 200);
    assert.equal((await repeatedAck.json()).groupJoined, true,
      "A repeated ACK must confirm the already-joined device");
  } finally {
    sender.session.dispose();
    recipient.session.dispose();
  }
});

test("MLS Welcome deliveries require and fan out only to the intended conversation member", async () => {
  const db = new MemoryTransportDb();
  const recipientAccount = { accountUuid: "recipient-uuid", publicId: "987654321", displayName: "Recipient" };
  const sender = await makeRegisteredTestDevice(account, deviceId);
  const recipient = await makeRegisteredTestDevice(recipientAccount, "123e4567-e89b-42d3-a456-426614174006");
  activateTestDevice(db, account, sender);
  activateTestDevice(db, recipientAccount, recipient);
  const now = Date.now();
  db.packages.set(packageId, {
    packageId,
    accountUuid: recipientAccount.accountUuid,
    deviceId: recipient.device.deviceId,
    payload: Uint8Array.from([9, 8, 7]),
    digest: "a".repeat(43),
    createdAt: now - 1000,
    expiresAt: now + 60_000,
    claimedBy: account.accountUuid,
    claimedByDeviceId: sender.device.deviceId,
    claimedAt: now - 500,
    activeDevice: true,
    ownerPublicId: recipientAccount.publicId,
  });
  const payload = Uint8Array.from([1, 3, 5, 7]);
  const path = `${CONVERSATION_PREFIX}${conversationId}/mls/deliveries`;
  try {
    const missingRecipient = makeRequest(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-SKY-MLS-Type": "welcome",
        "Idempotency-Key": "welcome-message-id-0001",
      },
      body: payload,
    });
    const missing = await handleMlsTransportRequest(missingRecipient, new URL(missingRecipient.url), { DB: db });
    assert.equal(missing.status, 400);

    activateTestDevice(db, account, sender);
    const request = await makeSignedDeviceRequest(path, sender.session, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-SKY-MLS-Type": "welcome",
        "X-SKY-Recipient-ID": recipientAccount.publicId,
        "X-SKY-KeyPackage-ID": packageId,
        "Idempotency-Key": "welcome-message-id-0002",
      },
      body: payload,
    });
    const response = await handleMlsTransportRequest(request, new URL(request.url), { DB: db });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(db.receipts.has(body.deliveryId + ":" + sender.device.deviceId), false);
    assert.equal(db.receipts.has(body.deliveryId + ":" + recipient.device.deviceId), true);
    assert.equal(db.receipts.size, 1);
    assert.equal(db.deliveries.get(body.deliveryId).recipientUuid, recipientAccount.accountUuid);
    assert.equal(db.deliveries.get(body.deliveryId).keyPackageUuid, packageId);

    activateTestDevice(db, recipientAccount, recipient);
    const pollRequest = await makeSignedDeviceRequest(path, recipient.session);
    const polled = await handleMlsTransportRequest(pollRequest, new URL(pollRequest.url), { DB: db });
    assert.equal(polled.status, 200);
    const pollBody = await polled.json();
    assert.equal(pollBody.deliveries.length, 1);
    assert.equal(pollBody.deliveries[0].keyPackageId, packageId);
  } finally {
    sender.session.dispose();
    recipient.session.dispose();
  }
});


test("MLS invitation Commit excludes only the target device while still reaching other devices and existing members", async () => {
  const db = new MemoryTransportDb();
  const recipientAccount = { accountUuid: "recipient-uuid", publicId: "987654321", displayName: "Invitee" };
  const existingMember = "existing-member-uuid";
  const existingAccount = { accountUuid: existingMember, publicId: "777777777", displayName: "Existing member" };
  db.members.add(conversationId + ":" + existingMember);
  const sender = await makeRegisteredTestDevice(account, deviceId);
  const target = await makeRegisteredTestDevice(recipientAccount, "123e4567-e89b-42d3-a456-426614174007");
  const sibling = await makeRegisteredTestDevice(recipientAccount, "123e4567-e89b-42d3-a456-426614174008");
  const existing = await makeRegisteredTestDevice(existingAccount, "123e4567-e89b-42d3-a456-426614174009");
  for (const [accountData, record] of [
    [account, sender], [recipientAccount, target], [recipientAccount, sibling], [existingAccount, existing],
  ]) activateTestDevice(db, accountData, record);
  db.publicIds.set(existingAccount.publicId, existingAccount.accountUuid);
  db.directDeviceMemberships.add(conversationId + ":" + account.accountUuid + ":" + sender.device.deviceId);
  db.directDeviceMemberships.add(conversationId + ":" + recipientAccount.accountUuid + ":" + sibling.device.deviceId);
  db.directDeviceMemberships.add(conversationId + ":" + existingAccount.accountUuid + ":" + existing.device.deviceId);

  const excludedPackageId = "223e4567-e89b-42d3-a456-426614174103";
  const now = Date.now();
  db.packages.set(excludedPackageId, {
    packageId: excludedPackageId,
    accountUuid: recipientAccount.accountUuid,
    deviceId: target.device.deviceId,
    payload: Uint8Array.from([4, 5, 6]),
    digest: "k".repeat(43),
    createdAt: now - 1000,
    expiresAt: now + 60_000,
    claimedBy: account.accountUuid,
    claimedByDeviceId: sender.device.deviceId,
    claimedAt: now - 500,
    activeDevice: true,
    ownerPublicId: recipientAccount.publicId,
  });
  const path = `${CONVERSATION_PREFIX}${conversationId}/mls/deliveries`;
  const payload = Uint8Array.from([8, 6, 4, 2]);
  const send = () => {
    activateTestDevice(db, account, sender);
    return makeSignedDeviceRequest(path, sender.session, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-SKY-MLS-Type": "commit",
        "X-SKY-Exclude-Recipient-ID": recipientAccount.publicId,
        "X-SKY-KeyPackage-ID": excludedPackageId,
        "Idempotency-Key": "commit-before-welcome-0001",
      },
      body: payload,
    });
  };

  try {
    const firstRequest = await send();
    const first = await handleMlsTransportRequest(
      firstRequest, new URL(firstRequest.url), { DB: db },
    );
    assert.equal(first.status, 201);
    const body = await first.json();
    const delivery = db.deliveries.get(body.deliveryId);
    assert.equal(delivery.packetType, "commit");
    assert.equal(delivery.recipientUuid, null);
    assert.equal(delivery.keyPackageUuid, null);
    assert.deepEqual(db.exclusions.get(body.deliveryId), {
      excludedAccountUuid: recipientAccount.accountUuid,
      excludedDeviceUuid: target.device.deviceId,
      keyPackageUuid: excludedPackageId,
      createdAt: delivery.createdAt,
    });
    assert.equal(db.receipts.has(body.deliveryId + ":" + sender.device.deviceId), false);
    assert.equal(db.receipts.has(body.deliveryId + ":" + target.device.deviceId), false);
    assert.equal(db.receipts.has(body.deliveryId + ":" + sibling.device.deviceId), true,
      "another active device of the same account receives the Commit");
    assert.equal(db.receipts.has(body.deliveryId + ":" + existing.device.deviceId), true);

    db.packages.delete(excludedPackageId);
    const retryRequest = await send();
    const retry = await handleMlsTransportRequest(
      retryRequest, new URL(retryRequest.url), { DB: db },
    );
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).duplicate, true);

    activateTestDevice(db, recipientAccount, target);
    const targetPoll = await makeSignedDeviceRequest(path, target.session);
    const targetBody = await (await handleMlsTransportRequest(targetPoll, new URL(targetPoll.url), { DB: db })).json();
    assert.equal(targetBody.deliveries.length, 0);

    activateTestDevice(db, recipientAccount, sibling);
    const siblingPoll = await makeSignedDeviceRequest(path, sibling.session);
    const siblingBody = await (await handleMlsTransportRequest(siblingPoll, new URL(siblingPoll.url), { DB: db })).json();
    assert.equal(siblingBody.deliveries.length, 1);
    assert.equal(siblingBody.deliveries[0].type, "commit");

    activateTestDevice(db, existingAccount, existing);
    const existingPoll = await makeSignedDeviceRequest(path, existing.session);
    const existingBody = await (await handleMlsTransportRequest(existingPoll, new URL(existingPoll.url), { DB: db })).json();
    assert.equal(existingBody.deliveries.length, 1);
    assert.equal(existingBody.deliveries[0].type, "commit");
    assert.deepEqual(Buffer.from(existingBody.deliveries[0].payload, "base64url"), Buffer.from(payload));
  } finally {
    sender.session.dispose();
    target.session.dispose();
    sibling.session.dispose();
    existing.session.dispose();
  }
});


test("MLS Commit exclusion requires a KeyPackage already claimed from the excluded member", async () => {
  const db = new MemoryTransportDb();
  const sender = await makeRegisteredTestDevice(account, deviceId);
  activateTestDevice(db, account, sender);
  const path = `${CONVERSATION_PREFIX}${conversationId}/mls/deliveries`;
  try {
    const request = await makeSignedDeviceRequest(path, sender.session, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-SKY-MLS-Type": "commit",
        "X-SKY-Exclude-Recipient-ID": "987654321",
        "X-SKY-KeyPackage-ID": packageId,
        "Idempotency-Key": "commit-invalid-exclusion-0001",
      },
      body: Uint8Array.from([1, 2, 3]),
    });
    const response = await handleMlsTransportRequest(request, new URL(request.url), { DB: db });
    assert.equal(response.status, 404);
    assert.equal(await response.json().then((value) => value.error), "commit_exclusion_key_package_not_claimed");
    assert.equal(db.deliveries.size, 0);
  } finally {
    sender.session.dispose();
  }
});


test("MLS transport rejects cross-origin and unauthenticated requests before accessing payload data", async () => {
  const db = new MemoryTransportDb();
  const crossOrigin = makeRequest(`${CONVERSATION_PREFIX}${conversationId}/mls/deliveries`, {
    method: "POST",
    origin: "https://attacker.example",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-SKY-MLS-Type": "application",
      "Idempotency-Key": "client-message-id-0001",
    },
    body: Uint8Array.from([1]),
  });
  const rejectedOrigin = await handleMlsTransportRequest(
    crossOrigin,
    new URL(crossOrigin.url),
    { DB: db },
  );
  assert.equal(rejectedOrigin.status, 403);

  db.authenticated = false;
  const unauthenticated = makeRequest(`${CONVERSATION_PREFIX}${conversationId}/mls/deliveries`);
  const rejectedSession = await handleMlsTransportRequest(
    unauthenticated,
    new URL(unauthenticated.url),
    { DB: db },
  );
  assert.equal(rejectedSession.status, 401);
});

test("KeyPackage claim is one-time and a repeated claim is idempotent for the same recipient", async () => {
  const db = new MemoryTransportDb();
  const bytes = Uint8Array.from([5, 6, 7]);
  const now = Date.now();
  db.members.add(conversationId + ":owner-account");
  const targetDevice = {
    deviceId: "123e4567-e89b-42d3-a456-426614174099",
    accountUuid: "owner-account",
    active: true,
  };
  db.devices.set(targetDevice.deviceId, targetDevice);
  db.packages.set(packageId, {
    packageId,
    accountUuid: "owner-account",
    deviceId: targetDevice.deviceId,
    payload: bytes,
    digest: "a".repeat(43),
    createdAt: now - 1000,
    expiresAt: now + 60_000,
    claimedBy: null,
    claimedAt: null,
    activeDevice: true,
    ownerPublicId: "987654321",
  });
  const path = `${CONVERSATION_PREFIX}${conversationId}/mls/key-packages/${packageId}/claim`;
  const requester = await makeRegisteredTestDevice(account, deviceId);
  activateTestDevice(db, account, requester);
  const claim = () => makeSignedDeviceRequest(path, requester.session, { method: "POST" });
  const firstRequest = await claim();
  const first = await handleMlsTransportRequest(firstRequest, new URL(firstRequest.url), { DB: db });
  assert.equal(first.status, 200);
  const payload = await first.json();
  assert.equal(payload.keyPackage.ownerPublicId, "987654321");
  assert.deepEqual(Buffer.from(payload.keyPackage.payload, "base64url"), Buffer.from(bytes));

  const repeatedRequest = await claim();
  const repeated = await handleMlsTransportRequest(repeatedRequest, new URL(repeatedRequest.url), { DB: db });
  assert.equal(repeated.status, 200);
  requester.session.dispose();
});


test("Welcome-only polling finds an addressed sibling-device Welcome beyond a full page of old messages", async () => {
  const db = new MemoryTransportDb();
  const source = await makeRegisteredTestDevice(
    account,
    "723e4567-e89b-42d3-a456-426614174211",
  );
  const target = await makeRegisteredTestDevice(
    account,
    "723e4567-e89b-42d3-a456-426614174212",
  );
  activateTestDevice(db, account, source);
  activateTestDevice(db, account, target);
  db.devices.set(source.device.deviceId, source.device);
  db.devices.set(target.device.deviceId, target.device);
  db.liveSessions.set(source.device.deviceId, Date.now() + 60_000);
  db.liveSessions.set(target.device.deviceId, Date.now() + 60_000);
  db.directDeviceMemberships.add(
    conversationId + ":" + account.accountUuid + ":" + source.device.deviceId,
  );

  const now = Date.now();
  for (let index = 0; index < 60; index += 1) {
    const id = "223e4567-e89b-42d3-a456-" + String(426614174100 + index).padStart(12, "0");
    const payload = Uint8Array.from([1, 2, index & 0xff]);
    db.deliveries.set(id, {
      deliveryId: id,
      conversationId,
      senderUuid: account.accountUuid,
      clientMessageId: "old-application-message-" + String(index).padStart(4, "0"),
      packetType: "application",
      payload,
      digest: Buffer.from(await crypto.subtle.digest("SHA-256", payload)).toString("base64url"),
      createdAt: now - 60_000 + index,
      expiresAt: now + 60_000,
    });
    db.receipts.set(id + ":" + target.device.deviceId, {
      deliveryId: id,
      accountUuid: account.accountUuid,
      deviceId: target.device.deviceId,
      deliveredAt: null,
      readAt: null,
    });
  }

  const welcomeId = "323e4567-e89b-42d3-a456-426614174199";
  const welcomePayload = Uint8Array.from([9, 8, 7, 6]);
  const welcomeDigest = Buffer.from(
    await crypto.subtle.digest("SHA-256", welcomePayload),
  ).toString("base64url");
  db.deviceWelcomeDeliveries.set(welcomeId, {
    deliveryId: welcomeId,
    conversationId,
    senderUuid: account.accountUuid,
    senderDeviceUuid: source.device.deviceId,
    recipientUuid: account.accountUuid,
    recipientDeviceId: target.device.deviceId,
    keyPackageUuid: packageId,
    clientMessageId: "targeted-sibling-welcome-client-message-0001",
    payload: welcomePayload,
    digest: welcomeDigest,
    createdAt: now,
    expiresAt: now + 60_000,
    deliveredAt: null,
  });
  db.directDevicePendingInvites.set(conversationId, {
    conversationId,
    accountUuid: account.accountUuid,
    deviceId: target.device.deviceId,
    sourceDeviceId: source.device.deviceId,
    keyPackageId: packageId,
    commitDeliveryId: "423e4567-e89b-42d3-a456-426614174199",
    welcomeDeliveryId: welcomeId,
    createdAt: now - 10_000,
  });

  try {
    const ordinaryPath = `${CONVERSATION_PREFIX}${conversationId}/mls/deliveries?limit=50`;
    const ordinaryRequest = await makeSignedDeviceRequest(ordinaryPath, target.session);
    const ordinaryResponse = await handleMlsTransportRequest(
      ordinaryRequest, new URL(ordinaryRequest.url), { DB: db },
    );
    assert.equal(ordinaryResponse.status, 200);
    const ordinary = await ordinaryResponse.json();
    assert.equal(ordinary.deliveries.length, 50);
    assert.ok(ordinary.deliveries.every((item) => item.type === "application"));
    assert.equal(ordinary.deliveries.some((item) => item.deliveryId === welcomeId), false,
      "the ordinary first page intentionally does not contain the later targeted device Welcome");

    const welcomePath = `${CONVERSATION_PREFIX}${conversationId}/mls/deliveries?limit=50&type=welcome`;
    const welcomeRequest = await makeSignedDeviceRequest(welcomePath, target.session);
    const welcomeResponse = await handleMlsTransportRequest(
      welcomeRequest, new URL(welcomeRequest.url), { DB: db },
    );
    assert.equal(welcomeResponse.status, 200);
    const result = await welcomeResponse.json();
    assert.equal(result.deliveries.length, 1);
    assert.equal(result.deliveries[0].deliveryId, welcomeId);
    assert.equal(result.deliveries[0].type, "welcome");
    assert.equal(result.deliveries[0].keyPackageId, packageId);
    assert.equal(result.deliveries[0].senderPublicId, account.publicId);
    assert.equal(result.nextCursor, `${now}:${welcomeId}`);

    const invalidTypePath = `${CONVERSATION_PREFIX}${conversationId}/mls/deliveries?limit=50&type=unknown`;
    const invalidTypeRequest = await makeSignedDeviceRequest(invalidTypePath, target.session);
    const invalidType = await handleMlsTransportRequest(
      invalidTypeRequest, new URL(invalidTypeRequest.url), { DB: db },
    );
    assert.equal(invalidType.status, 400);
  } finally {
    source.session.dispose();
    target.session.dispose();
  }
});

test("MLS read receipts are per-device and sender aggregates count recipient accounts", async () => {
  const db = new MemoryTransportDb();
  const recipientAccount = { accountUuid: "recipient-uuid", publicId: "987654321", displayName: "Recipient" };
  const groupAccount = { accountUuid: "other-recipient-uuid", publicId: "777777777", displayName: "Group member" };
  const sender = await makeRegisteredTestDevice(account, deviceId);
  const recipient = await makeRegisteredTestDevice(recipientAccount, "123e4567-e89b-42d3-a456-426614174110");
  const sibling = await makeRegisteredTestDevice(recipientAccount, "123e4567-e89b-42d3-a456-426614174111");
  const groupMember = await makeRegisteredTestDevice(groupAccount, "123e4567-e89b-42d3-a456-426614174112");
  for (const [accountData, record] of [
    [account, sender], [recipientAccount, recipient], [recipientAccount, sibling], [groupAccount, groupMember],
  ]) activateTestDevice(db, accountData, record);
  db.members.add(conversationId + ":" + groupAccount.accountUuid);
  db.publicIds.set(groupAccount.publicId, groupAccount.accountUuid);
  const now = Date.now();
  const appId = "223e4567-e89b-42d3-a456-426614174110";
  const clientId = "323e4567-e89b-42d3-a456-426614174110";
  const commitId = "423e4567-e89b-42d3-a456-426614174110";
  db.deliveries.set(appId, {
    deliveryId: appId, conversationId, senderUuid: account.accountUuid,
    clientMessageId: clientId, packetType: "application",
    createdAt: now - 2000, expiresAt: now + 60000, payload: Uint8Array.from([1, 2, 3]),
  });
  db.deliveries.set(commitId, {
    deliveryId: commitId, conversationId, senderUuid: account.accountUuid,
    clientMessageId: "523e4567-e89b-42d3-a456-426614174110", packetType: "commit",
    createdAt: now - 1000, expiresAt: now + 60000, payload: Uint8Array.from([4, 5, 6]),
  });
  db.receipts.set(appId + ":" + recipient.device.deviceId, {
    deliveryId: appId, accountUuid: recipientAccount.accountUuid,
    deviceId: recipient.device.deviceId, deliveredAt: now - 1000, readAt: null,
  });
  db.receipts.set(appId + ":" + sibling.device.deviceId, {
    deliveryId: appId, accountUuid: recipientAccount.accountUuid,
    deviceId: sibling.device.deviceId, deliveredAt: null, readAt: null,
  });
  db.receipts.set(appId + ":" + groupMember.device.deviceId, {
    deliveryId: appId, accountUuid: groupAccount.accountUuid,
    deviceId: groupMember.device.deviceId, deliveredAt: now - 500, readAt: null,
  });
  db.receipts.set(commitId + ":" + recipient.device.deviceId, {
    deliveryId: commitId, accountUuid: recipientAccount.accountUuid,
    deviceId: recipient.device.deviceId, deliveredAt: now - 500, readAt: null,
  });
  try {
    activateTestDevice(db, recipientAccount, recipient);
    const unreadPath = "/api/v1/mls/unread-counts";
    const unreadRequest = await makeSignedDeviceRequest(unreadPath, recipient.session);
    const unreadResponse = await handleMlsTransportRequest(unreadRequest, new URL(unreadRequest.url), { DB: db });
    assert.deepEqual((await unreadResponse.json()).conversations, [{ conversationId, unreadCount: 1 }]);

    const readPath = CONVERSATION_PREFIX + conversationId + "/mls/read";
    const markRequest = await makeSignedDeviceRequest(readPath, recipient.session, { method: "POST" });
    const marked = await handleMlsTransportRequest(markRequest, new URL(markRequest.url), { DB: db });
    assert.equal(marked.status, 200);
    const markBody = await marked.json();
    assert.equal(markBody.marked, 1);
    assert.equal(typeof markBody.readAt, "number");
    assert.equal(db.receipts.get(appId + ":" + recipient.device.deviceId).readAt, markBody.readAt);
    assert.equal(db.receipts.get(appId + ":" + sibling.device.deviceId).readAt, null);
    assert.equal(db.receipts.get(appId + ":" + groupMember.device.deviceId).readAt, null);
    assert.equal(db.receipts.get(commitId + ":" + recipient.device.deviceId).readAt, null);
    const unreadAfterRead = await makeSignedDeviceRequest(unreadPath, recipient.session);
    const unreadAfterReadResponse = await handleMlsTransportRequest(unreadAfterRead, new URL(unreadAfterRead.url), { DB: db });
    assert.deepEqual((await unreadAfterReadResponse.json()).conversations, []);
    const repeated = await makeSignedDeviceRequest(readPath, recipient.session, { method: "POST" });
    const repeatedResponse = await handleMlsTransportRequest(repeated, new URL(repeated.url), { DB: db });
    assert.equal((await repeatedResponse.json()).marked, 0);

    activateTestDevice(db, account, sender);
    const receiptsPath = CONVERSATION_PREFIX + conversationId +
      "/mls/message-receipts?ids=" + encodeURIComponent(clientId);
    const query = await makeSignedDeviceRequest(receiptsPath, sender.session);
    const response = await handleMlsTransportRequest(query, new URL(query.url), { DB: db });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).receipts, [{
      clientMessageId: clientId, recipientCount: 2, deliveredCount: 2, readCount: 1,
    }]);

    const commitPath = CONVERSATION_PREFIX + conversationId +
      "/mls/message-receipts?ids=523e4567-e89b-42d3-a456-426614174110";
    const commitQuery = await makeSignedDeviceRequest(commitPath, sender.session);
    const commitResponse = await handleMlsTransportRequest(commitQuery, new URL(commitQuery.url), { DB: db });
    assert.deepEqual((await commitResponse.json()).receipts, []);
  } finally {
    sender.session.dispose();
    recipient.session.dispose();
    sibling.session.dispose();
    groupMember.session.dispose();
  }
});

test("MLS KeyPackage publication limits are scoped to each registered device", async () => {
  const db = new MemoryTransportDb();
  const sharedAccount = {
    accountUuid: "multi-device-account",
    publicId: "444555666",
    displayName: "Multi-device user",
  };
  const firstDevice = await makeRegisteredTestDevice(sharedAccount, "723e4567-e89b-42d3-a456-426614174101");
  const secondDevice = await makeRegisteredTestDevice(sharedAccount, "723e4567-e89b-42d3-a456-426614174102");

  const createApi = (record) => createMlsTransportApi(async (input, init = {}) => {
    activateTestDevice(db, sharedAccount, record);
    const url = new URL(String(input), "https://sky.test");
    const headers = new Headers(init.headers);
    headers.set("Origin", "https://sky.test");
    headers.set("Cookie", `__Host-sky_session=${"s".repeat(43)}`);
    const request = new Request(url, {
      method: init.method ?? "GET",
      headers,
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    const response = await handleMlsTransportRequest(request, url, { DB: db });
    assert.ok(response, "the Worker must route the MLS KeyPackage request");
    return response;
  }, record.session);
  const firstApi = createApi(firstDevice);
  const secondApi = createApi(secondDevice);
  const windowStart = Math.floor(Date.now() / (60 * 60 * 1000)) * (60 * 60 * 1000);
  const firstDeviceRateKey = sharedAccount.accountUuid + ":" + firstDevice.session.deviceId +
    ":key-package-publish:" + windowStart;
  const secondDeviceRateKey = sharedAccount.accountUuid + ":" + secondDevice.session.deviceId +
    ":key-package-publish:" + windowStart;
  // The retired account-wide bucket may already be full; device B must not inherit it.
  db.rates.set(sharedAccount.accountUuid + ":key-package-publish:" + windowStart, 20);
  db.deviceRates.set(firstDeviceRateKey, 20);
  let firstGenerated;
  let secondGenerated;
  try {
    firstGenerated = await createDeviceKeyPackage(firstDevice.session);
    await assert.rejects(
      () => firstApi.publishKeyPackage(crypto.randomUUID(), firstDevice.session, firstGenerated.publicPackage),
      /mls_http_429_rate_limited/u,
      "A device that exhausts its own hourly budget must be throttled",
    );

    secondGenerated = await createDeviceKeyPackage(secondDevice.session);
    const secondPackageId = crypto.randomUUID();
    const published = await secondApi.publishKeyPackage(
      secondPackageId, secondDevice.session, secondGenerated.publicPackage,
    );
    assert.equal(published.packageId, secondPackageId,
      "A second active device on the same account must retain an independent publishing budget");
    assert.equal(db.deviceRates.get(secondDeviceRateKey), 1);
    assert.equal(db.packages.size, 1);
  } finally {
    firstDevice.session.dispose();
    secondDevice.session.dispose();
  }
});

test("two authenticated device sessions publish, discover and claim a real MLS KeyPackage through the Worker HTTP handler", async () => {
  const db = new MemoryTransportDb();
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const ownerAccount = {
    accountUuid: account.accountUuid,
    publicId: account.publicId,
    displayName: "Sender",
  };
  const recipientAccount = {
    accountUuid: "recipient-uuid",
    publicId: "987654321",
    displayName: "Recipient",
  };
  const outsiderAccount = {
    accountUuid: "outsider-account",
    publicId: "555555555",
    displayName: "Outsider",
  };
  const createSession = async (accountPublicId, id) => {
    const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
    const digest = await crypto.subtle.digest("SHA-256", signatureKeyPair.publicKey);
    return {
      accountPublicId,
      deviceId: id,
      fingerprint: Buffer.from(digest).toString("base64url"),
      cipherSuite,
      signatureKeyPair,
      dispose() {
        signatureKeyPair.signKey.fill(0);
      },
    };
  };
  const sessionA = await createSession(ownerAccount.publicId, "323e4567-e89b-42d3-a456-426614174101");
  const sessionB = await createSession(recipientAccount.publicId, "323e4567-e89b-42d3-a456-426614174102");
  const deviceFor = (session, accountData) => ({
    deviceId: session.deviceId,
    accountUuid: accountData.accountUuid,
    publicKey: Buffer.from(session.signatureKeyPair.publicKey).toString("base64url"),
    fingerprint: session.fingerprint,
    active: true,
  });
  const deviceA = deviceFor(sessionA, ownerAccount);
  const deviceB = deviceFor(sessionB, recipientAccount);
  const createHttpFetch = (accountData, device) => async (input, init = {}) => {
    db.currentAccount = { ...accountData, deviceId: device?.deviceId ?? null };
    db.device = device;
    if (device) db.devices.set(device.deviceId, device);
    const url = new URL(String(input), "https://sky.test");
    const headers = new Headers(init.headers);
    headers.set("Origin", "https://sky.test");
    headers.set("Cookie", `__Host-sky_session=${"s".repeat(43)}`);
    const request = new Request(url, {
      method: init.method ?? "GET",
      headers,
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    const response = await handleMlsTransportRequest(request, url, { DB: db });
    assert.ok(response, "the Worker must route the MLS API request");
    return response;
  };
  const apiA = createMlsTransportApi(createHttpFetch(ownerAccount, deviceA), sessionA);
  const apiB = createMlsTransportApi(createHttpFetch(recipientAccount, deviceB), sessionB);
  let privatePackageB;
  try {
    const generated = await createDeviceKeyPackage(sessionB);
    privatePackageB = generated.privatePackage;
    const packageId = "423e4567-e89b-42d3-a456-426614174103";
    const published = await apiB.publishKeyPackage(packageId, sessionB, generated.publicPackage);
    assert.equal(published.packageId, packageId);
    assert.equal(db.packages.size, 1);

    // Repeated visits can leave several still-valid, older one-time packages.
    // The newest package must not be hidden behind the API's 20-row page limit.
    for (let index = 0; index < 20; index += 1) {
      const stalePackageId =
        "623e4567-e89b-42d3-a456-426614174" + String(200 + index).padStart(3, "0");
      db.packages.set(stalePackageId, {
        packageId: stalePackageId,
        accountUuid: recipientAccount.accountUuid,
        deviceId: sessionB.deviceId,
        digest: "b".repeat(43),
        signingKeyFingerprint: sessionB.fingerprint,
        signingPublicKey: Buffer.from(sessionB.signatureKeyPair.publicKey).toString("base64url"),
        createdAt: published.createdAt - 20_000 + index,
        expiresAt: published.expiresAt,
        claimedBy: null,
        claimedAt: null,
        activeDevice: true,
        ownerPublicId: recipientAccount.publicId,
      });
    }

    const available = await apiA.listKeyPackages(conversationId, 20);
    assert.equal(available.length, 20);
    assert.equal(available[0].ownerPublicId, recipientAccount.publicId);
    assert.equal(available[0].deviceId, sessionB.deviceId);
    assert.equal(available[0].packageId, packageId,
      "the latest unclaimed KeyPackage must be first, even when 20 older packages exist");
    assert.equal(available[0].digest, published.digest);

    // In a group, only the one serialized pending invitee may expose
    // KeyPackages. A package from an already joined account must stay hidden.
    const joinedGroupMemberUuid = "joined-group-member-uuid";
    const joinedGroupPackageId = "523e4567-e89b-42d3-a456-426614174103";
    db.groupSchemaAvailable = true;
    db.groupDevices.add(conversationId + ":" + ownerAccount.accountUuid + ":" + sessionA.deviceId);
    const directWithGroupSchema = await apiA.listKeyPackages(conversationId, 20);
    assert.equal(directWithGroupSchema.length, 20,
      "direct-message KeyPackage discovery must remain available after group migrations");
    db.members.add(conversationId + ":" + joinedGroupMemberUuid);
    db.groupConversations.add(conversationId);
    db.groupPendingInvites.set(conversationId, {
      accountUuid: recipientAccount.accountUuid,
      deviceId: null,
    });
    db.packages.set(joinedGroupPackageId, {
      packageId: joinedGroupPackageId,
      accountUuid: joinedGroupMemberUuid,
      deviceId: "623e4567-e89b-42d3-a456-426614174104",
      digest: "b".repeat(43),
      createdAt: Date.now() - 500,
      expiresAt: Date.now() + 60_000,
      claimedBy: null,
      claimedAt: null,
      activeDevice: true,
      ownerPublicId: "111222333",
    });
    try {
      const groupAvailable = await apiA.listKeyPackages(conversationId, 20);
      assert.equal(groupAvailable.length, 20);
      assert.equal(groupAvailable[0].ownerPublicId, recipientAccount.publicId);
      assert.equal(groupAvailable[0].packageId, packageId,
        "the newest package remains first when the group invitation schema is installed");

      db.groupPendingInvites.set(conversationId, {
        accountUuid: recipientAccount.accountUuid,
        deviceId: sessionB.deviceId,
      });
      const advancedInvitePackages = await apiA.listKeyPackages(conversationId, 20);
      assert.equal(advancedInvitePackages.length, 0,
        "once the pending invite is bound to an exact device, sibling device KeyPackages must be hidden");
    } finally {
      db.packages.delete(joinedGroupPackageId);
      db.groupPendingInvites.delete(conversationId);
      db.groupConversations.delete(conversationId);
      db.groupSchemaAvailable = false;
      db.members.delete(conversationId + ":" + joinedGroupMemberUuid);
    }

    // A group member with an older joined device signs out. Another joined
    // participant must still discover the exact new-device package and be able
    // to coordinate its Welcome without requiring the group creator's device.
    db.groupSchemaAvailable = true;
    db.groupConversations.add(conversationId);
    db.groupDevices.add(
      conversationId + ":" + recipientAccount.accountUuid + ":" + sessionB.deviceId,
    );
    db.groupPendingInvites.set(conversationId, {
      accountUuid: ownerAccount.accountUuid,
      deviceId: null,
    });
    const sessionC = await createSession(ownerAccount.publicId, "923e4567-e89b-42d3-a456-426614174103");
    const deviceC = deviceFor(sessionC, ownerAccount);
    const apiC = createMlsTransportApi(createHttpFetch(ownerAccount, deviceC), sessionC);
    const generatedC = await createDeviceKeyPackage(sessionC);
    const groupRejoinPackageId = "923e4567-e89b-42d3-a456-426614174104";
    try {
      await apiC.publishKeyPackage(groupRejoinPackageId, sessionC, generatedC.publicPackage);
      const peerGroupPackages = await apiB.listKeyPackages(conversationId, 20);
      const markedGroupRejoin = peerGroupPackages.find((item) =>
        item.packageId === groupRejoinPackageId);
      assert.ok(markedGroupRejoin, "a joined group peer must discover the rejoining member's new device");
      assert.equal(markedGroupRejoin.ownerPublicId, ownerAccount.publicId);
      assert.equal(markedGroupRejoin.groupDeviceJoinRequested, true);
    } finally {
      generatedC.privatePackage.initPrivateKey.fill(0);
      generatedC.privatePackage.hpkePrivateKey.fill(0);
      sessionC.dispose();
      db.packages.delete(groupRejoinPackageId);
      db.groupPendingInvites.delete(conversationId);
      db.groupConversations.delete(conversationId);
      db.groupDevices.delete(
        conversationId + ":" + recipientAccount.accountUuid + ":" + sessionB.deviceId,
      );
      db.groupSchemaAvailable = false;
    }

    const claimed = await apiA.claimKeyPackage(conversationId, packageId);
    assert.equal(claimed.ownerPublicId, recipientAccount.publicId);
    assert.equal(claimed.deviceId, sessionB.deviceId);
    assert.deepEqual(claimed.publicPackage, generated.publicPackage);
    assert.equal(db.packages.get(packageId).claimedBy, ownerAccount.accountUuid);

    // Lost-response retry semantics: the same authenticated recipient sees
    // the same claimed package; no new package is created or substituted.
    const repeatedClaim = await apiA.claimKeyPackage(conversationId, packageId);
    assert.equal(repeatedClaim.packageId, claimed.packageId);
    assert.deepEqual(repeatedClaim.publicPackage, claimed.publicPackage);
    assert.equal(db.packages.size, 21);

    const outsiderApi = createMlsTransportApi(createHttpFetch(outsiderAccount, null));
    await assert.rejects(
      () => outsiderApi.listKeyPackages(conversationId, 20),
      /conversation_not_found/u,
    );
  } finally {
    privatePackageB?.initPrivateKey.fill(0);
    privatePackageB?.hpkePrivateKey.fill(0);
    sessionA.dispose();
    sessionB.dispose();
  }
});




 
test("an online peer discovers the exact KeyPackage of a new direct-chat device when its sibling is offline", async () => {
  const db = new MemoryTransportDb();
  const ownerAccount = {
    accountUuid: account.accountUuid,
    publicId: account.publicId,
    displayName: "Owner",
  };
  const peerAccount = {
    accountUuid: "recipient-uuid",
    publicId: "987654321",
    displayName: "Peer",
  };
  const oldOwnerDevice = await makeRegisteredTestDevice(
    ownerAccount, "723e4567-e89b-42d3-a456-426614174301",
  );
  const peerDevice = await makeRegisteredTestDevice(
    peerAccount, "723e4567-e89b-42d3-a456-426614174302",
  );
  const newOwnerDevice = await makeRegisteredTestDevice(
    ownerAccount, "723e4567-e89b-42d3-a456-426614174303",
  );
  db.devices.set(oldOwnerDevice.device.deviceId, oldOwnerDevice.device);
  db.devices.set(peerDevice.device.deviceId, peerDevice.device);
  db.devices.set(newOwnerDevice.device.deviceId, newOwnerDevice.device);
  db.directDeviceMemberships.add(
    conversationId + ":" + ownerAccount.accountUuid + ":" + oldOwnerDevice.device.deviceId,
  );
  db.directDeviceMemberships.add(
    conversationId + ":" + peerAccount.accountUuid + ":" + peerDevice.device.deviceId,
  );
  // The pending request was created by the new device; no sender device or
  // Commit has claimed it yet. The owner's old device is intentionally offline.
  db.directDevicePendingInvites.set(conversationId, {
    conversationId,
    accountUuid: ownerAccount.accountUuid,
    deviceId: newOwnerDevice.device.deviceId,
    sourceDeviceId: null,
    keyPackageId: null,
    commitDeliveryId: null,
    welcomeDeliveryId: null,
    createdAt: Date.now() - 5_000,
  });

  const http = (accountData, device) => async (input, init = {}) => {
    db.currentAccount = { ...accountData, deviceId: device.deviceId };
    db.device = device;
    db.devices.set(device.deviceId, device);
    const url = new URL(String(input), "https://sky.test");
    const headers = new Headers(init.headers);
    headers.set("Origin", "https://sky.test");
    headers.set("Cookie", `__Host-sky_session=${"s".repeat(43)}`);
    const request = new Request(url, {
      method: init.method ?? "GET",
      headers,
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    const response = await handleMlsTransportRequest(request, url, { DB: db });
    assert.ok(response, "the Worker must route the peer device discovery request");
    return response;
  };
  const ownerApi = createMlsTransportApi(http(ownerAccount, newOwnerDevice.device), newOwnerDevice.session);
  const peerApi = createMlsTransportApi(http(peerAccount, peerDevice.device), peerDevice.session);
  let privatePackage;
  try {
    const generated = await createDeviceKeyPackage(newOwnerDevice.session);
    privatePackage = generated.privatePackage;
    const published = await ownerApi.publishKeyPackage(
      "823e4567-e89b-42d3-a456-426614174304",
      newOwnerDevice.session,
      generated.publicPackage,
    );
    assert.equal(published.digest.length, 43);

    const discovered = await peerApi.listKeyPackages(conversationId, 20);
    const exactTarget = discovered.find((item) =>
      item.deviceId === newOwnerDevice.device.deviceId);
    assert.ok(exactTarget, "the peer must see the pending new-device KeyPackage");
    assert.equal(exactTarget.ownerPublicId, ownerAccount.publicId);
    assert.equal(exactTarget.directDeviceJoinRequested, true,
      "the server must mark only the KeyPackage bound to this pending direct-device request");
  } finally {
    privatePackage?.initPrivateKey.fill(0);
    privatePackage?.hpkePrivateKey.fill(0);
    oldOwnerDevice.session.dispose();
    peerDevice.session.dispose();
    newOwnerDevice.session.dispose();
  }
});

test("group creator sends an encrypted message before an invitee publishes a KeyPackage", async () => {
  const db = new MemoryTransportDb();
  db.groupSchemaAvailable = true;
  const groupConversationId = "823e4567-e89b-42d3-a456-426614174103";
  const recipientAccount = {
    accountUuid: "recipient-uuid",
    publicId: "987654321",
    displayName: "Recipient",
  };
  const creator = await makeRegisteredTestDevice(account, deviceId);
  const invitee = await makeRegisteredTestDevice(
    recipientAccount,
    "923e4567-e89b-42d3-a456-426614174103",
  );

  db.members.add(groupConversationId + ":" + account.accountUuid);
  db.members.add(groupConversationId + ":" + recipientAccount.accountUuid);
  db.groupConversations.add(groupConversationId);
  db.groupCreators.set(groupConversationId, account.accountUuid);
  db.groupCreatorDevices.set(groupConversationId, creator.device.deviceId);
  db.groupDevices.add(
    groupConversationId + ":" + account.accountUuid + ":" + creator.device.deviceId,
  );
  db.devices.set(creator.device.deviceId, creator.device);
  db.devices.set(invitee.device.deviceId, invitee.device);
  db.groupPendingInvites.set(groupConversationId, {
    conversationId: groupConversationId,
    accountUuid: recipientAccount.accountUuid,
    deviceId: null,
  });

  const recoveryPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  const master = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x41).toString("base64url"), recoveryPhrase, {},
  );
  const storeRecords = new Map();
  const storeKey = (accountId, recordId) => accountId + ":" + recordId;
  const store = {
    async get(accountId, recordId) {
      const record = storeRecords.get(storeKey(accountId, recordId));
      return record ? structuredClone(record) : null;
    },
    async listByAccount(accountId) {
      return [...storeRecords.values()]
        .filter((record) => record.accountPublicId === accountId)
        .map((record) => structuredClone(record));
    },
    async put(record) {
      storeRecords.set(storeKey(record.accountPublicId, record.recordId), structuredClone(record));
    },
    async putBatch(records) {
      for (const record of records) {
        storeRecords.set(storeKey(record.accountPublicId, record.recordId), structuredClone(record));
      }
    },
    async remove(accountId, recordId) {
      storeRecords.delete(storeKey(accountId, recordId));
    },
  };
  const vault = createMlsStateVault(store);
  const heldLocks = new Set();
  const locks = {
    async request(name, _options, callback) {
      if (heldLocks.has(name)) return callback(null);
      heldLocks.add(name);
      try {
        return await callback({ name, mode: "exclusive" });
      } finally {
        heldLocks.delete(name);
      }
    },
  };
  const authFetch = async (url, init) => {
    assert.equal(url, "/api/v1/mls/credentials/validate-batch");
    assert.ok(init.body);
    return new Response(JSON.stringify({ valid: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const transportFetch = createMlsTransportApi(async (input, init = {}) => {
    activateTestDevice(db, account, creator);
    const url = new URL(String(input), "https://sky.test");
    const headers = new Headers(init.headers);
    headers.set("Origin", "https://sky.test");
    headers.set("Cookie", "__Host-sky_session=" + "s".repeat(43));
    const request = new Request(url, {
      method: init.method ?? "GET",
      headers,
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    const response = await handleMlsTransportRequest(request, url, { DB: db });
    assert.ok(response, "the Worker must route the group application packet");
    return response;
  }, creator.session);
  const manager = createMlsGroupManager({
    session: creator.session,
    masterKey: master.masterKey,
    vault,
    locks,
    fetcher: authFetch,
    transport: transportFetch,
  });

  let plaintext = encoder.encode("Первое сообщение группы до подключения приглашённого");
  try {
    assert.equal(db.packages.size, 0, "the invitee must not have published a KeyPackage yet");
    assert.equal(
      await ensureMlsConversationGroup(manager, groupConversationId),
      true,
      "the creator device must persist its initial MLS group state",
    );
    await sendMlsConversationMessage(manager, groupConversationId, plaintext);

    const applicationDeliveries = [...db.deliveries.values()]
      .filter((delivery) =>
        delivery.conversationId === groupConversationId && delivery.packetType === "application");
    assert.equal(applicationDeliveries.length, 1,
      "the Worker must accept the creator's first encrypted group message");
    assert.equal(db.receipts.has(
      applicationDeliveries[0].deliveryId + ":" + invitee.device.deviceId,
    ), false,
    "the not-yet-joined invitee must not receive an application receipt before Welcome");
    assert.equal(db.groupDevices.has(
      groupConversationId + ":" + account.accountUuid + ":" + creator.device.deviceId,
    ), true);
    assert.equal(db.groupDevices.has(
      groupConversationId + ":" + recipientAccount.accountUuid + ":" + invitee.device.deviceId,
    ), false);
  } finally {
    plaintext.fill(0);
    creator.session.dispose();
    invitee.session.dispose();
  }
});

test("two MLS group managers complete encrypted send/receive through the real Worker HTTP transport handler", async () => {
  const db = new MemoryTransportDb();
  const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
  const recoveryPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  const ownerAccount = account;
  const recipientAccount = {
    accountUuid: "recipient-uuid",
    publicId: "987654321",
    displayName: "Recipient",
  };
  const registry = new Map();
  const makeSession = async (accountPublicId, id) => {
    const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
    const digest = await crypto.subtle.digest("SHA-256", signatureKeyPair.publicKey);
    const fingerprint = Buffer.from(digest).toString("base64url");
    registry.set(accountPublicId + ":" + id, {
      fingerprint,
      publicKey: Buffer.from(signatureKeyPair.publicKey).toString("base64url"),
    });
    return {
      accountPublicId,
      deviceId: id,
      fingerprint,
      cipherSuite,
      signatureKeyPair,
      dispose() {
        signatureKeyPair.signKey.fill(0);
      },
    };
  };
  const sessionA = await makeSession(ownerAccount.publicId, "523e4567-e89b-42d3-a456-426614174101");
  const sessionB = await makeSession(recipientAccount.publicId, "623e4567-e89b-42d3-a456-426614174102");
  const deviceFor = (session, accountData) => ({
    deviceId: session.deviceId,
    accountUuid: accountData.accountUuid,
    publicKey: Buffer.from(session.signatureKeyPair.publicKey).toString("base64url"),
    fingerprint: session.fingerprint,
    active: true,
  });
  const deviceA = deviceFor(sessionA, ownerAccount);
  const deviceB = deviceFor(sessionB, recipientAccount);
  // This integration test begins with an established direct MLS session on A.
  db.directDeviceMemberships.add(
    conversationId + ":" + ownerAccount.accountUuid + ":" + deviceA.deviceId,
  );

  const authFetch = async (url, init) => {
    assert.equal(url, "/api/v1/mls/credentials/validate-batch");
    const body = JSON.parse(init.body);
    const validCredential = async (item) => {
      if (item?.credential?.credentialType !== defaultCredentialTypes.basic ||
          typeof item.credential.identity !== "string" ||
          typeof item.signaturePublicKey !== "string") return false;
      let identity;
      let publicKey;
      try {
        identity = JSON.parse(Buffer.from(item.credential.identity, "base64url").toString("utf8"));
        publicKey = Buffer.from(item.signaturePublicKey, "base64url");
      } catch {
        return false;
      }
      if (!identity || typeof identity.accountPublicId !== "string" ||
          typeof identity.deviceId !== "string" || publicKey.byteLength !== 32) return false;
      const expected = registry.get(identity.accountPublicId + ":" + identity.deviceId);
      const digest = await crypto.subtle.digest("SHA-256", publicKey);
      return Boolean(expected &&
        expected.fingerprint === identity.signingKeyFingerprint &&
        expected.fingerprint === Buffer.from(digest).toString("base64url") &&
        expected.publicKey === publicKey.toString("base64url"));
    };
    let valid = Array.isArray(body.credentials);
    if (valid) {
      for (const item of body.credentials) {
        if (!await validCredential(item) ||
            (item.oldCredential && !await validCredential(item.oldCredential))) {
          valid = false;
          break;
        }
      }
    }
    return new Response(JSON.stringify({ valid }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const storeRecords = new Map();
  const storeKey = (accountId, recordId) => accountId + ":" + recordId;
  const store = {
    async get(accountId, recordId) {
      const record = storeRecords.get(storeKey(accountId, recordId));
      return record ? structuredClone(record) : null;
    },
    async listByAccount(accountId) {
      return [...storeRecords.values()]
        .filter((record) => record.accountPublicId === accountId)
        .map((record) => structuredClone(record));
    },
    async put(record) {
      storeRecords.set(storeKey(record.accountPublicId, record.recordId), structuredClone(record));
    },
    async putBatch(records) {
      if (!Array.isArray(records) || records.length < 1 || records.length > 8) {
        throw new Error("Invalid MLS state-store test batch");
      }
      for (const record of records) {
        storeRecords.set(storeKey(record.accountPublicId, record.recordId), structuredClone(record));
      }
    },
    async remove(accountId, recordId) {
      storeRecords.delete(storeKey(accountId, recordId));
    },
  };
  const vault = createMlsStateVault(store);
  const heldLocks = new Set();
  const locks = {
    async request(name, _options, callback) {
      if (heldLocks.has(name)) return callback(null);
      heldLocks.add(name);
      try {
        return await callback({ name, mode: "exclusive" });
      } finally {
        heldLocks.delete(name);
      }
    },
  };
  const masterA = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x41).toString("base64url"), recoveryPhrase, {},
  );
  const masterB = await createAccountKeyMaterial(
    Buffer.alloc(64, 0x42).toString("base64url"), recoveryPhrase, {},
  );

  const httpAttempts = [];
  let dropNextApplicationResponse = false;
  const makeHttpFetch = (accountData, device) => async (input, init = {}) => {
    db.currentAccount = { ...accountData, deviceId: device?.deviceId ?? null };
    db.device = device;
    if (device) db.devices.set(device.deviceId, device);
    const url = new URL(String(input), "https://sky.test");
    const headers = new Headers(init.headers);
    headers.set("Origin", "https://sky.test");
    headers.set("Cookie", "__Host-sky_session=" + "s".repeat(43));
    const request = new Request(url, {
      method: init.method ?? "GET",
      headers,
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    const isDeliverySend = request.method === "POST" && url.pathname.endsWith("/mls/deliveries");
    const capturedBytes = isDeliverySend
      ? new Uint8Array(await request.clone().arrayBuffer())
      : null;
    const type = request.headers.get("X-SKY-MLS-Type");
    const clientMessageId = request.headers.get("Idempotency-Key");
    if (isDeliverySend) {
      if (!capturedBytes) throw new Error("Missing captured HTTP delivery bytes");
      httpAttempts.push({
        accountUuid: accountData.accountUuid,
        type,
        clientMessageId,
        bytes: capturedBytes.slice(),
      });
    }
    const response = await handleMlsTransportRequest(request, url, { DB: db });
    assert.ok(response, "the Worker must route every MLS transport call");
    if (isDeliverySend && accountData.accountUuid === ownerAccount.accountUuid &&
        type === "application" && dropNextApplicationResponse) {
      dropNextApplicationResponse = false;
      throw new Error("simulated lost HTTP response after Worker accepted the ciphertext");
    }
    return response;
  };

  const transportA = createMlsTransportApi(makeHttpFetch(ownerAccount, deviceA), sessionA);
  const transportB = createMlsTransportApi(makeHttpFetch(recipientAccount, deviceB), sessionB);
  const makeManager = (session, masterKey, transport) => createMlsGroupManager({
    session,
    masterKey,
    vault,
    locks,
    fetcher: authFetch,
    transport,
  });
  const managerA = makeManager(sessionA, masterA.masterKey, transportA);
  const managerB = makeManager(sessionB, masterB.masterKey, transportB);
  const packageForB = "723e4567-e89b-42d3-a456-426614174103";
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let firstMessage;
  let replyMessage;
  let afterRestartMessage;

  try {
    const published = await managerB.publishKeyPackage(packageForB);
    assert.equal(published.packageId, packageForB);
    const available = await managerA.listKeyPackages(conversationId, 20);
    assert.equal(available.length, 1);
    assert.equal(available[0].ownerPublicId, recipientAccount.publicId);
    assert.equal(available[0].packageId, packageForB);

    const invitation = await prepareMlsConversationInvitation(
      managerA, conversationId, recipientAccount.publicId, packageForB,
    );
    assert.equal(invitation.keyPackageId, packageForB);
    assert.equal(await flushMlsConversationOutbox(managerA, conversationId), 2);

    const commit = [...db.deliveries.values()].find((delivery) => delivery.packetType === "commit");
    const welcome = [...db.deliveries.values()].find((delivery) => delivery.packetType === "welcome");
    assert.ok(commit);
    assert.ok(welcome);
    assert.equal(db.exclusions.get(commit.deliveryId).excludedAccountUuid, recipientAccount.accountUuid);
    assert.equal(db.receipts.has(commit.deliveryId + ":" + deviceB.deviceId), false,
      "the targeted device must not receive the previous-epoch Commit");
    assert.equal(db.receipts.has(welcome.deliveryId + ":" + deviceB.deviceId), true,
      "the selected device must receive its targeted Welcome");

    const joined = await syncMlsConversation(managerB, conversationId);
    assert.equal(joined.joined, true);
    assert.equal(joined.acceptedWelcomes.length, 1);
    assert.equal(joined.acceptedWelcomes[0].keyPackageId, packageForB);
    assert.equal(joined.messages.length, 0);

    // Simulate the HTTP response being lost after the Worker has durably
    // accepted an application packet. The client must retry exact stored bytes.
    firstMessage = encoder.encode("Сообщение через Worker HTTP transport");
    dropNextApplicationResponse = true;
    await assert.rejects(
      () => sendMlsConversationMessage(managerA, conversationId, firstMessage),
      /simulated lost HTTP response/u,
    );
    const firstAttempt = httpAttempts.filter((item) => item.type === "application").at(-1);
    assert.ok(firstAttempt);
    const applicationDeliveries = [...db.deliveries.values()]
      .filter((delivery) => delivery.packetType === "application");
    assert.equal(applicationDeliveries.length, 1);
    assert.equal(applicationDeliveries[0].clientMessageId, firstAttempt.clientMessageId);
    assert.equal(await flushMlsConversationOutbox(managerA, conversationId), 1);
    const appAttempts = httpAttempts.filter((item) => item.type === "application");
    assert.equal(appAttempts.length, 2);
    assert.equal(appAttempts[0].clientMessageId, appAttempts[1].clientMessageId);
    assert.deepEqual(appAttempts[0].bytes, appAttempts[1].bytes,
      "a lost response retry must reuse the exact same ciphertext and idempotency key");
    assert.equal([...db.deliveries.values()].filter((delivery) => delivery.packetType === "application").length, 1,
      "idempotent retry must not duplicate the server delivery");

    firstMessage.fill(0);
    firstMessage = null;
    const receivedByB = await syncMlsConversation(managerB, conversationId);
    const inboundA = receivedByB.messages.find((message) => message.direction === "inbound");
    assert.ok(inboundA);
    assert.equal(decoder.decode(inboundA.message), "Сообщение через Worker HTTP transport");
    for (const message of receivedByB.messages) {
      message.message.fill(0);
      message.authenticatedData.fill(0);
    }

    replyMessage = encoder.encode("Ответ через Worker HTTP transport");
    await sendMlsConversationMessage(managerB, conversationId, replyMessage);
    replyMessage.fill(0);
    replyMessage = null;
    const receivedByA = await syncMlsConversation(managerA, conversationId);
    const inboundB = receivedByA.messages.find((message) =>
      message.direction === "inbound" &&
      decoder.decode(message.message) === "Ответ через Worker HTTP transport");
    assert.ok(inboundB);
    for (const message of receivedByA.messages) {
      message.message.fill(0);
      message.authenticatedData.fill(0);
    }

    // The old A device now signs out but remains a recorded MLS member.
    // A brand-new A device must be welcomed by the already-joined peer B.
    const sessionA2 = await makeSession(
      ownerAccount.publicId, "823e4567-e89b-42d3-a456-426614174105",
    );
    const deviceA2 = deviceFor(sessionA2, ownerAccount);
    const transportA2 = createMlsTransportApi(makeHttpFetch(ownerAccount, deviceA2), sessionA2);
    const storeRecordsA2 = new Map();
    const storeA2 = {
      async get(accountId, recordId) {
        const record = storeRecordsA2.get(accountId + ":" + recordId);
        return record ? structuredClone(record) : null;
      },
      async listByAccount(accountId) {
        return [...storeRecordsA2.values()]
          .filter((record) => record.accountPublicId === accountId)
          .map((record) => structuredClone(record));
      },
      async put(record) {
        storeRecordsA2.set(record.accountPublicId + ":" + record.recordId, structuredClone(record));
      },
      async putBatch(records) {
        for (const record of records) {
          storeRecordsA2.set(record.accountPublicId + ":" + record.recordId, structuredClone(record));
        }
      },
      async remove(accountId, recordId) {
        storeRecordsA2.delete(accountId + ":" + recordId);
      },
    };
    const managerA2 = createMlsGroupManager({
      session: sessionA2,
      masterKey: masterA.masterKey,
      vault: createMlsStateVault(storeA2),
      locks,
      fetcher: authFetch,
      transport: transportA2,
    });
    let deviceJoinMessage;
    try {
      const packageA2 = "823e4567-e89b-42d3-a456-426614174106";
      const publishedA2 = await managerA2.publishKeyPackage(packageA2);
      assert.equal(publishedA2.packageId, packageA2);
      const joinA2 = await transportA2.requestDirectDeviceJoin(conversationId);
      assert.equal(joinA2.status, "pending");

      const peerPackages = await managerB.listKeyPackages(conversationId, 20);
      const targetPackage = peerPackages.find((item) =>
        item.packageId === packageA2 && item.deviceId === sessionA2.deviceId);
      assert.ok(targetPackage, "the connected peer must discover the exact new-device KeyPackage");
      assert.equal(targetPackage.directDeviceJoinRequested, true);

      const peerInvitation = await prepareMlsConversationInvitation(
        managerB, conversationId, ownerAccount.publicId, packageA2,
      );
      assert.equal(peerInvitation.keyPackageId, packageA2);
      assert.equal(await flushMlsConversationOutbox(managerB, conversationId), 2);

      const deviceJoinSync = await syncMlsConversation(managerA2, conversationId);
      assert.equal(deviceJoinSync.joined, true);
      assert.equal(deviceJoinSync.acceptedWelcomes.length, 1);
      assert.equal(deviceJoinSync.acceptedWelcomes[0].keyPackageId, packageA2);
      for (const message of deviceJoinSync.messages) {
        message.message.fill(0);
        message.authenticatedData.fill(0);
      }

      deviceJoinMessage = encoder.encode("Личное сообщение с нового устройства");
      await sendMlsConversationMessage(managerA2, conversationId, deviceJoinMessage);
      deviceJoinMessage.fill(0);
      deviceJoinMessage = null;
      const receivedAfterDeviceJoin = await syncMlsConversation(managerB, conversationId);
      const deviceJoinInbound = receivedAfterDeviceJoin.messages.find((message) =>
        message.direction === "inbound" &&
        decoder.decode(message.message) === "Личное сообщение с нового устройства");
      assert.ok(deviceJoinInbound,
        "the new device must send an encrypted message after accepting the peer Welcome");
      for (const message of receivedAfterDeviceJoin.messages) {
        message.message.fill(0);
        message.authenticatedData.fill(0);
      }
    } finally {
      deviceJoinMessage?.fill(0);
      sessionA2.dispose();
    }

    // Recreate both group managers against the same encrypted local vault,
    // then verify history and continue messaging after the simulated restart.
    const restartedA = makeManager(sessionA, masterA.masterKey, transportA);
    const restartedB = makeManager(sessionB, masterB.masterKey, transportB);
    const historyA = await syncMlsConversation(restartedA, conversationId);
    const historyB = await syncMlsConversation(restartedB, conversationId);
    assert.equal(historyA.messages.length, 3,
      "the history must include both original messages and the new device's encrypted message");
    assert.equal(historyB.messages.length, 3,
      "the peer's history must include the message sent by the rejoined device");
    for (const message of [...historyA.messages, ...historyB.messages]) {
      message.message.fill(0);
      message.authenticatedData.fill(0);
    }

    afterRestartMessage = encoder.encode("После перезапуска MLS продолжает работать");
    await sendMlsConversationMessage(restartedA, conversationId, afterRestartMessage);
    afterRestartMessage.fill(0);
    afterRestartMessage = null;
    const afterRestartSync = await syncMlsConversation(restartedB, conversationId);
    const afterRestartInbound = afterRestartSync.messages.find((message) =>
      message.direction === "inbound" &&
      decoder.decode(message.message) === "После перезапуска MLS продолжает работать");
    assert.ok(afterRestartInbound);
    for (const message of afterRestartSync.messages) {
      message.message.fill(0);
      message.authenticatedData.fill(0);
    }
  } finally {
    firstMessage?.fill(0);
    replyMessage?.fill(0);
    afterRestartMessage?.fill(0);
    for (const attempt of httpAttempts) attempt.bytes.fill(0);
    sessionA.dispose();
    sessionB.dispose();
  }
});

test("queued MLS messages count as unread before a device polls their delivery", async () => {
  const db = new MemoryTransportDb();
  const recipientAccount = {
    accountUuid: "queued-recipient-account",
    publicId: "876543210",
    displayName: "Queued recipient",
  };
  const recipient = await makeRegisteredTestDevice(
    recipientAccount,
    "123e4567-e89b-42d3-a456-426614174120",
  );
  activateTestDevice(db, recipientAccount, recipient);
  db.members.add(conversationId + ":" + recipientAccount.accountUuid);

  const deliveryId = "223e4567-e89b-42d3-a456-426614174120";
  db.deliveries.set(deliveryId, {
    deliveryId,
    conversationId,
    senderUuid: account.accountUuid,
    clientMessageId: "323e4567-e89b-42d3-a456-426614174120",
    packetType: "application",
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    payload: Uint8Array.from([9, 8, 7]),
  });
  db.receipts.set(deliveryId + ":" + recipient.device.deviceId, {
    deliveryId,
    accountUuid: recipientAccount.accountUuid,
    deviceId: recipient.device.deviceId,
    deliveredAt: null,
    readAt: null,
  });

  const unreadPath = "/api/v1/mls/unread-counts";
  const request = await makeSignedDeviceRequest(unreadPath, recipient.session);
  const response = await handleMlsTransportRequest(request, new URL(request.url), { DB: db });

  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).conversations, [{
    conversationId,
    unreadCount: 1,
  }]);
});
