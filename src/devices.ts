import type { Env } from "./env.js";
import { randomToken, sha256Base64Url } from "./auth/encoding.js";
import {
  bindAuthenticatedSessionToDevice,
  originIsAllowed,
  resolveAuthenticatedAccount,
} from "./auth/handlers.js";
import { readJsonObject } from "./auth/validation.js";
import { verifyDeviceRegistration } from "./device-identity.js";
import { encryptPushToken } from "./push.js";

const PREFIX = "/api/v1/devices/";
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  },
});

function deviceRegistrationError(code: string, status: number, stage: string): Response {
  // Log only a bounded error code and processing stage. Never log account/device IDs,
  // challenge values, signatures, cookies, public keys, or message content.
  console.warn("[SKY device-registration] rejected", { stage, code, status });
  return json({ error: code }, status);
}

const validDeviceId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export async function handleDeviceRequest(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response | null> {
  const collectionPath = PREFIX.slice(0, -1);
  if (url.pathname !== collectionPath && !url.pathname.startsWith(PREFIX)) return null;
  if (!originIsAllowed(request)) return deviceRegistrationError("origin_not_allowed", 403, "request");
  if (!env.DB) return deviceRegistrationError("database_not_configured", 503, "request");

  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) return deviceRegistrationError("not_authenticated", 401, "request");

  const endpoint = url.pathname === collectionPath ? "" : url.pathname.slice(PREFIX.length);
  if (endpoint === "push-token/remove") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!account.deviceId || !validDeviceId(account.deviceId)) {
      return json({ error: "registered_device_required" }, 409);
    }
    try {
      await env.DB.prepare(
        "DELETE FROM device_push_tokens WHERE account_uuid = ? AND device_uuid = ?",
      ).bind(account.accountUuid, account.deviceId).run();
      return json({ ok: true, removed: true });
    } catch {
      return json({ error: "push_token_storage_unavailable" }, 503);
    }
  }

  if (endpoint === "push-token") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!account.deviceId || !validDeviceId(account.deviceId)) {
      return json({ error: "registered_device_required" }, 409);
    }
    if (!env.PUSH_TOKEN_ENCRYPTION_KEY) {
      return json({ error: "push_token_encryption_not_configured" }, 503);
    }
    const body = await readJsonObject(request, 8192);
    if (!body || Object.keys(body).length !== 1 ||
        typeof body.token !== "string" ||
        body.token.length < 20 || body.token.length > 4096 ||
        !/^[A-Za-z0-9:_-]+$/.test(body.token)) {
      return json({ error: "invalid_push_token" }, 400);
    }
    const activeDevice = await env.DB.prepare(`
      SELECT 1 AS active
      FROM account_devices
      WHERE account_uuid = ? AND device_uuid = ? AND revoked_at IS NULL
    `).bind(account.accountUuid, account.deviceId).first<{ active: number }>();
    if (!activeDevice) return json({ error: "registered_device_required" }, 409);

    try {
      const encrypted = await encryptPushToken(
        body.token, env.PUSH_TOKEN_ENCRYPTION_KEY, account.accountUuid, account.deviceId,
      );
      await env.DB.prepare(`
        INSERT INTO device_push_tokens (
          device_uuid, account_uuid, token_ciphertext, token_iv, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(device_uuid) DO UPDATE SET
          token_ciphertext = excluded.token_ciphertext,
          token_iv = excluded.token_iv,
          updated_at = excluded.updated_at
        WHERE device_push_tokens.account_uuid = excluded.account_uuid
      `).bind(
        account.deviceId, account.accountUuid, encrypted.ciphertext, encrypted.iv, Date.now(), Date.now(),
      ).run();
      const saved = await env.DB.prepare(`
        SELECT 1 AS saved
        FROM device_push_tokens
        WHERE device_uuid = ? AND account_uuid = ?
      `).bind(account.deviceId, account.accountUuid).first<{ saved: number }>();
      if (!saved) return json({ error: "push_token_device_conflict" }, 409);
      return json({ ok: true, registered: true });
    } catch (error) {
      const code = error instanceof Error && error.message === "push_token_encryption_key_invalid"
        ? "push_token_encryption_not_configured"
        : "push_token_storage_unavailable";
      return json({ error: code }, 503);
    }
  }

  if (endpoint === "") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);

    // Nginx sets X-Real-IP at the VDS edge. Do not trust arbitrary
    // X-Forwarded-For values supplied by the browser.
    const observedIp = request.headers.get("x-real-ip")?.trim() ?? "";
    const clientIp = observedIp.split(",")[0]?.trim() ?? "";
    if (account.deviceId && clientIp.length <= 64 && /^[0-9a-f:.]+$/i.test(clientIp)) {
      await env.DB.prepare(`
        UPDATE account_devices
        SET ip_address = ?
        WHERE account_uuid = ? AND device_uuid = ? AND revoked_at IS NULL
      `).bind(clientIp, account.accountUuid, account.deviceId).run();
    }

    const listed = await env.DB.prepare(`
      SELECT
        device_uuid, signing_key_fingerprint, created_at, last_seen_at, revoked_at,
        device_label, browser_name, platform_name, timezone_name, ip_address,
        location_latitude, location_longitude, location_updated_at
      FROM account_devices
      WHERE account_uuid = ?
      ORDER BY created_at DESC, device_uuid ASC
    `).bind(account.accountUuid).all<{
      device_uuid: string;
      signing_key_fingerprint: string;
      created_at: number;
      last_seen_at: number;
      revoked_at: number | null;
      device_label: string;
      browser_name: string;
      platform_name: string;
      timezone_name: string;
      ip_address: string | null;
      location_latitude: number | null;
      location_longitude: number | null;
      location_updated_at: number | null;
    }>();
    return json({
      devices: (listed.results ?? []).map((device) => ({
        id: device.device_uuid,
        fingerprint: device.signing_key_fingerprint,
        createdAt: device.created_at,
        lastSeenAt: device.last_seen_at,
        revokedAt: device.revoked_at,
        isCurrentDevice: device.device_uuid === account.deviceId,
        deviceName: device.device_label,
        browser: device.browser_name,
        platform: device.platform_name,
        timezone: device.timezone_name,
        ipAddress: device.ip_address,
        locationLatitude: device.location_latitude,
        locationLongitude: device.location_longitude,
        locationUpdatedAt: device.location_updated_at,
      })),
    });
  }

  const metadataMatch = endpoint.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
  if (metadataMatch) {
    if (request.method !== "PATCH") return json({ error: "method_not_allowed" }, 405);
    const deviceId = metadataMatch[1]!;
    const body = await readJsonObject(request, 2048);
    if (!body) return json({ error: "invalid_device_metadata" }, 400);
    const allowedKeys = new Set(["name", "browser", "platform", "timezone", "latitude", "longitude"]);
    if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
      return json({ error: "invalid_device_metadata" }, 400);
    }

    const assignments: string[] = [];
    const values: (string | number | null)[] = [];
    const addText = (key: string, column: string, maxLength: number): boolean => {
      if (!Object.prototype.hasOwnProperty.call(body, key)) return true;
      const value = body[key];
      if (typeof value !== "string" || value.length > maxLength || /[\u0000-\u001f\u007f]/u.test(value)) {
        return false;
      }
      assignments.push(column + " = ?");
      values.push(value.trim());
      return true;
    };
    if (!addText("name", "device_label", 80) ||
        !addText("browser", "browser_name", 80) ||
        !addText("platform", "platform_name", 80) ||
        !addText("timezone", "timezone_name", 80)) {
      return json({ error: "invalid_device_metadata" }, 400);
    }

    const hasLatitude = Object.prototype.hasOwnProperty.call(body, "latitude");
    const hasLongitude = Object.prototype.hasOwnProperty.call(body, "longitude");
    if (hasLatitude !== hasLongitude) return json({ error: "invalid_device_location" }, 400);
    if (hasLatitude && hasLongitude) {
      const latitude = body.latitude;
      const longitude = body.longitude;
      if (typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
          typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        return json({ error: "invalid_device_location" }, 400);
      }
      assignments.push("location_latitude = ?", "location_longitude = ?", "location_updated_at = ?");
      values.push(latitude, longitude, Date.now());
    }
    if (assignments.length === 0) return json({ error: "empty_device_metadata" }, 400);

    const updated = await env.DB.prepare(
      "UPDATE account_devices SET " + assignments.join(", ") +
      " WHERE account_uuid = ? AND device_uuid = ? AND revoked_at IS NULL",
    ).bind(...values, account.accountUuid, deviceId).run();
    const saved = await env.DB.prepare(`
      SELECT device_uuid FROM account_devices
      WHERE account_uuid = ? AND device_uuid = ? AND revoked_at IS NULL
    `).bind(account.accountUuid, deviceId).first<{ device_uuid: string }>();
    if (!saved) return json({ error: "device_not_found" }, 404);
    void updated;
    return json({ ok: true, updated: true, deviceId });
  }

  const revokeMatch = endpoint.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})[/]revoke$/i);
  if (revokeMatch) {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const deviceId = revokeMatch[1]!;
    const target = await env.DB.prepare(`
      SELECT created_at, revoked_at
      FROM account_devices
      WHERE device_uuid = ? AND account_uuid = ?
    `).bind(deviceId, account.accountUuid).first<{
      created_at: number;
      revoked_at: number | null;
    }>();
    if (!target) return json({ error: "device_not_found" }, 404);
    if (account.deviceId === deviceId) {
      return json({ error: "current_device_cannot_be_revoked" }, 409);
    }
    if (target.revoked_at !== null) {
      return json({ ok: true, revoked: false, alreadyRevoked: true, deviceId, revokedAt: target.revoked_at });
    }

    const revokedAt = Math.max(Date.now(), target.created_at);
    // Keep at least one active device. The count predicate lives in the same
    // UPDATE statement so concurrent revoke requests cannot remove the last one.
    const updated = await env.DB.prepare(`
      UPDATE account_devices
      SET revoked_at = ?
      WHERE device_uuid = ?
        AND account_uuid = ?
        AND revoked_at IS NULL
        AND (
          SELECT COUNT(*)
          FROM account_devices
          WHERE account_uuid = ? AND revoked_at IS NULL
        ) > 1
    `).bind(revokedAt, deviceId, account.accountUuid, account.accountUuid).run();

    // Verify the persisted row instead of relying on driver change counters:
    // D1 may report trigger side effects differently across SQLite runtimes.
    const current = await env.DB.prepare(`
      SELECT revoked_at
      FROM account_devices
      WHERE device_uuid = ? AND account_uuid = ?
    `).bind(deviceId, account.accountUuid).first<{ revoked_at: number | null }>();
    if (!current) return json({ error: "device_not_found" }, 404);
    if (current.revoked_at !== null) {
      return json({ ok: true, revoked: true, alreadyRevoked: false, deviceId, revokedAt: current.revoked_at });
    }
    const active = await env.DB.prepare(`
      SELECT COUNT(*) AS total
      FROM account_devices
      WHERE account_uuid = ? AND revoked_at IS NULL
    `).bind(account.accountUuid).first<{ total: number }>();
    if ((active?.total ?? 0) <= 1) return json({ error: "last_active_device" }, 409);
    return json({ error: "device_revoke_conflict" }, 409);
  }

  if (endpoint === "challenge") {
    if (request.method !== "POST") return deviceRegistrationError("method_not_allowed", 405, "challenge");
    const now = Date.now();
    const challenge = randomToken(32);
    const challengeHash = await sha256Base64Url(challenge);

    // Each signed-in installation may register concurrently. Only prune expired
    // challenges globally; never invalidate a different device's live challenge.
    await env.DB.prepare(
      "DELETE FROM device_registration_challenges WHERE expires_at <= ?",
    ).bind(now).run();

    await env.DB.prepare(`
      INSERT INTO device_registration_challenges (
        challenge_hash, account_uuid, challenge, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?)
    `).bind(challengeHash, account.accountUuid, challenge, now, now + CHALLENGE_TTL_MS).run();

    return json({ challenge, expiresAt: now + CHALLENGE_TTL_MS });
  }

  if (endpoint === "register") {
    if (request.method !== "POST") return deviceRegistrationError("method_not_allowed", 405, "register");
    const body = await readJsonObject(request, 4096);
    if (!body || !validDeviceId(body.deviceId) ||
        typeof body.publicKey !== "string" ||
        typeof body.challenge !== "string" ||
        typeof body.signature !== "string") {
      return deviceRegistrationError("invalid_device_registration", 400, "register");
    }

    const challengeHash = await sha256Base64Url(body.challenge);
    const challenge = await env.DB.prepare(`
      SELECT challenge_hash, challenge, expires_at
      FROM device_registration_challenges
      WHERE challenge_hash = ? AND account_uuid = ?
    `).bind(challengeHash, account.accountUuid).first<{
      challenge_hash: string;
      challenge: string;
      expires_at: number;
    }>();

    const now = Date.now();
    if (!challenge || challenge.expires_at <= now || challenge.challenge !== body.challenge) {
      return deviceRegistrationError("device_challenge_expired", 410, "register");
    }

    const verified = await verifyDeviceRegistration(
      account.publicId,
      body.deviceId,
      body.publicKey,
      body.challenge,
      body.signature,
    );
    if (!verified) return deviceRegistrationError("invalid_device_signature", 401, "register");

    const existing = await env.DB.prepare(`
      SELECT account_uuid, signing_public_key, signing_key_fingerprint, revoked_at
      FROM account_devices
      WHERE device_uuid = ?
    `).bind(body.deviceId).first<{
      account_uuid: string;
      signing_public_key: string;
      signing_key_fingerprint: string;
      revoked_at: number | null;
    }>();

    if (existing) {
      // A returning browser proves possession of the existing private key again.
      // Do not silently replace a key or revive a device that was explicitly revoked.
      if (
        existing.account_uuid !== account.accountUuid ||
        existing.signing_public_key !== body.publicKey ||
        existing.signing_key_fingerprint !== verified.fingerprint
      ) {
        await env.DB.prepare(
          "DELETE FROM device_registration_challenges WHERE challenge_hash = ? AND account_uuid = ?",
        ).bind(challengeHash, account.accountUuid).run();
        return deviceRegistrationError("device_key_conflict", 409, "register");
      }

      if (existing.revoked_at !== null) {
        await env.DB.prepare(
          "DELETE FROM device_registration_challenges WHERE challenge_hash = ? AND account_uuid = ?",
        ).bind(challengeHash, account.accountUuid).run();
        return deviceRegistrationError("device_revoked", 403, "register");
      }

      const refreshed = await env.DB.batch([
        env.DB.prepare(`
          UPDATE account_devices
          SET last_seen_at = ?
          WHERE device_uuid = ?
            AND account_uuid = ?
            AND signing_key_fingerprint = ?
            AND revoked_at IS NULL
        `).bind(now, body.deviceId, account.accountUuid, verified.fingerprint),
        env.DB.prepare(`
          DELETE FROM device_registration_challenges
          WHERE challenge_hash = ? AND account_uuid = ? AND expires_at > ?
        `).bind(challengeHash, account.accountUuid, now),
      ]);

      if (refreshed[0]?.meta.changes !== 1 || refreshed[1]?.meta.changes !== 1) {
        return deviceRegistrationError("device_challenge_replayed", 409, "register");
      }
      if (!await bindAuthenticatedSessionToDevice(request, env, account.accountUuid, body.deviceId)) {
        return deviceRegistrationError("session_device_conflict", 409, "register");
      }

      return json({
        ok: true,
        device: {
          id: body.deviceId,
          fingerprint: verified.fingerprint,
          lastSeenAt: now,
          existing: true,
        },
      });
    }

    try {
      const results = await env.DB.batch([
        env.DB.prepare(`
          INSERT INTO account_devices (
            device_uuid, account_uuid, signing_public_key,
            signing_key_fingerprint, created_at, last_seen_at
          )
          SELECT ?, ?, ?, ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM device_registration_challenges
            WHERE challenge_hash = ? AND account_uuid = ? AND expires_at > ?
          )
        `).bind(
          body.deviceId,
          account.accountUuid,
          body.publicKey,
          verified.fingerprint,
          now,
          now,
          challengeHash,
          account.accountUuid,
          now,
        ),
        env.DB.prepare(`
          DELETE FROM device_registration_challenges
          WHERE challenge_hash = ? AND account_uuid = ? AND expires_at > ?
        `).bind(challengeHash, account.accountUuid, now),
      ]);

      if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
        return json({ error: "device_challenge_replayed" }, 409);
      }
    } catch {
      return deviceRegistrationError("device_already_registered", 409, "register");
    }

    if (!await bindAuthenticatedSessionToDevice(request, env, account.accountUuid, body.deviceId)) {
      // Do not leave a newly-created device active when its login session is
      // already bound to another device.
      await env.DB.prepare(`
        UPDATE account_devices
        SET revoked_at = ?
        WHERE device_uuid = ? AND account_uuid = ? AND revoked_at IS NULL
      `).bind(now, body.deviceId, account.accountUuid).run();
      return json({ error: "session_device_conflict" }, 409);
    }

    return json({
      ok: true,
      device: {
        id: body.deviceId,
        fingerprint: verified.fingerprint,
        createdAt: now,
      },
    }, 201);
  }

  return json({ error: "not_found" }, 404);
}
