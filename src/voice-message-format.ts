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
