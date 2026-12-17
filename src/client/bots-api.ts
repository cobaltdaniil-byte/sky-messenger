export interface BotDirectoryEntry {
  botId: string;
  name: string;
  description: string;
  commands: string[];
}

export interface BotChatSummary {
  chat_uuid: string;
  bot_id: string;
  bot_name: string;
  bot_description: string;
  bot_user_id: string;
  created_at: number;
  last_message_at: number;
}

export interface BotChatMessage {
  id: string;
  sender: "user" | "bot";
  text: string;
  date: number;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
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
    throw new Error(typeof record.message === "string"
      ? record.message : "Не удалось выполнить запрос к ботам.");
  }
  if (!payload || typeof payload !== "object") {
    throw new Error("Сервер вернул некорректный ответ.");
  }
  return payload as T;
}

const post = (body: unknown): RequestInit => ({
  method: "POST",
  body: JSON.stringify(body),
});

export const botsApi = {
  async listBots(): Promise<BotDirectoryEntry[]> {
    const result = await request<{ ok: true; bots: BotDirectoryEntry[] }>("/api/v1/bots");
    return result.bots;
  },
  async listChats(): Promise<BotChatSummary[]> {
    const result = await request<{ ok: true; chats: BotChatSummary[] }>("/api/v1/bot-chats");
    return result.chats;
  },
  async startChat(botId: string): Promise<BotChatSummary> {
    const result = await request<{ ok: true; chat: BotChatSummary }>(
      "/api/v1/bots/" + encodeURIComponent(botId) + "/start",
      post({}),
    );
    return result.chat;
  },
  async messages(chatId: string): Promise<BotChatMessage[]> {
    const result = await request<{ ok: true; messages: BotChatMessage[] }>(
      "/api/v1/bot-chats/" + encodeURIComponent(chatId) + "/messages",
    );
    return result.messages;
  },
  async sendMessage(chatId: string, text: string): Promise<BotChatMessage> {
    const result = await request<{ ok: true; message: BotChatMessage }>(
      "/api/v1/bot-chats/" + encodeURIComponent(chatId) + "/messages",
      post({
        text,
        clientMessageId: crypto.randomUUID().replace(/-/gu, ""),
      }),
    );
    return result.message;
  },
};
