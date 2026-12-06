import type { Env } from "./env.js";
import { randomToken, sha256Base64Url } from "./auth/encoding.js";
import { originIsAllowed, resolveAuthenticatedAccount } from "./auth/handlers.js";
import { readJsonObject } from "./auth/validation.js";
import { verifyDeviceRegistration } from "./device-identity.js";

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

const validDeviceId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export async function handleDeviceRequest(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response | null> {
  if (!url.pathname.startsWith(PREFIX)) return null;
  if (!originIsAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  if (!env.DB) return json({ error: "database_not_configured" }, 503);

  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) return json({ error: "not_authenticated" }, 401);

  const endpoint = url.pathname.slice(PREFIX.length);
  if (endpoint === "challenge") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const now = Date.now();
    const challenge = randomToken(32);
    const challengeHash = await sha256Base64Url(challenge);

    // Keep only one outstanding registration challenge per account.
    await env.DB.prepare(
      "DELETE FROM device_registration_challenges WHERE account_uuid = ? OR expires_at <= ?",
    ).bind(account.accountUuid, now).run();

    await env.DB.prepare(`
      INSERT INTO device_registration_challenges (
        challenge_hash, account_uuid, challenge, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?)
    `).bind(challengeHash, account.accountUuid, challenge, now, now + CHALLENGE_TTL_MS).run();

    return json({ challenge, expiresAt: now + CHALLENGE_TTL_MS });
  }

  if (endpoint === "register") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await readJsonObject(request, 4096);
    if (!body || !validDeviceId(body.deviceId) ||
        typeof body.publicKey !== "string" ||
        typeof body.challenge !== "string" ||
        typeof body.signature !== "string") {
      return json({ error: "invalid_device_registration" }, 400);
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
      return json({ error: "device_challenge_expired" }, 410);
    }

    const verified = await verifyDeviceRegistration(
      account.publicId,
      body.deviceId,
      body.publicKey,
      body.challenge,
      body.signature,
    );
    if (!verified) return json({ error: "invalid_device_signature" }, 401);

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
        return json({ error: "device_key_conflict" }, 409);
      }

      if (existing.revoked_at !== null) {
        await env.DB.prepare(
          "DELETE FROM device_registration_challenges WHERE challenge_hash = ? AND account_uuid = ?",
        ).bind(challengeHash, account.accountUuid).run();
        return json({ error: "device_revoked" }, 403);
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
        return json({ error: "device_challenge_replayed" }, 409);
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
      return json({ error: "device_already_registered" }, 409);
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
