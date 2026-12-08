import { decodeMlsInboxRecord } from "./mls-inbox-record.js";
import type { MlsHistoryArchiveRecord } from "./mls-history-backup.js";
import type { MlsStoredApplicationMessage } from "./mls-group-manager.js";
import type { MlsMessageReceiptSummary } from "./mls-transport-api.js";

export interface MlsConversationDisplayMessage extends MlsStoredApplicationMessage {
  archived: boolean;
  receiptSummary?: MlsMessageReceiptSummary;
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


/** Renders the same conversation message projection used by the PWA. */
export function renderMlsConversationMessages(
  container: HTMLElement,
  messages: MlsConversationDisplayMessage[],
): void {
  container.replaceChildren();
  if (messages.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Защищённая переписка готова. Напиши первое сообщение.";
    container.append(empty);
    return;
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (const message of messages) {
    const item = document.createElement("article");
    item.className = message.direction === "outbound"
      ? "message-placeholder is-mine"
      : "message-placeholder";

    const author = document.createElement("strong");
    author.textContent = message.direction === "outbound" ? "Ты" : "Собеседник";
    item.append(author);

    const timestamp = document.createElement("span");
    timestamp.className = "item-meta";
    timestamp.textContent = new Date(message.createdAt).toLocaleString();
    item.append(timestamp);

    if (!message.archived && message.direction === "outbound") {
      const receipt = document.createElement("span");
      receipt.className = "item-meta";
      const summary = message.receiptSummary;
      if (!summary) receipt.textContent = "Отправлено";
      else if (summary.readCount >= summary.recipientCount) receipt.textContent = "Прочитано";
      else if (summary.readCount > 0) receipt.textContent = "Прочитано: " + summary.readCount + "/" + summary.recipientCount;
      else if (summary.deliveredCount > 0) receipt.textContent = "Доставлено: " + summary.deliveredCount + "/" + summary.recipientCount;
      else receipt.textContent = "Отправлено";
      item.append(receipt);
    }

    if (message.archived) {
      const label = document.createElement("span");
      label.className = "item-meta";
      label.textContent = "Архив · только чтение";
      item.append(label);
    }

    const body = document.createElement("p");
    try {
      body.textContent = decoder.decode(message.message);
    } catch {
      body.className = "empty-state";
      body.textContent = "Не удалось отобразить содержимое этого сообщения.";
    }
    item.append(body);
    container.append(item);
  }
  container.scrollTop = container.scrollHeight;
}
