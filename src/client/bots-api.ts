export interface BotDirectoryEntry {
  botId: string;
  username?: string | null;
  name: string;
  description: string;
  commands: string[];
}

export interface OwnedBotEntry {
  id: string;
  botId: string;
  username: string;
  name: string;
  description: string;
  status: "active" | "disabled" | "blocked";
  visibility: "private" | "public";
  commands: string[];
  rateLimitPerMinute: number;
  createdAt: number;
  updatedAt: number;
}

export interface CreatedBotResult {
  ok: true;
  bot: OwnedBotEntry;
  token: string;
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
  async listMyBots(): Promise<OwnedBotEntry[]> {
    const result = await request<{ ok: true; bots: OwnedBotEntry[] }>("/api/v1/my-bots");
    return result.bots;
  },
  async createBot(input: {
    name: string; username: string; description: string; commands: string[];
    visibility: "private" | "public";
  }): Promise<CreatedBotResult> {
    return request<CreatedBotResult>("/api/v1/my-bots", post(input));
  },
  async updateBot(botId: string, changes: Partial<Pick<OwnedBotEntry, "name" | "username" | "description" | "commands" | "status" | "visibility">>): Promise<void> {
    await request("/api/v1/my-bots/" + encodeURIComponent(botId), {
      method: "PATCH",
      body: JSON.stringify(changes),
    });
  },
  async rotateBotToken(botId: string): Promise<string> {
    const result = await request<{ ok: true; token: string }>(
      "/api/v1/my-bots/" + encodeURIComponent(botId) + "/token/rotate",
      post({}),
    );
    return result.token;
  },
};
