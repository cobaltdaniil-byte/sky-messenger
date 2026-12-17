/**
 * Minimal SKY long-polling echo bot.
 *
 * Requires Node.js 22+. The token is read from the environment and is never
 * printed. Use a secret manager for production deployments.
 */
const apiBase = process.env.SKY_API_BASE?.replace(/\/+$/u, "");
const botToken = process.env.SKY_BOT_TOKEN;

if (!apiBase || !botToken) {
  throw new Error("Set SKY_API_BASE and SKY_BOT_TOKEN before starting the bot.");
}

const endpoint = new URL(apiBase);
if (endpoint.protocol !== "https:") {
  throw new Error("SKY_API_BASE must use HTTPS.");
}
if (!/^[A-Za-z0-9_-]{43}$/u.test(botToken)) {
  throw new Error("SKY_BOT_TOKEN has an invalid format.");
}

let stopping = false;
let activeRequestController = null;

const wait = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

process.once("SIGINT", () => {
  stopping = true;
  activeRequestController?.abort();
});
process.once("SIGTERM", () => {
  stopping = true;
  activeRequestController?.abort();
});

async function callApi(path, body) {
  activeRequestController = new AbortController();
  const response = await fetch(apiBase + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + botToken,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: activeRequestController.signal,
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload && typeof payload.message === "string"
      ? payload.message
      : "SKY Bot API returned HTTP " + response.status;
    throw new Error(message);
  }
  if (!payload || typeof payload !== "object") {
    throw new Error("SKY Bot API returned an invalid response.");
  }
  return payload;
}

function replyFor(text) {
  const command = text.trim().toLowerCase();
  if (command === "/start") {
    return "Привет! Я тестовый бот SKY. Напиши мне сообщение — я отвечу.";
  }
  if (command === "/help") {
    return "Команды: /start — начать, /help — помощь. Остальной текст я повторю.";
  }
  return "Ты написал: " + text;
}

async function processUpdate(update) {
  const chatId = update?.chatId;
  const updateId = update?.updateId;
  const text = update?.message?.text;
  if (typeof chatId !== "string" || typeof updateId !== "string" || typeof text !== "string") {
    throw new Error("SKY returned a malformed bot update.");
  }

  // A stable key means a poll retry after a network failure will not create a
  // second reply if the server saved the previous reply but the ACK was lost.
  const clientMessageId = "reply_" + updateId.replace(/-/gu, "");
  await callApi("/messages", {
    chatId,
    clientMessageId,
    text: replyFor(text),
  });

  await callApi("/updates/ack", { updateIds: [updateId] });
}

async function run() {
  console.log("SKY echo bot is polling. Press Ctrl+C to stop.");
  while (!stopping) {
    try {
      const result = await callApi("/updates?limit=20");
      const updates = Array.isArray(result.updates) ? result.updates : [];
      if (updates.length === 0) {
        await wait(1_200);
        continue;
      }

      for (const update of updates) {
        if (stopping) break;
        try {
          await processUpdate(update);
        } catch (error) {
          if (stopping && error?.name === "AbortError") break;
          console.error("Could not process one update:", error instanceof Error ? error.message : "unknown error");
          // Leave it unacknowledged. The next poll will retry it.
          break;
        }
      }
    } catch (error) {
      if (stopping && error?.name === "AbortError") break;
      console.error("SKY polling failed:", error instanceof Error ? error.message : "unknown error");
      await wait(3_000);
    }
  }
  console.log("SKY echo bot stopped.");
}

run().catch((error) => {
  console.error("SKY echo bot stopped unexpectedly:", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
});
