const encoder = new TextEncoder();

export function toBase64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function randomToken(byteLength = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return toBase64Url(bytes);
}

export async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return toBase64Url(new Uint8Array(digest));
}

async function deriveHmacKey(secretMaterial: string, context: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secretMaterial),
    "HKDF",
    false,
    ["deriveKey"],
  );

  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("SKY-AUTH-KDF-v1"),
      info: encoder.encode(context),
    },
    material,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"],
  );
}

export async function keyedDigest(
  secretMaterial: string,
  context: string,
  value: string,
): Promise<string> {
  const key = await deriveHmacKey(secretMaterial, context);
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return toBase64Url(new Uint8Array(mac));
}

export function constantTimeEqual(left: string, right: string): boolean {
  const maxLength = Math.max(left.length, right.length);
  let difference = left.length ^ right.length;

  for (let index = 0; index < maxLength; index += 1) {
    const a = index < left.length ? left.charCodeAt(index) : 0;
    const b = index < right.length ? right.charCodeAt(index) : 0;
    difference |= a ^ b;
  }

  return difference === 0;
}

export function serializeProtocolValue(value: unknown, maxLength = 32_768): string | null {
  // The OPAQUE package exposes its serialized protocol messages as strings.
  // Reject unexpected objects instead of changing their wire representation.
  return typeof value === "string" && value.length > 0 && value.length <= maxLength
    ? value
    : null;
}

export function deserializeProtocolValue(value: string): unknown {
  // OPAQUE's serialized protocol messages are opaque strings. Do not JSON-parse
  // them: parsing would change the wire format expected by the OPAQUE library.
  return value;
}
