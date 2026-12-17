import { encryptCloudMedia, type CloudMediaEnvelope } from "../cloud-media-crypto.js";
import type { CloudMessageCryptoConfig, ContactEntry, ConversationEntry } from "./messaging-api.js";
import { messagingApi } from "./messaging-api.js";

export interface StoryEntry {
  id: string;
  kind: "photo" | "video" | "text";
  contentType: string;
  authorPublicId: string;
  authorName: string;
  authorVerified: boolean;
  authorAvatarUpdatedAt: number | null;
  createdAt: number;
  expiresAt: number;
  viewed: boolean;
  reactionCount: number;
  myReaction: string | null;
  viewerCount: number | null;
  contentUrl: string;
  thumbnailUrl: string | null;
  captionUrl: string | null;
}

export interface StoryViewerEntry {
  publicId: string;
  displayName: string;
  verified: boolean;
  avatarUpdatedAt: number | null;
  viewedAt: number;
}

export type StoryTextPosition = "top" | "center" | "bottom";
export type StoryTextSize = "small" | "normal" | "large";
export type StoryTextBackground = "none" | "blue" | "violet" | "dark" | "sunset" | "green";

export interface StoryPresentation {
  position: StoryTextPosition;
  size: StoryTextSize;
  background: StoryTextBackground;
}

export interface StoryCaption {
  text: string;
  position: StoryTextPosition;
  size: StoryTextSize;
  background: StoryTextBackground;
}

export interface StoryExclusionEntry {
  publicId: string;
  displayName: string;
  createdAt: number;
}

export interface StoryPublishInput {
  authorPublicId: string;
  kind: "photo" | "video" | "text";
  contentType: string;
  content: Uint8Array;
  thumbnail?: Uint8Array | null;
  caption?: string | null;
  presentation?: StoryPresentation;
  audienceMode: "contacts" | "selected";
  audiencePublicIds?: string[];
}

interface StoryPublishResult {
  ok: true;
  story: {
    id: string;
    kind: StoryEntry["kind"];
    contentType: string;
    createdAt: number;
    expiresAt: number;
    audienceMode: "contacts" | "selected";
    viewerCount: number;
  };
}

async function jsonRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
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
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const record = payload && typeof payload === "object"
      ? payload as Record<string, unknown> : {};
    const error = new Error(typeof record.message === "string"
      ? record.message : "Не удалось выполнить запрос к историям.") as Error & { code?: string };
    if (typeof record.error === "string") error.code = record.error;
    throw error;
  }
  if (!payload || typeof payload !== "object") {
    throw new Error("Сервер вернул некорректный ответ.");
  }
  return payload as T;
}

async function mediaRequest(path: string): Promise<Blob> {
  const response = await fetch(path, {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "image/jpeg, image/png, image/webp, video/mp4, video/webm, text/plain" },
  });
  if (!response.ok) {
    throw new Error(response.status === 404
      ? "История недоступна или срок её действия истёк."
      : "Не удалось загрузить содержимое истории.");
  }
  return response.blob();
}

function uuid(): string {
  return crypto.randomUUID();
}

function parseCaption(value: string): StoryCaption {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      if (record.version === 1 &&
          typeof record.text === "string" &&
          ["top", "center", "bottom"].includes(String(record.position)) &&
          ["small", "normal", "large"].includes(String(record.size)) &&
          ["none", "blue", "violet", "dark", "sunset", "green"].includes(String(record.background))) {
        return {
          text: record.text,
          position: record.position as StoryTextPosition,
          size: record.size as StoryTextSize,
          background: record.background as StoryTextBackground,
        };
      }
    }
  } catch {
    // Older Stories stored a plain encrypted caption. Keep it readable.
  }
  return { text: value, position: "bottom", size: "normal", background: "none" };
}

