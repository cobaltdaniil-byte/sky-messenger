const ENCODER = new TextEncoder();
const DECODER = new TextDecoder("utf-8", { fatal: true });
const MAX_MESSAGE_LENGTH = 12_000;
// JSON escaping can expand control characters before Base64URL encoding. Keep
// the envelope bound above the worst-case 12,000 UTF-16 code-unit payload.
const MAX_CIPHERTEXT_LENGTH = 100_000;
const MESSAGE_ALGORITHM = "RSA-OAEP-256+A256GCM";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLIENT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;
const PUBLIC_ID_PATTERN = /^(?:1|[0-9]{9})$/;

export interface CloudMessageContext {
  conversationId: string;
  clientMessageId: string;
  senderPublicId: string;
}

export interface CloudMessageEnvelope {
  version: 1;
  algorithm: typeof MESSAGE_ALGORITHM;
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
    throw new Error("Invalid cloud-message " + label);
  }
  const normalized = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const decoded = Uint8Array.from(
    atob(normalized + "=".repeat((4 - normalized.length % 4) % 4)),
    (character) => character.charCodeAt(0),
  );
  if (encodeBase64Url(decoded) !== value) {
    decoded.fill(0);
    throw new Error("Non-canonical cloud-message " + label);
  }
  return decoded;
}

function validateContext(context: CloudMessageContext): void {
  if (!context ||
      !UUID_PATTERN.test(context.conversationId) ||
      !CLIENT_MESSAGE_ID_PATTERN.test(context.clientMessageId) ||
      !PUBLIC_ID_PATTERN.test(context.senderPublicId)) {
    throw new Error("Invalid cloud-message context");
  }
}

function associatedData(context: CloudMessageContext): Uint8Array {
  validateContext(context);
  return ENCODER.encode([
    "SKY-CLOUD-MESSAGE",
    "v1",
    context.conversationId.toLowerCase(),
    context.clientMessageId,
    context.senderPublicId,
  ].join("\n"));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = bytes.slice();
  return copy.buffer as ArrayBuffer;
}

export function isCloudMessageEnvelope(value: unknown): value is CloudMessageEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const envelope = value as Record<string, unknown>;
  return envelope.version === 1 &&
    envelope.algorithm === MESSAGE_ALGORITHM &&
    typeof envelope.keyId === "string" &&
    /^[A-Za-z0-9_-]{16}$/u.test(envelope.keyId) &&
    typeof envelope.nonce === "string" &&
    /^[A-Za-z0-9_-]{16}$/u.test(envelope.nonce) &&
    typeof envelope.wrappedKey === "string" &&
    /^[A-Za-z0-9_-]{500,600}$/u.test(envelope.wrappedKey) &&
    typeof envelope.ciphertext === "string" &&
    envelope.ciphertext.length >= 22 &&
    envelope.ciphertext.length <= MAX_CIPHERTEXT_LENGTH &&
    /^[A-Za-z0-9_-]+$/u.test(envelope.ciphertext);
}

export async function getCloudMessageKeyId(publicKeyEncoded: string): Promise<string> {
  const publicKeyBytes = decodeBase64Url(publicKeyEncoded, "public key");
  if (publicKeyBytes.byteLength < 300 || publicKeyBytes.byteLength > 1200) {
    publicKeyBytes.fill(0);
    throw new Error("Invalid cloud-message public key length");
  }
  try {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", toArrayBuffer(publicKeyBytes)));
    return encodeBase64Url(digest.subarray(0, 12));
  } finally {
    publicKeyBytes.fill(0);
  }
}

export async function encryptCloudMessage(
  publicKeyEncoded: string,
  keyId: string,
  context: CloudMessageContext,
  messageText: string,
): Promise<CloudMessageEnvelope> {
  if (typeof messageText !== "string" || messageText.trim().length === 0 ||
      messageText.length > MAX_MESSAGE_LENGTH) {
    throw new Error("Message text is empty or too long");
  }
  const expectedKeyId = await getCloudMessageKeyId(publicKeyEncoded);
  if (keyId !== expectedKeyId) throw new Error("Cloud-message public key ID mismatch");
  const aad = associatedData(context);
  const publicKeyBytes = decodeBase64Url(publicKeyEncoded, "public key");
  const dataKeyBytes = crypto.getRandomValues(new Uint8Array(32));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = ENCODER.encode(JSON.stringify({ text: messageText }));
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
        toArrayBuffer(plaintext),
      ),
    ]);
    return {
      version: 1,
      algorithm: MESSAGE_ALGORITHM,
      keyId,
      nonce: encodeBase64Url(nonce),
      wrappedKey: encodeBase64Url(new Uint8Array(wrappedKey)),
      ciphertext: encodeBase64Url(new Uint8Array(ciphertext)),
    };
  } finally {
    publicKeyBytes.fill(0);
    dataKeyBytes.fill(0);
    plaintext.fill(0);
    aad.fill(0);
  }
}

