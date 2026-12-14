import type { Env } from "./env.js";

const OAUTH_URL = "https://oauth2.googleapis.com/token";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const encoder = new TextEncoder();
function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}
const encode = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
};
function decodeBase64(value: string): Uint8Array {
  const clean = value.replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) {
    throw new Error("push_encoding_invalid");
  }
  let binary: string;
  try { binary = atob(clean + "=".repeat((4 - clean.length % 4) % 4)); }
  catch { throw new Error("push_encoding_invalid"); }
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
function decodeUrl(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("push_encoding_invalid");
  return decodeBase64(value.replace(/-/g, "+").replace(/_/g, "/"));
}
function tokenAad(account: string, device: string): Uint8Array {
  return encoder.encode("SKY-FCM-TOKEN-v1\n" + account + "\n" + device);
}
async function tokenKey(value: string): Promise<CryptoKey> {
  const raw = decodeUrl(value);
  if (raw.length !== 32) { raw.fill(0); throw new Error("push_token_encryption_key_invalid"); }
  try {
    return await crypto.subtle.importKey("raw", asArrayBuffer(raw), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  } finally { raw.fill(0); }
}

export async function encryptPushToken(
  token: string, key: string, account: string, device: string,
): Promise<{ ciphertext: string; iv: string }> {
  if (token.length < 20 || token.length > 4096 || !/^[A-Za-z0-9:_-]+$/.test(token)) {
    throw new Error("push_token_invalid");
  }
  const cryptoKey = await tokenKey(key);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const clear = encoder.encode(token);
  try {
    const cipher = await crypto.subtle.encrypt({
      name: "AES-GCM", iv: asArrayBuffer(iv), additionalData: asArrayBuffer(tokenAad(account, device)), tagLength: 128,
    }, cryptoKey, asArrayBuffer(clear));
    return { ciphertext: encode(new Uint8Array(cipher)), iv: encode(iv) };
  } finally { iv.fill(0); clear.fill(0); }
}

export async function decryptPushToken(
  ciphertext: string, encodedIv: string, key: string, account: string, device: string,
): Promise<string> {
  const cryptoKey = await tokenKey(key);
  const iv = decodeUrl(encodedIv);
  const cipher = decodeUrl(ciphertext);
  if (iv.length !== 12 || cipher.length < 17 || cipher.length > 8192) {
    iv.fill(0); cipher.fill(0); throw new Error("push_token_ciphertext_invalid");
  }
  let clear: Uint8Array | null = null;
  try {
    const decoded = await crypto.subtle.decrypt({
      name: "AES-GCM", iv: asArrayBuffer(iv), additionalData: asArrayBuffer(tokenAad(account, device)), tagLength: 128,
    }, cryptoKey, asArrayBuffer(cipher));
    clear = new Uint8Array(decoded);
    const token = new TextDecoder("utf-8", { fatal: true }).decode(clear);
    if (token.length < 20 || token.length > 4096 || !/^[A-Za-z0-9:_-]+$/.test(token)) {
      throw new Error("push_token_plaintext_invalid");
    }
    return token;
  } catch { throw new Error("push_token_decrypt_failed"); }
  finally { clear?.fill(0); iv.fill(0); cipher.fill(0); }
}

function pemBytes(value: string): Uint8Array {
  const normalized = value.replace(/\\n/g, "\n");
  const match = normalized.match(/-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/);
  if (!match) throw new Error("fcm_service_account_private_key_invalid");
  return decodeBase64(match[1]!);
}
function jwtJson(value: unknown): string { return encode(encoder.encode(JSON.stringify(value))); }

export async function createFcmServiceAccountAssertion(
  email: string, privatePem: string, now = Math.floor(Date.now() / 1000),
): Promise<string> {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !Number.isSafeInteger(now) || now <= 0) {
    throw new Error("fcm_service_account_invalid");
  }
  const bytes = pemBytes(privatePem);
  let privateKey: CryptoKey;
  try {
    privateKey = await crypto.subtle.importKey(
      "pkcs8", asArrayBuffer(bytes), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
    );
  } catch { throw new Error("fcm_service_account_private_key_invalid"); }
  finally { bytes.fill(0); }

  const unsigned = jwtJson({ alg: "RS256", typ: "JWT" }) + "." + jwtJson({
    iss: email, scope: FCM_SCOPE, aud: OAUTH_URL, iat: now, exp: now + 3600,
  });
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, asArrayBuffer(encoder.encode(unsigned)));
  return unsigned + "." + encode(new Uint8Array(signature));
}

