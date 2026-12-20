export const SKY_VOICE_MESSAGE_PREFIX = "SKY_VOICE_V1:";
export const MAX_SKY_VOICE_MESSAGE_MARKER_LENGTH = 512;
export const MAX_SKY_VOICE_MEDIA_BYTES = 6 * 1024 * 1024;
export const SKY_VOICE_MEDIA_CONTENT_TYPES = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg"] as const;

export interface SkyVoiceMessageMetadata {
  version: 1;
  mediaId: string;
  contentType: typeof SKY_VOICE_MEDIA_CONTENT_TYPES[number];
  durationMs: number;
  sizeBytes: number;
}

/** Parse the authenticated plain-text metadata marker used by native SKY voice attachments. */
export function parseSkyVoiceMessageMarker(value: string): SkyVoiceMessageMetadata | null {
  if (typeof value !== "string" ||
      !value.startsWith(SKY_VOICE_MESSAGE_PREFIX) ||
      value.length > MAX_SKY_VOICE_MESSAGE_MARKER_LENGTH) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(value.slice(SKY_VOICE_MESSAGE_PREFIX.length));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const candidate = parsed as Record<string, unknown>;
    if (candidate.version !== 1 ||
        typeof candidate.mediaId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(candidate.mediaId) ||
        typeof candidate.contentType !== "string" ||
        !(SKY_VOICE_MEDIA_CONTENT_TYPES as readonly string[]).includes(candidate.contentType.toLowerCase()) ||
        !Number.isSafeInteger(candidate.durationMs) ||
        Number(candidate.durationMs) < 1_000 ||
        Number(candidate.durationMs) > 120_000 ||
        !Number.isSafeInteger(candidate.sizeBytes) ||
        Number(candidate.sizeBytes) < 1 ||
        Number(candidate.sizeBytes) > MAX_SKY_VOICE_MEDIA_BYTES) {
      return null;
    }
    return {
      version: 1,
      mediaId: candidate.mediaId.toLowerCase(),
      contentType: candidate.contentType.toLowerCase() as SkyVoiceMessageMetadata["contentType"],
      durationMs: Number(candidate.durationMs),
      sizeBytes: Number(candidate.sizeBytes),
    };
  } catch {
    return null;
  }
}

/** Detect even malformed markers so the UI/API can fail closed instead of showing metadata as chat text. */
export function isSkyVoiceMessageMarker(value: string): boolean {
  return typeof value === "string" && value.startsWith(SKY_VOICE_MESSAGE_PREFIX);
}
