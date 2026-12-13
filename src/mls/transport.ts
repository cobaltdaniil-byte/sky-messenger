import type { Env, D1Database } from "../env.js";
import { constantTimeEqual, toBase64Url } from "../auth/encoding.js";
import { decodeBase64Url, deviceRequestProofPayload } from "../device-identity.js";
import { originIsAllowed, resolveAuthenticatedAccount } from "../auth/handlers.js";
import { publishLiveEvent, publishLiveEventToDevices } from "../live-events.js";

const KEY_PACKAGE_PATH = "/api/v1/mls/key-packages";
const CONVERSATION_PREFIX = "/api/v1/conversations/";
const DIRECT_DEVICE_INVITE_RETARGET_AFTER_MS = 60_000;

/**
 * A direct-device invite may be retargeted only before any MLS epoch change
 * has started. The new device must already have a live, unclaimed KeyPackage;
 * the old target must not have had a package claimed since this invite began.
 */
export function canRetargetUnadvancedDirectDeviceInvite(input: {
  pendingAccountUuid: string;
  pendingDeviceId: string;
  pendingCreatedAt: number;
  pendingSourceDeviceId: string | null;
  pendingKeyPackageId: string | null;
  pendingCommitDeliveryId: string | null;
  pendingWelcomeDeliveryId: string | null;
  requesterAccountUuid: string;
  requesterDeviceId: string;
  requesterHasFreshKeyPackage: boolean;
  now: number;
}): boolean {
  return input.pendingAccountUuid === input.requesterAccountUuid &&
    input.pendingDeviceId !== input.requesterDeviceId &&
    Number.isSafeInteger(input.pendingCreatedAt) &&
    input.now - input.pendingCreatedAt >= DIRECT_DEVICE_INVITE_RETARGET_AFTER_MS &&
    input.pendingSourceDeviceId === null &&
    input.pendingKeyPackageId === null &&
    input.pendingCommitDeliveryId === null &&
    input.pendingWelcomeDeliveryId === null &&
    input.requesterHasFreshKeyPackage;
}

const MAX_OPAQUE_PAYLOAD_BYTES = 256 * 1024;
const KEY_PACKAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DELIVERY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_PAGE_SIZE = 50;
const MAX_RECEIPT_MESSAGE_IDS = 100;
const PACKAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLIENT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;
const PACKET_TYPES = new Set(["proposal", "commit", "welcome", "application"]);
const encoder = new TextEncoder();

export type MlsTransportAccount = {
  accountUuid: string;
  publicId: string;
  displayName: string;
  deviceId: string | null;
};
type Account = MlsTransportAccount;
type OpaqueRow = Record<string, unknown>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
  },
});

function isUuid(value: unknown): value is string {
  return typeof value === "string" && PACKAGE_ID_PATTERN.test(value);
}

function isPublicAccountId(value: unknown): value is string {
  return typeof value === "string" && /^(?:1|[0-9]{9})$/.test(value);
}

function asBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  // Cloudflare D1 returns BLOB columns as number[] through its Worker binding API.
  // Validate every byte before converting so malformed storage fails closed.
  if (Array.isArray(value) && value.length <= MAX_OPAQUE_PAYLOAD_BYTES &&
      value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    return Uint8Array.from(value);
  }
  return null;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = bytes.slice();
  return copy.buffer as ArrayBuffer;
}

export async function digestMlsRequestBody(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(bytes));
  return toBase64Url(new Uint8Array(digest));
}

function attestationPayload(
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

async function verifyKeyPackageAttestation(
  publicKeyEncoded: string,
  signatureEncoded: string,
  accountPublicId: string,
  deviceId: string,
  packageId: string,
  digest: string,
): Promise<boolean> {
  const publicKeyBytes = decodeBase64Url(publicKeyEncoded);
  const signatureBytes = decodeBase64Url(signatureEncoded);
  if (!publicKeyBytes || publicKeyBytes.byteLength !== 32 ||
      !signatureBytes || signatureBytes.byteLength !== 64) return false;

  try {
    const key = await crypto.subtle.importKey(
      "raw",
      toArrayBuffer(publicKeyBytes),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      toArrayBuffer(signatureBytes),
      toArrayBuffer(attestationPayload(accountPublicId, deviceId, packageId, digest)),
    );
  } catch {
    return false;
  }
}

async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<{ bytes: Uint8Array | null; tooLarge: boolean }> {
  const contentLength = request.headers.get("Content-Length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (!Number.isSafeInteger(declared) || declared < 0) return { bytes: null, tooLarge: false };
    if (declared > maxBytes) return { bytes: null, tooLarge: true };
  }

  if (!request.body) return { bytes: null, tooLarge: false };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (!part.value) continue;
      total += part.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { bytes: null, tooLarge: true };
      }
      chunks.push(part.value);
    }
  } catch {
    return { bytes: null, tooLarge: false };
  }

  if (total === 0) return { bytes: null, tooLarge: false };
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: result, tooLarge: false };
}

function isBinaryRequest(request: Request): boolean {
  return (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase() ===
    "application/octet-stream";
}

async function isConversationMember(
  db: D1Database,
  conversationId: string,
  accountUuid: string,
): Promise<boolean> {
  const row = await db.prepare(
    "SELECT 1 AS ok FROM conversation_members WHERE conversation_uuid = ? AND account_uuid = ?",
  ).bind(conversationId, accountUuid).first<{ ok: number }>();
  return Boolean(row);
}

async function isPendingGroupInviteDevice(
  db: D1Database,
  conversationId: string,
  accountUuid: string,
  deviceUuid: string,
): Promise<boolean> {
  const row = await db.prepare(`
    SELECT 1 AS ok
    FROM conversation_group_pending_invites pending
    INNER JOIN conversations conversation
      ON conversation.conversation_uuid = pending.conversation_uuid
     AND conversation.kind = 'group'
    INNER JOIN account_devices device
      ON device.device_uuid = pending.device_uuid
     AND device.account_uuid = pending.account_uuid
     AND device.revoked_at IS NULL
    WHERE pending.conversation_uuid = ?
      AND pending.account_uuid = ?
      AND pending.device_uuid = ?
      AND pending.welcome_delivery_uuid IS NOT NULL
    LIMIT 1
  `).bind(conversationId, accountUuid, deviceUuid).first<{ ok: number }>();
  return Boolean(row);
}

async function canReceiveGroupWelcome(
  db: D1Database,
  conversationId: string,
  account: Account,
): Promise<boolean> {
  if (await isConversationMember(db, conversationId, account.accountUuid)) return true;
  return account.deviceId !== null &&
    isPendingGroupInviteDevice(db, conversationId, account.accountUuid, account.deviceId);
}

async function isDirectConversationBlocked(
  db: D1Database,
  conversationId: string,
  accountUuid: string,
): Promise<boolean> {
  const peer = await db.prepare(`
    SELECT peer.account_uuid
    FROM conversations conversation
    JOIN conversation_members mine
      ON mine.conversation_uuid = conversation.conversation_uuid
     AND mine.account_uuid = ?
    JOIN conversation_members peer
      ON peer.conversation_uuid = conversation.conversation_uuid
     AND peer.account_uuid <> mine.account_uuid
    WHERE conversation.conversation_uuid = ? AND conversation.kind = 'direct'
    LIMIT 1
  `).bind(accountUuid, conversationId).first<{ account_uuid: string }>();
  if (!peer) return false;
  const blocked = await db.prepare(`
    SELECT 1 AS blocked
    FROM contact_requests
    WHERE status = 'blocked'
      AND (
        (requester_uuid = ? AND recipient_uuid = ?)
        OR (requester_uuid = ? AND recipient_uuid = ?)
      )
    LIMIT 1
  `).bind(accountUuid, peer.account_uuid, peer.account_uuid, accountUuid)
    .first<{ blocked: number }>();
  return Boolean(blocked);
}

async function consumeRateLimit(
  db: D1Database,
  accountUuid: string,
  action: "key-package-claim" | "delivery-send" | "delivery-poll" | "delivery-ack" | "conversation-read" | "message-receipts" | "unread-counts",
  limit: number,
  windowMs: number,
  now: number,
): Promise<boolean> {
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const result = await db.prepare(`
    INSERT INTO mls_rate_limits (account_uuid, action, window_start, hits)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(account_uuid, action, window_start)
    DO UPDATE SET hits = mls_rate_limits.hits + 1
    WHERE mls_rate_limits.hits < ?
  `).bind(accountUuid, action, windowStart, limit).run();

  // Prune only this account's stale counters; no scheduled/paid cleanup resource is needed.
  await db.prepare(
    "DELETE FROM mls_rate_limits WHERE account_uuid = ? AND window_start < ?",
  ).bind(accountUuid, now - 24 * 60 * 60 * 1000).run();

  return result.meta.changes === 1;
}

async function consumeDeviceKeyPackageRateLimit(
  db: D1Database,
  accountUuid: string,
  deviceUuid: string,
  limit: number,
  windowMs: number,
  now: number,
): Promise<boolean> {
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const result = await db.prepare(`
    INSERT INTO mls_device_rate_limits (
      account_uuid, device_uuid, action, window_start, hits
    ) VALUES (?, ?, 'key-package-publish', ?, 1)
    ON CONFLICT(account_uuid, device_uuid, action, window_start)
    DO UPDATE SET hits = mls_device_rate_limits.hits + 1
    WHERE mls_device_rate_limits.hits < ?
  `).bind(accountUuid, deviceUuid, windowStart, limit).run();

  // Prune stale counters only for the publishing device.
  await db.prepare(
    "DELETE FROM mls_device_rate_limits WHERE account_uuid = ? AND device_uuid = ? AND window_start < ?",
  ).bind(accountUuid, deviceUuid, now - 24 * 60 * 60 * 1000).run();

  return result.meta.changes === 1;
}
function parseCursor(value: string | null): { createdAt: number; deliveryId: string } | null {
  if (value === null || value === "") return { createdAt: 0, deliveryId: "" };
  const match = value.match(/^([0-9]{1,16}):([0-9a-f-]{36})$/i);
  if (!match || !isUuid(match[2])) return null;
  const createdAt = Number(match[1]);
  if (!Number.isSafeInteger(createdAt) || createdAt < 0) return null;
  return { createdAt, deliveryId: match[2] };
}

function deviceRequestBinding(request: Request, url: URL): string {
  if (request.method !== "POST" || !url.pathname.endsWith("/mls/deliveries")) return "";
  return [
    request.headers.get("X-SKY-MLS-Type") ?? "",
    request.headers.get("Idempotency-Key") ?? "",
    request.headers.get("X-SKY-Recipient-ID") ?? "",
    request.headers.get("X-SKY-KeyPackage-ID") ?? "",
    request.headers.get("X-SKY-Exclude-Recipient-ID") ?? "",
    request.headers.get("X-SKY-MLS-Revocation-Target-ID") ?? "",
    request.headers.get("X-SKY-MLS-Group-Removal-Target-ID") ?? "",
  ].join("\n");
}

export async function verifyMlsDeviceRequest(
  request: Request,
  url: URL,
  account: MlsTransportAccount,
  db: D1Database,
  bodyDigest: string,
): Promise<{ deviceId: string } | { response: Response }> {
  const deviceId = request.headers.get("X-SKY-Device-ID");
  const timestampText = request.headers.get("X-SKY-Device-Timestamp");
  const nonce = request.headers.get("X-SKY-Device-Nonce");
  const signatureText = request.headers.get("X-SKY-Device-Signature");
  if (!deviceId || !isUuid(deviceId) ||
      !timestampText || !/^[0-9]{13}$/u.test(timestampText) ||
      !nonce || !isUuid(nonce) ||
      !signatureText || !/^[A-Za-z0-9_-]{86}$/u.test(signatureText)) {
    return { response: json({ error: "invalid_device_request_proof" }, 400) };
  }
  const timestamp = Number(timestampText);
  const now = Date.now();
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > 5 * 60 * 1000) {
    return { response: json({ error: "device_request_proof_expired" }, 401) };
  }
  const device = await db.prepare(`
    SELECT signing_public_key
    FROM account_devices
    WHERE device_uuid = ? AND account_uuid = ? AND revoked_at IS NULL
  `).bind(deviceId, account.accountUuid).first<{ signing_public_key: string }>();
  if (!device) return { response: json({ error: "device_not_active" }, 403) };
  if (account.deviceId !== null && account.deviceId !== deviceId) {
    return { response: json({ error: "device_session_mismatch" }, 403) };
  }
  const publicKeyBytes = decodeBase64Url(device.signing_public_key);
  const signatureBytes = decodeBase64Url(signatureText);
  if (!publicKeyBytes || publicKeyBytes.byteLength !== 32 ||
      !signatureBytes || signatureBytes.byteLength !== 64) {
    return { response: json({ error: "invalid_device_request_proof" }, 401) };
  }
  const proofPayload = deviceRequestProofPayload(
    account.publicId, deviceId, request.method, url.pathname + url.search,
    timestampText, nonce, bodyDigest, deviceRequestBinding(request, url),
  );
  let valid = false;
  try {
    const publicKey = await crypto.subtle.importKey(
      "raw", toArrayBuffer(publicKeyBytes), { name: "Ed25519" }, false, ["verify"],
    );
    valid = await crypto.subtle.verify(
      { name: "Ed25519" }, publicKey, toArrayBuffer(signatureBytes), toArrayBuffer(proofPayload),
    );
  } catch {
    valid = false;
  } finally {
    proofPayload.fill(0);
    publicKeyBytes.fill(0);
    signatureBytes.fill(0);
  }
  if (!valid) return { response: json({ error: "invalid_device_request_signature" }, 401) };
  await db.prepare(
    "DELETE FROM mls_device_request_nonces WHERE device_uuid = ? AND created_at < ?",
  ).bind(deviceId, now - 10 * 60 * 1000).run();
  const inserted = await db.prepare(`
    INSERT OR IGNORE INTO mls_device_request_nonces (device_uuid, nonce, created_at)
    VALUES (?, ?, ?)
  `).bind(deviceId, nonce, now).run();
  if (inserted.meta.changes !== 1) {
    return { response: json({ error: "device_request_replayed" }, 409) };
  }
  return { deviceId };
}

async function requireAccount(request: Request, env: Env): Promise<
  { account: Account; db: D1Database } | { response: Response }
> {
  if (!originIsAllowed(request)) return { response: json({ error: "origin_not_allowed" }, 403) };
  if (!env.DB) return { response: json({ error: "database_not_configured" }, 503) };
  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) return { response: json({ error: "not_authenticated" }, 401) };
  return { account, db: env.DB };
}

async function getAvailableKeyPackageCount(
  request: Request,
  account: Account,
  db: D1Database,
): Promise<Response> {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const deviceId = request.headers.get("X-SKY-Device-ID");
  if (!isUuid(deviceId)) return json({ error: "invalid_device_id" }, 400);

  const device = await db.prepare(`
    SELECT device_uuid
    FROM account_devices
    WHERE device_uuid = ? AND account_uuid = ? AND revoked_at IS NULL
  `).bind(deviceId, account.accountUuid).first<{ device_uuid: string }>();
  if (!device) return json({ error: "device_not_active" }, 403);

  const now = Date.now();
  const row = await db.prepare(`
    SELECT COUNT(*) AS available
    FROM mls_key_packages
    WHERE account_uuid = ? AND device_uuid = ?
      AND claimed_at IS NULL AND expires_at > ?
  `).bind(account.accountUuid, deviceId, now).first<{ available: number }>();

  return json({ availableCount: Number(row?.available ?? 0) });
}

