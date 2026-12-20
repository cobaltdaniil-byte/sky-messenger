import { decodeMlsInboxRecord } from "./mls-inbox-record.js";
import type { MlsHistoryArchiveRecord } from "./mls-history-backup.js";
import type { MlsStoredApplicationMessage } from "./mls-group-manager.js";
import type { MlsMessageReceiptSummary } from "./mls-transport-api.js";

export interface MlsConversationDisplayMessage extends MlsStoredApplicationMessage {
  archived: boolean;
  receiptSummary?: MlsMessageReceiptSummary;
}

export interface MlsMessageAuthor {
  displayName: string;
  publicId?: string;
  avatarUpdatedAt?: number | null;
  verified?: boolean;
  isSelf?: boolean;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export interface VoiceMessagePayload {
  durationMs: number;
  encodedAudio: string;
}

const VOICE_MESSAGE_PREFIXES = ["SKYVOICE2|", "SKYVOICE1|"] as const;
const MAX_VOICE_AUDIO_BYTES = 320 * 1024;
const MAX_VOICE_AUDIO_BASE64_CHARS = 437_000;
const VOICE_WAV_SAMPLE_RATE = 16_000;
const MAX_VOICE_WAV_BYTES = 5_792_044;
const voiceAudioObjectUrls = new Map<string, string>();
const seekableVoiceAudioObjectUrls = new Map<string, string>();
const voiceAudioPreparationPromises = new Map<string, Promise<string | null>>();

interface VoiceAudioBufferLike {
  readonly length: number;
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  getChannelData(channel: number): Float32Array;
}

type VoiceAudioDecoder = (encodedAudio: ArrayBuffer) => Promise<VoiceAudioBufferLike>;

/** Parse the shared WebM/Opus message payload; v1 remains readable for older clients. */
export function parseVoiceMessagePayload(value: string): VoiceMessagePayload | null {
  const prefix = VOICE_MESSAGE_PREFIXES.find((candidate) => value.startsWith(candidate));
  if (!prefix) return null;
  const rest = value.slice(prefix.length);
  const separator = rest.indexOf("|");
  if (separator <= 0) return null;
  const durationMs = Number(rest.slice(0, separator));
  const encodedAudio = rest.slice(separator + 1);
  if (!Number.isSafeInteger(durationMs) || durationMs < 500 || durationMs > 180_000 ||
      encodedAudio.length < 4 || encodedAudio.length > MAX_VOICE_AUDIO_BASE64_CHARS ||
      encodedAudio.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encodedAudio)) {
    return null;
  }
  return { durationMs, encodedAudio };
}

export function revokeVoiceAudioObjectUrls(): void {
  for (const url of voiceAudioObjectUrls.values()) URL.revokeObjectURL(url);
  for (const url of seekableVoiceAudioObjectUrls.values()) URL.revokeObjectURL(url);
  voiceAudioObjectUrls.clear();
  seekableVoiceAudioObjectUrls.clear();
  voiceAudioPreparationPromises.clear();
}

/** Keep original and seek-ready media URLs only while their messages remain visible. */
export function retainVoiceAudioObjectUrls(deliveryIds: ReadonlySet<string>): void {
  for (const [deliveryId, url] of voiceAudioObjectUrls) {
    if (deliveryIds.has(deliveryId)) continue;
    URL.revokeObjectURL(url);
    voiceAudioObjectUrls.delete(deliveryId);
  }
  for (const [deliveryId, url] of seekableVoiceAudioObjectUrls) {
    if (deliveryIds.has(deliveryId)) continue;
    URL.revokeObjectURL(url);
    seekableVoiceAudioObjectUrls.delete(deliveryId);
  }
  for (const deliveryId of voiceAudioPreparationPromises.keys()) {
    if (!deliveryIds.has(deliveryId)) voiceAudioPreparationPromises.delete(deliveryId);
  }
}

export function createVoiceAudioSource(
  payload: VoiceMessagePayload,
  deliveryId: string,
): string | null {
  const existing = voiceAudioObjectUrls.get(deliveryId);
  if (existing) return existing;
  try {
    const binary = atob(payload.encodedAudio);
    if (binary.length === 0 || binary.length > MAX_VOICE_AUDIO_BYTES) return null;
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const copy = bytes.slice();
    const blob = new Blob([copy.buffer as ArrayBuffer], { type: "audio/webm;codecs=opus" });
    copy.fill(0);
    bytes.fill(0);
    const url = URL.createObjectURL(blob);
    voiceAudioObjectUrls.set(deliveryId, url);
    return url;
  } catch {
    return null;
  }
}

