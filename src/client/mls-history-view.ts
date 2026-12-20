import { decodeMlsInboxRecord } from "./mls-inbox-record.js";
import type { MlsHistoryArchiveRecord } from "./mls-history-backup.js";
import type { MlsStoredApplicationMessage } from "./mls-group-manager.js";
import type { MlsMessageReceiptSummary } from "./mls-transport-api.js";
import { createVoiceAudioPlayer, formatVoiceAudioTime } from "./voice-audio-player.js";

export interface MlsConversationDisplayMessage extends MlsStoredApplicationMessage {
  archived: boolean;
  receiptSummary?: MlsMessageReceiptSummary;
  voiceMediaUrl?: string;
  voiceDurationMs?: number;
  voiceContentType?: "audio/webm" | "audio/ogg" | "audio/mp4" | "audio/mpeg";
  voiceUnavailable?: boolean;
}

export interface MlsMessageAuthor {
  displayName: string;
  publicId?: string;
  avatarUpdatedAt?: number | null;
  verified?: boolean;
  isSelf?: boolean;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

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

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}


const MESSAGE_SCROLL_BOTTOM_THRESHOLD_PX = 120;

/** Keep the latest message pinned only when the reader is already near the bottom. */
export function shouldAutoScrollToLatest(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  hasExistingMessages: boolean,
): boolean {
  if (!hasExistingMessages) return true;
  const distanceFromBottom = Math.max(0, scrollHeight - clientHeight - scrollTop);
  return distanceFromBottom <= MESSAGE_SCROLL_BOTTOM_THRESHOLD_PX;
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
  const previousScrollTop = container.scrollTop;
  const followLatest = shouldAutoScrollToLatest(
    previousScrollTop,
    container.scrollHeight,
    container.clientHeight,
    container.childElementCount > 0,
  );
  container.replaceChildren();
  if (messages.length === 0) {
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

    if (message.voiceMediaUrl) {
      item.classList.add("has-voice-message");
      const player = createVoiceAudioPlayer({
        source: message.voiceMediaUrl,
        durationMs: message.voiceDurationMs ?? 0,
        ...(message.voiceContentType ? { contentType: message.voiceContentType } : {}),
      });
      player.classList.add("voice-message-player");
      player.setAttribute("aria-label", "Голосовое сообщение");
      item.append(player, meta);
    } else if (message.voiceUnavailable) {
      item.classList.add("has-voice-message", "is-voice-unavailable");
      const unavailable = document.createElement("div");
      unavailable.className = "voice-message-unavailable";
      unavailable.setAttribute("role", "status");
      const icon = document.createElement("span");
      icon.className = "voice-message-unavailable-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = "♫";
      const label = document.createElement("span");
      label.className = "voice-message-unavailable-label";
      label.textContent = "Голосовое сообщение недоступно";
      const duration = document.createElement("time");
      duration.className = "voice-message-unavailable-duration";
      duration.textContent = formatVoiceAudioTime((message.voiceDurationMs ?? 0) / 1000);
      unavailable.append(icon, label, duration);
      item.append(unavailable, meta);
    } else {
      const body = document.createElement("p");
      body.className = "message-body";
      try {
        body.textContent = decoder.decode(message.message);
      } catch {
        body.classList.add("message-body-error");
        body.textContent = "Не удалось отобразить содержимое этого сообщения.";
      }
      item.append(body, meta);
    }
    container.append(item);
  }
  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
  container.scrollTop = followLatest
    ? container.scrollHeight
    : Math.min(previousScrollTop, maxScrollTop);
}
