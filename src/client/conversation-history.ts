export interface ConversationHistoryMessageIdentity {
  message_uuid: string;
  created_at: number;
}

export const CONVERSATION_HISTORY_PAGE_SIZE = 100;
const OLDER_MESSAGE_SCROLL_THRESHOLD_PX = 72;

/** Load another page only after the reader reaches the top of a scrollable history. */
export function shouldLoadOlderConversationMessages(
  scrollTop: number,
  hasMore: boolean,
  isLoading: boolean,
): boolean {
  return Number.isFinite(scrollTop) &&
    scrollTop <= OLDER_MESSAGE_SCROLL_THRESHOLD_PX &&
    hasMore &&
    !isLoading;
}

/** Keep the same visible message in place after earlier messages are prepended. */
export function restoreMessageScrollTopAfterPrepend(
  previousScrollTop: number,
  previousScrollHeight: number,
  nextScrollHeight: number,
): number {
  const safeScrollTop = Number.isFinite(previousScrollTop)
    ? Math.max(0, previousScrollTop)
    : 0;
  const previousHeight = Number.isFinite(previousScrollHeight)
    ? Math.max(0, previousScrollHeight)
    : 0;
  const nextHeight = Number.isFinite(nextScrollHeight)
    ? Math.max(0, nextScrollHeight)
    : previousHeight;
  return safeScrollTop + Math.max(0, nextHeight - previousHeight);
}

/** Merge refreshed and older pages, updating receipts while retaining one row per message. */
export function mergeConversationMessagePages<
  T extends ConversationHistoryMessageIdentity,
>(
  current: readonly T[],
  incoming: readonly T[],
): T[] {
  const byMessageId = new Map<string, T>();
  for (const message of current) byMessageId.set(message.message_uuid, message);
  for (const message of incoming) byMessageId.set(message.message_uuid, message);
  return [...byMessageId.values()].sort((left, right) =>
    left.created_at - right.created_at ||
    left.message_uuid.localeCompare(right.message_uuid),
  );
}
