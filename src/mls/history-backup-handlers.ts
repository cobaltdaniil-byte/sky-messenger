import { constantTimeEqual, toBase64Url } from "../auth/encoding.js";
import {
  originIsAllowed,
  resolveAuthenticatedAccount,
} from "../auth/handlers.js";
import type { D1Database, Env } from "../env.js";
import { readJsonObject } from "../auth/validation.js";
import {
  encodeMlsHistoryBackupManifest,
  verifyMlsHistoryBackupManifestSignature,
  type MlsHistoryBackupManifest,
} from "./history-backup-protocol.js";

const BASE_PATH = "/api/v1/mls/history-backups";
const CHUNK_BYTES = 256 * 1024;
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024;
const STAGING_TTL_MS = 10 * 60 * 1000;
const encoder = new TextEncoder();

type Account = { accountUuid: string; publicId: string; displayName: string };
type Row = Record<string, unknown>;

interface BackupRow extends Row {
  snapshot_uuid: string;
  account_uuid: string;
  device_uuid: string;
  revision: number;
  expected_revision: number | null;
  schema_version: number;
  chunk_count: number;
  total_bytes: number;
  total_sha256: string;
  envelope_salt: string;
  envelope_nonce: string;
  manifest_signature: string;
  signing_public_key: string;
  created_at: number;
  expires_at?: number;
  public_id?: string;
}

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

function hasExactKeys(value: Record<string, unknown>, expected: string[]): boolean {
  const keys = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return keys.length === sorted.length && keys.every((key, index) => key === sorted[index]);
}

function decodeManifest(value: unknown): MlsHistoryBackupManifest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (!hasExactKeys(item, [
    "accountPublicId", "deviceId", "snapshotId", "revision", "expectedRevision",
    "schemaVersion", "chunkCount", "totalBytes", "ciphertextSha256", "salt", "nonce",
  ])) return null;
  const manifest = item as unknown as MlsHistoryBackupManifest;
  try {
    encodeMlsHistoryBackupManifest(manifest);
    return manifest;
  } catch {
    return null;
  }
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
}

function asBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value.slice();
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  }
  if (Array.isArray(value) && value.every(byte =>
    Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    return Uint8Array.from(value);
  }
  return null;
}

async function digestBytes(bytes: Uint8Array): Promise<string> {
  const buffer = bytes.slice().buffer;
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return toBase64Url(new Uint8Array(digest));
}

async function readBoundedBody(
  request: Request,
  maximum: number,
): Promise<{ bytes: Uint8Array | null; tooLarge: boolean }> {
  const declared = request.headers.get("Content-Length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isSafeInteger(length) || length < 0) return { bytes: null, tooLarge: false };
    if (length > maximum) return { bytes: null, tooLarge: true };
  }
  if (!request.body) return { bytes: null, tooLarge: false };

  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (!part.value) continue;
      total += part.value.byteLength;
      if (total > maximum) {
        await reader.cancel();
        return { bytes: null, tooLarge: true };
      }
      parts.push(part.value);
    }
  } catch {
    return { bytes: null, tooLarge: false };
  }
  if (total === 0) return { bytes: null, tooLarge: false };
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.byteLength;
  }
  return { bytes: joined, tooLarge: false };
}

async function consumeRateLimit(
  db: D1Database,
  accountUuid: string,
  action: "backup-start" | "backup-chunk" | "backup-finalize" | "backup-download",
  limit: number,
  windowMs: number,
  now: number,
): Promise<boolean> {
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const result = await db.prepare(`
    INSERT INTO mls_history_backup_rate_limits (account_uuid, action, window_start, hits)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(account_uuid, action, window_start)
    DO UPDATE SET hits = hits + 1
    WHERE hits < ?
  `).bind(accountUuid, action, windowStart, limit).run();
  await db.prepare(
    "DELETE FROM mls_history_backup_rate_limits WHERE account_uuid = ? AND window_start < ?",
  ).bind(accountUuid, now - 24 * 60 * 60 * 1000).run();
  return result.meta.changes === 1;
}