/**
 * Converts a decoded WebM/Opus buffer to mono PCM WAV. Unlike some MediaRecorder
 * WebM streams, WAV has a fixed sample table and remains seekable in browser audio
 * controls even when the original WebM has no Cues/index.
 */
export function encodeVoiceAudioBufferAsWav(audio: VoiceAudioBufferLike): Blob {
  const sourceRate = audio.sampleRate;
  const sourceLength = audio.length;
  const channelCount = audio.numberOfChannels;
  if (!Number.isSafeInteger(sourceLength) || sourceLength < 1 ||
      !Number.isFinite(sourceRate) || sourceRate < 8_000 || sourceRate > 192_000 ||
      !Number.isSafeInteger(channelCount) || channelCount < 1 || channelCount > 8) {
    throw new Error("invalid_voice_audio_buffer");
  }

  const durationSeconds = sourceLength / sourceRate;
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0.1 || durationSeconds > 181) {
    throw new Error("invalid_voice_audio_duration");
  }

  const sampleCount = Math.ceil(sourceLength * VOICE_WAV_SAMPLE_RATE / sourceRate);
  const dataBytes = sampleCount * 2;
  const totalBytes = 44 + dataBytes;
  if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_VOICE_WAV_BYTES) {
    throw new Error("voice_audio_wav_too_large");
  }

  const wav = new Uint8Array(totalBytes);
  const view = new DataView(wav.buffer);
  const writeAscii = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) {
      wav[offset + index] = value.charCodeAt(index);
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, totalBytes - 8, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, VOICE_WAV_SAMPLE_RATE, true);
  view.setUint32(28, VOICE_WAV_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  const channels = Array.from({ length: channelCount }, (_, index) => audio.getChannelData(index));
  if (channels.some((channel) => channel.length !== sourceLength)) {
    throw new Error("invalid_voice_audio_channel");
  }

  for (let frame = 0; frame < sampleCount; frame += 1) {
    const position = Math.min(sourceLength - 1, frame * sourceRate / VOICE_WAV_SAMPLE_RATE);
    const first = Math.floor(position);
    const second = Math.min(sourceLength - 1, first + 1);
    const fraction = position - first;
    let sample = 0;
    for (const channel of channels) {
      const left = channel[first] ?? 0;
      const right = channel[second] ?? left;
      sample += left + (right - left) * fraction;
    }
    sample /= channelCount;
    const clipped = Math.max(-1, Math.min(1, sample));
    const pcm = clipped < 0 ? Math.round(clipped * 32_768) : Math.round(clipped * 32_767);
    view.setInt16(44 + frame * 2, pcm, true);
  }

  return new Blob([wav], { type: "audio/wav" });
}

async function decodeVoiceAudio(encodedAudio: ArrayBuffer): Promise<VoiceAudioBufferLike> {
  const AudioContextConstructor = typeof window !== "undefined"
    ? window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    : undefined;
  if (!AudioContextConstructor) throw new Error("voice_audio_decoder_unavailable");

  const context = new AudioContextConstructor();
  try {
    return await context.decodeAudioData(encodedAudio.slice(0));
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** Build and cache an indexed WAV only when a user first tries to seek the WebM. */
export function createSeekableVoiceAudioSource(
  payload: VoiceMessagePayload,
  deliveryId: string,
  decoder: VoiceAudioDecoder = decodeVoiceAudio,
): Promise<string | null> {
  const existing = seekableVoiceAudioObjectUrls.get(deliveryId);
  if (existing) return Promise.resolve(existing);
  const pending = voiceAudioPreparationPromises.get(deliveryId);
  if (pending) return pending;

  let preparation!: Promise<string | null>;
  preparation = Promise.resolve().then(async () => {
    let sourceBytes: Uint8Array | null = null;
    let decoded: VoiceAudioBufferLike | null = null;
    try {
      const binary = atob(payload.encodedAudio);
      if (binary.length === 0 || binary.length > MAX_VOICE_AUDIO_BYTES) return null;
      sourceBytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        sourceBytes[index] = binary.charCodeAt(index);
      }
      decoded = await decoder(sourceBytes.buffer.slice(0) as ArrayBuffer);
      const wav = encodeVoiceAudioBufferAsWav(decoded);
      const url = URL.createObjectURL(wav);
      if (voiceAudioPreparationPromises.get(deliveryId) !== preparation) {
        URL.revokeObjectURL(url);
        return null;
      }
      seekableVoiceAudioObjectUrls.set(deliveryId, url);
      return url;
    } catch {
      return null;
    } finally {
      sourceBytes?.fill(0);
      if (decoded) {
        for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
          try { decoded.getChannelData(channel).fill(0); } catch { /* browser-owned buffers may be immutable */ }
        }
      }
      if (voiceAudioPreparationPromises.get(deliveryId) === preparation) {
        voiceAudioPreparationPromises.delete(deliveryId);
      }
    }
  });

  voiceAudioPreparationPromises.set(deliveryId, preparation);
  return preparation;
}