export const storiesApi = {
  async list(): Promise<StoryEntry[]> {
    const result = await jsonRequest<{ ok: true; stories: StoryEntry[] }>("/api/v1/stories");
    return result.stories;
  },

  async exclusions(): Promise<StoryExclusionEntry[]> {
    const result = await jsonRequest<{ ok: true; exclusions: StoryExclusionEntry[] }>("/api/v1/story-exclusions");
    return result.exclusions;
  },

  async exclude(publicId: string): Promise<void> {
    await jsonRequest("/api/v1/story-exclusions", {
      method: "PUT",
      body: JSON.stringify({ publicId }),
    });
  },

  async removeExclusion(publicId: string): Promise<void> {
    await jsonRequest("/api/v1/story-exclusions/" + encodeURIComponent(publicId), {
      method: "DELETE",
    });
  },

  async publish(input: StoryPublishInput): Promise<StoryPublishResult["story"]> {
    if (!/^(?:1|[0-9]{9})$/u.test(input.authorPublicId)) {
      throw new Error("Не удалось подтвердить SKY ID автора истории.");
    }
    const config: CloudMessageCryptoConfig = await messagingApi.messageEncryptionConfig();
    const storyId = uuid();
    const contentEnvelope = await encryptCloudMedia(
      config.publicKey,
      config.keyId,
      { storyId, authorPublicId: input.authorPublicId, assetKind: "content" },
      input.content,
    );
    let thumbnailEnvelope: CloudMediaEnvelope | null = null;
    if (input.thumbnail) {
      thumbnailEnvelope = await encryptCloudMedia(
        config.publicKey,
        config.keyId,
        { storyId, authorPublicId: input.authorPublicId, assetKind: "thumbnail" },
        input.thumbnail,
      );
    }
    let captionEnvelope: CloudMediaEnvelope | null = null;
    const captionText = input.caption?.trim() ?? "";
    if (captionText || input.presentation) {
      const presentation = input.presentation ?? {
        position: "bottom" as const,
        size: "normal" as const,
        background: "none" as const,
      };
      const captionPayload = JSON.stringify({
        version: 1,
        text: captionText,
        position: presentation.position,
        size: presentation.size,
        background: presentation.background,
      });
      captionEnvelope = await encryptCloudMedia(
        config.publicKey,
        config.keyId,
        { storyId, authorPublicId: input.authorPublicId, assetKind: "caption" },
        new TextEncoder().encode(captionPayload),
      );
    }
    const result = await jsonRequest<StoryPublishResult>("/api/v1/stories", {
      method: "POST",
      body: JSON.stringify({
        storyId,
        kind: input.kind,
        contentType: input.contentType,
        contentEnvelope,
        thumbnailEnvelope,
        captionEnvelope,
        audienceMode: input.audienceMode,
        ...(input.audienceMode === "selected"
          ? { audiencePublicIds: input.audiencePublicIds ?? [] }
          : {}),
      }),
    });
    return result.story;
  },

  async content(storyId: string): Promise<Blob> {
    return mediaRequest("/api/v1/stories/" + encodeURIComponent(storyId) + "/content");
  },

  async thumbnail(storyId: string): Promise<Blob> {
    return mediaRequest("/api/v1/stories/" + encodeURIComponent(storyId) + "/thumbnail");
  },

  async caption(storyId: string): Promise<StoryCaption | null> {
    const response = await fetch(
      "/api/v1/stories/" + encodeURIComponent(storyId) + "/caption",
      { credentials: "same-origin", cache: "no-store" },
    );
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Не удалось загрузить подпись истории.");
    return parseCaption(await response.text());
  },

  async viewers(storyId: string): Promise<StoryViewerEntry[]> {
    const result = await jsonRequest<{ ok: true; viewers: StoryViewerEntry[] }>(
      "/api/v1/stories/" + encodeURIComponent(storyId) + "/viewers",
    );
    return result.viewers;
  },

  async react(storyId: string, reaction: string): Promise<void> {
    await jsonRequest("/api/v1/stories/" + encodeURIComponent(storyId) + "/reaction", {
      method: "PUT",
      body: JSON.stringify({ reaction }),
    });
  },

  async removeReaction(storyId: string): Promise<void> {
    await jsonRequest("/api/v1/stories/" + encodeURIComponent(storyId) + "/reaction", {
      method: "DELETE",
    });
  },

  async remove(storyId: string): Promise<void> {
    await jsonRequest("/api/v1/stories/" + encodeURIComponent(storyId), {
      method: "DELETE",
    });
  },
};

export function storyAudienceCandidates(
  contacts: ContactEntry[],
  conversations: ConversationEntry[],
  ownPublicId: string,
): Array<{ publicId: string; displayName: string }> {
  const byId = new Map<string, { publicId: string; displayName: string }>();
  for (const contact of contacts) {
    if (contact.status === "accepted" && contact.other_public_id !== ownPublicId) {
      byId.set(contact.other_public_id, {
        publicId: contact.other_public_id,
        displayName: contact.other_display_name,
      });
    }
  }
  for (const conversation of conversations) {
    if (conversation.kind === "direct" &&
        conversation.other_public_id &&
        conversation.other_public_id !== ownPublicId) {
      byId.set(conversation.other_public_id, {
        publicId: conversation.other_public_id,
        displayName: conversation.other_display_name || ("SKY ID " + conversation.other_public_id),
      });
    }
  }
  return [...byId.values()].sort((left, right) =>
    left.displayName.localeCompare(right.displayName, "ru"),
  );
}
