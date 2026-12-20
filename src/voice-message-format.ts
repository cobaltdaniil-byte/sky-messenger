export interface VoiceMessageMetadata {
  version: 1;
  mediaId: string;
  contentType: "audio/webm" | "audio/ogg" | "audio/mp4" | "audio/mpeg";
  durationMs: number;
  sizeBytes: number;
}

const PREFIX = "SKY_VOICE_V1:";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTENT_TYPES = new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg"]);

export function createVoiceMessageMarker(metadata: VoiceMessageMetadata): string {
  if (!isValidVoiceMessageMetadata(metadata)) {
    throw new Error("Параметры голосового сообщения некорректны.");
  }
  return PREFIX + JSON.stringify(metadata);
}

export function parseVoiceMessageMarker(value: string): VoiceMessageMetadata | null {
  if (typeof value !== "string" || !value.startsWith(PREFIX) || value.length > 512) return null;
  try {
    const parsed: unknown = JSON.parse(value.slice(PREFIX.length));
    return isValidVoiceMessageMetadata(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isValidVoiceMessageMetadata(value: unknown): value is VoiceMessageMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return item.version === 1 &&
    typeof item.mediaId === "string" && UUID_PATTERN.test(item.mediaId) &&
    typeof item.contentType === "string" && CONTENT_TYPES.has(item.contentType) &&
    typeof item.durationMs === "number" && Number.isSafeInteger(item.durationMs) &&
    item.durationMs >= 1_000 && item.durationMs <= 120_000 &&
    typeof item.sizeBytes === "number" && Number.isSafeInteger(item.sizeBytes) &&
    item.sizeBytes >= 1 && item.sizeBytes <= 6 * 1024 * 1024;
}


/** Resolve the container actually recorded by MediaRecorder, preferring its file signature. */
export function resolveVoiceAudioContentType(
  recorderMimeType: string,
  chunkMimeTypes: readonly string[],
  header: Uint8Array,
): VoiceMessageMetadata["contentType"] | null {
  const detected = detectVoiceAudioContentType(header);
  if (detected) return detected;

  for (const candidate of [recorderMimeType, ...chunkMimeTypes]) {
    const normalized = typeof candidate === "string"
      ? candidate.split(";")[0]?.trim().toLowerCase() ?? ""
      : "";
    if (CONTENT_TYPES.has(normalized)) {
      return normalized as VoiceMessageMetadata["contentType"];
    }
  }
  return null;
}

export function detectVoiceAudioContentType(
  bytes: Uint8Array,
): VoiceMessageMetadata["contentType"] | null {
  if (bytes.length >= 4 &&
      bytes[0] === 0x1a && bytes[1] === 0x45 &&
      bytes[2] === 0xdf && bytes[3] === 0xa3) return "audio/webm";
  if (bytes.length >= 4 &&
      bytes[0] === 0x4f && bytes[1] === 0x67 &&
      bytes[2] === 0x67 && bytes[3] === 0x53) return "audio/ogg";
  if (bytes.length >= 12 &&
      bytes[4] === 0x66 && bytes[5] === 0x74 &&
      bytes[6] === 0x79 && bytes[7] === 0x70) return "audio/mp4";
  if (bytes.length >= 3 &&
      ((bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
       (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0))) return "audio/mpeg";
  return null;
}


export interface VoiceMessageMediaRecord {
  media_id?: string | null;
  media_content_type?: string | null;
  media_duration_ms?: number | string | null;
  media_size_bytes?: number | string | null;
}

export interface VoiceMessageDisplayState {
  metadata: VoiceMessageMetadata;
  mediaAvailable: boolean;
}

/** Recognizes a voice marker without ever treating its internal JSON as chat text. */
export function resolveVoiceMessageDisplayState(
  text: string,
  media: VoiceMessageMediaRecord,
): VoiceMessageDisplayState | null {
  const metadata = parseVoiceMessageMarker(text);
  if (!metadata) return null;
  const mediaAvailable =
    typeof media.media_id === "string" &&
    media.media_id.toLowerCase() === metadata.mediaId.toLowerCase() &&
    media.media_content_type === metadata.contentType &&
    Number(media.media_duration_ms) === metadata.durationMs &&
    Number(media.media_size_bytes) === metadata.sizeBytes;
  return { metadata, mediaAvailable };
}