async function publishKeyPackage(
  request: Request,
  account: Account,
  db: D1Database,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!isBinaryRequest(request)) return json({ error: "content_type_must_be_octet_stream" }, 415);

  const packageId = request.headers.get("X-SKY-Package-ID");
  const deviceId = request.headers.get("X-SKY-Device-ID");
  const attestation = request.headers.get("X-SKY-Attestation");
  if (!isUuid(packageId) || !isUuid(deviceId) ||
      !attestation || !/^[A-Za-z0-9_-]{86}$/.test(attestation)) {
    return json({ error: "invalid_key_package_headers" }, 400);
  }

  const body = await readBoundedBody(request, MAX_OPAQUE_PAYLOAD_BYTES);
  if (body.tooLarge) return json({ error: "payload_too_large" }, 413);
  if (!body.bytes) return json({ error: "empty_or_invalid_payload" }, 400);

  const now = Date.now();
  await db.prepare("DELETE FROM mls_key_packages WHERE expires_at <= ?").bind(now).run();

  const device = await db.prepare(`
    SELECT signing_public_key
    FROM account_devices
    WHERE device_uuid = ? AND account_uuid = ? AND revoked_at IS NULL
  `).bind(deviceId, account.accountUuid).first<{ signing_public_key: string }>();
  if (!device) return json({ error: "device_not_active" }, 403);

  // KeyPackages are device-owned and replenished per device; one device must
  // not exhaust another device's publishing budget on the same account.
  const publishRateAllowed = await consumeDeviceKeyPackageRateLimit(
    db, account.accountUuid, deviceId, 20, 60 * 60 * 1000, now,
  );

  const digest = await digestMlsRequestBody(body.bytes);
  const validSignature = await verifyKeyPackageAttestation(
    device.signing_public_key,
    attestation,
    account.publicId,
    deviceId,
    packageId,
    digest,
  );
  if (!validSignature) return json({ error: "invalid_key_package_attestation" }, 401);

  const existing = await db.prepare(`
    SELECT account_uuid, device_uuid, payload_sha256, attestation_signature, created_at, expires_at
    FROM mls_key_packages
    WHERE package_uuid = ?
  `).bind(packageId).first<OpaqueRow>();
  if (existing) {
    if (existing.account_uuid === account.accountUuid &&
        existing.device_uuid === deviceId &&
        constantTimeEqual(String(existing.payload_sha256), digest) &&
        constantTimeEqual(String(existing.attestation_signature), attestation)) {
      return json({
        ok: true, packageId, digest,
        createdAt: existing.created_at, expiresAt: existing.expires_at, duplicate: true,
      });
    }
    return json({ error: "key_package_already_exists" }, 409);
  }
  if (!publishRateAllowed) return json({ error: "rate_limited" }, 429);

  const count = await db.prepare(`
    SELECT COUNT(*) AS total
    FROM mls_key_packages
    WHERE device_uuid = ? AND claimed_at IS NULL AND expires_at > ?
  `).bind(deviceId, now).first<{ total: number }>();
  if ((count?.total ?? 0) >= 20) return json({ error: "too_many_active_key_packages" }, 429);

  const expiresAt = now + KEY_PACKAGE_TTL_MS;
  try {
    await db.prepare(`
      INSERT INTO mls_key_packages (
        package_uuid, account_uuid, device_uuid, payload, payload_sha256,
        attestation_signature, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      packageId,
      account.accountUuid,
      deviceId,
      body.bytes,
      digest,
      attestation,
      now,
      expiresAt,
    ).run();
  } catch {
    return json({ error: "key_package_already_exists" }, 409);
  }

  try {
    const pendingGroups = await db.prepare(`
      -- Ordinary member invitations wake the group creator's registered device.
      SELECT DISTINCT conversation.created_by AS account_uuid,
        group_info.created_by_device_uuid AS device_uuid, pending.conversation_uuid
      FROM conversation_group_pending_invites pending
      INNER JOIN conversations conversation
        ON conversation.conversation_uuid = pending.conversation_uuid
      INNER JOIN conversation_groups group_info
        ON group_info.conversation_uuid = pending.conversation_uuid
      INNER JOIN account_devices creator_device
        ON creator_device.device_uuid = group_info.created_by_device_uuid
       AND creator_device.account_uuid = conversation.created_by
       AND creator_device.revoked_at IS NULL
      WHERE pending.account_uuid = ?
        AND pending.device_uuid IS NULL
        AND conversation.created_by <> ?

      UNION

      -- Same-account device re-joins must wake an already-joined sibling
      -- device, not only the group creator. That sibling owns the current
      -- MLS epoch and is the only one allowed to issue the targeted Welcome.
      SELECT DISTINCT pending.account_uuid AS account_uuid,
        source_membership.device_uuid AS device_uuid, pending.conversation_uuid
      FROM conversation_group_pending_invites pending
      INNER JOIN conversation_group_devices source_membership
        ON source_membership.conversation_uuid = pending.conversation_uuid
       AND source_membership.account_uuid = pending.account_uuid
      INNER JOIN account_devices source_device
        ON source_device.device_uuid = source_membership.device_uuid
       AND source_device.account_uuid = source_membership.account_uuid
       AND source_device.revoked_at IS NULL
      WHERE pending.account_uuid = ?
        AND pending.device_uuid IS NULL
        AND source_membership.device_uuid <> ?
    `).bind(
      account.accountUuid,
      account.accountUuid,
      account.accountUuid,
      deviceId,
    ).all<{
      account_uuid: string;
      device_uuid: string;
      conversation_uuid: string;
    }>();
    await Promise.all(pendingGroups.results.map((pending) =>
      publishLiveEventToDevices(env, [{
        accountUuid: pending.account_uuid,
        deviceId: pending.device_uuid,
      }], {
        type: "conversation.changed",
        conversationId: pending.conversation_uuid,
        createdAt: now,
      }),
    ));
  } catch {
    // Group invitation notification is best-effort; the durable invitation
    // remains available to the creator device on its next reconciliation.
  }

  // A direct-device rejoin also needs to wake the already-joined sibling
  // that owns this account's current MLS epoch. The ordinary direct-peer event
  // below targets the other account and cannot wake our own source device.
  try {
    const pendingDirectRejoins = await db.prepare(`
      SELECT DISTINCT pending.account_uuid, source_membership.device_uuid, pending.conversation_uuid
      FROM mls_direct_device_pending_invites pending
      INNER JOIN mls_direct_device_memberships source_membership
        ON source_membership.conversation_uuid = pending.conversation_uuid
       AND source_membership.account_uuid = pending.account_uuid
       AND source_membership.device_uuid <> pending.device_uuid
      INNER JOIN account_devices source_device
        ON source_device.device_uuid = source_membership.device_uuid
       AND source_device.account_uuid = source_membership.account_uuid
       AND source_device.revoked_at IS NULL
      WHERE pending.account_uuid = ?
        AND pending.source_device_uuid IS NULL
        AND pending.commit_delivery_uuid IS NULL
        AND pending.device_welcome_delivery_uuid IS NULL
    `).bind(account.accountUuid).all<{
      account_uuid: string;
      device_uuid: string;
      conversation_uuid: string;
    }>();
    await Promise.all(pendingDirectRejoins.results.map((pending) =>
      publishLiveEventToDevices(env, [{
        accountUuid: pending.account_uuid,
        deviceId: pending.device_uuid,
      }], {
        type: "conversation.changed",
        conversationId: pending.conversation_uuid,
        createdAt: now,
      }),
    ));
  } catch {
    // The pending invitation remains durable; the source device reconciles it
    // on its next startup even if this best-effort wake-up is unavailable.
  }

  // A direct-chat initiator waits for the recipient's first KeyPackage before
  // creating the MLS Commit + Welcome. Notify the other members when that
  // package is published so their active chat can discover it immediately.
  // This is an invalidation event only; it contains no key or message material.
  try {
    const directPeers = await db.prepare(`
      SELECT DISTINCT peer.account_uuid, mine.conversation_uuid
      FROM conversations conversation
      INNER JOIN conversation_members mine
        ON mine.conversation_uuid = conversation.conversation_uuid
       AND mine.account_uuid = ?
      INNER JOIN conversation_members peer
        ON peer.conversation_uuid = conversation.conversation_uuid
       AND peer.account_uuid <> mine.account_uuid
      WHERE conversation.kind = 'direct'
    `).bind(account.accountUuid).all<{
      account_uuid: string;
      conversation_uuid: string;
    }>();
    await Promise.all(directPeers.results.map((peer) =>
      publishLiveEvent(env, [peer.account_uuid], {
        type: "conversation.changed",
        conversationId: peer.conversation_uuid,
        createdAt: now,
      }),
    ));
  } catch {
    // KeyPackage publication is durable. Reopening the direct chat also
    // discovers an already-published package if live delivery is unavailable.
  }

  return json({ ok: true, packageId, digest, createdAt: now, expiresAt }, 201);
}


async function requestGroupDeviceJoin(
  request: Request,
  url: URL,
  conversationId: string,
  account: Account,
  db: D1Database,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!account.deviceId || !(await isConversationMember(db, conversationId, account.accountUuid))) {
    return json({ error: "conversation_not_found" }, 404);
  }
  const emptyBodyDigest = await digestMlsRequestBody(new Uint8Array(0));
  const requester = await verifyMlsDeviceRequest(request, url, account, db, emptyBodyDigest);
  if ("response" in requester) return requester.response;
  const conversation = await db.prepare(
    "SELECT kind FROM conversations WHERE conversation_uuid = ?",
  ).bind(conversationId).first<{ kind: string }>();
  if (conversation?.kind !== "group") return json({ error: "group_not_found" }, 404);

  const alreadyJoined = await db.prepare(
    "SELECT 1 AS ok FROM conversation_group_devices WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?",
  ).bind(conversationId, account.accountUuid, requester.deviceId).first<{ ok: number }>();
  if (alreadyJoined) return json({ ok: true, status: "joined", duplicate: true });

  // Group membership changes advance one shared MLS epoch. Never open a
  // same-account device invitation while another member/device removal is pending.
  const groupEpochChangePending = await db.prepare(`
    SELECT 1 AS pending
    FROM mls_group_member_removal_coordinators
    WHERE conversation_uuid = ? AND delivery_uuid IS NULL
    UNION ALL
    SELECT 1 AS pending
    FROM mls_device_revocation_coordinators
    WHERE conversation_uuid = ? AND delivery_uuid IS NULL
    LIMIT 1
  `).bind(conversationId, conversationId).first<{ pending: number }>();
  if (groupEpochChangePending) {
    return json({
      error: "group_operation_pending",
      message: "Сначала заверши уже начатое изменение состава этой группы.",
    }, 409);
  }

  const sourceDevice = await db.prepare(`
    SELECT joined.device_uuid
    FROM conversation_group_devices joined
    INNER JOIN account_devices device
      ON device.device_uuid = joined.device_uuid
     AND device.account_uuid = joined.account_uuid
     AND device.revoked_at IS NULL
    WHERE joined.conversation_uuid = ?
      AND joined.account_uuid = ?
      AND joined.device_uuid <> ?
    LIMIT 1
  `).bind(conversationId, account.accountUuid, requester.deviceId).first<{ device_uuid: string }>();
  if (!sourceDevice) {
    return json({ error: "group_device_join_source_required" }, 409);
  }

  const existing = await db.prepare(
    "SELECT account_uuid, device_uuid FROM conversation_group_pending_invites WHERE conversation_uuid = ?",
  ).bind(conversationId).first<{ account_uuid: string; device_uuid: string | null }>();
  if (existing) {
    if (existing.account_uuid === account.accountUuid &&
        (existing.device_uuid === null || existing.device_uuid === requester.deviceId)) {
      // A repeated pending request is safe: it does not reserve a second
      // invitation or advance the MLS epoch. It only replays the wake-up for
      // the already-joined sibling if the original event was missed.
      await publishGroupDeviceJoinWakeup(env, db, conversationId, account.accountUuid, Date.now());
      return json({ ok: true, status: "pending", duplicate: true });
    }
    return json({ error: "group_invitation_pending" }, 409);
  }

  try {
    await db.prepare(`
      INSERT INTO conversation_group_pending_invites (conversation_uuid, account_uuid, created_at)
      SELECT ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM conversation_group_devices joined
        WHERE joined.conversation_uuid = ?
          AND joined.account_uuid = ?
          AND joined.device_uuid = ?
      )
    `).bind(
      conversationId, account.accountUuid, Date.now(),
      conversationId, account.accountUuid, sourceDevice.device_uuid,
    ).run();
  } catch {
    return json({ error: "group_device_join_unavailable" }, 503);
  }

  await publishGroupDeviceJoinWakeup(env, db, conversationId, account.accountUuid, Date.now());
  return json({ ok: true, status: "pending", duplicate: false }, 201);
}

async function publishGroupDeviceJoinWakeup(
  env: Env,
  db: D1Database,
  conversationId: string,
  ownerAccountUuid: string,
  createdAt: number,
): Promise<void> {
  const members = await db.prepare(`
    SELECT DISTINCT account_uuid
    FROM conversation_members
    WHERE conversation_uuid = ?
  `).bind(conversationId).all<{ account_uuid: string }>();
  const recipients = new Set([ownerAccountUuid, ...members.results.map((row) => row.account_uuid)]);
  await Promise.all([...recipients].map((accountUuid) =>
    publishLiveEvent(env, [accountUuid], {
      type: "conversation.changed",
      conversationId,
      createdAt,
    }),
  ));
}

async function publishDirectDeviceJoinWakeup(
  env: Env,
  db: D1Database,
  conversationId: string,
  ownerAccountUuid: string,
  createdAt: number,
): Promise<void> {
  const members = await db.prepare(`
    SELECT DISTINCT account_uuid
    FROM conversation_members
    WHERE conversation_uuid = ?
  `).bind(conversationId).all<{ account_uuid: string }>();
  const recipients = new Set([ownerAccountUuid, ...members.results.map((row) => row.account_uuid)]);
  await Promise.all([...recipients].map((accountUuid) =>
    publishLiveEvent(env, [accountUuid], {
      type: "conversation.changed",
      conversationId,
      createdAt,
    }),
  ));
}

async function requestDirectDeviceJoin(
  request: Request,
  url: URL,
  conversationId: string,
  account: Account,
  db: D1Database,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!account.deviceId || !(await isConversationMember(db, conversationId, account.accountUuid))) {
    return json({ error: "conversation_not_found" }, 404);
  }

  const emptyBodyDigest = await digestMlsRequestBody(new Uint8Array(0));
  const requester = await verifyMlsDeviceRequest(request, url, account, db, emptyBodyDigest);
  if ("response" in requester) return requester.response;
  const conversation = await db.prepare(
    "SELECT kind FROM conversations WHERE conversation_uuid = ?",
  ).bind(conversationId).first<{ kind: string }>();
  if (conversation?.kind !== "direct") return json({ error: "direct_conversation_not_found" }, 404);

  const alreadyJoined = await db.prepare(
    "SELECT 1 AS ok FROM mls_direct_device_memberships WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?",
  ).bind(conversationId, account.accountUuid, requester.deviceId).first<{ ok: number }>();
  if (alreadyJoined) return json({ status: "joined", duplicate: true });

  const sourceDevice = await db.prepare(`
    SELECT membership.device_uuid
    FROM mls_direct_device_memberships membership
    INNER JOIN account_devices device
      ON device.device_uuid = membership.device_uuid
     AND device.account_uuid = membership.account_uuid
     AND device.revoked_at IS NULL
    WHERE membership.conversation_uuid = ?
      AND membership.account_uuid = ?
      AND membership.device_uuid <> ?
    ORDER BY membership.joined_at ASC, membership.device_uuid ASC
    LIMIT 1
  `).bind(conversationId, account.accountUuid, requester.deviceId).first<{ device_uuid: string }>();
  if (!sourceDevice) return json({ status: "source_required", duplicate: false });

  const existing = await db.prepare(`
    SELECT account_uuid, device_uuid, created_at, source_device_uuid,
      key_package_uuid, commit_delivery_uuid, device_welcome_delivery_uuid
    FROM mls_direct_device_pending_invites
    WHERE conversation_uuid = ?
  `).bind(conversationId).first<{
    account_uuid: string;
    device_uuid: string;
    created_at: number;
    source_device_uuid: string | null;
    key_package_uuid: string | null;
    commit_delivery_uuid: string | null;
    device_welcome_delivery_uuid: string | null;
  }>();
  if (existing) {
    if (existing.account_uuid === account.accountUuid && existing.device_uuid === requester.deviceId) {
      // The first wake-up can be lost when the already-joined sibling device
      // is backgrounded. The new device retries this durable pending request
      // with bounded backoff, so replay the invalidation to wake the source
      // again. No message or MLS key material is sent in this event.
      try {
        await publishDirectDeviceJoinWakeup(
          env, db, conversationId, account.accountUuid, Date.now(),
        );
      } catch {
        // The pending invitation remains durable and will be retried.
      }
      return json({ status: "pending", duplicate: true });
    }

    // A previous app install may have left an unadvanced invitation aimed at
    // another device. Re-target it only after it has been idle for a minute,
    // the new device has published its own KeyPackage, and no sibling has
    // claimed the previous target's package. Once a KeyPackage is claimed or a
    // Commit is persisted, the MLS epoch may already have advanced: never steal
    // that invitation.
    if (existing.account_uuid === account.accountUuid) {
      const now = Date.now();
      const newTargetPackage = await db.prepare(`
        SELECT 1 AS ok
        FROM mls_key_packages
        WHERE account_uuid = ? AND device_uuid = ?
          AND claimed_at IS NULL AND expires_at > ?
        LIMIT 1
      `).bind(account.accountUuid, requester.deviceId, now).first<{ ok: number }>();
      const canRetarget = canRetargetUnadvancedDirectDeviceInvite({
        pendingAccountUuid: existing.account_uuid,
        pendingDeviceId: existing.device_uuid,
        pendingCreatedAt: existing.created_at,
        pendingSourceDeviceId: existing.source_device_uuid,
        pendingKeyPackageId: existing.key_package_uuid,
        pendingCommitDeliveryId: existing.commit_delivery_uuid,
        pendingWelcomeDeliveryId: existing.device_welcome_delivery_uuid,
        requesterAccountUuid: account.accountUuid,
        requesterDeviceId: requester.deviceId,
        requesterHasFreshKeyPackage: Boolean(newTargetPackage),
        now,
      });
      if (canRetarget) {
        const retargeted = await db.prepare(`
          UPDATE mls_direct_device_pending_invites
          SET device_uuid = ?, created_at = ?
          WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?
            AND created_at = ?
            AND source_device_uuid IS NULL AND key_package_uuid IS NULL
            AND commit_delivery_uuid IS NULL AND device_welcome_delivery_uuid IS NULL
            AND EXISTS (
              SELECT 1 FROM mls_key_packages fresh
              WHERE fresh.account_uuid = ? AND fresh.device_uuid = ?
                AND fresh.claimed_at IS NULL AND fresh.expires_at > ?
            )
        `).bind(
          requester.deviceId, now,
          conversationId, account.accountUuid, existing.device_uuid, existing.created_at,
          account.accountUuid, requester.deviceId, now,
        ).run();
        if (retargeted.meta.changes === 1) {
          await publishDirectDeviceJoinWakeup(
            env, db, conversationId, account.accountUuid, now,
          );
          return json({ status: "pending", duplicate: true, retargeted: true });
        }
      }

      // Wake the already-joined source device even when this invite belongs to
      // an older target. It can finish that exact Welcome; we never redirect a
      // Commit that may already be in flight.
      const sourceDevices = await db.prepare(`
        SELECT membership.device_uuid
        FROM mls_direct_device_memberships membership
        INNER JOIN account_devices device
          ON device.device_uuid = membership.device_uuid
         AND device.account_uuid = membership.account_uuid
         AND device.revoked_at IS NULL
        WHERE membership.conversation_uuid = ?
          AND membership.account_uuid = ?
          AND membership.device_uuid <> ?
        ORDER BY membership.joined_at ASC, membership.device_uuid ASC
        LIMIT 1
      `).bind(conversationId, account.accountUuid, existing.device_uuid)
        .first<{ device_uuid: string }>();
      if (sourceDevices) {
        await publishLiveEventToDevices(env, [{
          accountUuid: account.accountUuid,
          deviceId: sourceDevices.device_uuid,
        }], {
          type: "conversation.changed",
          conversationId,
          createdAt: now,
        });
      }
    }
    return json({ error: "direct_device_invitation_pending" }, 409);
  }

  try {
    await db.prepare(`
      INSERT INTO mls_direct_device_pending_invites
        (conversation_uuid, account_uuid, device_uuid, created_at)
      SELECT ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM mls_direct_device_memberships source
        INNER JOIN account_devices device
          ON device.device_uuid = source.device_uuid
         AND device.account_uuid = source.account_uuid
         AND device.revoked_at IS NULL
        WHERE source.conversation_uuid = ?
          AND source.account_uuid = ?
          AND source.device_uuid = ?
      )
    `).bind(
      conversationId, account.accountUuid, requester.deviceId, Date.now(),
      conversationId, account.accountUuid, sourceDevice.device_uuid,
    ).run();
  } catch {
    return json({ error: "direct_device_join_unavailable" }, 503);
  }

  await publishDirectDeviceJoinWakeup(
    env, db, conversationId, account.accountUuid, Date.now(),
  );
  return json({ status: "pending", duplicate: false }, 201);
}

async function listKeyPackages(
  request: Request,
  conversationId: string,
  account: Account,
  db: D1Database,
  url: URL,
): Promise<Response> {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  if (!(await isConversationMember(db, conversationId, account.accountUuid))) {
    return json({ error: "conversation_not_found" }, 404);
  }

  const now = Date.now();
  await db.prepare("DELETE FROM mls_deliveries WHERE conversation_uuid = ? AND expires_at <= ?")
    .bind(conversationId, now).run();
  if (!(await consumeRateLimit(db, account.accountUuid, "delivery-poll", 120, 60_000, now))) {
    return json({ error: "rate_limited" }, 429);
  }
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 20 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    return json({ error: "invalid_limit" }, 400);
  }

  const groupSchema = await db.prepare(`
    SELECT COUNT(*) AS installed
    FROM sqlite_master
    WHERE type = 'table'
      AND name IN ('conversation_groups', 'conversation_group_pending_invites')
  `).first<{ installed: number }>();
  const hasGroupInvitationSchema = (groupSchema?.installed ?? 0) === 2;
  const rows = hasGroupInvitationSchema
    ? await db.prepare(`
        SELECT kp.package_uuid, a.public_id, kp.device_uuid, d.signing_key_fingerprint,
          d.signing_public_key, kp.payload_sha256, kp.created_at, kp.expires_at,
          CASE WHEN EXISTS (
            SELECT 1
            FROM conversation_group_pending_invites pending
            WHERE pending.conversation_uuid = ?
              AND pending.account_uuid = kp.account_uuid
              AND pending.device_uuid IS NULL
              AND kp.account_uuid <> ?
              AND EXISTS (
                SELECT 1 FROM conversation_group_devices existing_target
                WHERE existing_target.conversation_uuid = pending.conversation_uuid
                  AND existing_target.account_uuid = pending.account_uuid
                  AND existing_target.device_uuid <> kp.device_uuid
              )
          ) THEN 1 ELSE 0 END AS group_device_join_requested,
          CASE WHEN EXISTS (
            SELECT 1
            FROM mls_direct_device_pending_invites pending
            INNER JOIN conversations direct_conversation
              ON direct_conversation.conversation_uuid = pending.conversation_uuid
             AND direct_conversation.kind = 'direct'
            WHERE pending.conversation_uuid = ?
              AND pending.account_uuid = kp.account_uuid
              AND pending.device_uuid = kp.device_uuid
              AND pending.source_device_uuid IS NULL
              AND pending.key_package_uuid IS NULL
              AND pending.commit_delivery_uuid IS NULL
              AND pending.device_welcome_delivery_uuid IS NULL
              AND kp.account_uuid <> ?
              AND EXISTS (
                SELECT 1
                FROM mls_direct_device_memberships source
                INNER JOIN account_devices source_device
                  ON source_device.device_uuid = source.device_uuid
                 AND source_device.account_uuid = source.account_uuid
                 AND source_device.revoked_at IS NULL
                WHERE source.conversation_uuid = pending.conversation_uuid
                  AND source.account_uuid = ?
                  AND source.device_uuid = ?
              )
          ) THEN 1 ELSE 0 END AS direct_device_join_requested
        FROM mls_key_packages kp
        INNER JOIN accounts a ON a.account_uuid = kp.account_uuid
        INNER JOIN account_devices d ON d.device_uuid = kp.device_uuid
        INNER JOIN conversation_members member
          ON member.conversation_uuid = ? AND member.account_uuid = kp.account_uuid
        WHERE kp.claimed_at IS NULL
          AND kp.expires_at > ?
          AND d.revoked_at IS NULL
          AND kp.device_uuid <> COALESCE(?, '')
          AND (
            kp.account_uuid <> ?
            OR (
              EXISTS (
                SELECT 1 FROM conversation_group_pending_invites pending
                WHERE pending.conversation_uuid = ?
                  AND pending.account_uuid = kp.account_uuid
                  AND pending.device_uuid IS NULL
              )
              AND NOT EXISTS (
                SELECT 1 FROM conversation_group_devices joined
                WHERE joined.conversation_uuid = ?
                  AND joined.account_uuid = kp.account_uuid
                  AND joined.device_uuid = kp.device_uuid
              )
            )
            OR (
              EXISTS (
                SELECT 1 FROM mls_direct_device_pending_invites pending
                WHERE pending.conversation_uuid = ?
                  AND pending.account_uuid = kp.account_uuid
                  AND pending.device_uuid = kp.device_uuid
                  AND pending.source_device_uuid IS NULL
              )
              AND EXISTS (
                SELECT 1 FROM mls_direct_device_memberships source
                WHERE source.conversation_uuid = ?
                  AND source.account_uuid = kp.account_uuid
                  AND source.device_uuid = ?
              )
              AND NOT EXISTS (
                SELECT 1 FROM mls_direct_device_memberships joined
                WHERE joined.conversation_uuid = ?
                  AND joined.account_uuid = kp.account_uuid
                  AND joined.device_uuid = kp.device_uuid
              )
            )
          )
          AND (
            NOT EXISTS (
              SELECT 1 FROM conversations group_conversation
              WHERE group_conversation.conversation_uuid = ?
                AND group_conversation.kind = 'group'
            )
            OR EXISTS (
              SELECT 1 FROM conversation_group_devices requester_joined
              INNER JOIN account_devices requester_device
                ON requester_device.device_uuid = requester_joined.device_uuid
               AND requester_device.account_uuid = requester_joined.account_uuid
               AND requester_device.revoked_at IS NULL
              WHERE requester_joined.conversation_uuid = ?
                AND requester_joined.account_uuid = ?
                AND requester_joined.device_uuid = ?
            )
          )
          AND (
            NOT EXISTS (
              SELECT 1 FROM conversations group_conversation
              WHERE group_conversation.conversation_uuid = ?
                AND group_conversation.kind = 'group'
            )
            OR EXISTS (
              SELECT 1 FROM conversation_group_pending_invites pending
              WHERE pending.conversation_uuid = ?
                AND pending.account_uuid = kp.account_uuid
                AND pending.device_uuid IS NULL
            )
          )
        ORDER BY group_device_join_requested DESC, direct_device_join_requested DESC, kp.created_at DESC, kp.package_uuid DESC
        LIMIT ?
      `).bind(
        conversationId, account.accountUuid,
        conversationId, account.accountUuid, account.accountUuid, account.deviceId,
        conversationId, now, account.deviceId, account.accountUuid, conversationId,
        conversationId, conversationId, conversationId, account.deviceId,
        conversationId, conversationId, conversationId, account.accountUuid,
        account.deviceId, conversationId, conversationId, limit,
      ).all<OpaqueRow>()
    : await db.prepare(`
        SELECT kp.package_uuid, a.public_id, kp.device_uuid, d.signing_key_fingerprint,
          d.signing_public_key, kp.payload_sha256, kp.created_at, kp.expires_at,
          0 AS group_device_join_requested,
          CASE WHEN EXISTS (
            SELECT 1
            FROM mls_direct_device_pending_invites pending
            INNER JOIN conversations direct_conversation
              ON direct_conversation.conversation_uuid = pending.conversation_uuid
             AND direct_conversation.kind = 'direct'
            WHERE pending.conversation_uuid = ?
              AND pending.account_uuid = kp.account_uuid
              AND pending.device_uuid = kp.device_uuid
              AND pending.source_device_uuid IS NULL
              AND pending.key_package_uuid IS NULL
              AND pending.commit_delivery_uuid IS NULL
              AND pending.device_welcome_delivery_uuid IS NULL
              AND kp.account_uuid <> ?
              AND EXISTS (
                SELECT 1
                FROM mls_direct_device_memberships source
                INNER JOIN account_devices source_device
                  ON source_device.device_uuid = source.device_uuid
                 AND source_device.account_uuid = source.account_uuid
                 AND source_device.revoked_at IS NULL
                WHERE source.conversation_uuid = pending.conversation_uuid
                  AND source.account_uuid = ?
                  AND source.device_uuid = ?
              )
          ) THEN 1 ELSE 0 END AS direct_device_join_requested
        FROM mls_key_packages kp
        INNER JOIN accounts a ON a.account_uuid = kp.account_uuid
        INNER JOIN account_devices d ON d.device_uuid = kp.device_uuid
        INNER JOIN conversation_members owner
          ON owner.conversation_uuid = ? AND owner.account_uuid = kp.account_uuid
        WHERE kp.account_uuid <> ?
          AND kp.claimed_at IS NULL
          AND kp.expires_at > ?
          AND d.revoked_at IS NULL
        ORDER BY group_device_join_requested DESC, direct_device_join_requested DESC, kp.created_at DESC, kp.package_uuid DESC
        LIMIT ?
      `).bind(
        conversationId, account.accountUuid, account.accountUuid, account.deviceId,
        conversationId, account.accountUuid, now, limit,
      ).all<OpaqueRow>();

  return json({
    keyPackages: rows.results.map((row) => ({
      packageId: row.package_uuid,
      ownerPublicId: row.public_id,
      deviceId: row.device_uuid,
      signingKeyFingerprint: row.signing_key_fingerprint,
      signingPublicKey: row.signing_public_key,
      digest: row.payload_sha256,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      directDeviceJoinRequested: row.direct_device_join_requested === 1,
      groupDeviceJoinRequested: row.group_device_join_requested === 1,
    })),
  });
}

async function claimKeyPackage(
  request: Request,
  url: URL,
  conversationId: string,
  packageId: string,
  account: Account,
  db: D1Database,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!(await isConversationMember(db, conversationId, account.accountUuid))) {
    return json({ error: "conversation_not_found" }, 404);
  }

  const emptyBodyDigest = await digestMlsRequestBody(new Uint8Array(0));
  const requester = await verifyMlsDeviceRequest(request, url, account, db, emptyBodyDigest);
  if ("response" in requester) return requester.response;
  const now = Date.now();
  if (!(await consumeRateLimit(db, account.accountUuid, "key-package-claim", 30, 60 * 60 * 1000, now))) {
    return json({ error: "rate_limited" }, 429);
  }

  const claimed = await db.prepare(`
    UPDATE mls_key_packages
    SET claimed_by_account_uuid = ?, claimed_by_device_uuid = ?, claimed_at = ?
    WHERE package_uuid = ?
      AND claimed_at IS NULL
      AND expires_at > ?
      AND device_uuid <> ?
      AND (
        account_uuid <> ?
        OR EXISTS (
          SELECT 1 FROM conversation_group_pending_invites pending
          WHERE pending.conversation_uuid = ?
            AND pending.account_uuid = ?
            AND pending.device_uuid IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM conversation_group_devices joined
              WHERE joined.conversation_uuid = pending.conversation_uuid
                AND joined.account_uuid = pending.account_uuid
                AND joined.device_uuid = mls_key_packages.device_uuid
            )
        )
        OR EXISTS (
          SELECT 1 FROM mls_direct_device_pending_invites pending
          WHERE pending.conversation_uuid = ?
            AND pending.account_uuid = mls_key_packages.account_uuid
            AND pending.device_uuid = mls_key_packages.device_uuid
            AND pending.source_device_uuid IS NULL
            AND EXISTS (
              SELECT 1 FROM mls_direct_device_memberships source
              WHERE source.conversation_uuid = pending.conversation_uuid
                AND source.account_uuid = pending.account_uuid
                AND source.device_uuid = ?
            )
            AND NOT EXISTS (
              SELECT 1 FROM mls_direct_device_memberships joined
              WHERE joined.conversation_uuid = pending.conversation_uuid
                AND joined.account_uuid = pending.account_uuid
                AND joined.device_uuid = mls_key_packages.device_uuid
            )
        )
      )
      AND EXISTS (
        SELECT 1 FROM conversation_members requester
        WHERE requester.conversation_uuid = ?
          AND requester.account_uuid = ?
      )
      AND (
        NOT EXISTS (
          SELECT 1 FROM conversations group_conversation
          WHERE group_conversation.conversation_uuid = ?
            AND group_conversation.kind = 'group'
        )
        OR EXISTS (
          SELECT 1 FROM conversation_group_devices requester_joined
          INNER JOIN account_devices requester_device
            ON requester_device.device_uuid = requester_joined.device_uuid
           AND requester_device.account_uuid = requester_joined.account_uuid
           AND requester_device.revoked_at IS NULL
          WHERE requester_joined.conversation_uuid = ?
            AND requester_joined.account_uuid = ?
            AND requester_joined.device_uuid = ?
        )
      )
      AND EXISTS (
        SELECT 1 FROM conversation_members owner
        WHERE owner.conversation_uuid = ?
          AND owner.account_uuid = mls_key_packages.account_uuid
      )
      AND EXISTS (
        SELECT 1 FROM account_devices device
        WHERE device.device_uuid = mls_key_packages.device_uuid
          AND device.account_uuid = mls_key_packages.account_uuid
          AND device.revoked_at IS NULL
      )
  `).bind(
    account.accountUuid,
    requester.deviceId,
    now,
    packageId,
    now,
    requester.deviceId,
    account.accountUuid,
    conversationId,
    account.accountUuid,
    conversationId,
    requester.deviceId,
    conversationId,
    account.accountUuid,
    conversationId,
    conversationId,
    account.accountUuid,
    requester.deviceId,
    conversationId,
  ).run();

  // Repeating the same claim after a lost response is idempotent for that recipient.
  const row = await db.prepare(`
    SELECT kp.payload, kp.payload_sha256, kp.created_at, kp.expires_at,
      a.public_id AS owner_public_id,
      kp.account_uuid AS owner_account_uuid,
      kp.device_uuid,
      device.signing_key_fingerprint,
      device.signing_public_key
    FROM mls_key_packages kp
    INNER JOIN accounts a ON a.account_uuid = kp.account_uuid
    INNER JOIN conversation_members owner
      ON owner.conversation_uuid = ? AND owner.account_uuid = kp.account_uuid
    INNER JOIN account_devices device
      ON device.device_uuid = kp.device_uuid AND device.revoked_at IS NULL
    WHERE kp.package_uuid = ?
      AND kp.claimed_by_account_uuid = ?
      AND kp.claimed_by_device_uuid = ?
      AND kp.expires_at > ?
  `).bind(conversationId, packageId, account.accountUuid, requester.deviceId, now).first<OpaqueRow>();

  if (!row) {
    return json({ error: "key_package_not_available" }, 404);
  }
  const payload = asBytes(row.payload);
  if (!payload || payload.byteLength === 0 || payload.byteLength > MAX_OPAQUE_PAYLOAD_BYTES) {
    return json({ error: "key_package_storage_invalid" }, 503);
  }

  try {
    await publishLiveEvent(env, [String(row.owner_account_uuid)], {
      type: "conversation.changed",
      conversationId: null,
      createdAt: now,
    });
  } catch {
    // The durable package count is reconciled again on the owner's next login.
  }

  return json({
    keyPackage: {
      packageId,
      ownerPublicId: row.owner_public_id,
      deviceId: row.device_uuid,
      signingKeyFingerprint: row.signing_key_fingerprint,
      signingPublicKey: row.signing_public_key,
      digest: row.payload_sha256,
      payload: toBase64Url(payload),
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    },
  });
}

async function claimDeviceRevocation(
  request: Request,
  url: URL,
  conversationId: string,
  targetDeviceId: string,
  account: Account,
  db: D1Database,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!(await isConversationMember(db, conversationId, account.accountUuid))) {
    return json({ error: "conversation_not_found" }, 404);
  }

  const emptyBodyDigest = await digestMlsRequestBody(new Uint8Array(0));
  const requester = await verifyMlsDeviceRequest(request, url, account, db, emptyBodyDigest);
  if ("response" in requester) return requester.response;

  const target = await db.prepare(`
    SELECT device_uuid
    FROM account_devices
    WHERE device_uuid = ? AND account_uuid = ? AND revoked_at IS NOT NULL
  `).bind(targetDeviceId, account.accountUuid).first<{ device_uuid: string }>();
  if (!target) return json({ error: "revoked_device_not_found" }, 404);

  const groupOperationPending = await db.prepare(`
    SELECT 1 AS pending
    FROM conversation_group_pending_invites pending
    WHERE pending.conversation_uuid = ?
      AND NOT (
        pending.account_uuid = ?
        AND COALESCE(pending.device_uuid, '') = ?
      )
    UNION ALL
    SELECT 1 AS pending
    FROM mls_group_member_removal_coordinators
    WHERE conversation_uuid = ? AND delivery_uuid IS NULL
    UNION ALL
    SELECT 1 AS pending
    FROM mls_device_revocation_coordinators
    WHERE conversation_uuid = ? AND revoked_device_uuid <> ? AND delivery_uuid IS NULL
    LIMIT 1
  `).bind(
    conversationId, account.accountUuid, targetDeviceId,
    conversationId, conversationId, targetDeviceId,
  ).first<{ pending: number }>();
  if (groupOperationPending) {
    return json({
      error: "group_operation_pending",
      message: "Сначала заверши уже начатое изменение состава этой группы.",
    }, 409);
  }

  const now = Date.now();
  try {
    await db.batch([
      db.prepare(`
        INSERT OR IGNORE INTO mls_device_revocation_coordinators (
          conversation_uuid, account_uuid, revoked_device_uuid,
          coordinator_device_uuid, claim_generation, created_at
        )
        SELECT ?, ?, ?, ?, 1, ?
        WHERE EXISTS (
          SELECT 1 FROM account_devices requester
          WHERE requester.device_uuid = ?
            AND requester.account_uuid = ?
            AND requester.revoked_at IS NULL
        )
          AND EXISTS (
            SELECT 1 FROM account_devices revoked
            WHERE revoked.device_uuid = ?
              AND revoked.account_uuid = ?
              AND revoked.revoked_at IS NOT NULL
          )
          AND EXISTS (
            SELECT 1 FROM conversation_members member
            WHERE member.conversation_uuid = ?
              AND member.account_uuid = ?
          )
      `).bind(
        conversationId, account.accountUuid, targetDeviceId, requester.deviceId, now,
        requester.deviceId, account.accountUuid,
        targetDeviceId, account.accountUuid,
        conversationId, account.accountUuid,
      ),
      db.prepare(`
        UPDATE mls_device_revocation_coordinators
        SET coordinator_device_uuid = ?, claim_generation = claim_generation + 1
        WHERE conversation_uuid = ?
          AND account_uuid = ?
          AND revoked_device_uuid = ?
          AND coordinator_device_uuid IS NULL
          AND delivery_uuid IS NULL
          AND EXISTS (
            SELECT 1 FROM account_devices requester
            WHERE requester.device_uuid = ?
              AND requester.account_uuid = ?
              AND requester.revoked_at IS NULL
          )
          AND EXISTS (
            SELECT 1 FROM account_devices revoked
            WHERE revoked.device_uuid = ?
              AND revoked.account_uuid = ?
              AND revoked.revoked_at IS NOT NULL
          )
          AND EXISTS (
            SELECT 1 FROM conversation_members member
            WHERE member.conversation_uuid = ?
              AND member.account_uuid = ?
          )
      `).bind(
        requester.deviceId, conversationId, account.accountUuid, targetDeviceId,
        requester.deviceId, account.accountUuid,
        targetDeviceId, account.accountUuid,
        conversationId, account.accountUuid,
      ),
      db.prepare(`
        DELETE FROM conversation_group_pending_invites
        WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?
          AND EXISTS (
            SELECT 1 FROM mls_device_revocation_coordinators
            WHERE conversation_uuid = ? AND account_uuid = ?
              AND revoked_device_uuid = ? AND coordinator_device_uuid = ?
              AND delivery_uuid IS NULL
          )
      `).bind(
        conversationId, account.accountUuid, targetDeviceId,
        conversationId, account.accountUuid, targetDeviceId, requester.deviceId,
      ),
      db.prepare(`
        DELETE FROM mls_direct_device_pending_invites
        WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?
          AND EXISTS (
            SELECT 1 FROM mls_device_revocation_coordinators
            WHERE conversation_uuid = ? AND account_uuid = ?
              AND revoked_device_uuid = ? AND coordinator_device_uuid = ?
              AND delivery_uuid IS NULL
          )
      `).bind(
        conversationId, account.accountUuid, targetDeviceId,
        conversationId, account.accountUuid, targetDeviceId, requester.deviceId,
      ),
    ]);
  } catch {
    return json({ error: "device_revocation_coordination_unavailable" }, 503);
  }

  const state = await db.prepare(`
    SELECT coordinator_device_uuid, delivery_uuid, claim_generation
    FROM mls_device_revocation_coordinators
    WHERE conversation_uuid = ? AND account_uuid = ? AND revoked_device_uuid = ?
  `).bind(conversationId, account.accountUuid, targetDeviceId).first<{
    coordinator_device_uuid: string | null;
    delivery_uuid: string | null;
    claim_generation: number;
  }>();
  if (!state) return json({ error: "device_revocation_claim_rejected" }, 409);
  if (state.delivery_uuid !== null) {
    return json({
      status: "committed",
      deliveryId: state.delivery_uuid,
      claimGeneration: state.claim_generation,
      coordinatorIsCurrent: state.coordinator_device_uuid === requester.deviceId,
    });
  }
  if (state.coordinator_device_uuid === requester.deviceId) {
    return json({ status: "claimed", claimGeneration: state.claim_generation });
  }
  if (state.coordinator_device_uuid !== null) {
    return json({ status: "owned_elsewhere", claimGeneration: state.claim_generation });
  }
  return json({ error: "device_revocation_claim_raced" }, 409);
}

async function claimGroupMemberRemoval(
  request: Request,
  url: URL,
  conversationId: string,
  targetPublicId: string,
  account: Account,
  db: D1Database,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!isPublicAccountId(targetPublicId)) return json({ error: "invalid_group_member_id" }, 400);
  if (!(await isConversationMember(db, conversationId, account.accountUuid))) {
    return json({ error: "conversation_not_found" }, 404);
  }

  const emptyBodyDigest = await digestMlsRequestBody(new Uint8Array(0));
  const requester = await verifyMlsDeviceRequest(request, url, account, db, emptyBodyDigest);
  if ("response" in requester) return requester.response;

  const group = await db.prepare(`
    SELECT conversation.created_by, group_info.created_by_device_uuid,
      EXISTS (
        SELECT 1 FROM account_devices creator
        WHERE creator.device_uuid = group_info.created_by_device_uuid
          AND creator.account_uuid = conversation.created_by
          AND creator.revoked_at IS NULL
      ) AS creator_device_active,
      EXISTS (
        SELECT 1 FROM conversation_group_devices joined
        WHERE joined.conversation_uuid = conversation.conversation_uuid
          AND joined.account_uuid = conversation.created_by
          AND joined.device_uuid = group_info.created_by_device_uuid
      ) AS creator_device_joined
    FROM conversations conversation
    INNER JOIN conversation_groups group_info
      ON group_info.conversation_uuid = conversation.conversation_uuid
    WHERE conversation.conversation_uuid = ? AND conversation.kind = 'group'
  `).bind(conversationId).first<{
    created_by: string;
    created_by_device_uuid: string;
    creator_device_active: number;
    creator_device_joined: number;
  }>();
  if (!group) return json({ error: "group_not_found" }, 404);
  if (group.created_by !== account.accountUuid ||
      group.created_by_device_uuid !== requester.deviceId ||
      group.creator_device_active !== 1 ||
      group.creator_device_joined !== 1) {
    return json({
      error: "group_creator_device_required",
      message: "Исключать участников может только исходное активное устройство создателя группы.",
    }, 403);
  }

  const target = await db.prepare(
    "SELECT account_uuid FROM accounts WHERE public_id = ?",
  ).bind(targetPublicId).first<{ account_uuid: string }>();
  if (!target) return json({ error: "group_member_not_found" }, 404);
  if (target.account_uuid === account.accountUuid) {
    return json({ error: "group_creator_cannot_remove_self" }, 409);
  }

  // Recover a committed result after the target's live membership rows have
  // been retired. The coordinator is durable and never expires.
  const readState = () => db.prepare(`
    SELECT removed_device_uuid, coordinator_account_uuid, coordinator_device_uuid,
      delivery_uuid, claim_generation
    FROM mls_group_member_removal_coordinators
    WHERE conversation_uuid = ? AND removed_account_uuid = ?
  `).bind(conversationId, target.account_uuid).first<{
    removed_device_uuid: string;
    coordinator_account_uuid: string;
    coordinator_device_uuid: string;
    delivery_uuid: string | null;
    claim_generation: number;
  }>();

  const respondWithState = (state: {
    removed_device_uuid: string;
    coordinator_account_uuid: string;
    coordinator_device_uuid: string;
    delivery_uuid: string | null;
    claim_generation: number;
  }) => json({
    status: state.delivery_uuid === null ? "claimed" : "committed",
    conversationId,
    memberPublicId: targetPublicId,
    targetDeviceId: state.removed_device_uuid,
    ...(state.delivery_uuid === null ? {} : { deliveryId: state.delivery_uuid }),
    claimGeneration: state.claim_generation,
  });

  let existing = await readState();
  if (existing) {
    if (existing.coordinator_account_uuid !== account.accountUuid ||
        existing.coordinator_device_uuid !== requester.deviceId) {
      return json({ error: "group_member_removal_owned_elsewhere" }, 409);
    }
    return respondWithState(existing);
  }

  const targetDevice = await db.prepare(`
    SELECT joined.device_uuid
    FROM conversation_group_devices joined
    INNER JOIN conversation_members member
      ON member.conversation_uuid = joined.conversation_uuid
     AND member.account_uuid = joined.account_uuid
    INNER JOIN account_devices device
      ON device.device_uuid = joined.device_uuid
     AND device.account_uuid = joined.account_uuid
     AND device.revoked_at IS NULL
    WHERE joined.conversation_uuid = ? AND joined.account_uuid = ?
    ORDER BY joined.device_uuid ASC
    LIMIT 1
  `).bind(conversationId, target.account_uuid).first<{ device_uuid: string }>();
  if (!targetDevice) return json({ error: "group_member_not_joined" }, 409);

  const pendingInvite = await db.prepare(
    "SELECT 1 AS pending FROM conversation_group_pending_invites WHERE conversation_uuid = ?",
  ).bind(conversationId).first<{ pending: number }>();
  const pendingEpochChange = await db.prepare(`
    SELECT 1 AS pending
    FROM mls_device_revocation_coordinators
    WHERE conversation_uuid = ? AND delivery_uuid IS NULL
    UNION ALL
    SELECT 1 AS pending
    FROM mls_group_member_removal_coordinators
    WHERE conversation_uuid = ? AND removed_account_uuid <> ? AND delivery_uuid IS NULL
    LIMIT 1
  `).bind(conversationId, conversationId, target.account_uuid).first<{ pending: number }>();
  if (pendingInvite || pendingEpochChange) {
    return json({
      error: "group_operation_pending",
      message: "Сначала заверши уже начатое изменение состава этой группы.",
    }, 409);
  }

  try {
    await db.prepare(`
      INSERT OR IGNORE INTO mls_group_member_removal_coordinators (
        conversation_uuid, removed_account_uuid, removed_device_uuid,
        coordinator_account_uuid, coordinator_device_uuid, claim_generation, created_at
      ) VALUES (?, ?, ?, ?, ?, 1, ?)
    `).bind(
      conversationId,
      target.account_uuid,
      targetDevice.device_uuid,
      account.accountUuid,
      requester.deviceId,
      Date.now(),
    ).run();
  } catch {
    return json({ error: "group_member_removal_unavailable" }, 503);
  }

  existing = await readState();
  if (!existing || existing.coordinator_account_uuid !== account.accountUuid ||
      existing.coordinator_device_uuid !== requester.deviceId ||
      existing.removed_device_uuid !== targetDevice.device_uuid) {
    return json({ error: "group_member_removal_claim_raced" }, 409);
  }
  return respondWithState(existing);
}

async function sendDelivery(
  request: Request,
  url: URL,
  conversationId: string,
  account: Account,
  db: D1Database,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!(await isConversationMember(db, conversationId, account.accountUuid))) {
    return json({ error: "conversation_not_found" }, 404);
  }
  if (await isDirectConversationBlocked(db, conversationId, account.accountUuid)) {
    return json({ error: "contact_blocked", message: "Отправка защищённых сообщений заблокирована." }, 403);
  }
  if (!isBinaryRequest(request)) return json({ error: "content_type_must_be_octet_stream" }, 415);

  const clientMessageId = request.headers.get("Idempotency-Key");
  const packetType = request.headers.get("X-SKY-MLS-Type");
  const recipientPublicId = request.headers.get("X-SKY-Recipient-ID");
  const keyPackageId = request.headers.get("X-SKY-KeyPackage-ID");
  const excludeRecipientPublicId = request.headers.get("X-SKY-Exclude-Recipient-ID");
  const revocationTargetDeviceId = request.headers.get("X-SKY-MLS-Revocation-Target-ID");
  const groupMemberRemovalTargetPublicId = request.headers.get("X-SKY-MLS-Group-Removal-Target-ID");
  if (!clientMessageId || !CLIENT_MESSAGE_ID_PATTERN.test(clientMessageId) ||
      !packetType || !PACKET_TYPES.has(packetType)) {
    return json({ error: "invalid_delivery_headers" }, 400);
  }
  if (revocationTargetDeviceId !== null &&
      (!isUuid(revocationTargetDeviceId) ||
       packetType !== "commit" ||
       recipientPublicId !== null ||
       keyPackageId !== null ||
       excludeRecipientPublicId !== null)) {
    return json({ error: "invalid_device_revocation_commit_headers" }, 400);
  }
  if (groupMemberRemovalTargetPublicId !== null &&
      (!isPublicAccountId(groupMemberRemovalTargetPublicId) ||
       packetType !== "commit" ||
       recipientPublicId !== null ||
       keyPackageId !== null ||
       excludeRecipientPublicId !== null ||
       revocationTargetDeviceId !== null)) {
    return json({ error: "invalid_group_member_removal_commit_headers" }, 400);
  }

  let recipientUuid: string | null = null;
  let recipientDeviceUuid: string | null = null;
  let welcomeKeyPackageUuid: string | null = null;
  let welcomeRecipientPublicId: string | null = null;
  let excludedRecipientUuid: string | null = null;
  let excludedDeviceUuid: string | null = null;
  let excludedKeyPackageUuid: string | null = null;
  if (packetType === "welcome") {
    if (!isPublicAccountId(recipientPublicId)) {
      return json({ error: "welcome_recipient_required" }, 400);
    }
    if (!keyPackageId || !isUuid(keyPackageId)) {
      return json({ error: "welcome_key_package_required" }, 400);
    }
    welcomeRecipientPublicId = recipientPublicId;
    welcomeKeyPackageUuid = keyPackageId;
    if (excludeRecipientPublicId !== null) {
      return json({ error: "commit_exclusion_not_allowed_for_welcome" }, 400);
    }
  } else if (packetType === "commit" && excludeRecipientPublicId !== null) {
    // Syntax-check now, but validate a fresh claim only after the idempotency
    // lookup. A retry must still succeed after the one-time KeyPackage expires
    // or is pruned, because the durable exclusion row already records its identity.
    if (!isPublicAccountId(excludeRecipientPublicId) || !keyPackageId || !isUuid(keyPackageId) ||
        recipientPublicId !== null) {
      return json({ error: "invalid_commit_exclusion_headers" }, 400);
    }
  } else if (recipientPublicId !== null || keyPackageId !== null || excludeRecipientPublicId !== null) {
    return json({ error: "recipient_routing_only_allowed_for_welcome_or_commit_exclusion" }, 400);
  }

  const body = await readBoundedBody(request, MAX_OPAQUE_PAYLOAD_BYTES);
  if (body.tooLarge) return json({ error: "payload_too_large" }, 413);
  if (!body.bytes) return json({ error: "empty_or_invalid_payload" }, 400);

  const now = Date.now();
  await db.prepare("DELETE FROM mls_deliveries WHERE conversation_uuid = ? AND expires_at <= ?")
    .bind(conversationId, now).run();
  if (!(await consumeRateLimit(db, account.accountUuid, "delivery-send", 90, 60_000, now))) {
    return json({ error: "rate_limited" }, 429);
  }
  const digest = await digestMlsRequestBody(body.bytes);
  const senderDevice = await verifyMlsDeviceRequest(request, url, account, db, digest);
  if ("response" in senderDevice) return senderDevice.response;
  const senderDeviceUuid = senderDevice.deviceId;
  if (packetType === "welcome" && welcomeRecipientPublicId !== null && welcomeKeyPackageUuid !== null) {
    const recipient = await db.prepare(`
      SELECT kp.account_uuid, kp.device_uuid, kp.claimed_by_device_uuid
      FROM mls_key_packages kp
      INNER JOIN accounts a ON a.account_uuid = kp.account_uuid
      INNER JOIN conversation_members m
        ON m.conversation_uuid = ? AND m.account_uuid = kp.account_uuid
      INNER JOIN account_devices device
        ON device.device_uuid = kp.device_uuid
       AND device.account_uuid = kp.account_uuid
       AND device.revoked_at IS NULL
      WHERE a.public_id = ?
        AND kp.package_uuid = ?
        AND kp.claimed_by_account_uuid = ?
        AND kp.claimed_by_device_uuid = ?
        AND kp.claimed_at IS NOT NULL
    `).bind(
      conversationId,
      welcomeRecipientPublicId,
      welcomeKeyPackageUuid,
      account.accountUuid,
      senderDeviceUuid,
    ).first<{ account_uuid: string; device_uuid: string; claimed_by_device_uuid: string }>();
    if (!recipient) return json({ error: "welcome_key_package_not_claimed_from_recipient" }, 404);
    recipientUuid = recipient.account_uuid;
    recipientDeviceUuid = recipient.device_uuid;
  }
  const isSelfDeviceWelcome = packetType === "welcome" && recipientUuid === account.accountUuid;
  if (isSelfDeviceWelcome &&
      (recipientDeviceUuid === null || recipientDeviceUuid === senderDeviceUuid)) {
    return json({ error: "welcome_must_target_a_different_device" }, 400);
  }
  const conversation = await db.prepare(
    "SELECT kind FROM conversations WHERE conversation_uuid = ?",
  ).bind(conversationId).first<{ kind: string }>();
  // Legacy direct-message fixtures and older rows may not materialize the
  // conversation index row; only an explicit group kind enables device gating.
  const isNamedGroup = conversation?.kind === "group";
  const isNamedDirect = conversation?.kind === "direct";
  let isPeerDeviceWelcome = false;
  if (packetType === "welcome" && isNamedDirect && !isSelfDeviceWelcome &&
      recipientUuid !== null && recipientDeviceUuid !== null && welcomeKeyPackageUuid !== null) {
    const pending = await db.prepare(`
      SELECT 1 AS pending
      FROM mls_direct_device_pending_invites
      WHERE conversation_uuid = ?
        AND account_uuid = ?
        AND device_uuid = ?
        AND source_device_uuid = ?
        AND key_package_uuid = ?
        AND commit_delivery_uuid IS NOT NULL
      LIMIT 1
    `).bind(
      conversationId, recipientUuid, recipientDeviceUuid, senderDeviceUuid, welcomeKeyPackageUuid,
    ).first<{ pending: number }>();
    isPeerDeviceWelcome = Boolean(pending);
  }
  const isTargetedDeviceWelcome = isSelfDeviceWelcome || isPeerDeviceWelcome;
  if (groupMemberRemovalTargetPublicId !== null && !isNamedGroup) {
    return json({ error: "group_member_removal_requires_named_group" }, 400);
  }
  if (isNamedGroup) {
    let joinedSender: { ok: number } | null;
    try {
      joinedSender = await db.prepare(
        "SELECT 1 AS ok FROM conversation_group_devices " +
        "WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?",
      ).bind(conversationId, account.accountUuid, senderDeviceUuid).first<{ ok: number }>();
    } catch {
      return json({ error: "group_schema_not_ready" }, 503);
    }
    if (!joinedSender) return json({ error: "group_device_not_joined" }, 403);
  }

  // Group member-removal coordination was added by migration 0016. Do not
  // make ordinary direct messages depend on that later group-only schema:
  // Preview may already have the device-scoped delivery schema (0001-0013)
  // while its group migrations are still pending. Only a Remove Commit needs
  // to read the group-removal coordinator tables.
  const existingDeliveryQuery = groupMemberRemovalTargetPublicId === null
    ? db.prepare(`
        SELECT d.delivery_uuid, d.payload_sha256, d.created_at, d.conversation_uuid,
          d.packet_type, d.recipient_uuid, d.key_package_uuid,
          exclusion.excluded_account_uuid,
          exclusion.key_package_uuid AS excluded_key_package_uuid,
          exclusion.excluded_device_uuid,
          excluded_account.public_id AS excluded_public_id,
          coordination.revoked_device_uuid AS revocation_target_device_uuid,
          coordination.coordinator_device_uuid AS revocation_coordinator_device_uuid,
          NULL AS group_member_removal_public_id,
          NULL AS group_member_removal_coordinator_device_uuid
        FROM mls_deliveries d
        LEFT JOIN mls_delivery_exclusions exclusion ON exclusion.delivery_uuid = d.delivery_uuid
        LEFT JOIN accounts excluded_account ON excluded_account.account_uuid = exclusion.excluded_account_uuid
        LEFT JOIN mls_device_revocation_coordinators coordination ON coordination.delivery_uuid = d.delivery_uuid
        WHERE d.sender_uuid = ? AND d.client_message_id = ?
      `)
    : db.prepare(`
        SELECT d.delivery_uuid, d.payload_sha256, d.created_at, d.conversation_uuid,
          d.packet_type, d.recipient_uuid, d.key_package_uuid,
          exclusion.excluded_account_uuid, exclusion.key_package_uuid AS excluded_key_package_uuid,
          exclusion.excluded_device_uuid, excluded_account.public_id AS excluded_public_id,
          coordination.revoked_device_uuid AS revocation_target_device_uuid,
          coordination.coordinator_device_uuid AS revocation_coordinator_device_uuid,
          removed_group_member.public_id AS group_member_removal_public_id,
          group_removal.coordinator_device_uuid AS group_member_removal_coordinator_device_uuid
        FROM mls_deliveries d
        LEFT JOIN mls_delivery_exclusions exclusion ON exclusion.delivery_uuid = d.delivery_uuid
        LEFT JOIN accounts excluded_account ON excluded_account.account_uuid = exclusion.excluded_account_uuid
        LEFT JOIN mls_device_revocation_coordinators coordination ON coordination.delivery_uuid = d.delivery_uuid
        LEFT JOIN mls_group_member_removal_coordinators group_removal ON group_removal.delivery_uuid = d.delivery_uuid
        LEFT JOIN accounts removed_group_member ON removed_group_member.account_uuid = group_removal.removed_account_uuid
        WHERE d.sender_uuid = ? AND d.client_message_id = ?
      `);
  const existing = isTargetedDeviceWelcome
    ? null
    : await existingDeliveryQuery
        .bind(account.accountUuid, clientMessageId)
        .first<OpaqueRow>();
  if (isTargetedDeviceWelcome) {
    const selfWelcome = await db.prepare(`
      SELECT delivery_uuid, conversation_uuid, sender_device_uuid, recipient_device_uuid,
        key_package_uuid, payload_sha256, created_at
      FROM mls_device_welcome_deliveries
      WHERE sender_uuid = ? AND client_message_id = ?
    `).bind(account.accountUuid, clientMessageId).first<OpaqueRow>();
    if (selfWelcome) {
      if (selfWelcome.conversation_uuid !== conversationId ||
          selfWelcome.sender_device_uuid !== senderDeviceUuid ||
          selfWelcome.recipient_device_uuid !== recipientDeviceUuid ||
          selfWelcome.key_package_uuid !== welcomeKeyPackageUuid ||
          !constantTimeEqual(String(selfWelcome.payload_sha256), digest)) {
        return json({ error: "idempotency_conflict" }, 409);
      }
      if (isNamedDirect) {
        const linked = await db.prepare(`
          UPDATE mls_direct_device_pending_invites
          SET device_welcome_delivery_uuid = ?
          WHERE conversation_uuid = ?
            AND account_uuid = ?
            AND device_uuid = ?
            AND source_device_uuid = ?
            AND key_package_uuid = ?
            AND commit_delivery_uuid IS NOT NULL
            AND (device_welcome_delivery_uuid IS NULL OR device_welcome_delivery_uuid = ?)
            AND EXISTS (
              SELECT 1 FROM mls_device_welcome_deliveries welcome
              WHERE welcome.delivery_uuid = ?
                AND welcome.conversation_uuid = ?
                AND welcome.sender_uuid = ?
                AND welcome.sender_device_uuid = ?
                AND welcome.recipient_uuid = ?
                AND welcome.recipient_device_uuid = ?
                AND welcome.key_package_uuid = ?
            )
        `).bind(
          String(selfWelcome.delivery_uuid), conversationId, recipientUuid,
          recipientDeviceUuid, senderDeviceUuid, welcomeKeyPackageUuid,
          String(selfWelcome.delivery_uuid),
          String(selfWelcome.delivery_uuid), conversationId, account.accountUuid,
          senderDeviceUuid, recipientUuid, recipientDeviceUuid, welcomeKeyPackageUuid,
        ).run();
        if (linked.meta.changes !== 1) {
          return json({ error: "direct_device_welcome_pending_mismatch" }, 409);
        }
      }
      await publishLiveEventToDevices(env, [{
        accountUuid: recipientUuid ?? account.accountUuid,
        deviceId: String(selfWelcome.recipient_device_uuid),
      }], {
        type: "conversation.changed",
        conversationId,
        createdAt: Number(selfWelcome.created_at),
      });
      return json({
        ok: true,
        deliveryId: selfWelcome.delivery_uuid,
        digest,
        createdAt: selfWelcome.created_at,
        duplicate: true,
      });
    }
  }
  if (existing) {
    if (
      existing.conversation_uuid !== conversationId ||
      existing.packet_type !== packetType ||
      existing.recipient_uuid !== recipientUuid ||
      existing.key_package_uuid !== welcomeKeyPackageUuid ||
      existing.excluded_public_id !== excludeRecipientPublicId ||
      existing.excluded_key_package_uuid !== (excludeRecipientPublicId === null ? null : keyPackageId) ||
      (existing.revocation_target_device_uuid ?? null) !== revocationTargetDeviceId ||
      (revocationTargetDeviceId !== null &&
        existing.revocation_coordinator_device_uuid !== senderDeviceUuid) ||
      (existing.group_member_removal_public_id ?? null) !== groupMemberRemovalTargetPublicId ||
      (groupMemberRemovalTargetPublicId !== null &&
        existing.group_member_removal_coordinator_device_uuid !== senderDeviceUuid) ||
      !constantTimeEqual(String(existing.payload_sha256), digest)
    ) {
      return json({ error: "idempotency_conflict" }, 409);
    }
    const retryRecipients = await db.prepare(
      "SELECT DISTINCT account_uuid, device_uuid FROM mls_device_delivery_receipts WHERE delivery_uuid = ?",
    ).bind(String(existing.delivery_uuid)).all<{
      account_uuid: string;
      device_uuid: string;
    }>();
    await publishLiveEventToDevices(
      env,
      retryRecipients.results.map((row) => ({
        accountUuid: row.account_uuid,
        deviceId: row.device_uuid,
      })),
      {
        type: existing.packet_type === "application" ? "message.created" : "conversation.changed",
        conversationId,
        createdAt: Number(existing.created_at),
      },
    );
    return json({
      ok: true,
      deliveryId: existing.delivery_uuid,
      digest,
      createdAt: existing.created_at,
      duplicate: true,
    });
  }

  if (packetType === "commit" && excludeRecipientPublicId !== null && keyPackageId !== null) {
    const excluded = await db.prepare(`
      SELECT kp.account_uuid, kp.device_uuid
      FROM mls_key_packages kp
      INNER JOIN accounts a ON a.account_uuid = kp.account_uuid
      INNER JOIN conversation_members member
        ON member.conversation_uuid = ? AND member.account_uuid = kp.account_uuid
      INNER JOIN account_devices device
        ON device.device_uuid = kp.device_uuid AND device.revoked_at IS NULL
      WHERE a.public_id = ?
        AND kp.package_uuid = ?
        AND kp.claimed_by_account_uuid = ?
        AND kp.claimed_by_device_uuid = ?
        AND kp.claimed_at IS NOT NULL
        AND kp.expires_at > ?
        AND kp.device_uuid <> ?
        AND (kp.account_uuid <> ? OR EXISTS (
          SELECT 1 FROM conversation_group_pending_invites pending
          WHERE pending.conversation_uuid = ?
            AND pending.account_uuid = kp.account_uuid
            AND pending.device_uuid IS NULL
        ) OR EXISTS (
          SELECT 1 FROM mls_direct_device_pending_invites pending
          WHERE pending.conversation_uuid = ?
            AND pending.account_uuid = kp.account_uuid
            AND pending.device_uuid = kp.device_uuid
            AND pending.source_device_uuid IS NULL
            AND EXISTS (
              SELECT 1 FROM mls_direct_device_memberships source
              WHERE source.conversation_uuid = pending.conversation_uuid
                AND source.account_uuid = pending.account_uuid
                AND source.device_uuid = ?
            )
        ))
        AND (NOT EXISTS (
          SELECT 1 FROM conversations group_conversation
          WHERE group_conversation.conversation_uuid = ?
            AND group_conversation.kind = 'group'
        ) OR EXISTS (
          SELECT 1 FROM conversation_group_pending_invites pending
          WHERE pending.conversation_uuid = ? AND pending.account_uuid = kp.account_uuid
            AND pending.device_uuid IS NULL
        ))
        ${isNamedGroup ? `
        AND EXISTS (
          SELECT 1 FROM conversation_group_pending_invites pending
          WHERE pending.conversation_uuid = ?
            AND pending.account_uuid = kp.account_uuid
            AND pending.device_uuid IS NULL
            AND (
              pending.account_uuid = ?
              OR EXISTS (
                SELECT 1 FROM conversation_group_devices existing_member
                WHERE existing_member.conversation_uuid = pending.conversation_uuid
                  AND existing_member.account_uuid = pending.account_uuid
                  AND existing_member.device_uuid <> kp.device_uuid
              )
              OR EXISTS (
                SELECT 1 FROM conversations group_conversation
                INNER JOIN conversation_groups group_info
                  ON group_info.conversation_uuid = group_conversation.conversation_uuid
                WHERE group_conversation.conversation_uuid = pending.conversation_uuid
                  AND group_conversation.created_by = ?
                  AND group_info.created_by_device_uuid = ?
              )
            )
        )
        ` : ""}
    `).bind(
      conversationId,
      excludeRecipientPublicId,
      keyPackageId,
      account.accountUuid,
      senderDeviceUuid,
      now,
      senderDeviceUuid,
      account.accountUuid,
      conversationId,
      conversationId,
      senderDeviceUuid,
      conversationId,
      conversationId,
      ...(isNamedGroup ? [conversationId, account.accountUuid, account.accountUuid, senderDeviceUuid] : []),
    ).first<{ account_uuid: string; device_uuid: string }>();
    if (!excluded) return json({ error: "commit_exclusion_key_package_not_claimed" }, 404);
    excludedRecipientUuid = excluded.account_uuid;
    excludedDeviceUuid = excluded.device_uuid;
    excludedKeyPackageUuid = keyPackageId;
  }

  let directDeviceJoinPending = false;
  if (packetType === "commit" && !isNamedGroup &&
      excludedRecipientUuid !== null && excludedDeviceUuid !== null && excludedKeyPackageUuid !== null) {
    const pending = await db.prepare(`
      SELECT 1 AS pending
      FROM mls_direct_device_pending_invites pending
      WHERE pending.conversation_uuid = ?
        AND pending.account_uuid = ?
        AND pending.device_uuid = ?
        AND pending.source_device_uuid IS NULL
        AND pending.key_package_uuid IS NULL
        AND pending.commit_delivery_uuid IS NULL
        AND pending.device_welcome_delivery_uuid IS NULL
        AND EXISTS (
          SELECT 1 FROM mls_key_packages package
          WHERE package.package_uuid = ?
            AND package.account_uuid = pending.account_uuid
            AND package.device_uuid = pending.device_uuid
            AND package.claimed_by_account_uuid = ?
            AND package.claimed_by_device_uuid = ?
            AND package.claimed_at IS NOT NULL
        )
    `).bind(
      conversationId, excludedRecipientUuid, excludedDeviceUuid, excludedKeyPackageUuid,
      account.accountUuid, senderDeviceUuid,
    ).first<{ pending: number }>();
    directDeviceJoinPending = Boolean(pending);
  }

  const deliveryId = crypto.randomUUID();
  const expiresAt = now + DELIVERY_TTL_MS;
  if (isTargetedDeviceWelcome) {
    try {
      const storeWelcome = db.prepare(`
        INSERT INTO mls_device_welcome_deliveries (
          delivery_uuid, conversation_uuid, sender_uuid, sender_device_uuid,
          recipient_uuid, recipient_device_uuid, key_package_uuid,
          client_message_id, payload, payload_sha256, created_at, expires_at
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM conversation_group_pending_invites pending
          WHERE pending.conversation_uuid = ?
            AND pending.account_uuid = ?
            AND pending.device_uuid IS NULL
        )
        OR EXISTS (
          SELECT 1 FROM mls_direct_device_pending_invites pending
          WHERE pending.conversation_uuid = ?
            AND pending.account_uuid = ?
            AND pending.device_uuid = ?
            AND pending.key_package_uuid = ?
            AND pending.source_device_uuid = ?
            AND pending.commit_delivery_uuid IS NOT NULL
        )
      `).bind(
        deliveryId, conversationId, account.accountUuid, senderDeviceUuid,
        recipientUuid, recipientDeviceUuid, welcomeKeyPackageUuid,
        clientMessageId, body.bytes, digest, now, expiresAt,
        conversationId, recipientUuid,
        conversationId, recipientUuid, recipientDeviceUuid, welcomeKeyPackageUuid, senderDeviceUuid,
      );

      if (isNamedDirect) {
        const results = await db.batch([
          storeWelcome,
          db.prepare(`
            UPDATE mls_direct_device_pending_invites
            SET device_welcome_delivery_uuid = ?
            WHERE conversation_uuid = ?
              AND account_uuid = ?
              AND device_uuid = ?
              AND source_device_uuid = ?
              AND key_package_uuid = ?
              AND commit_delivery_uuid IS NOT NULL
              AND device_welcome_delivery_uuid IS NULL
              AND EXISTS (
                SELECT 1 FROM mls_device_welcome_deliveries welcome
                WHERE welcome.delivery_uuid = ?
                  AND welcome.conversation_uuid = ?
                  AND welcome.sender_uuid = ?
                  AND welcome.sender_device_uuid = ?
                  AND welcome.recipient_uuid = ?
                  AND welcome.recipient_device_uuid = ?
                  AND welcome.key_package_uuid = ?
              )
          `).bind(
            deliveryId, conversationId, recipientUuid, recipientDeviceUuid,
            senderDeviceUuid, welcomeKeyPackageUuid,
            deliveryId, conversationId, account.accountUuid, senderDeviceUuid,
            recipientUuid, recipientDeviceUuid, welcomeKeyPackageUuid,
          ),
        ]);
        if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
          return json({ error: "direct_device_welcome_link_unavailable" }, 503);
        }
      } else {
        const stored = await storeWelcome.run();
        if (stored.meta.changes !== 1) {
          return json({ error: "group_device_join_not_pending" }, 409);
        }
      }
      await publishLiveEventToDevices(env, [{
        accountUuid: recipientUuid ?? account.accountUuid,
        deviceId: recipientDeviceUuid!,
      }], {
        type: "conversation.changed",
        conversationId,
        createdAt: now,
      });
      return json({ ok: true, deliveryId, digest, createdAt: now, expiresAt, duplicate: false }, 201);
    } catch {
      return json({ error: "device_welcome_store_unavailable" }, 503);
    }
  }
  try {
    const deliveryInsert = groupMemberRemovalTargetPublicId !== null
      ? db.prepare(`
          INSERT INTO mls_deliveries (
            delivery_uuid, conversation_uuid, sender_uuid, sender_device_uuid, recipient_uuid, key_package_uuid, client_message_id,
            packet_type, payload, payload_sha256, created_at, expires_at
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE EXISTS (
            SELECT 1
            FROM mls_group_member_removal_coordinators removal
            INNER JOIN accounts target
              ON target.account_uuid = removal.removed_account_uuid
            INNER JOIN conversations group_conversation
              ON group_conversation.conversation_uuid = removal.conversation_uuid
            INNER JOIN conversation_groups group_info
              ON group_info.conversation_uuid = removal.conversation_uuid
            INNER JOIN conversation_group_devices target_membership
              ON target_membership.conversation_uuid = removal.conversation_uuid
             AND target_membership.account_uuid = removal.removed_account_uuid
             AND target_membership.device_uuid = removal.removed_device_uuid
            INNER JOIN account_devices target_device
              ON target_device.device_uuid = removal.removed_device_uuid
             AND target_device.account_uuid = removal.removed_account_uuid
             AND target_device.revoked_at IS NULL
            INNER JOIN account_devices coordinator
              ON coordinator.device_uuid = removal.coordinator_device_uuid
             AND coordinator.account_uuid = removal.coordinator_account_uuid
             AND coordinator.revoked_at IS NULL
            WHERE removal.conversation_uuid = ?
              AND target.public_id = ?
              AND removal.coordinator_account_uuid = ?
              AND removal.coordinator_device_uuid = ?
              AND removal.delivery_uuid IS NULL
              AND group_conversation.kind = 'group'
              AND group_conversation.created_by = removal.coordinator_account_uuid
              AND group_info.created_by_device_uuid = removal.coordinator_device_uuid
              AND removal.coordinator_device_uuid = ?
              AND NOT EXISTS (
                SELECT 1 FROM conversation_group_pending_invites pending
                WHERE pending.conversation_uuid = removal.conversation_uuid
              )
          )
        `).bind(
          deliveryId, conversationId, account.accountUuid, senderDeviceUuid, recipientUuid, welcomeKeyPackageUuid,
          clientMessageId, packetType, body.bytes, digest, now, expiresAt,
          conversationId, groupMemberRemovalTargetPublicId, account.accountUuid,
          senderDeviceUuid, senderDeviceUuid,
        )
      : packetType === "commit" && !isNamedGroup &&
        directDeviceJoinPending &&
        excludedRecipientUuid !== null && excludedDeviceUuid !== null && excludedKeyPackageUuid !== null
        ? db.prepare(`
            INSERT INTO mls_deliveries (
              delivery_uuid, conversation_uuid, sender_uuid, sender_device_uuid, recipient_uuid, key_package_uuid, client_message_id,
              packet_type, payload, payload_sha256, created_at, expires_at
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE EXISTS (
              SELECT 1 FROM mls_direct_device_pending_invites pending
              INNER JOIN mls_key_packages package
                ON package.package_uuid = ?
               AND package.account_uuid = pending.account_uuid
               AND package.device_uuid = pending.device_uuid
               AND package.claimed_by_account_uuid = ?
               AND package.claimed_by_device_uuid = ?
               AND package.claimed_at IS NOT NULL
              WHERE pending.conversation_uuid = ?
                AND pending.account_uuid = ?
                AND pending.device_uuid = ?
                AND pending.source_device_uuid IS NULL
                AND pending.key_package_uuid IS NULL
                AND pending.commit_delivery_uuid IS NULL
            )
          `).bind(
            deliveryId, conversationId, account.accountUuid, senderDeviceUuid, recipientUuid, welcomeKeyPackageUuid,
            clientMessageId, packetType, body.bytes, digest, now, expiresAt,
            excludedKeyPackageUuid, account.accountUuid, senderDeviceUuid,
            conversationId, excludedRecipientUuid, excludedDeviceUuid,
          )
        : revocationTargetDeviceId === null
          ? db.prepare(`
              INSERT INTO mls_deliveries (
                delivery_uuid, conversation_uuid, sender_uuid, sender_device_uuid, recipient_uuid, key_package_uuid, client_message_id,
                packet_type, payload, payload_sha256, created_at, expires_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(
              deliveryId, conversationId, account.accountUuid, senderDeviceUuid, recipientUuid, welcomeKeyPackageUuid,
              clientMessageId, packetType, body.bytes, digest, now, expiresAt,
            )
          : db.prepare(`
              INSERT INTO mls_deliveries (
                delivery_uuid, conversation_uuid, sender_uuid, sender_device_uuid, recipient_uuid, key_package_uuid, client_message_id,
                packet_type, payload, payload_sha256, created_at, expires_at
              )
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
              WHERE EXISTS (
                SELECT 1
                FROM mls_device_revocation_coordinators coordination
                INNER JOIN account_devices coordinator
                  ON coordinator.device_uuid = coordination.coordinator_device_uuid
                INNER JOIN account_devices revoked
                  ON revoked.device_uuid = coordination.revoked_device_uuid
                WHERE coordination.conversation_uuid = ?
                  AND coordination.account_uuid = ?
                  AND coordination.revoked_device_uuid = ?
                  AND coordination.coordinator_device_uuid = ?
                  AND coordination.delivery_uuid IS NULL
                  AND coordinator.account_uuid = coordination.account_uuid
                  AND coordinator.revoked_at IS NULL
                  AND revoked.account_uuid = coordination.account_uuid
                  AND revoked.revoked_at IS NOT NULL
              )
            `).bind(
              deliveryId, conversationId, account.accountUuid, senderDeviceUuid, recipientUuid, welcomeKeyPackageUuid,
              clientMessageId, packetType, body.bytes, digest, now, expiresAt,
              conversationId, account.accountUuid, revocationTargetDeviceId, senderDeviceUuid,
            );
    const statements = [deliveryInsert];
    if (revocationTargetDeviceId !== null) {
      statements.push(db.prepare(`
        UPDATE mls_device_revocation_coordinators
        SET delivery_uuid = ?, committed_at = ?
        WHERE conversation_uuid = ?
          AND account_uuid = ?
          AND revoked_device_uuid = ?
          AND coordinator_device_uuid = ?
          AND delivery_uuid IS NULL
          AND EXISTS (
            SELECT 1 FROM mls_deliveries delivery
            WHERE delivery.delivery_uuid = ?
              AND delivery.conversation_uuid = ?
              AND delivery.sender_uuid = ?
              AND delivery.packet_type = 'commit'
          )
      `).bind(
        deliveryId, now, conversationId, account.accountUuid,
        revocationTargetDeviceId, senderDeviceUuid, deliveryId, conversationId, account.accountUuid,
      ));
      statements.push(db.prepare(`
        DELETE FROM conversation_group_devices
        WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?
          AND EXISTS (
            SELECT 1 FROM mls_device_revocation_coordinators
            WHERE conversation_uuid = ? AND account_uuid = ?
              AND revoked_device_uuid = ? AND coordinator_device_uuid = ?
              AND delivery_uuid = ?
          )
      `).bind(
        conversationId, account.accountUuid, revocationTargetDeviceId,
        conversationId, account.accountUuid, revocationTargetDeviceId, senderDeviceUuid, deliveryId,
      ));
      statements.push(db.prepare(`
        DELETE FROM mls_direct_device_memberships
        WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?
          AND EXISTS (
            SELECT 1 FROM mls_device_revocation_coordinators
            WHERE conversation_uuid = ? AND account_uuid = ?
              AND revoked_device_uuid = ? AND coordinator_device_uuid = ?
              AND delivery_uuid = ?
          )
      `).bind(
        conversationId, account.accountUuid, revocationTargetDeviceId,
        conversationId, account.accountUuid, revocationTargetDeviceId, senderDeviceUuid, deliveryId,
      ));
    }
    if (groupMemberRemovalTargetPublicId !== null) {
      statements.push(db.prepare(`
        UPDATE mls_group_member_removal_coordinators
        SET delivery_uuid = ?, committed_at = ?
        WHERE conversation_uuid = ?
          AND removed_account_uuid = (
            SELECT account_uuid FROM accounts WHERE public_id = ?
          )
          AND coordinator_account_uuid = ?
          AND coordinator_device_uuid = ?
          AND delivery_uuid IS NULL
          AND EXISTS (
            SELECT 1 FROM mls_deliveries delivery
            WHERE delivery.delivery_uuid = ?
              AND delivery.conversation_uuid = ?
              AND delivery.sender_uuid = ?
              AND delivery.packet_type = 'commit'
          )
      `).bind(
        deliveryId, now, conversationId, groupMemberRemovalTargetPublicId,
        account.accountUuid, senderDeviceUuid, deliveryId, conversationId, account.accountUuid,
      ));
      // An INSERT..SELECT can create no delivery if its claim predicate no longer
      // holds. If the following coordinator UPDATE also affected no row, remove
      // only this uncoordinated packet before committing the D1 batch. This keeps
      // a rejected claim from leaving an idempotency row that blocks a safe retry.
      statements.push(db.prepare(`
        DELETE FROM mls_deliveries
        WHERE delivery_uuid = ?
          AND conversation_uuid = ?
          AND sender_uuid = ?
          AND packet_type = 'commit'
          AND NOT EXISTS (
            SELECT 1 FROM mls_group_member_removal_coordinators removal
            WHERE removal.conversation_uuid = ?
              AND removal.removed_account_uuid = (
                SELECT account_uuid FROM accounts WHERE public_id = ?
              )
              AND removal.coordinator_account_uuid = ?
              AND removal.coordinator_device_uuid = ?
              AND removal.delivery_uuid = ?
          )
      `).bind(
        deliveryId, conversationId, account.accountUuid,
        conversationId, groupMemberRemovalTargetPublicId,
        account.accountUuid, senderDeviceUuid, deliveryId,
      ));
    }
    if (excludedRecipientUuid !== null && excludedKeyPackageUuid !== null) {
      // Persist the exact claimed KeyPackage exclusion before recording a
      // direct sibling's Commit. The Welcome/epoch transition below must be
      // bound to this durable target-device proof, never to an account-only ID.
      statements.push(db.prepare(`
        INSERT INTO mls_delivery_exclusions (
          delivery_uuid, excluded_account_uuid, excluded_device_uuid, key_package_uuid, created_at
        )
        SELECT ?, ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM mls_deliveries
          WHERE delivery_uuid = ? AND conversation_uuid = ? AND sender_uuid = ?
        )
      `).bind(
        deliveryId, excludedRecipientUuid, excludedDeviceUuid, excludedKeyPackageUuid, now,
        deliveryId, conversationId, account.accountUuid,
      ));
    }
    let directDeviceJoinUpdateIndex: number | null = null;
    if (packetType === "commit" && !isNamedGroup && directDeviceJoinPending &&
        excludedRecipientUuid !== null && excludedDeviceUuid !== null && excludedKeyPackageUuid !== null) {
      directDeviceJoinUpdateIndex = statements.length;
      statements.push(db.prepare(`
        UPDATE mls_direct_device_pending_invites
        SET source_device_uuid = ?, key_package_uuid = ?, commit_delivery_uuid = ?
        WHERE conversation_uuid = ?
          AND account_uuid = ?
          AND device_uuid = ?
          AND source_device_uuid IS NULL
          AND key_package_uuid IS NULL
          AND commit_delivery_uuid IS NULL
          AND EXISTS (
            SELECT 1 FROM mls_key_packages package
            WHERE package.package_uuid = ?
              AND package.account_uuid = ?
              AND package.device_uuid = ?
              AND package.claimed_by_account_uuid = ?
              AND package.claimed_by_device_uuid = ?
              AND package.claimed_at IS NOT NULL
          )
          AND EXISTS (
            SELECT 1 FROM mls_deliveries delivery
            WHERE delivery.delivery_uuid = ?
              AND delivery.conversation_uuid = ?
              AND delivery.sender_uuid = ?
              AND delivery.sender_device_uuid = ?
              AND delivery.packet_type = 'commit'
          )
          AND EXISTS (
            SELECT 1 FROM mls_delivery_exclusions exclusion
            WHERE exclusion.delivery_uuid = ?
              AND exclusion.excluded_account_uuid = ?
              AND exclusion.excluded_device_uuid = ?
              AND exclusion.key_package_uuid = ?
          )
      `).bind(
        senderDeviceUuid, excludedKeyPackageUuid, deliveryId,
        conversationId, excludedRecipientUuid, excludedDeviceUuid,
        excludedKeyPackageUuid, excludedRecipientUuid, excludedDeviceUuid,
        account.accountUuid, senderDeviceUuid,
        deliveryId, conversationId, account.accountUuid, senderDeviceUuid,
        deliveryId, account.accountUuid, excludedDeviceUuid, excludedKeyPackageUuid,
      ));
    }
    if (isNamedGroup) {
      // The Welcome gets no receipt until the Commit/Welcome pair is finalized.
      // Commit/application packets go only to devices already in this MLS epoch.
      if (packetType !== "welcome") {
        const groupReceipts = groupMemberRemovalTargetPublicId !== null
          ? db.prepare([
              "INSERT INTO mls_device_delivery_receipts (delivery_uuid, account_uuid, device_uuid)",
              "SELECT ?, member.account_uuid, member.device_uuid",
              "FROM conversation_group_devices member",
              "INNER JOIN account_devices device",
              " ON device.device_uuid = member.device_uuid",
              " AND device.account_uuid = member.account_uuid",
              "WHERE member.conversation_uuid = ?",
              " AND device.revoked_at IS NULL",
              " AND device.device_uuid <> ?",
              " AND NOT EXISTS (",
              "  SELECT 1 FROM mls_group_member_removal_coordinators removal",
              "  WHERE removal.conversation_uuid = member.conversation_uuid",
              "   AND removal.removed_account_uuid = member.account_uuid",
              "   AND removal.removed_device_uuid = member.device_uuid",
              "   AND removal.coordinator_account_uuid = ?",
              "   AND removal.coordinator_device_uuid = ?",
              "   AND removal.delivery_uuid = ?",
              " )",
              " AND EXISTS (",
              "  SELECT 1 FROM mls_group_member_removal_coordinators removal",
              "  WHERE removal.conversation_uuid = ?",
              "   AND removal.coordinator_account_uuid = ?",
              "   AND removal.coordinator_device_uuid = ?",
              "   AND removal.delivery_uuid = ?",
              " )",
            ].join("\n")).bind(
              deliveryId, conversationId, senderDeviceUuid,
              account.accountUuid, senderDeviceUuid, deliveryId,
              conversationId, account.accountUuid, senderDeviceUuid, deliveryId,
            )
          : revocationTargetDeviceId === null
            ? db.prepare([
                "INSERT INTO mls_device_delivery_receipts (delivery_uuid, account_uuid, device_uuid)",
                "SELECT ?, member.account_uuid, member.device_uuid",
                "FROM conversation_group_devices member",
                "INNER JOIN account_devices device",
                " ON device.device_uuid = member.device_uuid",
                " AND device.account_uuid = member.account_uuid",
                "WHERE member.conversation_uuid = ?",
                " AND device.revoked_at IS NULL",
                " AND device.device_uuid <> ?",
                " AND (CAST(? AS TEXT) IS NULL OR device.device_uuid <> ?)",
              ].join("\n")).bind(
                deliveryId, conversationId, senderDeviceUuid,
                excludedDeviceUuid, excludedDeviceUuid,
              )
            : db.prepare([
                "INSERT INTO mls_device_delivery_receipts (delivery_uuid, account_uuid, device_uuid)",
                "SELECT ?, member.account_uuid, member.device_uuid",
                "FROM conversation_group_devices member",
                "INNER JOIN account_devices device",
                " ON device.device_uuid = member.device_uuid",
                " AND device.account_uuid = member.account_uuid",
                "WHERE member.conversation_uuid = ?",
                " AND device.revoked_at IS NULL",
                " AND device.device_uuid <> ?",
                " AND (CAST(? AS TEXT) IS NULL OR device.device_uuid <> ?)",
                " AND EXISTS (",
                "  SELECT 1 FROM mls_device_revocation_coordinators coordination",
                "  WHERE coordination.conversation_uuid = ?",
                "   AND coordination.account_uuid = ?",
                "   AND coordination.revoked_device_uuid = ?",
                "   AND coordination.coordinator_device_uuid = ?",
                "   AND coordination.delivery_uuid = ?",
                " )",
              ].join("\n")).bind(
                deliveryId, conversationId, senderDeviceUuid,
                excludedDeviceUuid, excludedDeviceUuid,
                conversationId, account.accountUuid, revocationTargetDeviceId,
                senderDeviceUuid, deliveryId,
              );
        statements.push(groupReceipts);
        if (packetType === "application" && revocationTargetDeviceId === null) {
          // A finalized invite has received its exact Welcome receipt but is not
          // yet a joined device. Queue the new-epoch application packet for that
          // one device; it can decrypt it only after accepting the Welcome.
          statements.push(db.prepare([
            "INSERT INTO mls_device_delivery_receipts (delivery_uuid, account_uuid, device_uuid)",
            "SELECT ?, pending.account_uuid, pending.device_uuid",
            "FROM conversation_group_pending_invites pending",
            "INNER JOIN mls_device_delivery_receipts welcome_receipt",
            " ON welcome_receipt.delivery_uuid = pending.welcome_delivery_uuid",
            " AND welcome_receipt.account_uuid = pending.account_uuid",
            " AND welcome_receipt.device_uuid = pending.device_uuid",
            "INNER JOIN account_devices device",
            " ON device.device_uuid = pending.device_uuid",
            " AND device.account_uuid = pending.account_uuid",
            " AND device.revoked_at IS NULL",
            "WHERE pending.conversation_uuid = ?",
            " AND pending.device_uuid IS NOT NULL",
            " AND pending.welcome_delivery_uuid IS NOT NULL",
            " AND pending.device_uuid <> ?",
          ].join("\n")).bind(deliveryId, conversationId, senderDeviceUuid));
        }
      }
    } else {
      if (packetType === "welcome") {
        // A normal direct Welcome is delivered only to the exact device whose
        // claimed KeyPackage it contains. Sibling devices do not share its private key.
        statements.push(db.prepare(`
          INSERT INTO mls_device_delivery_receipts (delivery_uuid, account_uuid, device_uuid)
          SELECT ?, member.account_uuid, device.device_uuid
          FROM conversation_members member
          INNER JOIN account_devices device ON device.account_uuid = member.account_uuid
          WHERE member.conversation_uuid = ?
            AND device.revoked_at IS NULL
            AND device.device_uuid <> ?
            AND device.device_uuid = ?
        `).bind(deliveryId, conversationId, senderDeviceUuid, recipientDeviceUuid));
      } else if (revocationTargetDeviceId !== null) {
        // A direct-chat Remove Commit is delivered only when this exact source
        // device owns the pending revocation coordinator for the target device.
        statements.push(db.prepare(`
          INSERT INTO mls_device_delivery_receipts (delivery_uuid, account_uuid, device_uuid)
          SELECT ?, member.account_uuid, member.device_uuid
          FROM mls_direct_device_memberships member
          INNER JOIN account_devices device
            ON device.device_uuid = member.device_uuid
           AND device.account_uuid = member.account_uuid
          WHERE member.conversation_uuid = ?
            AND device.revoked_at IS NULL
            AND member.device_uuid <> ?
            AND (CAST(? AS TEXT) IS NULL OR member.device_uuid <> ?)
            AND EXISTS (
              SELECT 1 FROM mls_device_revocation_coordinators coordination
              WHERE coordination.conversation_uuid = ?
                AND coordination.account_uuid = ?
                AND coordination.revoked_device_uuid = ?
                AND coordination.coordinator_device_uuid = ?
                AND coordination.delivery_uuid = ?
            )
        `).bind(
          deliveryId, conversationId, senderDeviceUuid,
          excludedDeviceUuid, excludedDeviceUuid,
          conversationId, account.accountUuid, revocationTargetDeviceId, senderDeviceUuid, deliveryId,
        ));
      } else {
        // Application and ordinary Commit packets go only to devices which
        // have already joined this direct MLS epoch. New devices wait for Welcome.
        statements.push(db.prepare(`
          INSERT INTO mls_device_delivery_receipts (delivery_uuid, account_uuid, device_uuid)
          SELECT ?, member.account_uuid, member.device_uuid
          FROM mls_direct_device_memberships member
          INNER JOIN account_devices device
            ON device.device_uuid = member.device_uuid
           AND device.account_uuid = member.account_uuid
          WHERE member.conversation_uuid = ?
            AND device.revoked_at IS NULL
            AND member.device_uuid <> ?
            AND (CAST(? AS TEXT) IS NULL OR member.device_uuid <> ?)
        `).bind(
          deliveryId, conversationId, senderDeviceUuid,
          excludedDeviceUuid, excludedDeviceUuid,
        ));
      }
    }
    if (groupMemberRemovalTargetPublicId !== null) {
      statements.push(db.prepare(`
        DELETE FROM mls_device_delivery_receipts
        WHERE account_uuid = (
          SELECT removed_account_uuid
          FROM mls_group_member_removal_coordinators
          WHERE delivery_uuid = ? AND conversation_uuid = ?
        )
          AND delivery_uuid IN (
            SELECT delivery_uuid FROM mls_deliveries WHERE conversation_uuid = ?
          )
          AND EXISTS (
            SELECT 1 FROM mls_group_member_removal_coordinators removal
            WHERE removal.delivery_uuid = ? AND removal.conversation_uuid = ?
          )
      `).bind(deliveryId, conversationId, conversationId, deliveryId, conversationId));
      statements.push(db.prepare(`
        DELETE FROM conversation_group_devices
        WHERE conversation_uuid = ?
          AND account_uuid = (
            SELECT removed_account_uuid
            FROM mls_group_member_removal_coordinators
            WHERE delivery_uuid = ? AND conversation_uuid = ?
          )
          AND EXISTS (
            SELECT 1 FROM mls_group_member_removal_coordinators removal
            WHERE removal.delivery_uuid = ? AND removal.conversation_uuid = ?
          )
      `).bind(conversationId, deliveryId, conversationId, deliveryId, conversationId));
      statements.push(db.prepare(`
        DELETE FROM conversation_members
        WHERE conversation_uuid = ?
          AND account_uuid = (
            SELECT removed_account_uuid
            FROM mls_group_member_removal_coordinators
            WHERE delivery_uuid = ? AND conversation_uuid = ?
          )
          AND NOT EXISTS (
            SELECT 1 FROM conversation_group_devices remaining
            WHERE remaining.conversation_uuid = conversation_members.conversation_uuid
              AND remaining.account_uuid = conversation_members.account_uuid
          )
          AND EXISTS (
            SELECT 1 FROM mls_group_member_removal_coordinators removal
            WHERE removal.delivery_uuid = ? AND removal.conversation_uuid = ?
          )
      `).bind(conversationId, deliveryId, conversationId, deliveryId, conversationId));
    }
    const batchResults = await db.batch(statements);
    if (directDeviceJoinUpdateIndex !== null &&
        batchResults[directDeviceJoinUpdateIndex]?.meta.changes !== 1) {
      return json({ error: "direct_device_invitation_raced" }, 409);
    }
    if (groupMemberRemovalTargetPublicId !== null &&
        (batchResults[0]?.meta.changes !== 1 || batchResults[1]?.meta.changes !== 1)) {
      return json({ error: "group_member_removal_commit_raced" }, 409);
    }
    const recipients = await db.prepare(
      "SELECT DISTINCT account_uuid, device_uuid FROM mls_device_delivery_receipts WHERE delivery_uuid = ?",
    ).bind(deliveryId).all<{
      account_uuid: string;
      device_uuid: string;
    }>();
    await publishLiveEventToDevices(
      env,
      recipients.results.map((row) => ({
        accountUuid: row.account_uuid,
        deviceId: row.device_uuid,
      })),
      {
        type: packetType === "application" ? "message.created" : "conversation.changed",
        conversationId,
        createdAt: now,
      },
    );
    if (revocationTargetDeviceId !== null) {
      const committed = await db.prepare(`
        SELECT delivery_uuid
        FROM mls_device_revocation_coordinators
        WHERE conversation_uuid = ? AND account_uuid = ?
          AND revoked_device_uuid = ? AND coordinator_device_uuid = ?
          AND delivery_uuid = ?
      `).bind(
        conversationId, account.accountUuid, revocationTargetDeviceId, senderDeviceUuid, deliveryId,
      ).first<{ delivery_uuid: string }>();
      if (!committed) return json({ error: "device_revocation_coordinator_required" }, 409);
    }
  } catch {
    // A concurrent retry may have won the unique idempotency key.
    const raced = await db.prepare(`
      SELECT d.delivery_uuid, d.payload_sha256, d.created_at, d.conversation_uuid,
        d.packet_type, d.recipient_uuid, d.key_package_uuid,
        exclusion.excluded_account_uuid, exclusion.key_package_uuid AS excluded_key_package_uuid,
        excluded_account.public_id AS excluded_public_id,
        coordination.revoked_device_uuid AS revocation_target_device_uuid,
        coordination.coordinator_device_uuid AS revocation_coordinator_device_uuid
      FROM mls_deliveries d
      LEFT JOIN mls_delivery_exclusions exclusion ON exclusion.delivery_uuid = d.delivery_uuid
      LEFT JOIN accounts excluded_account ON excluded_account.account_uuid = exclusion.excluded_account_uuid
      LEFT JOIN mls_device_revocation_coordinators coordination ON coordination.delivery_uuid = d.delivery_uuid
      WHERE d.sender_uuid = ? AND d.client_message_id = ?
    `).bind(account.accountUuid, clientMessageId).first<OpaqueRow>();
    if (!raced) return json({ error: "delivery_store_unavailable" }, 503);
    if (
      raced.conversation_uuid !== conversationId ||
      raced.packet_type !== packetType ||
      raced.recipient_uuid !== recipientUuid ||
      raced.key_package_uuid !== welcomeKeyPackageUuid ||
      raced.excluded_public_id !== excludeRecipientPublicId ||
      raced.excluded_key_package_uuid !== (excludeRecipientPublicId === null ? null : keyPackageId) ||
      (raced.revocation_target_device_uuid ?? null) !== revocationTargetDeviceId ||
      (revocationTargetDeviceId !== null &&
        raced.revocation_coordinator_device_uuid !== senderDeviceUuid) ||
      !constantTimeEqual(String(raced.payload_sha256), digest)
    ) {
      return json({ error: "idempotency_conflict" }, 409);
    }
    return json({
      ok: true,
      deliveryId: raced.delivery_uuid,
      digest,
      createdAt: raced.created_at,
      duplicate: true,
    });
  }

  return json({ ok: true, deliveryId, digest, createdAt: now, expiresAt, duplicate: false }, 201);
}

async function finalizeGroupInvitation(
  request: Request,
  url: URL,
  conversationId: string,
  account: Account,
  db: D1Database,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!(await isConversationMember(db, conversationId, account.accountUuid))) {
    return json({ error: "conversation_not_found" }, 404);
  }

  const body = await readBoundedBody(request, 8 * 1024);
  if (body.tooLarge) return json({ error: "payload_too_large" }, 413);
  if (!body.bytes) return json({ error: "invalid_group_invitation" }, 400);
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body.bytes));
  } catch {
    return json({ error: "invalid_group_invitation" }, 400);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return json({ error: "invalid_group_invitation" }, 400);
  }
  const input = value as Record<string, unknown>;
  if (Object.keys(input).sort().join(",") !==
      ["commitClientMessageId", "keyPackageId", "welcomeClientMessageId"].sort().join(",") ||
      typeof input.keyPackageId !== "string" || !isUuid(input.keyPackageId) ||
      typeof input.commitClientMessageId !== "string" ||
      !CLIENT_MESSAGE_ID_PATTERN.test(input.commitClientMessageId) ||
      typeof input.welcomeClientMessageId !== "string" ||
      !CLIENT_MESSAGE_ID_PATTERN.test(input.welcomeClientMessageId) ||
      input.commitClientMessageId === input.welcomeClientMessageId) {
    return json({ error: "invalid_group_invitation" }, 400);
  }

  const now = Date.now();
  if (!(await consumeRateLimit(db, account.accountUuid, "delivery-send", 90, 60_000, now))) {
    return json({ error: "rate_limited" }, 429);
  }
  const digest = await digestMlsRequestBody(body.bytes);
  const senderDevice = await verifyMlsDeviceRequest(request, url, account, db, digest);
  if ("response" in senderDevice) return senderDevice.response;

  const conversation = await db.prepare(
    "SELECT kind, created_by FROM conversations WHERE conversation_uuid = ?",
  ).bind(conversationId).first<{ kind: string; created_by: string }>();
  if (!conversation || conversation.kind !== "group") {
    return json({ ok: true, group: false, finalized: true, duplicate: false });
  }

  try {
    const senderMembership = await db.prepare(`
      SELECT 1 AS ok
      FROM conversation_group_devices joined
      INNER JOIN account_devices device
        ON device.device_uuid = joined.device_uuid
       AND device.account_uuid = joined.account_uuid
       AND device.revoked_at IS NULL
      WHERE joined.conversation_uuid = ?
        AND joined.account_uuid = ?
        AND joined.device_uuid = ?
    `).bind(conversationId, account.accountUuid, senderDevice.deviceId).first<{ ok: number }>();
    if (!senderMembership) return json({ error: "group_device_not_joined" }, 403);

    interface InvitationMatch {
      account_uuid: string;
      public_id: string;
      device_uuid: string;
      key_package_uuid: string;
      commit_delivery_uuid: string;
      welcome_delivery_uuid: string | null;
      device_welcome_delivery_uuid: string | null;
      pending_device_uuid: string | null;
    }
    const match = await db.prepare(`
      SELECT
        pending.account_uuid,
        target_account.public_id,
        package.device_uuid,
        package.package_uuid AS key_package_uuid,
        commit_delivery.delivery_uuid AS commit_delivery_uuid,
        welcome_delivery.delivery_uuid AS welcome_delivery_uuid,
        device_welcome.delivery_uuid AS device_welcome_delivery_uuid,
        pending.device_uuid AS pending_device_uuid
      FROM conversation_group_pending_invites pending
      INNER JOIN conversations conversation
        ON conversation.conversation_uuid = pending.conversation_uuid
      INNER JOIN conversation_groups group_info
        ON group_info.conversation_uuid = pending.conversation_uuid
      INNER JOIN accounts target_account
        ON target_account.account_uuid = pending.account_uuid
      INNER JOIN mls_key_packages package
        ON package.package_uuid = ?
       AND package.account_uuid = pending.account_uuid
       AND package.claimed_by_account_uuid = ?
       AND package.claimed_by_device_uuid = ?
       AND package.claimed_at IS NOT NULL
      INNER JOIN account_devices target_device
        ON target_device.device_uuid = package.device_uuid
       AND target_device.account_uuid = package.account_uuid
       AND target_device.revoked_at IS NULL
      INNER JOIN mls_deliveries commit_delivery
        ON commit_delivery.conversation_uuid = pending.conversation_uuid
       AND commit_delivery.sender_uuid = ?
       AND commit_delivery.sender_device_uuid = ?
       AND commit_delivery.packet_type = 'commit'
       AND commit_delivery.client_message_id = ?
       AND commit_delivery.expires_at > ?
      INNER JOIN mls_delivery_exclusions exclusion
        ON exclusion.delivery_uuid = commit_delivery.delivery_uuid
       AND exclusion.excluded_account_uuid = pending.account_uuid
       AND exclusion.excluded_device_uuid = package.device_uuid
       AND exclusion.key_package_uuid = package.package_uuid
      LEFT JOIN mls_deliveries welcome_delivery
        ON welcome_delivery.conversation_uuid = pending.conversation_uuid
       AND welcome_delivery.sender_uuid = ?
       AND welcome_delivery.sender_device_uuid = ?
       AND welcome_delivery.packet_type = 'welcome'
       AND welcome_delivery.client_message_id = ?
       AND welcome_delivery.recipient_uuid = pending.account_uuid
       AND welcome_delivery.key_package_uuid = package.package_uuid
       AND welcome_delivery.expires_at > ?
      LEFT JOIN mls_device_welcome_deliveries device_welcome
        ON device_welcome.conversation_uuid = pending.conversation_uuid
       AND device_welcome.sender_uuid = ?
       AND device_welcome.sender_device_uuid = ?
       AND device_welcome.client_message_id = ?
       AND device_welcome.recipient_uuid = pending.account_uuid
       AND device_welcome.recipient_device_uuid = package.device_uuid
       AND device_welcome.key_package_uuid = package.package_uuid
       AND device_welcome.expires_at > ?
      WHERE pending.conversation_uuid = ?
        AND conversation.kind = 'group'
        AND (
          (pending.account_uuid = ? AND package.device_uuid <> ?)
          OR (
            pending.account_uuid <> ?
            AND conversation.created_by = ?
            AND group_info.created_by_device_uuid = ?
          )
          OR (
            pending.account_uuid <> ?
            AND EXISTS (
              SELECT 1 FROM conversation_group_devices existing_member
              WHERE existing_member.conversation_uuid = pending.conversation_uuid
                AND existing_member.account_uuid = pending.account_uuid
                AND existing_member.device_uuid <> package.device_uuid
            )
          )
        )
        AND (welcome_delivery.delivery_uuid IS NOT NULL OR device_welcome.delivery_uuid IS NOT NULL)
        AND (
          pending.device_uuid IS NULL
          OR (
            pending.device_uuid = package.device_uuid
            AND pending.key_package_uuid = package.package_uuid
            AND pending.commit_delivery_uuid = commit_delivery.delivery_uuid
            AND (
              pending.welcome_delivery_uuid = welcome_delivery.delivery_uuid
              OR pending.device_welcome_delivery_uuid = device_welcome.delivery_uuid
            )
          )
        )
    `).bind(
      input.keyPackageId,
      account.accountUuid,
      senderDevice.deviceId,
      account.accountUuid,
      senderDevice.deviceId,
      input.commitClientMessageId,
      now,
      account.accountUuid,
      senderDevice.deviceId,
      input.welcomeClientMessageId,
      now,
      account.accountUuid,
      senderDevice.deviceId,
      input.welcomeClientMessageId,
      now,
      conversationId,
      account.accountUuid,
      senderDevice.deviceId,
      account.accountUuid,
      account.accountUuid,
      senderDevice.deviceId,
      account.accountUuid,
    ).first<InvitationMatch>();

    if (!match) {
      const accepted = await db.prepare(`
        SELECT joined.account_uuid, joined.device_uuid
        FROM conversation_group_devices joined
        INNER JOIN mls_key_packages package
          ON package.package_uuid = ?
         AND package.account_uuid = joined.account_uuid
         AND package.device_uuid = joined.device_uuid
         AND package.claimed_by_account_uuid = ?
         AND package.claimed_by_device_uuid = ?
         AND package.claimed_at IS NOT NULL
        INNER JOIN mls_deliveries commit_delivery
          ON commit_delivery.conversation_uuid = joined.conversation_uuid
         AND commit_delivery.sender_uuid = ?
         AND commit_delivery.sender_device_uuid = ?
         AND commit_delivery.packet_type = 'commit'
         AND commit_delivery.client_message_id = ?
        INNER JOIN mls_delivery_exclusions exclusion
          ON exclusion.delivery_uuid = commit_delivery.delivery_uuid
         AND exclusion.excluded_account_uuid = joined.account_uuid
         AND exclusion.excluded_device_uuid = joined.device_uuid
         AND exclusion.key_package_uuid = package.package_uuid
        WHERE joined.conversation_uuid = ?
          AND (
            EXISTS (
              SELECT 1 FROM mls_deliveries welcome
              WHERE welcome.conversation_uuid = joined.conversation_uuid
                AND welcome.sender_uuid = ?
                AND welcome.sender_device_uuid = ?
                AND welcome.packet_type = 'welcome'
                AND welcome.client_message_id = ?
                AND welcome.recipient_uuid = joined.account_uuid
                AND welcome.key_package_uuid = package.package_uuid
            )
            OR EXISTS (
              SELECT 1 FROM mls_device_welcome_deliveries welcome
              WHERE welcome.conversation_uuid = joined.conversation_uuid
                AND welcome.sender_uuid = ?
                AND welcome.sender_device_uuid = ?
                AND welcome.client_message_id = ?
                AND welcome.recipient_uuid = joined.account_uuid
                AND welcome.recipient_device_uuid = joined.device_uuid
                AND welcome.key_package_uuid = package.package_uuid
            )
          )
      `).bind(
        input.keyPackageId,
        account.accountUuid,
        senderDevice.deviceId,
        account.accountUuid,
        senderDevice.deviceId,
        input.commitClientMessageId,
        conversationId,
        account.accountUuid,
        senderDevice.deviceId,
        input.welcomeClientMessageId,
        account.accountUuid,
        senderDevice.deviceId,
        input.welcomeClientMessageId,
      ).first<{ account_uuid: string; device_uuid: string }>();
      if (accepted) {
        await publishLiveEventToDevices(env, [{
          accountUuid: accepted.account_uuid,
          deviceId: accepted.device_uuid,
        }], {
          type: "conversation.changed",
          conversationId,
          createdAt: now,
        });
        return json({
          ok: true,
          group: true,
          finalized: true,
          duplicate: true,
          targetDeviceId: accepted.device_uuid,
        });
      }
      return json({ error: "group_invitation_delivery_mismatch" }, 409);
    }

    const duplicate = match.pending_device_uuid !== null;
    await db.batch([
      db.prepare(`
        UPDATE conversation_group_pending_invites
        SET device_uuid = ?, key_package_uuid = ?, commit_delivery_uuid = ?,
            welcome_delivery_uuid = ?, device_welcome_delivery_uuid = ?
        WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid IS NULL
      `).bind(
        match.device_uuid,
        match.key_package_uuid,
        match.commit_delivery_uuid,
        match.welcome_delivery_uuid,
        match.device_welcome_delivery_uuid,
        conversationId,
        match.account_uuid,
      ),
      db.prepare(`
        INSERT OR IGNORE INTO mls_device_delivery_receipts
          (delivery_uuid, account_uuid, device_uuid)
        SELECT pending.welcome_delivery_uuid, pending.account_uuid, pending.device_uuid
        FROM conversation_group_pending_invites pending
        INNER JOIN account_devices device
          ON device.device_uuid = pending.device_uuid
         AND device.account_uuid = pending.account_uuid
         AND device.revoked_at IS NULL
        WHERE pending.conversation_uuid = ?
          AND pending.account_uuid = ?
          AND pending.device_uuid = ?
          AND pending.key_package_uuid = ?
          AND pending.commit_delivery_uuid = ?
          AND pending.welcome_delivery_uuid = ?
          AND pending.welcome_delivery_uuid IS NOT NULL
      `).bind(
        conversationId, match.account_uuid, match.device_uuid, match.key_package_uuid,
        match.commit_delivery_uuid, match.welcome_delivery_uuid,
      ),
      db.prepare(`
        INSERT OR IGNORE INTO mls_device_delivery_receipts
          (delivery_uuid, account_uuid, device_uuid)
        SELECT application.delivery_uuid, pending.account_uuid, pending.device_uuid
        FROM conversation_group_pending_invites pending
        INNER JOIN mls_deliveries commit_delivery
          ON commit_delivery.delivery_uuid = pending.commit_delivery_uuid
         AND commit_delivery.packet_type = 'commit'
        INNER JOIN mls_device_delivery_receipts welcome_receipt
          ON welcome_receipt.delivery_uuid = pending.welcome_delivery_uuid
         AND welcome_receipt.account_uuid = pending.account_uuid
         AND welcome_receipt.device_uuid = pending.device_uuid
        INNER JOIN mls_deliveries application
          ON application.conversation_uuid = pending.conversation_uuid
         AND application.packet_type = 'application'
         AND application.created_at >= commit_delivery.created_at
         AND application.expires_at > ?
        INNER JOIN account_devices device
          ON device.device_uuid = pending.device_uuid
         AND device.account_uuid = pending.account_uuid
         AND device.revoked_at IS NULL
        WHERE pending.conversation_uuid = ?
          AND pending.account_uuid = ?
          AND pending.device_uuid = ?
          AND pending.key_package_uuid = ?
          AND pending.commit_delivery_uuid = ?
          AND pending.welcome_delivery_uuid = ?
      `).bind(
        now, conversationId, match.account_uuid, match.device_uuid, match.key_package_uuid,
        match.commit_delivery_uuid, match.welcome_delivery_uuid,
      ),
    ]);

    const pending = await db.prepare(`
      SELECT device_uuid, key_package_uuid, commit_delivery_uuid,
        welcome_delivery_uuid, device_welcome_delivery_uuid
      FROM conversation_group_pending_invites
      WHERE conversation_uuid = ? AND account_uuid = ?
    `).bind(conversationId, match.account_uuid).first<{
      device_uuid: string | null;
      key_package_uuid: string | null;
      commit_delivery_uuid: string | null;
      welcome_delivery_uuid: string | null;
      device_welcome_delivery_uuid: string | null;
    }>();
    if (!pending ||
        pending.device_uuid !== match.device_uuid ||
        pending.key_package_uuid !== match.key_package_uuid ||
        pending.commit_delivery_uuid !== match.commit_delivery_uuid ||
        pending.welcome_delivery_uuid !== match.welcome_delivery_uuid ||
        pending.device_welcome_delivery_uuid !== match.device_welcome_delivery_uuid) {
      return json({ error: "group_invitation_finalize_incomplete" }, 503);
    }
    if (match.welcome_delivery_uuid) {
      const receipt = await db.prepare(
        "SELECT 1 AS ok FROM mls_device_delivery_receipts WHERE delivery_uuid = ? AND account_uuid = ? AND device_uuid = ?",
      ).bind(match.welcome_delivery_uuid, match.account_uuid, match.device_uuid).first<{ ok: number }>();
      if (!receipt) return json({ error: "group_invitation_finalize_incomplete" }, 503);
    }
    await publishLiveEventToDevices(env, [{
      accountUuid: match.account_uuid,
      deviceId: match.device_uuid,
    }], {
      type: "conversation.changed",
      conversationId,
      createdAt: now,
    });
    return json({
      ok: true,
      group: true,
      finalized: true,
      duplicate,
      targetDeviceId: match.device_uuid,
      welcomeDeliveryId: match.welcome_delivery_uuid ?? match.device_welcome_delivery_uuid,
    }, duplicate ? 200 : 201);
  } catch {
    return json({ error: "group_schema_or_finalize_unavailable" }, 503);
  }
}
async function pollDeliveries(
  request: Request,
  conversationId: string,
  account: Account,
  db: D1Database,
  url: URL,
): Promise<Response> {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  if (!(await canReceiveGroupWelcome(db, conversationId, account))) {
    return json({ error: "conversation_not_found" }, 404);
  }

  const cursor = parseCursor(url.searchParams.get("after"));
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 25 : Number(rawLimit);
  const rawPacketType = url.searchParams.get("type");
  const allowedPacketTypes = new Set(["proposal", "commit", "welcome", "application"]);
  const packetType = rawPacketType === null ? null : rawPacketType;
  if (!cursor || !Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE ||
      (packetType !== null && !allowedPacketTypes.has(packetType))) {
    return json({ error: "invalid_cursor_limit_or_type" }, 400);
  }
  // A device waiting for a targeted Welcome must find it even when its inbox
  // has more than one page of old application/Commit packets.
  const packetTypeFilterSql = packetType === null ? "" : "AND d.packet_type = ?";

  const emptyBodyDigest = await digestMlsRequestBody(new Uint8Array(0));
  const requestingDevice = await verifyMlsDeviceRequest(request, url, account, db, emptyBodyDigest);
  if ("response" in requestingDevice) return requestingDevice.response;

  const now = Date.now();
  await db.prepare("DELETE FROM mls_deliveries WHERE conversation_uuid = ? AND expires_at <= ?")
    .bind(conversationId, now).run();
  if (!(await consumeRateLimit(db, account.accountUuid, "delivery-poll", 120, 60_000, now))) {
    return json({ error: "rate_limited" }, 429);
  }

  const rows = await db.prepare(`
    SELECT d.delivery_uuid, d.client_message_id, d.packet_type, d.payload,
      d.payload_sha256, d.created_at, d.expires_at, d.key_package_uuid,
      sender.public_id AS sender_public_id
    FROM mls_deliveries d
    INNER JOIN mls_device_delivery_receipts receipt
      ON receipt.delivery_uuid = d.delivery_uuid
    INNER JOIN accounts sender ON sender.account_uuid = d.sender_uuid
    WHERE d.conversation_uuid = ?
      AND receipt.account_uuid = ?
      AND receipt.device_uuid = ?
      AND receipt.delivered_at IS NULL
      AND d.expires_at > ?
      ${packetTypeFilterSql}
      AND (
        d.created_at > ?
        OR (d.created_at = ? AND d.delivery_uuid > ?)
      )
    ORDER BY d.created_at ASC, d.delivery_uuid ASC
    LIMIT ?
  `).bind(
    conversationId,
    account.accountUuid,
    requestingDevice.deviceId,
    now,
    ...(packetType === null ? [] : [packetType]),
    cursor.createdAt,
    cursor.createdAt,
    cursor.deliveryId,
    limit,
  ).all<OpaqueRow>();

  let deviceWelcomeRows: { results: OpaqueRow[] } = { results: [] };
  if (packetType === null || packetType === "welcome") {
    deviceWelcomeRows = await db.prepare(`
    SELECT welcome.delivery_uuid, welcome.client_message_id,
      'welcome' AS packet_type, welcome.payload, welcome.payload_sha256,
      welcome.created_at, welcome.expires_at, welcome.key_package_uuid,
      sender.public_id AS sender_public_id
    FROM mls_device_welcome_deliveries welcome
    LEFT JOIN conversation_group_pending_invites group_pending
      ON group_pending.device_welcome_delivery_uuid = welcome.delivery_uuid
     AND group_pending.conversation_uuid = welcome.conversation_uuid
     AND group_pending.account_uuid = welcome.recipient_uuid
     AND group_pending.device_uuid = welcome.recipient_device_uuid
     AND group_pending.key_package_uuid = welcome.key_package_uuid
    LEFT JOIN mls_direct_device_pending_invites direct_pending
      ON direct_pending.device_welcome_delivery_uuid = welcome.delivery_uuid
     AND direct_pending.conversation_uuid = welcome.conversation_uuid
     AND direct_pending.account_uuid = welcome.recipient_uuid
     AND direct_pending.device_uuid = welcome.recipient_device_uuid
     AND direct_pending.key_package_uuid = welcome.key_package_uuid
    INNER JOIN accounts sender ON sender.account_uuid = welcome.sender_uuid
    WHERE welcome.conversation_uuid = ?
      AND welcome.recipient_uuid = ?
      AND welcome.recipient_device_uuid = ?
      AND welcome.delivered_at IS NULL
      AND welcome.expires_at > ?
      AND (group_pending.conversation_uuid IS NOT NULL OR direct_pending.conversation_uuid IS NOT NULL)
      AND (
        welcome.created_at > ?
        OR (welcome.created_at = ? AND welcome.delivery_uuid > ?)
      )
    ORDER BY welcome.created_at ASC, welcome.delivery_uuid ASC
    LIMIT ?
  `).bind(
    conversationId,
    account.accountUuid,
    requestingDevice.deviceId,
    now,
    cursor.createdAt,
    cursor.createdAt,
    cursor.deliveryId,
    limit,
  ).all<OpaqueRow>();
  }

  const mergedRows = [...rows.results, ...deviceWelcomeRows.results]
    .sort((left, right) =>
      Number(left.created_at) - Number(right.created_at) ||
      String(left.delivery_uuid).localeCompare(String(right.delivery_uuid)),
    )
    .slice(0, limit);

  const deliveries = [];
  for (const row of mergedRows) {
    const payload = asBytes(row.payload);
    if (!payload || payload.byteLength === 0 || payload.byteLength > MAX_OPAQUE_PAYLOAD_BYTES) {
      return json({ error: "delivery_storage_invalid" }, 503);
    }
    deliveries.push({
      deliveryId: row.delivery_uuid,
      clientMessageId: row.client_message_id,
      type: row.packet_type,
      senderPublicId: row.sender_public_id,
      keyPackageId: row.key_package_uuid ?? null,
      digest: row.payload_sha256,
      payload: toBase64Url(payload),
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    });
  }

  const last = mergedRows.at(-1);
  const nextCursor = last
    ? `${String(last.created_at)}:${String(last.delivery_uuid)}`
    : null;
  return json({ deliveries, nextCursor });
}
async function acknowledgeDelivery(
  request: Request,
  url: URL,
  conversationId: string,
  deliveryId: string,
  account: Account,
  db: D1Database,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!(await canReceiveGroupWelcome(db, conversationId, account))) {
    return json({ error: "conversation_not_found" }, 404);
  }

  const emptyBodyDigest = await digestMlsRequestBody(new Uint8Array(0));
  const requestingDevice = await verifyMlsDeviceRequest(request, url, account, db, emptyBodyDigest);
  if ("response" in requestingDevice) return requestingDevice.response;

  const now = Date.now();
  if (!(await consumeRateLimit(db, account.accountUuid, "delivery-ack", 240, 60_000, now))) {
    return json({ error: "rate_limited" }, 429);
  }

  const conversation = await db.prepare(
    "SELECT kind FROM conversations WHERE conversation_uuid = ?",
  ).bind(conversationId).first<{ kind: string }>();
  const isGroup = conversation?.kind === "group";
  const isDirect = conversation?.kind === "direct";

  if (isDirect) {
    const directWelcome = await db.prepare(`
      SELECT sender_uuid, sender_device_uuid, recipient_uuid, recipient_device_uuid,
        key_package_uuid, delivered_at
      FROM mls_device_welcome_deliveries
      WHERE delivery_uuid = ? AND conversation_uuid = ?
        AND recipient_uuid = ? AND recipient_device_uuid = ?
        AND expires_at > ?
    `).bind(
      deliveryId, conversationId, account.accountUuid, requestingDevice.deviceId, now,
    ).first<{
      sender_uuid: string;
      sender_device_uuid: string;
      recipient_uuid: string;
      recipient_device_uuid: string;
      key_package_uuid: string;
      delivered_at: number | null;
    }>();

    if (directWelcome) {
      if (directWelcome.delivered_at !== null) {
        const joined = await db.prepare(`
          SELECT 1 AS ok FROM mls_direct_device_memberships
          WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?
        `).bind(
          conversationId, account.accountUuid, requestingDevice.deviceId,
        ).first<{ ok: number }>();
        if (!joined) return json({ error: "direct_device_welcome_join_incomplete" }, 503);
        return json({
          ok: true,
          deliveredAt: directWelcome.delivered_at,
          directJoined: true,
          duplicate: true,
        });
      }

      try {
        await db.batch([
          db.prepare(`
            UPDATE mls_device_welcome_deliveries
            SET delivered_at = COALESCE(delivered_at, ?)
            WHERE delivery_uuid = ? AND conversation_uuid = ?
              AND recipient_uuid = ? AND recipient_device_uuid = ?
              AND delivered_at IS NULL
              AND EXISTS (
                SELECT 1 FROM mls_direct_device_pending_invites pending
                WHERE pending.conversation_uuid = ?
                  AND pending.account_uuid = ?
                  AND pending.device_uuid = ?
                  AND pending.key_package_uuid = mls_device_welcome_deliveries.key_package_uuid
                  AND pending.source_device_uuid = mls_device_welcome_deliveries.sender_device_uuid
                  AND pending.commit_delivery_uuid IS NOT NULL
                  AND pending.device_welcome_delivery_uuid = mls_device_welcome_deliveries.delivery_uuid
              )
          `).bind(
            now, deliveryId, conversationId, account.accountUuid, requestingDevice.deviceId,
            conversationId, account.accountUuid, requestingDevice.deviceId,
          ),
          db.prepare(`
            INSERT OR IGNORE INTO mls_direct_device_memberships
              (conversation_uuid, account_uuid, device_uuid, joined_at)
            SELECT pending.conversation_uuid, pending.account_uuid, pending.device_uuid, ?
            FROM mls_direct_device_pending_invites pending
            INNER JOIN mls_device_welcome_deliveries welcome
              ON welcome.delivery_uuid = pending.device_welcome_delivery_uuid
             AND welcome.conversation_uuid = pending.conversation_uuid
             AND welcome.recipient_uuid = pending.account_uuid
             AND welcome.recipient_device_uuid = pending.device_uuid
             AND welcome.key_package_uuid = pending.key_package_uuid
             AND welcome.sender_device_uuid = pending.source_device_uuid
             AND welcome.delivered_at IS NOT NULL
            WHERE pending.conversation_uuid = ?
              AND pending.account_uuid = ?
              AND pending.device_uuid = ?
              AND pending.device_welcome_delivery_uuid = ?
              AND pending.commit_delivery_uuid IS NOT NULL
          `).bind(
            now, conversationId, account.accountUuid, requestingDevice.deviceId, deliveryId,
          ),
          // The new leaf joins at the Commit epoch carried by Welcome. Queue any
          // application packets produced after that Commit so none are stranded
          // between Welcome creation and the target device's successful ACK.
          db.prepare(`
            INSERT OR IGNORE INTO mls_device_delivery_receipts
              (delivery_uuid, account_uuid, device_uuid)
            SELECT application.delivery_uuid, pending.account_uuid, pending.device_uuid
            FROM mls_direct_device_pending_invites pending
            INNER JOIN mls_device_welcome_deliveries welcome
              ON welcome.delivery_uuid = pending.device_welcome_delivery_uuid
             AND welcome.delivered_at IS NOT NULL
            INNER JOIN mls_deliveries commit_delivery
              ON commit_delivery.delivery_uuid = pending.commit_delivery_uuid
             AND commit_delivery.packet_type = 'commit'
            INNER JOIN mls_deliveries application
              ON application.conversation_uuid = pending.conversation_uuid
             AND application.packet_type = 'application'
             AND application.created_at >= commit_delivery.created_at
             AND application.expires_at > ?
            INNER JOIN account_devices device
              ON device.device_uuid = pending.device_uuid
             AND device.account_uuid = pending.account_uuid
             AND device.revoked_at IS NULL
            WHERE pending.conversation_uuid = ?
              AND pending.account_uuid = ?
              AND pending.device_uuid = ?
              AND pending.device_welcome_delivery_uuid = ?
          `).bind(
            now, conversationId, account.accountUuid, requestingDevice.deviceId, deliveryId,
          ),
          db.prepare(`
            DELETE FROM mls_direct_device_pending_invites
            WHERE conversation_uuid = ? AND account_uuid = ?
              AND device_uuid = ? AND device_welcome_delivery_uuid = ?
              AND EXISTS (
                SELECT 1 FROM mls_direct_device_memberships joined
                WHERE joined.conversation_uuid = mls_direct_device_pending_invites.conversation_uuid
                  AND joined.account_uuid = mls_direct_device_pending_invites.account_uuid
                  AND joined.device_uuid = mls_direct_device_pending_invites.device_uuid
              )
          `).bind(
            conversationId, account.accountUuid, requestingDevice.deviceId, deliveryId,
          ),
        ]);
      } catch {
        return json({ error: "direct_device_welcome_acceptance_unavailable" }, 503);
      }

      const accepted = await db.prepare(`
        SELECT welcome.delivered_at,
          EXISTS (
            SELECT 1 FROM mls_direct_device_memberships joined
            WHERE joined.conversation_uuid = welcome.conversation_uuid
              AND joined.account_uuid = welcome.recipient_uuid
              AND joined.device_uuid = welcome.recipient_device_uuid
          ) AS joined
        FROM mls_device_welcome_deliveries welcome
        WHERE welcome.delivery_uuid = ? AND welcome.conversation_uuid = ?
          AND welcome.recipient_uuid = ? AND welcome.recipient_device_uuid = ?
      `).bind(
        deliveryId, conversationId, account.accountUuid, requestingDevice.deviceId,
      ).first<{ delivered_at: number | null; joined: number }>();
      if (!accepted || accepted.delivered_at === null || accepted.joined !== 1) {
        return json({ error: "direct_device_welcome_join_incomplete" }, 503);
      }
      await publishLiveEventToDevices(env, [{
        accountUuid: directWelcome.sender_uuid,
        deviceId: directWelcome.sender_device_uuid,
      }], {
        type: "conversation.changed",
        conversationId,
        createdAt: now,
      });
      return json({
        ok: true,
        deliveredAt: accepted.delivered_at,
        directJoined: true,
        duplicate: false,
      });
    }
  }

  if (isGroup) {
    const deviceWelcome = await db.prepare(`
      SELECT sender_uuid, sender_device_uuid, recipient_uuid, recipient_device_uuid,
        key_package_uuid, delivered_at
      FROM mls_device_welcome_deliveries
      WHERE delivery_uuid = ? AND conversation_uuid = ?
        AND recipient_uuid = ? AND recipient_device_uuid = ?
        AND expires_at > ?
    `).bind(
      deliveryId, conversationId, account.accountUuid, requestingDevice.deviceId, now,
    ).first<{
      sender_uuid: string;
      sender_device_uuid: string;
      recipient_uuid: string;
      recipient_device_uuid: string;
      key_package_uuid: string;
      delivered_at: number | null;
    }>();

    if (deviceWelcome) {
      if (deviceWelcome.delivered_at !== null) {
        const joined = await db.prepare(`
          SELECT 1 AS ok FROM conversation_group_devices
          WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?
        `).bind(
          conversationId, account.accountUuid, requestingDevice.deviceId,
        ).first<{ ok: number }>();
        if (!joined) return json({ error: "group_device_welcome_join_incomplete" }, 503);
        return json({
          ok: true,
          deliveredAt: deviceWelcome.delivered_at,
          groupJoined: true,
          duplicate: true,
        });
      }

      try {
        await db.batch([
          db.prepare(`
            UPDATE mls_device_welcome_deliveries
            SET delivered_at = COALESCE(delivered_at, ?)
            WHERE delivery_uuid = ? AND conversation_uuid = ?
              AND recipient_uuid = ? AND recipient_device_uuid = ?
              AND delivered_at IS NULL
              AND EXISTS (
                SELECT 1 FROM conversation_group_pending_invites pending
                WHERE pending.conversation_uuid = ?
                  AND pending.account_uuid = ?
                  AND pending.device_uuid = ?
                  AND pending.key_package_uuid = mls_device_welcome_deliveries.key_package_uuid
                  AND pending.device_welcome_delivery_uuid = mls_device_welcome_deliveries.delivery_uuid
              )
          `).bind(
            now, deliveryId, conversationId, account.accountUuid, requestingDevice.deviceId,
            conversationId, account.accountUuid, requestingDevice.deviceId,
          ),
          db.prepare(`
            INSERT OR IGNORE INTO conversation_group_devices
              (conversation_uuid, account_uuid, device_uuid, joined_at)
            SELECT pending.conversation_uuid, pending.account_uuid, pending.device_uuid, ?
            FROM conversation_group_pending_invites pending
            INNER JOIN mls_device_welcome_deliveries welcome
              ON welcome.delivery_uuid = pending.device_welcome_delivery_uuid
             AND welcome.conversation_uuid = pending.conversation_uuid
             AND welcome.recipient_uuid = pending.account_uuid
             AND welcome.recipient_device_uuid = pending.device_uuid
             AND welcome.key_package_uuid = pending.key_package_uuid
             AND welcome.delivered_at IS NOT NULL
            WHERE pending.conversation_uuid = ?
              AND pending.account_uuid = ?
              AND pending.device_uuid = ?
              AND pending.device_welcome_delivery_uuid = ?
          `).bind(
            now, conversationId, account.accountUuid, requestingDevice.deviceId, deliveryId,
          ),
          // A new leaf starts at the Commit's epoch. Any later Application
          // packets that were queued before the device accepted Welcome must
          // be delivered to this exact device after it joins.
          db.prepare(`
            INSERT OR IGNORE INTO mls_device_delivery_receipts
              (delivery_uuid, account_uuid, device_uuid)
            SELECT application.delivery_uuid, pending.account_uuid, pending.device_uuid
            FROM conversation_group_pending_invites pending
            INNER JOIN mls_device_welcome_deliveries welcome
              ON welcome.delivery_uuid = pending.device_welcome_delivery_uuid
             AND welcome.delivered_at IS NOT NULL
            INNER JOIN mls_deliveries commit_delivery
              ON commit_delivery.delivery_uuid = pending.commit_delivery_uuid
             AND commit_delivery.packet_type = 'commit'
            INNER JOIN mls_deliveries application
              ON application.conversation_uuid = pending.conversation_uuid
             AND application.packet_type = 'application'
             AND application.created_at >= commit_delivery.created_at
             AND application.expires_at > ?
            WHERE pending.conversation_uuid = ?
              AND pending.account_uuid = ?
              AND pending.device_uuid = ?
              AND pending.device_welcome_delivery_uuid = ?
          `).bind(
            now, conversationId, account.accountUuid, requestingDevice.deviceId, deliveryId,
          ),
          db.prepare(`
            DELETE FROM conversation_group_pending_invites
            WHERE conversation_uuid = ? AND account_uuid = ?
              AND device_uuid = ? AND device_welcome_delivery_uuid = ?
              AND EXISTS (
                SELECT 1 FROM conversation_group_devices joined
                WHERE joined.conversation_uuid = conversation_group_pending_invites.conversation_uuid
                  AND joined.account_uuid = conversation_group_pending_invites.account_uuid
                  AND joined.device_uuid = conversation_group_pending_invites.device_uuid
              )
          `).bind(
            conversationId, account.accountUuid, requestingDevice.deviceId, deliveryId,
          ),
        ]);
      } catch {
        // The entire acknowledgement is transactional; the Welcome can be
        // fetched again while the exact pending device remains unjoined.
        return json({ error: "group_device_welcome_acceptance_unavailable" }, 503);
      }

      const accepted = await db.prepare(`
        SELECT welcome.delivered_at,
          EXISTS (
            SELECT 1 FROM conversation_group_devices joined
            WHERE joined.conversation_uuid = welcome.conversation_uuid
              AND joined.account_uuid = welcome.recipient_uuid
              AND joined.device_uuid = welcome.recipient_device_uuid
          ) AS joined
        FROM mls_device_welcome_deliveries welcome
        WHERE welcome.delivery_uuid = ? AND welcome.conversation_uuid = ?
          AND welcome.recipient_uuid = ? AND welcome.recipient_device_uuid = ?
      `).bind(
        deliveryId, conversationId, account.accountUuid, requestingDevice.deviceId,
      ).first<{ delivered_at: number | null; joined: number }>();
      if (!accepted || accepted.delivered_at === null || accepted.joined !== 1) {
        return json({ error: "group_device_welcome_join_incomplete" }, 503);
      }
      await publishLiveEventToDevices(env, [{
        accountUuid: deviceWelcome.sender_uuid,
        deviceId: deviceWelcome.sender_device_uuid,
      }], {
        type: "conversation.changed",
        conversationId,
        createdAt: now,
      });
      return json({
        ok: true,
        deliveredAt: accepted.delivered_at,
        groupJoined: true,
        duplicate: false,
      });
    }
  }

  // A group Welcome may be ACKed only by the exact device recorded in
  // the still-pending invitation, or by a device already joined to this group.
  // This guard is inside the receipt UPDATE so an orphaned Welcome cannot
  // become permanently hidden from the delivery poll.
  const groupWelcomeTargetGuard = isGroup ? `
          AND (
            d.packet_type <> 'welcome'
            OR EXISTS (
              SELECT 1 FROM conversation_group_pending_invites pending
              WHERE pending.conversation_uuid = d.conversation_uuid
                AND pending.account_uuid = mls_device_delivery_receipts.account_uuid
                AND pending.device_uuid = mls_device_delivery_receipts.device_uuid
                AND pending.welcome_delivery_uuid = d.delivery_uuid
            )
            OR EXISTS (
              SELECT 1 FROM conversation_group_devices joined
              WHERE joined.conversation_uuid = d.conversation_uuid
                AND joined.account_uuid = mls_device_delivery_receipts.account_uuid
                AND joined.device_uuid = mls_device_delivery_receipts.device_uuid
            )
          )
  ` : "";

  const markDelivered = db.prepare(`
    UPDATE mls_device_delivery_receipts
    SET delivered_at = COALESCE(delivered_at, ?)
    WHERE delivery_uuid = ?
      AND account_uuid = ?
      AND device_uuid = ?
      AND EXISTS (
        SELECT 1 FROM mls_deliveries d
        WHERE d.delivery_uuid = mls_device_delivery_receipts.delivery_uuid
          AND d.conversation_uuid = ?
          AND d.expires_at > ?
          ${groupWelcomeTargetGuard}
      )
  `).bind(
    now, deliveryId, account.accountUuid, requestingDevice.deviceId, conversationId, now,
  );

  if (isGroup) {
    // A group Welcome ACK changes two related facts: the receipt becomes
    // delivered and the exact pending device becomes a joined MLS member.
    // These must commit together. Otherwise a failed join could leave
    // delivered_at set, hiding the Welcome from future polls forever.
    try {
      await db.batch([
        markDelivered,
        db.prepare([
          "INSERT OR IGNORE INTO conversation_group_devices",
          "(conversation_uuid, account_uuid, device_uuid, joined_at)",
          "SELECT pending.conversation_uuid, pending.account_uuid, pending.device_uuid, ?",
          "FROM conversation_group_pending_invites pending",
          "INNER JOIN mls_device_delivery_receipts receipt",
          " ON receipt.delivery_uuid = pending.welcome_delivery_uuid",
          " AND receipt.account_uuid = pending.account_uuid",
          " AND receipt.device_uuid = pending.device_uuid",
          "WHERE pending.conversation_uuid = ?",
          " AND pending.account_uuid = ?",
          " AND pending.device_uuid = ?",
          " AND pending.welcome_delivery_uuid = ?",
          " AND receipt.delivered_at IS NOT NULL",
        ].join("\n")).bind(
          now, conversationId, account.accountUuid, requestingDevice.deviceId, deliveryId,
        ),
        db.prepare([
          "DELETE FROM conversation_group_pending_invites",
          "WHERE conversation_uuid = ? AND account_uuid = ?",
          " AND device_uuid = ? AND welcome_delivery_uuid = ?",
          " AND EXISTS (",
          "  SELECT 1 FROM conversation_group_devices joined",
          "  WHERE joined.conversation_uuid = conversation_group_pending_invites.conversation_uuid",
          "   AND joined.account_uuid = conversation_group_pending_invites.account_uuid",
          "   AND joined.device_uuid = conversation_group_pending_invites.device_uuid",
          " )",
        ].join("\n")).bind(
          conversationId, account.accountUuid, requestingDevice.deviceId, deliveryId,
        ),
      ]);
    } catch {
      // D1.batch rolls back the receipt update too. The Welcome remains
      // pollable, so the client can retry its already-persisted local join.
      return json({ error: "group_invite_acceptance_unavailable" }, 503);
    }
  } else {
    await markDelivered.run();
  }

  const receipt = await db.prepare(`
    SELECT delivered_at
    FROM mls_device_delivery_receipts
    WHERE delivery_uuid = ? AND account_uuid = ? AND device_uuid = ?
      AND EXISTS (
        SELECT 1 FROM mls_deliveries d
        WHERE d.delivery_uuid = mls_device_delivery_receipts.delivery_uuid
          AND d.conversation_uuid = ?
          AND d.expires_at > ?
      )
  `).bind(
    deliveryId, account.accountUuid, requestingDevice.deviceId, conversationId, now,
  ).first<{ delivered_at: number }>();
  if (!receipt) return json({ error: "delivery_not_found" }, 404);
  if (isGroup && receipt.delivered_at === null) {
    return json({ error: "group_welcome_not_pending_or_joined" }, 409);
  }

  const sender = await db.prepare(
    "SELECT sender_uuid FROM mls_deliveries WHERE delivery_uuid = ? AND conversation_uuid = ?",
  ).bind(deliveryId, conversationId).first<{ sender_uuid: string }>();
  if (sender && sender.sender_uuid !== account.accountUuid) {
    await publishLiveEvent(env, [sender.sender_uuid], {
      type: "receipt.updated",
      conversationId,
      createdAt: now,
    });
  }

  let groupJoined = false;
  if (isGroup) {
    try {
      const joined = await db.prepare([
        "SELECT 1 AS ok FROM conversation_group_devices",
        "WHERE conversation_uuid = ? AND account_uuid = ? AND device_uuid = ?",
      ].join("\n")).bind(
        conversationId, account.accountUuid, requestingDevice.deviceId,
      ).first<{ ok: number }>();
      groupJoined = Boolean(joined);
    } catch {
      return json({ error: "group_invite_acceptance_unavailable" }, 503);
    }
  }

  return json({ ok: true, deliveredAt: receipt.delivered_at, groupJoined });
}