function getSeekableVoiceAudioSource(deliveryId: string): string | null {
  return seekableVoiceAudioObjectUrls.get(deliveryId) ?? null;
}

function formatVoiceDuration(durationMs: number): string {
  const totalSeconds = Math.ceil(durationMs / 1000);
  return Math.floor(totalSeconds / 60) + ":" + String(totalSeconds % 60).padStart(2, "0");
}

/**
 * Converts authenticated, decrypted archive records into an in-memory,
 * conversation-scoped read-only history. Input payloads and intermediate
 * decoded buffers are wiped before returning.
 */
export function decodeMlsHistoryArchiveMessages(
  records: MlsHistoryArchiveRecord[],
): Map<string, MlsConversationDisplayMessage[]> {
  const grouped = new Map<string, MlsConversationDisplayMessage[]>();
  const seen = new Map<string, MlsConversationDisplayMessage>();
  const decoder = new TextDecoder("utf-8", { fatal: true });

  try {
    for (const record of records) {
      let decoded: ReturnType<typeof decodeMlsInboxRecord> | null = null;
      try {
        decoded = decodeMlsInboxRecord(record.payload);
        if (decoded.legacy || decoded.header.version !== 2) continue;

        const header = decoded.header;
        const validState =
          (header.direction === "inbound" && header.status === "processed") ||
          (header.direction === "outbound" && header.status === "sent");
        if (
          !validState ||
          header.messageKind !== "applicationMessage" ||
          !header.conversationId ||
          !UUID_PATTERN.test(header.conversationId) ||
          typeof header.createdAt !== "number" ||
          !Number.isSafeInteger(header.createdAt) ||
          header.createdAt < 0 ||
          header.queueRecordId !== record.recordId ||
          !record.recordId.startsWith(`inbox:${header.groupRecordId}:`) ||
          !decoded.applicationMessage
        ) {
          continue;
        }

        // Reject non-text payloads rather than rendering replacement characters.
        decoder.decode(decoded.applicationMessage);

        const message: MlsConversationDisplayMessage = {
          deliveryId: header.deliveryId,
          direction: header.direction,
          createdAt: header.createdAt,
          message: decoded.applicationMessage.slice(),
          authenticatedData: decoded.authenticatedData.slice(),
          senderLeafIndex: header.senderLeafIndex,
          archived: true,
        };
        const key = header.conversationId + ":" + header.deliveryId;
        const previous = seen.get(key);
        if (previous) {
          const same = previous.direction === message.direction &&
            previous.createdAt === message.createdAt &&
            bytesEqual(previous.message, message.message) &&
            bytesEqual(previous.authenticatedData, message.authenticatedData);
          wipeMlsConversationDisplayMessage(message);
          if (!same) {
            throw new Error("Conflicting archived MLS messages share one delivery ID");
          }
          continue;
        }

        seen.set(key, message);
        const conversation = grouped.get(header.conversationId) ?? [];
        conversation.push(message);
        grouped.set(header.conversationId, conversation);
      } catch (error) {
        if (error instanceof Error &&
            error.message === "Conflicting archived MLS messages share one delivery ID") {
          throw error;
        }
        // A malformed/unsupported archived record is not displayed.
      } finally {
        decoded?.applicationMessage?.fill(0);
        decoded?.authenticatedData.fill(0);
        record.payload.fill(0);
      }
    }

    for (const messages of grouped.values()) {
      messages.sort((left, right) =>
        left.createdAt - right.createdAt || left.deliveryId.localeCompare(right.deliveryId),
      );
    }
    return grouped;
  } catch (error) {
    for (const messages of grouped.values()) wipeMlsConversationDisplayMessages(messages);
    throw error;
  } finally {
    // Also wipe records after the one that triggered an early validation failure.
    for (const record of records) record.payload.fill(0);
  }
}

