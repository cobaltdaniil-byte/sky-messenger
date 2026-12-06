export type JsonObject = Record<string, unknown>;

export async function readJsonObject(
  request: Request,
  maxBytes = 64 * 1024,
): Promise<JsonObject | null> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) return null;

  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return null;

  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) return null;

  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as JsonObject;
  } catch {
    return null;
  }
}

export function normalizeLogin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized.length < 3 || normalized.length > 32) return null;
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(normalized)) return null;
  return normalized;
}

export function normalizeDisplayName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.normalize("NFC").trim();
  if (normalized.length < 1 || normalized.length > 48) return null;
  if (/[\u0000-\u001f\u007f]/u.test(normalized)) return null;
  return normalized;
}

export function serializeBounded(value: unknown, maxBytes: number): string | null {
  if (typeof value !== "string" && (value === null || typeof value !== "object")) {
    return null;
  }

  let serialized: string;
  try {
    serialized = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return null;
  }

  if (!serialized || new TextEncoder().encode(serialized).byteLength > maxBytes) return null;
  return serialized;
}

export interface EncryptedEnvelope {
  version: 1;
  salt: string;
  nonce: string;
  ciphertext: string;
}

export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const envelope = value as Record<string, unknown>;
  return (
    envelope.version === 1 &&
    typeof envelope.salt === "string" &&
    /^[A-Za-z0-9_-]{22}$/.test(envelope.salt) &&
    typeof envelope.nonce === "string" &&
    /^[A-Za-z0-9_-]{16}$/.test(envelope.nonce) &&
    typeof envelope.ciphertext === "string" &&
    /^[A-Za-z0-9_-]{22,90000}$/.test(envelope.ciphertext)
  );
}

export function isRecoveryPublicKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function isOpaqueIdentifier(value: unknown, maxLength = 32_768): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength;
}