async function markConversationMessagesRead(
  request: Request,
  url: URL,
  conversationId: string,
  account: Account,
  db: D1Database,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!(await isConversationMember(db, conversationId, account.accountUuid))) {
    return json({ error: "conversation_not_found" }, 404);
  }
  const emptyBodyDigest = await digestMlsRequestBody(new Uint8Array(0));
  const requestingDevice = await verifyMlsDeviceRequest(request, url, account, db, emptyBodyDigest);
  if ("response" in requestingDevice) return requestingDevice.response;
  const now = Date.now();
  if (!(await consumeRateLimit(db, account.accountUuid, "conversation-read", 120, 60_000, now))) {
    return json({ error: "rate_limited" }, 429);
  }
  const updated = await db.prepare([
    "UPDATE mls_device_delivery_receipts",
    "SET read_at = COALESCE(read_at, ?)",
    "WHERE account_uuid = ? AND device_uuid = ?",
    "AND delivered_at IS NOT NULL AND read_at IS NULL",
    "AND EXISTS (SELECT 1 FROM mls_deliveries d",
    " WHERE d.delivery_uuid = mls_device_delivery_receipts.delivery_uuid",
    " AND d.conversation_uuid = ? AND d.sender_uuid <> ?",
    " AND d.packet_type = 'application' AND d.expires_at > ?)"
  ].join("\n")).bind(
    now, account.accountUuid, requestingDevice.deviceId,
    conversationId, account.accountUuid, now,
  ).run();
  if (updated.meta.changes > 0) {
    const senders = await db.prepare(`
      SELECT DISTINCT delivery.sender_uuid
      FROM mls_device_delivery_receipts receipt
      INNER JOIN mls_deliveries delivery ON delivery.delivery_uuid = receipt.delivery_uuid
      WHERE receipt.account_uuid = ? AND receipt.device_uuid = ? AND receipt.read_at = ?
        AND delivery.conversation_uuid = ? AND delivery.sender_uuid <> ?
        AND delivery.packet_type = 'application'
    `).bind(
      account.accountUuid, requestingDevice.deviceId, now, conversationId, account.accountUuid,
    ).all<{ sender_uuid: string }>();
    await publishLiveEvent(env, senders.results.map((row) => row.sender_uuid), {
      type: "receipt.updated",
      conversationId,
      createdAt: now,
    });
  }
  return json({
    ok: true,
    readAt: now,
    marked: typeof updated.meta?.changes === "number" ? updated.meta.changes : 0,
  });
}