async function verifyDeviceManifest(
  db: D1Database,
  account: Account,
  manifest: MlsHistoryBackupManifest,
  signature: string,
): Promise<boolean> {
  if (manifest.accountPublicId !== account.publicId || !isUuid(manifest.deviceId)) return false;
  const device = await db.prepare(`
    SELECT signing_public_key
    FROM account_devices
    WHERE device_uuid = ? AND account_uuid = ? AND revoked_at IS NULL
  `).bind(manifest.deviceId, account.accountUuid)
    .first<{ signing_public_key: string }>();
  if (!device || !/^[A-Za-z0-9_-]{43}$/u.test(device.signing_public_key)) return false;
  return verifyMlsHistoryBackupManifestSignature(manifest, device.signing_public_key, signature);
}

function manifestFromRow(row: BackupRow, accountPublicId: string): MlsHistoryBackupManifest {
  return {
    accountPublicId,
    deviceId: row.device_uuid,
    snapshotId: row.snapshot_uuid,
    revision: Number(row.revision),
    expectedRevision: row.expected_revision === null ? null : Number(row.expected_revision),
    schemaVersion: 1,
    chunkCount: Number(row.chunk_count),
    totalBytes: Number(row.total_bytes),
    ciphertextSha256: row.total_sha256,
    salt: row.envelope_salt,
    nonce: row.envelope_nonce,
  };
}

async function loadStaging(
  db: D1Database,
  account: Account,
  snapshotId: string,
): Promise<{ row: BackupRow; manifest: MlsHistoryBackupManifest } | null> {
  const row = await db.prepare(`
    SELECT s.*, a.public_id
    FROM mls_history_backup_staging s
    INNER JOIN accounts a ON a.account_uuid = s.account_uuid
    WHERE s.account_uuid = ? AND s.snapshot_uuid = ? AND s.expires_at > ?
    LIMIT 1
  `).bind(account.accountUuid, snapshotId, Date.now()).first<BackupRow>();
  if (!row) return null;
  const manifest = manifestFromRow(row, account.publicId);
  if (!await verifyDeviceManifest(db, account, manifest, row.manifest_signature)) return null;
  if (row.signing_public_key) {
    const device = await db.prepare(`
      SELECT signing_public_key FROM account_devices
      WHERE device_uuid = ? AND account_uuid = ? AND revoked_at IS NULL
    `).bind(row.device_uuid, account.accountUuid).first<{ signing_public_key: string }>();
    if (!device || !constantTimeEqual(device.signing_public_key, row.signing_public_key)) return null;
  }
  return { row, manifest };
}