/** Combines read-only archive entries with the current live MLS history. */
export function mergeMlsConversationMessages(
  liveMessages: MlsStoredApplicationMessage[],
  archivedMessages: MlsConversationDisplayMessage[],
): MlsConversationDisplayMessage[] {
  const byDeliveryId = new Map<string, MlsConversationDisplayMessage>();

  for (const message of archivedMessages) {
    byDeliveryId.set(message.deliveryId, message);
  }
  for (const message of liveMessages) {
    // Current MLS history is authoritative when a delivery is present in both.
    byDeliveryId.set(message.deliveryId, { ...message, archived: false });
  }

  return [...byDeliveryId.values()].sort((left, right) =>
    left.createdAt - right.createdAt || left.deliveryId.localeCompare(right.deliveryId),
  );
}

export function wipeMlsConversationDisplayMessage(
  message: MlsConversationDisplayMessage,
): void {
  message.message.fill(0);
  message.authenticatedData.fill(0);
}

export function wipeMlsConversationDisplayMessages(
  messages: MlsConversationDisplayMessage[],
): void {
  for (const message of messages) wipeMlsConversationDisplayMessage(message);
}

export function wipeMlsHistoryArchiveMap(
  archive: Map<string, MlsConversationDisplayMessage[]>,
): void {
  for (const messages of archive.values()) wipeMlsConversationDisplayMessages(messages);
  archive.clear();
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", revokeVoiceAudioObjectUrls);
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}


