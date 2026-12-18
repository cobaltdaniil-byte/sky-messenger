import type { CloudMessageEnvelope } from "../cloud-message-crypto.js";
import type { CloudMediaEnvelope } from "../cloud-media-crypto.js";

export interface ContactEntry {
  status: "pending" | "accepted" | "blocked";
  created_at: number;
  other_public_id: string;
  other_display_name: string;
  other_verified: number | string;
  other_avatar_updated_at?: number | string | null;
  direction: "incoming" | "outgoing";
}

export interface ContactProfile {
  publicId: string;
  displayName: string;
  verified: boolean;
  avatarUpdatedAt: number | null;
  isContact: boolean;
  blockedByMe: boolean;
  blockedByThem: boolean;
  conversationId: string | null;
}

export interface ConversationEntry {
  conversation_uuid: string;
  kind: "direct" | "group";
  created_at: number;
  other_public_id: string | null;
  other_display_name: string | null;
  other_verified: number | string | null;
  other_avatar_updated_at?: number | string | null;
  group_name: string | null;
  created_by_device_uuid: string | null;
  created_by_public_id: string | null;
  member_count: number;
  latest_message_at: number | null;
}

export interface ConversationListResult {
  conversations: ConversationEntry[];
  groupFeaturesAvailable: boolean;
}

export interface GroupCreationResult {
  ok: true;
  conversationId: string;
  groupName: string;
  creatorDeviceId: string;
  memberCount: number;
  joinedAccountCount: number;
  pendingInviteCount: number;
  duplicate: boolean;
}

export interface GroupMemberEntry {
  public_id: string;
  display_name: string;
  avatar_updated_at?: number | string | null;
  is_verified?: boolean | number | string | null;
  identity_public_ids?: string[];
  status: "joined" | "pending" | "not_joined";
  role: "owner" | "admin" | "member";
}

export interface GroupPendingInvite {
  publicId: string;
  displayName: string;
  stage: "waiting_for_key_package" | "waiting_for_welcome_ack";
}

export interface GroupInviteLinkInfo {
  invite_link_uuid: string;
  created_at: number;
  expires_at: number;
  uses_count: number;
  max_uses: number;
}

export interface GroupInviteLinkResult {
  ok: true;
  inviteLinkId: string;
  inviteUrl: string;
  expiresAt: number;
  maxUses: number;
}

export interface GroupJoinRequestEntry {
  request_uuid: string;
  public_id: string;
  display_name: string;
  created_at: number;
}

export interface GroupJoinRequestsResult {
  ok: true;
  conversationId: string;
  requests: GroupJoinRequestEntry[];
}

export interface RedeemGroupInviteResult {
  ok: true;
  conversationId: string;
  groupName: string;
  requestId: string;
  status: "pending";
  duplicate: boolean;
}

export interface GroupMembersResult {
  ok: true;
  conversationId: string;
  groupName: string;
  description: string;
  members: GroupMemberEntry[];
  pendingInvite: GroupPendingInvite | null;
  isCreatorDevice: boolean;
  isJoinedDevice: boolean;
  isJoinedAccount: boolean;
  canInvite: boolean;
  canManageAdmins: boolean;
  canEditDetails: boolean;
}

export interface AddGroupMemberResult {
  ok: true;
  conversationId: string;
  memberPublicId: string;
  status: "pending" | "joined";
  duplicate: boolean;
}

export interface CloudMessageCryptoConfig {
  version: 1;
  algorithm: "RSA-OAEP-256+A256GCM";
  keyId: string;
  publicKey: string;
}

export interface StoredMessage {
  message_uuid: string;
  sender_public_id: string;
  sender_is_self: number;
  client_message_id: string;
  envelope_json: string;
  text: string | null;
  legacy_encrypted: boolean;
  created_at: number;
  delivered_count: number;
  read_count: number;
  media_id?: string | null;
  media_content_type?: string | null;
  media_duration_ms?: number | null;
  media_size_bytes?: number | null;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  headers.set("Cache-Control", "no-store");
  if (init.body !== undefined) headers.set("Content-Type", "application/json; charset=utf-8");
  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "same-origin",
    cache: "no-store",
  });
  let payload: unknown;
  try { payload = await response.json(); }
  catch { throw new Error("Сервер вернул некорректный ответ."); }
  if (!response.ok) {
    const error = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    const message = typeof error.message === "string" ? error.message :
      response.status === 401 ? "Сессия завершена. Войди снова." : "Не удалось выполнить запрос.";
    const requestError = new Error(message) as Error & { status?: number; code?: string };
    requestError.status = response.status;
    if (typeof error.error === "string") requestError.code = error.error;
    throw requestError;
  }
  return payload as T;
}