async function startBackup(
  request: Request,
  account: Account,
  db: D1Database,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const body = await readJsonObject(request, 16 * 1024);
  if (!body || !hasExactKeys(body, ["manifest", "signature"])) {
    return json({ error: "invalid_backup_manifest" }, 400);
  }
  const manifest = decodeManifest(body.manifest);
  const signature = body.signature;
  if (!manifest || typeof signature !== "string" || !/^[A-Za-z0-9_-]{86}$/u.test(signature)) {
    return json({ error: "invalid_backup_manifest" }, 400);
  }
  if (manifest.accountPublicId !== account.publicId) return json({ error: "backup_account_mismatch" }, 403);

  const now = Date.now();
  await db.prepare("DELETE FROM mls_history_backup_staging WHERE account_uuid = ? AND expires_at <= ?")
    .bind(account.accountUuid, now).run();

  const active = await db.prepare(
    "SELECT revision FROM mls_history_backup_active WHERE account_uuid = ?",
  ).bind(account.accountUuid).first<{ revision: number }>();
  const currentRevision = active?.revision ?? null;
  if (manifest.expectedRevision !== currentRevision) {
    return json({ error: "backup_revision_conflict", currentRevision }, 409);
  }
  if (!await verifyDeviceManifest(db, account, manifest, signature)) {
    return json({ error: "invalid_backup_signature_or_device" }, 401);
  }
  if (!await consumeRateLimit(db, account.accountUuid, "backup-start", 10, 60 * 60 * 1000, now)) {
    return json({ error: "rate_limited" }, 429);
  }

  const existing = await db.prepare(
    "SELECT * FROM mls_history_backup_staging WHERE account_uuid = ?",
  ).bind(account.accountUuid).first<BackupRow>();
  if (existing) {
    const same = existing.snapshot_uuid === manifest.snapshotId &&
      existing.device_uuid === manifest.deviceId &&
      existing.revision === manifest.revision &&
      existing.expected_revision === manifest.expectedRevision &&
      existing.chunk_count === manifest.chunkCount &&
      existing.total_bytes === manifest.totalBytes &&
      constantTimeEqual(existing.total_sha256, manifest.ciphertextSha256) &&
      constantTimeEqual(existing.envelope_salt, manifest.salt) &&
      constantTimeEqual(existing.envelope_nonce, manifest.nonce) &&
      constantTimeEqual(existing.manifest_signature, signature);
    return same
      ? json({ ok: true, snapshotId: manifest.snapshotId, revision: manifest.revision, expiresAt: existing.expires_at, duplicate: true })
      : json({ error: "backup_upload_already_in_progress" }, 409);
  }

  try {
    const inserted = await db.prepare(`
      INSERT INTO mls_history_backup_staging (
        snapshot_uuid, account_uuid, device_uuid, revision, expected_revision,
        schema_version, chunk_count, total_bytes, total_sha256, envelope_salt,
        envelope_nonce, manifest_signature, signing_public_key, created_at, expires_at
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, d.signing_public_key, ?, ?
      FROM account_devices d
      WHERE d.device_uuid = ? AND d.account_uuid = ? AND d.revoked_at IS NULL
    `).bind(
      manifest.snapshotId, account.accountUuid, manifest.deviceId, manifest.revision,
      manifest.expectedRevision, manifest.schemaVersion, manifest.chunkCount,
      manifest.totalBytes, manifest.ciphertextSha256, manifest.salt, manifest.nonce,
      signature, now, now + STAGING_TTL_MS, manifest.deviceId, account.accountUuid,
    ).run();
    if (inserted.meta.changes !== 1) {
      return json({ error: "device_not_active" }, 403);
    }
  } catch {
    return json({ error: "backup_upload_already_in_progress" }, 409);
  }

  return json({ ok: true, snapshotId: manifest.snapshotId, revision: manifest.revision, expiresAt: now + STAGING_TTL_MS }, 201);
}