/** Renders a chat-style timeline with date separators and compact message metadata. */
export function renderMlsConversationMessages(
  container: HTMLElement,
  messages: MlsConversationDisplayMessage[],
  options: {
    showAuthorLabels?: boolean;
    authorsByDeliveryId?: ReadonlyMap<string, MlsMessageAuthor>;
  } = {},
): void {
  const showAuthorLabels = options.showAuthorLabels ?? true;
  const retainedVoiceAudioDeliveryIds = new Set<string>();
  container.replaceChildren();
  if (messages.length === 0) {
    retainVoiceAudioObjectUrls(retainedVoiceAudioDeliveryIds);
    const empty = document.createElement("p");
    empty.className = "empty-state conversation-empty-state";
    empty.textContent = "Здесь пока нет сообщений. Напиши первым.";
    container.append(empty);
    return;
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const now = new Date();
  let previousDay = "";

  for (const message of messages) {
    const createdAt = new Date(message.createdAt);
    if (!Number.isFinite(createdAt.getTime())) continue;
    const dayKey = [
      createdAt.getFullYear(),
      String(createdAt.getMonth() + 1).padStart(2, "0"),
      String(createdAt.getDate()).padStart(2, "0"),
    ].join("-");

    if (dayKey !== previousDay) {
      previousDay = dayKey;
      const separator = document.createElement("div");
      separator.className = "message-day-separator";
      const label = document.createElement("span");
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      const messageDay = new Date(
        createdAt.getFullYear(),
        createdAt.getMonth(),
        createdAt.getDate(),
      );
      const sameLocalDay = (left: Date, right: Date): boolean =>
        left.getFullYear() === right.getFullYear() &&
        left.getMonth() === right.getMonth() &&
        left.getDate() === right.getDate();
      const dateLabel = createdAt.toLocaleDateString("ru-RU", {
        day: "numeric",
        month: "long",
        ...(createdAt.getFullYear() !== now.getFullYear() ? { year: "numeric" as const } : {}),
      });
      label.textContent = sameLocalDay(messageDay, today)
        ? "Сегодня, " + dateLabel
        : sameLocalDay(messageDay, yesterday)
          ? "Вчера, " + dateLabel
          : dateLabel;
      separator.append(label);
      container.append(separator);
    }

    const outbound = message.direction === "outbound";
    const item = document.createElement("article");
    item.className = outbound
      ? "message-placeholder message-bubble is-mine"
      : "message-placeholder message-bubble is-theirs";
    item.dataset.deliveryId = message.deliveryId;

    if (showAuthorLabels) {
      const profile = options.authorsByDeliveryId?.get(message.deliveryId);
      const authorName = profile?.displayName || (outbound ? "Ты" : "Участник");
      const authorRow = document.createElement("div");
      authorRow.className = "message-author-row";
      const authorInfo = options.authorsByDeliveryId?.get(message.deliveryId);
      const publicId = authorInfo?.publicId && /^(?:1|[0-9]{9})$/u.test(authorInfo.publicId)
        ? authorInfo.publicId : null;
      const profileControl = publicId && !authorInfo?.isSelf
        ? document.createElement("button")
        : document.createElement("span");
      if (profileControl instanceof HTMLButtonElement) {
        profileControl.type = "button";
        profileControl.className = "message-author-profile";
        profileControl.dataset.groupAuthorPublicId = publicId!;
        profileControl.setAttribute("aria-label", "Открыть профиль " + authorName);
      } else {
        profileControl.className = "message-author-profile is-static";
      }
      const avatar = document.createElement("span");
      avatar.className = "message-author-avatar";
      avatar.setAttribute("aria-hidden", "true");
      const initials = authorName.trim().split(/\s+/u).filter(Boolean)
        .slice(0, 2).map((part) => Array.from(part)[0] ?? "").join("");
      avatar.textContent = initials.toLocaleUpperCase() || "SK";
      const avatarVersion = Number(authorInfo?.avatarUpdatedAt);
      if (publicId && Number.isSafeInteger(avatarVersion) && avatarVersion > 0) {
        const image = document.createElement("img");
        image.className = "message-author-avatar-image";
        image.alt = "";
        image.loading = "lazy";
        image.decoding = "async";
        image.addEventListener("error", () => image.remove(), { once: true });
        image.src = "/api/v1/contacts/avatar?publicId=" +
          encodeURIComponent(publicId) + "&v=" + String(avatarVersion);
        avatar.append(image);
      }
      const author = document.createElement("strong");
      author.className = "message-author";
      const authorNameLabel = document.createElement("span");
      authorNameLabel.className = "message-author-name";
      authorNameLabel.textContent = authorName;
      author.append(authorNameLabel);
      if (authorInfo?.verified) {
        const verifiedBadge = document.createElement("span");
        verifiedBadge.className = "verified-badge";
        verifiedBadge.textContent = "✓";
        verifiedBadge.title = "Подтверждённый аккаунт";
        verifiedBadge.setAttribute("role", "img");
        verifiedBadge.setAttribute("aria-label", "Подтверждённый аккаунт");
        author.append(verifiedBadge);
      }
      profileControl.append(avatar, author);
      authorRow.append(profileControl);
      item.append(authorRow);
    }

    const meta = document.createElement("div");
    meta.className = "message-meta-row";
    const timestamp = document.createElement("time");
    timestamp.className = "message-time item-meta";
    timestamp.dateTime = createdAt.toISOString();
    timestamp.textContent = createdAt.toLocaleTimeString("ru-RU", {
      hour: "2-digit",
      minute: "2-digit",
    });
    meta.append(timestamp);

    if (outbound && !message.archived) {
      const receipt = document.createElement("span");
      receipt.className = "message-receipt";
      const summary = message.receiptSummary;
      const allRead = Boolean(summary && summary.recipientCount > 0 &&
        summary.readCount >= summary.recipientCount);
      const delivered = Boolean(summary && summary.deliveredCount > 0);
      if (allRead) {
        receipt.textContent = "✓✓";
        receipt.classList.add("is-read");
        receipt.title = "Прочитано";
      } else if (delivered) {
        receipt.textContent = "✓✓";
        receipt.classList.add("is-delivered");
        receipt.title = summary && summary.readCount > 0
          ? "Прочитано " + summary.readCount + " из " + summary.recipientCount
          : "Доставлено";
      } else {
        receipt.textContent = "✓";
        receipt.classList.add("is-sent");
        receipt.title = "Отправлено";
      }
      receipt.setAttribute("aria-label", receipt.title);
      meta.append(receipt);
    }

    if (message.archived) {
      const archive = document.createElement("span");
      archive.className = "message-archive-label item-meta";
      archive.textContent = "Архив · только чтение";
      meta.append(archive);
    }

    const bodyText = (() => {
      try { return decoder.decode(message.message); } catch { return null; }
    })();
    const voicePayload = bodyText ? parseVoiceMessagePayload(bodyText) : null;
    if (voicePayload) {
      const body = document.createElement("div");
      body.className = "message-body voice-message-body";
      const source = createVoiceAudioSource(voicePayload, message.deliveryId);
      if (source) {
        retainedVoiceAudioDeliveryIds.add(message.deliveryId);
        const player = document.createElement("audio");
        player.className = "voice-message-player";
        player.controls = true;
        player.preload = "metadata";
        const cachedSeekableSource = getSeekableVoiceAudioSource(message.deliveryId);
        let seekable = Boolean(cachedSeekableSource);
        let preparingSeekable = false;
        let pendingSeekTime = 0;
        let resumeAfterPreparation = false;
        player.src = cachedSeekableSource ?? source;
        player.setAttribute("aria-label", "Голосовое сообщение");

        const duration = document.createElement("span");
        duration.className = "voice-message-duration";
        duration.textContent = formatVoiceDuration(voicePayload.durationMs);

        const showPreparationError = (): void => {
          preparingSeekable = false;
          duration.textContent = "Не удалось подготовить запись для перемотки.";
        };

        const prepareSeekablePlayback = (targetTime: number, resumePlayback: boolean): void => {
          pendingSeekTime = Math.max(0, Number.isFinite(targetTime) ? targetTime : 0);
          resumeAfterPreparation = resumeAfterPreparation || resumePlayback;
          if (seekable || preparingSeekable) return;
          preparingSeekable = true;
          duration.textContent = "Подготовка перемотки…";
          player.pause();
          void createSeekableVoiceAudioSource(voicePayload, message.deliveryId).then((seekableSource) => {
            if (!player.isConnected) return;
            if (!seekableSource) {
              showPreparationError();
              return;
            }
            seekable = true;
            const restorePosition = (): void => {
              if (!player.isConnected) return;
              const maximum = Number.isFinite(player.duration)
                ? Math.max(0, player.duration - 0.05)
                : pendingSeekTime;
              try { player.currentTime = Math.min(pendingSeekTime, maximum); } catch { /* metadata may still be settling */ }
              duration.textContent = formatVoiceDuration(voicePayload.durationMs);
              const shouldResume = resumeAfterPreparation;
              resumeAfterPreparation = false;
              preparingSeekable = false;
              if (shouldResume) void player.play().catch(() => undefined);
            };
            player.addEventListener("loadedmetadata", restorePosition, { once: true });
            player.src = seekableSource;
            player.load();
          }).catch(showPreparationError);
        };

        // MediaRecorder WebM commonly has no Cues table. Playback from the start
        // works, but the browser cannot jump to later clusters; upgrade to an
        // indexed WAV on the first seek and then restore the requested position.
        player.addEventListener("seeking", () => {
          if (seekable || preparingSeekable) {
            if (preparingSeekable) pendingSeekTime = Math.max(0, player.currentTime || pendingSeekTime);
            return;
          }
          prepareSeekablePlayback(player.currentTime, !player.paused && !player.ended);
        });
        player.addEventListener("error", () => {
          if (seekable) {
            duration.textContent = "Не удалось загрузить подготовленную аудиозапись.";
            return;
          }
          prepareSeekablePlayback(player.currentTime, !player.paused && !player.ended);
        });

        body.append(player, duration);
      } else {
        body.textContent = "Не удалось открыть голосовое сообщение.";
        body.classList.add("message-body-error");
      }
      item.append(body, meta);
    } else {
      const body = document.createElement("p");
      body.className = "message-body";
      if (bodyText === null) {
        body.classList.add("message-body-error");
        body.textContent = "Не удалось отобразить содержимое этого сообщения.";
      } else {
        body.textContent = bodyText;
      }
      item.append(body, meta);
    }
    container.append(item);
  }
  retainVoiceAudioObjectUrls(retainedVoiceAudioDeliveryIds);
  container.scrollTop = container.scrollHeight;
}