export async function mintFcmAccessToken(
  env: Env, fetcher: typeof fetch = fetch,
): Promise<string> {
  const email = env.FCM_SERVICE_ACCOUNT_EMAIL?.trim() ?? "";
  const pem = env.FCM_SERVICE_ACCOUNT_PRIVATE_KEY ?? "";
  if (!email || !pem) throw new Error("fcm_not_configured");
  const assertion = await createFcmServiceAccountAssertion(email, pem);
  const form = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion,
  });
  let response: Response;
  try {
    response = await fetcher(OAUTH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
  } catch { throw new Error("fcm_oauth_unavailable"); }
  const json = await response.json().catch(() => null) as { access_token?: unknown } | null;
  if (!response.ok || typeof json?.access_token !== "string" ||
      json.access_token.length < 20 || json.access_token.length > 8192) {
    throw new Error("fcm_oauth_rejected");
  }
  return json.access_token;
}

interface StoredToken {
  account_uuid: string;
  device_uuid: string;
  token_ciphertext: string;
  token_iv: string;
}
export interface PushDispatchResult { attempted: number; sent: number; expired: number; }

export async function sendMessagePushToAccounts(
  env: Env, recipientAccounts: readonly string[], conversationId: string, messageId: string,
  fetcher: typeof fetch = fetch,
): Promise<PushDispatchResult> {
  const project = env.FCM_PROJECT_ID?.trim() ?? "";
  const encryptionKey = env.PUSH_TOKEN_ENCRYPTION_KEY ?? "";
  if (!env.DB || !project || !encryptionKey || !env.FCM_SERVICE_ACCOUNT_EMAIL ||
      !env.FCM_SERVICE_ACCOUNT_PRIVATE_KEY ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(conversationId) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(messageId)) {
    return { attempted: 0, sent: 0, expired: 0 };
  }
  const accounts = [...new Set(recipientAccounts.filter((id) => typeof id === "string" && id.length > 0))];
  if (!accounts.length) return { attempted: 0, sent: 0, expired: 0 };

  const rows: StoredToken[] = [];
  try {
    for (let offset = 0; offset < accounts.length; offset += 80) {
      const chunk = accounts.slice(offset, offset + 80);
      const slots = chunk.map(() => "?").join(", ");
      const result = await env.DB.prepare(`
        SELECT push.account_uuid, push.device_uuid, push.token_ciphertext, push.token_iv
        FROM device_push_tokens push
        INNER JOIN account_devices device
          ON device.device_uuid = push.device_uuid
         AND device.account_uuid = push.account_uuid
        WHERE push.account_uuid IN (${slots}) AND device.revoked_at IS NULL
      `).bind(...chunk).all<StoredToken>();
      rows.push(...result.results);
    }
  } catch { return { attempted: 0, sent: 0, expired: 0 }; }
  if (!rows.length) return { attempted: 0, sent: 0, expired: 0 };

  let accessToken: string;
  try { accessToken = await mintFcmAccessToken(env, fetcher); }
  catch { return { attempted: rows.length, sent: 0, expired: 0 }; }

  const results = await Promise.all(rows.map(async (row) => {
    let token: string;
    try {
      token = await decryptPushToken(
        row.token_ciphertext, row.token_iv, encryptionKey, row.account_uuid, row.device_uuid,
      );
    } catch { return { sent: false, expired: false }; }

    let response: Response;
    try {
      response = await fetcher(
        "https://fcm.googleapis.com/v1/projects/" + encodeURIComponent(project) + "/messages:send",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + accessToken,
            "Content-Type": "application/json; charset=utf-8",
          },
          body: JSON.stringify({
            message: {
              token,
              data: { type: "message", conversationId, messageId },
              android: { priority: "HIGH", ttl: "86400s" },
            },
          }),
        },
      );
    } catch {
      token = "";
      return { sent: false, expired: false };
    }
    token = "";
    if (response.ok) return { sent: true, expired: false };
    const failure = await response.json().catch(() => null) as {
      error?: { details?: Array<{ errorCode?: unknown }> };
    } | null;
    const expired = Array.isArray(failure?.error?.details) &&
      failure.error.details.some((item) => item?.errorCode === "UNREGISTERED");
    if (expired) {
      try {
        await env.DB!.prepare(
          "DELETE FROM device_push_tokens WHERE device_uuid = ? AND account_uuid = ?",
        ).bind(row.device_uuid, row.account_uuid).run();
      } catch { /* a later token sync can overwrite the stale row */ }
    }
    return { sent: false, expired };
  }));
  return {
    attempted: results.length,
    sent: results.filter((item) => item.sent).length,
    expired: results.filter((item) => item.expired).length,
  };
}