async function putBackupChunk(
  request: Request,
  account: Account,
  db: D1Database,
  snapshotId: string,
  rawIndex: string,
): Promise<Response> {
  if (request.method !== "PUT") return json({ error: "method_not_allowed" }, 405);
  if (!isUuid(snapshotId) || !/^(?:0|[1-9][0-9]{0,1})$/u.test(rawIndex)) {
    return json({ error: "invalid_backup_chunk_path" }, 400);
  }
  const index = Number(rawIndex);
  const staging = await loadStaging(db, account, snapshotId);
  if (!staging) return json({ error: "backup_upload_not_found" }, 404);
  if (index >= staging.manifest.chunkCount) return json({ error: "invalid_backup_chunk_index" }, 400);
  const expectedLength = Math.min(
    CHUNK_BYTES,
    staging.manifest.totalBytes - index * CHUNK_BYTES,
  );
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/octet-stream") {
    return json({ error: "content_type_must_be_octet_stream" }, 415);
  }
  const body = await readBoundedBody(request, CHUNK_BYTES);
  if (body.tooLarge) return json({ error: "backup_chunk_too_large" }, 413);
  if (!body.bytes || body.bytes.byteLength !== expectedLength) {
    body.bytes?.fill(0);
    return json({ error: "invalid_backup_chunk_size" }, 400);
  }

  const now = Date.now();
  if (!await consumeRateLimit(db, account.accountUuid, "backup-chunk", 256, 60 * 60 * 1000, now)) {
    body.bytes.fill(0);
    return json({ error: "rate_limited" }, 429);
  }
  const digest = await digestBytes(body.bytes);
  const old = await db.prepare(`
    SELECT payload, payload_sha256 FROM mls_history_backup_chunks
    WHERE snapshot_uuid = ? AND chunk_index = ?
  `).bind(snapshotId, index).first<{ payload: unknown; payload_sha256: string }>();
  if (old) {
    const oldBytes = asBytes(old.payload);
    const same = oldBytes !== null &&
      constantTimeEqual(old.payload_sha256, digest) &&
      oldBytes.byteLength === body.bytes.byteLength &&
      oldBytes.every((byte, position) => byte === body.bytes![position]);
    oldBytes?.fill(0);
    body.bytes.fill(0);
    return same
      ? json({ ok: true, index, digest, duplicate: true })
      : json({ error: "backup_chunk_conflict" }, 409);
  }

  try {
    const inserted = await db.prepare(`
      INSERT INTO mls_history_backup_chunks (snapshot_uuid, chunk_index, payload, payload_sha256)
      SELECT ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM mls_history_backup_staging
        WHERE snapshot_uuid = ? AND account_uuid = ? AND expires_at > ?
      )
    `).bind(snapshotId, index, body.bytes, digest, snapshotId, account.accountUuid, now).run();
    if (inserted.meta.changes !== 1) {
      body.bytes.fill(0);
      return json({ error: "backup_upload_not_found" }, 404);
    }
  } catch {
    body.bytes.fill(0);
    return json({ error: "backup_chunk_conflict" }, 409);
  }
  body.bytes.fill(0);
  return json({ ok: true, index, digest }, 201);
}