async function listMessageReceiptSummaries(
  request: Request,
  url: URL,
  conversationId: string,
  account: Account,
  db: D1Database,
): Promise<Response> {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  if (!(await isConversationMember(db, conversationId, account.accountUuid))) {
    return json({ error: "conversation_not_found" }, 404);
  }
  const rawIds = url.searchParams.get("ids");
  const ids = rawIds?.split(",") ?? [];
  if (!rawIds || ids.length < 1 || ids.length > MAX_RECEIPT_MESSAGE_IDS ||
      ids.some((id) => !isUuid(id)) || new Set(ids).size !== ids.length) {
    return json({ error: "invalid_message_receipt_ids" }, 400);
  }
  const emptyBodyDigest = await digestMlsRequestBody(new Uint8Array(0));
  const requestingDevice = await verifyMlsDeviceRequest(request, url, account, db, emptyBodyDigest);
  if ("response" in requestingDevice) return requestingDevice.response;
  const now = Date.now();
  if (!(await consumeRateLimit(db, account.accountUuid, "message-receipts", 120, 60_000, now))) {
    return json({ error: "rate_limited" }, 429);
  }
  const placeholders = ids.map(() => "?").join(", ");
  const query = [
    "SELECT d.client_message_id,",
    " (SELECT COUNT(*) FROM conversation_members recipient",
    "  WHERE recipient.conversation_uuid = d.conversation_uuid",
    "  AND recipient.account_uuid <> d.sender_uuid) AS recipient_count,",
    " (SELECT COUNT(DISTINCT receipt.account_uuid)",
    "  FROM mls_device_delivery_receipts receipt",
    "  INNER JOIN account_devices device ON device.device_uuid = receipt.device_uuid",
    "    AND device.revoked_at IS NULL",
    "  WHERE receipt.delivery_uuid = d.delivery_uuid",
    "  AND receipt.account_uuid <> d.sender_uuid AND receipt.delivered_at IS NOT NULL",
    "  AND EXISTS (SELECT 1 FROM conversation_members member",
    "    WHERE member.conversation_uuid = d.conversation_uuid",
    "    AND member.account_uuid = receipt.account_uuid)) AS delivered_count,",
    " (SELECT COUNT(DISTINCT receipt.account_uuid)",
    "  FROM mls_device_delivery_receipts receipt",
    "  INNER JOIN account_devices device ON device.device_uuid = receipt.device_uuid",
    "    AND device.revoked_at IS NULL",
    "  WHERE receipt.delivery_uuid = d.delivery_uuid",
    "  AND receipt.account_uuid <> d.sender_uuid AND receipt.read_at IS NOT NULL",
    "  AND EXISTS (SELECT 1 FROM conversation_members member",
    "    WHERE member.conversation_uuid = d.conversation_uuid",
    "    AND member.account_uuid = receipt.account_uuid)) AS read_count",
    "FROM mls_deliveries d",
    "WHERE d.conversation_uuid = ? AND d.sender_uuid = ?",
    "AND d.packet_type = 'application' AND d.expires_at > ?",
    "AND d.client_message_id IN (" + placeholders + ")",
    "ORDER BY d.created_at ASC, d.client_message_id ASC"
  ].join("\n");
  const rows = await db.prepare(query)
    .bind(conversationId, account.accountUuid, now, ...ids)
    .all<OpaqueRow>();
  return json({
    receipts: rows.results.map((row) => ({
      clientMessageId: String(row.client_message_id),
      recipientCount: Number(row.recipient_count),
      deliveredCount: Number(row.delivered_count),
      readCount: Number(row.read_count),
    })),
  });
}