export async function decryptCloudMessage(
  privateKeyEncoded: string,
  expectedKeyId: string,
  context: CloudMessageContext,
  envelope: unknown,
): Promise<string> {
  if (!isCloudMessageEnvelope(envelope) || envelope.keyId !== expectedKeyId) {
    throw new Error("Unsupported cloud-message envelope or key version");
  }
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
    if (dataKeyBytes.byteLength !== 32) throw new Error("Invalid cloud-message data key");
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
    const parsed: unknown = JSON.parse(DECODER.decode(plaintext));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
        Object.keys(parsed).length !== 1 ||
        typeof (parsed as Record<string, unknown>).text !== "string") {
      throw new Error("Invalid cloud-message plaintext");
    }
    const text = (parsed as { text: string }).text;
    if (text.trim().length === 0 || text.length > MAX_MESSAGE_LENGTH) {
      throw new Error("Invalid cloud-message text length");
    }
    return text;
  } finally {
    aad.fill(0);
    privateKeyBytes.fill(0);
    wrappedKey.fill(0);
    nonce.fill(0);
    ciphertext.fill(0);
    dataKeyBytes.fill(0);
    plaintext.fill(0);
  }
}

export const MAX_CLOUD_MEDIA_BYTES = 6 * 1024 * 1024;
export const CLOUD_MEDIA_CONTENT_TYPES = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg"] as const;

export interface CloudMediaEnvelope {
  version: 1;
  algorithm: typeof MESSAGE_ALGORITHM;
  keyId: string;
  nonce: string;
  wrappedKey: string;
  ciphertext: string;
}

export interface CloudMediaContext {
  mediaId: string;
  senderPublicId: string;
}

function cloudMediaAssociatedData(context: CloudMediaContext): Uint8Array {
  if (!context ||
      !UUID_PATTERN.test(context.mediaId) ||
      !PUBLIC_ID_PATTERN.test(context.senderPublicId)) {
    throw new Error("Invalid cloud-media context");
  }
  return ENCODER.encode([
    "SKY-CLOUD-MEDIA",
    "v1",
    context.mediaId.toLowerCase(),
    context.senderPublicId,
    "content",
  ].join("\n"));
}

export function isCloudMediaEnvelope(value: unknown): value is CloudMediaEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const envelope = value as Record<string, unknown>;
  return Object.keys(envelope).length === 6 &&
    envelope.version === 1 &&
    envelope.algorithm === MESSAGE_ALGORITHM &&
    typeof envelope.keyId === "string" &&
    /^[A-Za-z0-9_-]{16}$/u.test(envelope.keyId) &&
    typeof envelope.nonce === "string" &&
    /^[A-Za-z0-9_-]{16}$/u.test(envelope.nonce) &&
    typeof envelope.wrappedKey === "string" &&
    /^[A-Za-z0-9_-]{512}$/u.test(envelope.wrappedKey) &&
    typeof envelope.ciphertext === "string" &&
    envelope.ciphertext.length >= 22 &&
    envelope.ciphertext.length <= Math.ceil((MAX_CLOUD_MEDIA_BYTES + 16) * 4 / 3) &&
    /^[A-Za-z0-9_-]+$/u.test(envelope.ciphertext);
}

export async function encryptCloudMedia(
  publicKeyEncoded: string,
  keyId: string,
  context: CloudMediaContext,
  mediaBytes: Uint8Array,
): Promise<CloudMediaEnvelope> {
  if (!(mediaBytes instanceof Uint8Array) ||
      mediaBytes.byteLength < 1 ||
      mediaBytes.byteLength > MAX_CLOUD_MEDIA_BYTES) {
    throw new Error("Cloud-media payload is empty or too large");
  }
  const expectedKeyId = await getCloudMessageKeyId(publicKeyEncoded);
  if (keyId !== expectedKeyId) throw new Error("Cloud-media public key ID mismatch");
  const aad = cloudMediaAssociatedData(context);
  const publicKeyBytes = decodeBase64Url(publicKeyEncoded, "public key");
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
        toArrayBuffer(mediaBytes),
      ),
    ]);
    return {
      version: 1,
      algorithm: MESSAGE_ALGORITHM,
      keyId,
      nonce: encodeBase64Url(nonce),
      wrappedKey: encodeBase64Url(new Uint8Array(wrappedKey)),
      ciphertext: encodeBase64Url(new Uint8Array(ciphertext)),
    };
  } finally {
    aad.fill(0);
    publicKeyBytes.fill(0);
    dataKeyBytes.fill(0);
    nonce.fill(0);
  }
}

export async function decryptCloudMedia(
  privateKeyEncoded: string,
  expectedKeyId: string,
  context: CloudMediaContext,
  envelope: unknown,
  expectedSizeBytes: number,
): Promise<Uint8Array> {
  if (!isCloudMediaEnvelope(envelope) ||
      envelope.keyId !== expectedKeyId ||
      !Number.isSafeInteger(expectedSizeBytes) ||
      expectedSizeBytes < 1 ||
      expectedSizeBytes > MAX_CLOUD_MEDIA_BYTES) {
    throw new Error("Unsupported cloud-media envelope or metadata");
  }
  const aad = cloudMediaAssociatedData(context);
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
    if (plaintext.byteLength !== expectedSizeBytes) {
      throw new Error("Cloud-media size does not match authenticated metadata");
    }
    const result = plaintext.slice();
    return result;
  } finally {
    aad.fill(0);
    privateKeyBytes.fill(0);
    wrappedKey.fill(0);
    nonce.fill(0);
    ciphertext.fill(0);
    dataKeyBytes.fill(0);
    plaintext.fill(0);
  }
}