async function finalizeBackup(
  request: Request,
  account: Account,
  db: D1Database,
  snapshotId: string,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!isUuid(snapshotId)) return json({ error: "invalid_backup_snapshot_id" }, 400);
  const staging = await loadStaging(db, account, snapshotId);
  if (!staging) return json({ error: "backup_upload_not_found" }, 404);

  const active = await db.prepare(
    "SELECT snapshot_uuid, revision FROM mls_history_backup_active WHERE account_uuid = ?",
  ).bind(account.accountUuid).first<{ snapshot_uuid: string; revision: number }>();
  const currentRevision = active?.revision ?? null;
  if (currentRevision !== staging.manifest.expectedRevision) {
    await db.prepare("DELETE FROM mls_history_backup_staging WHERE snapshot_uuid = ? AND account_uuid = ?")
      .bind(snapshotId, account.accountUuid).run();
    return json({ error: "backup_revision_conflict", currentRevision }, 409);
  }

  const chunkRows = await db.prepare(`
    SELECT chunk_index, payload, payload_sha256
    FROM mls_history_backup_chunks
    WHERE snapshot_uuid = ?
    ORDER BY chunk_index ASC
  `).bind(snapshotId).all<{ chunk_index: number; payload: unknown; payload_sha256: string }>();
  if (chunkRows.results.length !== staging.manifest.chunkCount) {
    return json({ error: "backup_chunks_incomplete" }, 409);
  }

  const parts: Uint8Array[] = [];
  let total = 0;
  for (let index = 0; index < chunkRows.results.length; index += 1) {
    const row = chunkRows.results[index];
    if (!row) {
      parts.forEach(part => part.fill(0));
      return json({ error: "backup_chunk_integrity_failed" }, 400);
    }
    const bytes = asBytes(row.payload);
    if (!bytes || row.chunk_index !== index ||
        bytes.byteLength !== Math.min(CHUNK_BYTES, staging.manifest.totalBytes - index * CHUNK_BYTES) ||
        !constantTimeEqual(await digestBytes(bytes), row.payload_sha256)) {
      bytes?.fill(0);
      parts.forEach(part => part.fill(0));
      return json({ error: "backup_chunk_integrity_failed" }, 400);
    }
    total += bytes.byteLength;
    parts.push(bytes);
  }
  if (total !== staging.manifest.totalBytes) {
    parts.forEach(part => part.fill(0));
    return json({ error: "backup_size_mismatch" }, 400);
  }

  const ciphertext = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    ciphertext.set(part, offset);
    offset += part.byteLength;
    part.fill(0);
  }
  const totalDigest = await digestBytes(ciphertext);
  ciphertext.fill(0);
  if (!constantTimeEqual(totalDigest, staging.manifest.ciphertextSha256)) {
    return json({ error: "backup_digest_mismatch" }, 400);
  }

  const manifest = staging.manifest;
  const cas = await db.prepare(`
    INSERT INTO mls_history_backup_active (
      account_uuid, snapshot_uuid, device_uuid, revision, expected_revision,
      schema_version, chunk_count, total_bytes, total_sha256, envelope_salt,
      envelope_nonce, manifest_signature, signing_public_key, created_at
    )
    SELECT s.account_uuid, s.snapshot_uuid, s.device_uuid, s.revision, s.expected_revision,
      s.schema_version, s.chunk_count, s.total_bytes, s.total_sha256, s.envelope_salt,
      s.envelope_nonce, s.manifest_signature, s.signing_public_key, s.created_at
    FROM mls_history_backup_staging s
    WHERE s.account_uuid = ? AND s.snapshot_uuid = ? AND (
      (s.expected_revision IS NULL AND NOT EXISTS (
        SELECT 1 FROM mls_history_backup_active a WHERE a.account_uuid = s.account_uuid
      ))
      OR (s.expected_revision IS NOT NULL AND EXISTS (
        SELECT 1 FROM mls_history_backup_active a
        WHERE a.account_uuid = s.account_uuid AND a.revision = s.expected_revision
      ))
    )
    ON CONFLICT(account_uuid) DO UPDATE SET
      snapshot_uuid = excluded.snapshot_uuid,
      device_uuid = excluded.device_uuid,
      revision = excluded.revision,
      expected_revision = excluded.expected_revision,
      schema_version = excluded.schema_version,
      chunk_count = excluded.chunk_count,
      total_bytes = excluded.total_bytes,
      total_sha256 = excluded.total_sha256,
      envelope_salt = excluded.envelope_salt,
      envelope_nonce = excluded.envelope_nonce,
      manifest_signature = excluded.manifest_signature,
      signing_public_key = excluded.signing_public_key,
      created_at = excluded.created_at
    WHERE excluded.expected_revision IS NOT NULL
      AND mls_history_backup_active.revision = excluded.expected_revision
  `).bind(account.accountUuid, snapshotId).run();
  if (cas.meta.changes !== 1) {
    return json({ error: "backup_revision_conflict", currentRevision }, 409);
  }

  await db.batch([
    db.prepare("DELETE FROM mls_history_backup_staging WHERE snapshot_uuid = ? AND account_uuid = ?")
      .bind(snapshotId, account.accountUuid),
    ...(active && active.snapshot_uuid !== snapshotId
      ? [db.prepare("DELETE FROM mls_history_backup_chunks WHERE snapshot_uuid = ?").bind(active.snapshot_uuid)]
      : []),
  ]);
  return json({ ok: true, snapshotId, revision: manifest.revision, createdAt: Date.now() });
}