async function listUnreadConversationCounts(
  request: Request,
  url: URL,
  account: Account,
  db: D1Database,
): Promise<Response> {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const emptyBodyDigest = await digestMlsRequestBody(new Uint8Array(0));
  const requestingDevice = await verifyMlsDeviceRequest(request, url, account, db, emptyBodyDigest);
  if ("response" in requestingDevice) return requestingDevice.response;
  const now = Date.now();
  if (!(await consumeRateLimit(db, account.accountUuid, "unread-counts", 120, 60_000, now))) {
    return json({ error: "rate_limited" }, 429);
  }
  const query = [
    "SELECT d.conversation_uuid, COUNT(DISTINCT d.delivery_uuid) AS unread_count",
    "FROM mls_deliveries d",
    "WHERE d.sender_uuid <> ? AND d.packet_type = 'application' AND d.expires_at > ?",
    "AND EXISTS (SELECT 1 FROM conversation_members member",
    "  WHERE member.conversation_uuid = d.conversation_uuid AND member.account_uuid = ?)",
    "AND EXISTS (SELECT 1 FROM mls_device_delivery_receipts delivered",
    "  INNER JOIN account_devices delivered_device",
    "    ON delivered_device.device_uuid = delivered.device_uuid AND delivered_device.revoked_at IS NULL",
    "  WHERE delivered.delivery_uuid = d.delivery_uuid AND delivered.account_uuid = ?)",
    "AND NOT EXISTS (SELECT 1 FROM mls_device_delivery_receipts read_receipt",
    "  INNER JOIN account_devices read_device",
    "    ON read_device.device_uuid = read_receipt.device_uuid AND read_device.revoked_at IS NULL",
    "  WHERE read_receipt.delivery_uuid = d.delivery_uuid AND read_receipt.account_uuid = ?",
    "    AND read_receipt.read_at IS NOT NULL)",
    "GROUP BY d.conversation_uuid ORDER BY d.conversation_uuid"
  ].join("\n");
  const rows = await db.prepare(query).bind(
    account.accountUuid,
    now,
    account.accountUuid,
    account.accountUuid,
    account.accountUuid,
  ).all<OpaqueRow>();
  return json({
    conversations: rows.results.map((row) => ({
      conversationId: String(row.conversation_uuid),
      unreadCount: Number(row.unread_count),
    })),
  });
}

