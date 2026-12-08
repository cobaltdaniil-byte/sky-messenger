export interface ConversationUnreadCount {
  readonly unreadCount: number;
}

/**
 * Counts conversations with at least one unread message.
 * It intentionally does not add message totals together.
 */
export function countUnreadConversations(
  entries: readonly ConversationUnreadCount[],
): number {
  return entries.reduce(
    (count, entry) => count + (Number.isFinite(entry.unreadCount) && entry.unreadCount > 0 ? 1 : 0),
    0,
  );
}