async function getActiveBackup(
  request: Request,
  account: Account,
  db: D1Database,
): Promise<Response> {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const row = await db.prepare(`
    SELECT b.*, a.public_id
    FROM mls_history_backup_active b
    INNER JOIN accounts a ON a.account_uuid = b.account_uuid
    WHERE b.account_uuid = ?
    LIMIT 1
  `).bind(account.accountUuid).first<BackupRow>();
  if (!row) return json({ error: "backup_not_found" }, 404);
  const manifest = manifestFromRow(row, account.publicId);
  try {
    encodeMlsHistoryBackupManifest(manifest);
  } catch {
    return json({ error: "backup_manifest_corrupt" }, 503);
  }
  if (!await consumeRateLimit(db, account.accountUuid, "backup-download", 120, 60 * 60 * 1000, Date.now())) {
    return json({ error: "rate_limited" }, 429);
  }
  return json({
    manifest,
    signature: row.manifest_signature,
    signingPublicKey: row.signing_public_key,
    createdAt: row.created_at,
  });
}

async function getBackupChunk(
  request: Request,
  account: Account,
  db: D1Database,
  snapshotId: string,
  rawIndex: string,
): Promise<Response> {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  if (!isUuid(snapshotId) || !/^(?:0|[1-9][0-9]{0,1})$/u.test(rawIndex)) {
    return json({ error: "invalid_backup_chunk_path" }, 400);
  }
  const index = Number(rawIndex);
  const active = await db.prepare(`
    SELECT chunk_count FROM mls_history_backup_active
    WHERE account_uuid = ? AND snapshot_uuid = ?
  `).bind(account.accountUuid, snapshotId).first<{ chunk_count: number }>();
  if (!active) return json({ error: "backup_not_found" }, 404);
  if (index >= active.chunk_count) return json({ error: "backup_chunk_not_found" }, 404);
  if (!await consumeRateLimit(db, account.accountUuid, "backup-download", 120, 60 * 60 * 1000, Date.now())) {
    return json({ error: "rate_limited" }, 429);
  }
  const row = await db.prepare(`
    SELECT payload FROM mls_history_backup_chunks
    WHERE snapshot_uuid = ? AND chunk_index = ?
  `).bind(snapshotId, index).first<{ payload: unknown }>();
  const bytes = row ? asBytes(row.payload) : null;
  if (!bytes) return json({ error: "backup_chunk_not_found" }, 404);
  const responseBytes = bytes.slice();
  return new Response(responseBytes.buffer as ArrayBuffer, {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "no-store",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function handleMlsHistoryBackupRequest(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response | null> {
  const path = url.pathname;
  const isStart = path === BASE_PATH + "/start";
  const isActive = path === BASE_PATH + "/active";
  const chunk = path.match(/^\/api\/v1\/mls\/history-backups\/([0-9a-f-]{36})\/chunks\/([0-9]{1,2})$/iu);
  const finalize = path.match(/^\/api\/v1\/mls\/history-backups\/([0-9a-f-]{36})\/finalize$/iu);
  if (!isStart && !isActive && !chunk && !finalize) return null;
  if (!originIsAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  if (!env.DB) return json({ error: "database_not_configured" }, 503);
  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) return json({ error: "not_authenticated" }, 401);

  if (isStart) return startBackup(request, account, env.DB);
  if (isActive) return getActiveBackup(request, account, env.DB);
  if (chunk) {
    const snapshotId = chunk[1];
    const chunkIndex = chunk[2];
    if (!isUuid(snapshotId) || typeof chunkIndex !== "string") {
      return json({ error: "invalid_backup_chunk_path" }, 400);
    }
    return request.method === "PUT"
      ? putBackupChunk(request, account, env.DB, snapshotId, chunkIndex)
      : getBackupChunk(request, account, env.DB, snapshotId, chunkIndex);
  }
  if (finalize && isUuid(finalize[1])) return finalizeBackup(request, account, env.DB, finalize[1]);
  return json({ error: "not_found" }, 404);
}