export async function handleMlsTransportRequest(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response | null> {
  const path = url.pathname;
  const isPublish = path === KEY_PACKAGE_PATH;
  const listPackages = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/mls\/key-packages$/i);
  const claimPackage = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/mls\/key-packages\/([0-9a-f-]{36})\/claim$/i);
  const groupDeviceJoin = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/mls\/device-join$/i);
  const directDeviceJoin = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/mls\/direct-device-join$/i);
  const deliveries = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/mls\/deliveries$/i);
  const groupInvitationFinalize = path.match(new RegExp("^/api/v1/conversations/([0-9a-f-]{36})/mls/group-invitations/finalize$", "i"));
  const revocationClaim = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/mls\/device-revocations\/([0-9a-f-]{36})\/claim$/i);
  const groupMemberRemovalClaim = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/mls\/group-member-removals\/([0-9]{9}|1)\/claim$/i);
  const acknowledgement = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/mls\/deliveries\/([0-9a-f-]{36})\/ack$/i);
  const conversationRead = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/mls\/read$/i);
  const messageReceipts = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/mls\/message-receipts$/i);
  const unreadCounts = path === "/api/v1/mls/unread-counts";

  if (!isPublish && !listPackages && !claimPackage && !deliveries &&
      !groupDeviceJoin && !directDeviceJoin && !revocationClaim && !groupMemberRemovalClaim && !groupInvitationFinalize && !acknowledgement &&
      !conversationRead && !messageReceipts && !unreadCounts) return null;

  const authenticated = await requireAccount(request, env);
  if ("response" in authenticated) return authenticated.response;
  const { account, db } = authenticated;

  if (isPublish) {
    return request.method === "GET"
      ? getAvailableKeyPackageCount(request, account, db)
      : publishKeyPackage(request, account, db, env);
  }

  if (listPackages && isUuid(listPackages[1])) {
    return listKeyPackages(request, listPackages[1], account, db, url);
  }
  if (claimPackage && isUuid(claimPackage[1]) && isUuid(claimPackage[2])) {
    return claimKeyPackage(request, url, claimPackage[1], claimPackage[2], account, db, env);
  }
  if (groupDeviceJoin && isUuid(groupDeviceJoin[1])) {
    return requestGroupDeviceJoin(request, url, groupDeviceJoin[1], account, db, env);
  }
  if (directDeviceJoin && isUuid(directDeviceJoin[1])) {
    return requestDirectDeviceJoin(request, url, directDeviceJoin[1], account, db, env);
  }
  if (revocationClaim && isUuid(revocationClaim[1]) && isUuid(revocationClaim[2])) {
    return claimDeviceRevocation(request, url, revocationClaim[1], revocationClaim[2], account, db);
  }
  if (groupMemberRemovalClaim && isUuid(groupMemberRemovalClaim[1]) && isPublicAccountId(groupMemberRemovalClaim[2])) {
    return claimGroupMemberRemoval(request, url, groupMemberRemovalClaim[1], groupMemberRemovalClaim[2], account, db);
  }
  if (deliveries && isUuid(deliveries[1])) {
    return request.method === "POST"
      ? sendDelivery(request, url, deliveries[1], account, db, env)
      : pollDeliveries(request, deliveries[1], account, db, url);
  }
  if (groupInvitationFinalize && isUuid(groupInvitationFinalize[1])) {
    return finalizeGroupInvitation(request, url, groupInvitationFinalize[1], account, db, env);
  }
  if (acknowledgement && isUuid(acknowledgement[1]) && isUuid(acknowledgement[2])) {
    return acknowledgeDelivery(request, url, acknowledgement[1], acknowledgement[2], account, db, env);
  }
  if (conversationRead && isUuid(conversationRead[1])) {
    return markConversationMessagesRead(request, url, conversationRead[1], account, db, env);
  }
  if (messageReceipts && isUuid(messageReceipts[1])) {
    return listMessageReceiptSummaries(request, url, messageReceipts[1], account, db);
  }
  if (unreadCounts) return listUnreadConversationCounts(request, url, account, db);
  return json({ error: "not_found" }, 404);
}
