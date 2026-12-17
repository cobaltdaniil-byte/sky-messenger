const ENCODER = new TextEncoder();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MEDIA_ALGORITHM = "RSA-OAEP-256+A256GCM";
const MAX_MEDIA_BYTES = 6 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 256 * 1024;

export interface CloudMediaContext {
  storyId: string;
  authorAccountUuid: string;
  assetKind: "content" | "thumbnail" | "caption";
}

export interface CloudMediaEnvelope {
  version: 1;
  algorithm: typeof MEDIA_ALGORITHM;
  keyId: string;
  nonce: string;
  wrappedKey: string;
  ciphertext: string;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

function decodeBase64Url(value: string, label: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/u.test(value) || value.length % 4 === 1) {
    throw new Error("Invalid cloud-media " + label);
  }
  const normalized = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const decoded = Uint8Array.from(
    atob(normalized + "=".repeat((4 - normalized.length % 4) % 4)),
    (character) => character.charCodeAt(0),
  );
  if (encodeBase64Url(decoded) !== value) {
    decoded.fill(0);
    throw new Error("Non-canonical cloud-media " + label);
  }
  return decoded;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer;
}

function validateContext(context: CloudMediaContext): void {
  if (!context ||
      !UUID_PATTERN.test(context.storyId) ||
      !UUID_PATTERN.test(context.authorAccountUuid) ||
      !["content", "thumbnail", "caption"].includes(context.assetKind)) {
    throw new Error("Invalid cloud-media context");
  }
}

function associatedData(context: CloudMediaContext): Uint8Array {
  validateContext(context);
  return ENCODER.encode([
    "SKY-CLOUD-MEDIA",
    "v1",
    context.storyId.toLowerCase(),
    context.authorAccountUuid.toLowerCase(),
    context.assetKind,
  ].join("\n"));
}

export function isCloudMediaEnvelope(value: unknown): value is CloudMediaEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const envelope = value as Record<string, unknown>;
  return envelope.version === 1 &&
    envelope.algorithm === MEDIA_ALGORITHM &&
    typeof envelope.keyId === "string" &&
    /^[A-Za-z0-9_-]{16}$/u.test(envelope.keyId) &&
    typeof envelope.nonce === "string" &&
    /^[A-Za-z0-9_-]{16}$/u.test(envelope.nonce) &&
    typeof envelope.wrappedKey === "string" &&
    /^[A-Za-z0-9_-]{500,600}$/u.test(envelope.wrappedKey) &&
    typeof envelope.ciphertext === "string" &&
    envelope.ciphertext.length >= 22 &&
    envelope.ciphertext.length <= Math.ceil((MAX_MEDIA_BYTES + 16) * 4 / 3) + 4 &&
    /^[A-Za-z0-9_-]+$/u.test(envelope.ciphertext);
}

export async function encryptCloudMedia(
  publicKeyEncoded: string,
  keyId: string,
  context: CloudMediaContext,
  payload: Uint8Array,
): Promise<CloudMediaEnvelope> {
  const maxBytes = context.assetKind === "thumbnail" ? MAX_THUMBNAIL_BYTES : MAX_MEDIA_BYTES;
  if (!(payload instanceof Uint8Array) || payload.byteLength < 1 || payload.byteLength > maxBytes) {
    throw new Error("Cloud-media payload is empty or too large");
  }
  const publicKeyBytes = decodeBase64Url(publicKeyEncoded, "public key");
  if (publicKeyBytes.byteLength < 300 || publicKeyBytes.byteLength > 1200) {
    publicKeyBytes.fill(0);
    throw new Error("Invalid cloud-media public key length");
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", toArrayBuffer(publicKeyBytes)));
  const expectedKeyId = encodeBase64Url(digest.subarray(0, 12));
  digest.fill(0);
  if (keyId !== expectedKeyId) {
    publicKeyBytes.fill(0);
    throw new Error("Cloud-media public key ID mismatch");
  }

  const aad = associatedData(context);
  const dataKeyBytes = crypto.getRandomValues(new Uint8Array(32));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  try {
    const rsaKey = await crypto.subtle.importKey(
      "spki",
      toArrayBuffer(publicKeyBytes),
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["encrypt"],
    );
    const aesKey = await crypto.subtle.importKey(
      "raw",
      toArrayBuffer(dataKeyBytes),
      { name: "AES-GCM" },
      false,
      ["encrypt"],
    );
    const [wrappedKey, ciphertext] = await Promise.all([
      crypto.subtle.encrypt({ name: "RSA-OAEP" }, rsaKey, toArrayBuffer(dataKeyBytes)),
      crypto.subtle.encrypt(
        { name: "AES-GCM", iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad), tagLength: 128 },
        aesKey,
        toArrayBuffer(payload),
      ),
    ]);
    return {
      version: 1,
      algorithm: MEDIA_ALGORITHM,
      keyId,
      nonce: encodeBase64Url(nonce),
      wrappedKey: encodeBase64Url(new Uint8Array(wrappedKey)),
      ciphertext: encodeBase64Url(new Uint8Array(ciphertext)),
    };
  } finally {
    publicKeyBytes.fill(0);
    dataKeyBytes.fill(0);
    aad.fill(0);
  }
}

export async function decryptCloudMedia(
  privateKeyEncoded: string,
  expectedKeyId: string,
  context: CloudMediaContext,
  envelope: unknown,
): Promise<Uint8Array> {
  if (!isCloudMediaEnvelope(envelope) || envelope.keyId !== expectedKeyId) {
    throw new Error("Unsupported cloud-media envelope or key version");
  }
  const maxBytes = context.assetKind === "thumbnail" ? MAX_THUMBNAIL_BYTES : MAX_MEDIA_BYTES;
  const aad = associatedData(context);
  const privateKeyBytes = decodeBase64Url(privateKeyEncoded, "private key");
  const wrappedKey = decodeBase64Url(envelope.wrappedKey, "wrapped key");
  const nonce = decodeBase64Url(envelope.nonce, "nonce");
  const ciphertext = decodeBase64Url(envelope.ciphertext, "ciphertext");
  let dataKeyBytes = new Uint8Array(0);
  let plaintext = new Uint8Array(0);
  try {
    const privateKey = await crypto.subtle.importKey(
      "pkcs8",
      toArrayBuffer(privateKeyBytes),
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["decrypt"],
    );
    dataKeyBytes = new Uint8Array(await crypto.subtle.decrypt(
      { name: "RSA-OAEP" },
      privateKey,
      toArrayBuffer(wrappedKey),
    ));
    if (dataKeyBytes.byteLength !== 32) throw new Error("Invalid cloud-media data key");
    const aesKey = await crypto.subtle.importKey(
      "raw",
      toArrayBuffer(dataKeyBytes),
      { name: "AES-GCM" },
      false,
      ["decrypt"],
    );
    plaintext = new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad), tagLength: 128 },
      aesKey,
      toArrayBuffer(ciphertext),
    ));
    if (plaintext.byteLength < 1 || plaintext.byteLength > maxBytes) {
      throw new Error("Invalid cloud-media plaintext size");
    }
    return plaintext;
  } catch (error) {
    plaintext.fill(0);
    throw error;
  } finally {
    aad.fill(0);
    privateKeyBytes.fill(0);
    wrappedKey.fill(0);
    nonce.fill(0);
    ciphertext.fill(0);
    dataKeyBytes.fill(0);
  }
}