/**
 * A newly re-invited group member can open a stale conversation-list entry
 * just before the creator's invite transaction becomes visible. The first
 * roster read then legitimately returns conversation_not_found. Retry only
 * that exact 404 for a short bounded window; all other errors fail immediately.
 */
export async function retryGroupRosterLookup<T>(
  load: () => Promise<T>,
  wait: (milliseconds: number) => Promise<void> = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
  retryDelays: readonly number[] = [150, 300, 600, 1000],
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await load();
    } catch (error) {
      const details = error && typeof error === "object"
        ? error as Error & { status?: number; code?: string }
        : null;
      if (details?.status !== 404 ||
          details.code !== "conversation_not_found" ||
          attempt >= retryDelays.length) {
        throw error;
      }
      await wait(retryDelays[attempt]!);
    }
  }
}

export const messagingApi = {
  async contacts(): Promise<ContactEntry[]> {
    const result = await request<{ contacts: ContactEntry[] }>("/api/v1/contacts");
    return result.contacts;
  },
  async profile(publicId: string): Promise<ContactProfile> {
    const result = await request<{ profile: ContactProfile }>(
      "/api/v1/contacts/profile?publicId=" + encodeURIComponent(publicId),
    );
    return result.profile;
  },
  async myProfile(): Promise<ContactProfile> {
    const result = await request<{ profile: ContactProfile }>("/api/v1/contacts/me");
    return result.profile;
  },
  async uploadAvatar(imageBase64: string): Promise<{ ok: true; avatarUpdatedAt: number }> {
    return request("/api/v1/contacts/avatar", {
      method: "PUT", body: JSON.stringify({ imageBase64 }),
    });
  },
  async deleteAvatar(): Promise<void> {
    await request("/api/v1/contacts/avatar", { method: "DELETE" });
  },
  async openDirect(publicId: string): Promise<{ conversationId: string }> {
    return request("/api/v1/contacts/open", {
      method: "POST", body: JSON.stringify({ publicId }),
    });
  },
  async blockContact(publicId: string): Promise<void> {
    await request("/api/v1/contacts/block", {
      method: "POST", body: JSON.stringify({ publicId }),
    });
  },
  async unblockContact(publicId: string): Promise<void> {
    await request("/api/v1/contacts/unblock", {
      method: "POST", body: JSON.stringify({ publicId }),
    });
  },
  async deleteContact(publicId: string): Promise<void> {
    await request("/api/v1/contacts/delete", {
      method: "POST", body: JSON.stringify({ publicId }),
    });
  },
  async requestContact(publicId: string): Promise<void> {
    await request("/api/v1/contacts/request", { method: "POST", body: JSON.stringify({ publicId }) });
  },
  async cancelContactRequest(publicId: string): Promise<void> {
    await request("/api/v1/contacts/cancel", { method: "POST", body: JSON.stringify({ publicId }) });
  },
  async declineContactRequest(publicId: string): Promise<void> {
    await request("/api/v1/contacts/decline", { method: "POST", body: JSON.stringify({ publicId }) });
  },
  async acceptContact(publicId: string): Promise<string> {
    const result = await request<{ conversationId: string }>("/api/v1/contacts/accept", {
      method: "POST", body: JSON.stringify({ publicId }),
    });
    return result.conversationId;
  },
  async createGroup(
    conversationId: string,
    groupName: string,
    memberPublicId: string,
  ): Promise<GroupCreationResult> {
    return request("/api/v1/conversations/groups", {
      method: "POST",
      body: JSON.stringify({ conversationId, groupName, memberPublicId }),
    });
  },
  async groupMembers(conversationId: string): Promise<GroupMembersResult> {
    return request<GroupMembersResult>(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/members`,
    );
  },
  async addGroupMember(
    conversationId: string,
    memberPublicId: string,
  ): Promise<AddGroupMemberResult> {
    return request<AddGroupMemberResult>(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/members`,
      { method: "POST", body: JSON.stringify({ memberPublicId }) },
    );
  },
  async cancelGroupMemberInvite(
    conversationId: string,
    memberPublicId: string,
  ): Promise<{ ok: true; conversationId: string; memberPublicId: string; status: "cancelled" }> {
    return request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/members`,
      { method: "DELETE", body: JSON.stringify({ memberPublicId }) },
    );
  },
  async renameGroup(
    conversationId: string,
    groupName: string,
  ): Promise<{ ok: true; conversationId: string; groupName: string }> {
    return request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/name`,
      { method: "PATCH", body: JSON.stringify({ groupName }) },
    );
  },
  async updateGroupDescription(
    conversationId: string,
    description: string,
  ): Promise<{ ok: true; conversationId: string; description: string }> {
    return request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/description`,
      { method: "PATCH", body: JSON.stringify({ description }) },
    );
  },
  async setGroupAdmin(
    conversationId: string,
    memberPublicId: string,
    role: "admin" | "member",
  ): Promise<{ ok: true; conversationId: string; memberPublicId: string; role: "admin" | "member" }> {
    return request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/admins`,
      { method: "PUT", body: JSON.stringify({ memberPublicId, role }) },
    );
  },
  async groupInviteLink(
    conversationId: string,
  ): Promise<{ ok: true; link: GroupInviteLinkInfo | null }> {
    return request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/invite-links`,
    );
  },
  async createGroupInviteLink(
    conversationId: string,
    expiresInHours: 24 | 168 | 720,
  ): Promise<GroupInviteLinkResult> {
    return request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/invite-links`,
      { method: "POST", body: JSON.stringify({ expiresInHours }) },
    );
  },
  async revokeGroupInviteLink(
    conversationId: string,
    inviteLinkId: string,
  ): Promise<{ ok: true; inviteLinkId: string; revoked: true }> {
    return request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/invite-links/${encodeURIComponent(inviteLinkId)}`,
      { method: "DELETE" },
    );
  },
  async redeemGroupInviteLink(token: string): Promise<RedeemGroupInviteResult> {
    return request("/api/v1/conversations/invite-links/redeem", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
  },
  async groupJoinRequests(conversationId: string): Promise<GroupJoinRequestsResult> {
    return request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/join-requests`,
    );
  },
  async decideGroupJoinRequest(
    conversationId: string,
    requestId: string,
    decision: "approve" | "decline",
  ): Promise<{ ok: true; requestId: string; decision: "approved" | "declined" }> {
    return request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/join-requests/${encodeURIComponent(requestId)}`,
      { method: "POST", body: JSON.stringify({ decision }) },
    );
  },
  async conversations(): Promise<ConversationListResult> {
    return request<ConversationListResult>("/api/v1/conversations");
  },
  async unreadConversationCounts(): Promise<Array<{ conversationId: string; unreadCount: number }>> {
    const result = await request<{
      unread: Array<{ conversationId: string; unreadCount: number }>;
    }>("/api/v1/conversations/unread-counts");
    return result.unread;
  },
  async messageEncryptionConfig(): Promise<CloudMessageCryptoConfig> {
    return request<CloudMessageCryptoConfig>("/api/v1/messages/crypto-config");
  },
  async messages(conversationId: string, before?: number, limit = 100): Promise<StoredMessage[]> {
    const query = new URLSearchParams({ limit: String(limit) });
    if (before !== undefined) query.set("before", String(before));
    const result = await request<{ messages: StoredMessage[] }>(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/messages?${query.toString()}`,
    );
    return result.messages;
  },
  async markRead(conversationId: string): Promise<void> {
    await request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/read`,
      { method: "POST", body: JSON.stringify({}) },
    );
  },
  async sendEncryptedMessage(
    conversationId: string,
    clientMessageId: string,
    envelope: CloudMessageEnvelope,
    media?: {
      mediaId: string;
      contentType: string;
      durationMs: number;
      sizeBytes: number;
      envelope: CloudMediaEnvelope;
    },
  ): Promise<{ messageId: string; createdAt: number }> {
    return request(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/messages`,
      { method: "POST", body: JSON.stringify({
        clientMessageId, envelope, ...(media ? { media } : {}),
      }) },
    );
  },
};
