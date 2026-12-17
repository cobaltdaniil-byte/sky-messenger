import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const client = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");

test("the BotFather catalogue entry opens a conversation, not the management form", () => {
  assert.match(
    client,
    /if \(botButton\.dataset\.botFatherShortcut === "true"\) \{\s*openBotFatherConversation\(\);\s*return;\s*\}/,
  );
});

test("BotFather exposes create, list, help and cancel commands", () => {
  assert.match(client, /command === "\/newbot"/);
  assert.match(client, /command === "\/mybots"/);
  assert.match(client, /command === "\/help"/);
  assert.match(client, /command === "\/cancel"/);
});

test("BotFather creates a bot using the selected visibility and returns a copyable token", () => {
  assert.match(
    client,
    /botsApi\.createBot\(\{\s*name: flow\.name,\s*username: flow\.username,\s*description: flow\.description,\s*commands: \[\],\s*visibility,\s*\}\)/,
  );
  assert.match(client, /navigator\.clipboard\.writeText\(tokenValue\)/);
  assert.match(client, /visibility === "private"/);
  assert.match(client, /visibility === "public"/);
});

test("BotFather supports skipping an optional description", () => {
  assert.match(client, /botFatherFlow\.step === "description" && command === "\/skip"/);
  assert.match(client, /command === "\/skip" \? "" : text/);
});

const server = await readFile(new URL("../src/bots.ts", import.meta.url), "utf8");

test("new user bots default to private and public bots require curator publication", () => {
  assert.match(server, /body\.visibility === undefined \? "private" : body\.visibility/);
  assert.match(
    server,
    /WHERE status = 'active' AND visibility = 'public' AND catalog_published = 1/,
  );
  assert.match(
    server,
    /if \(body\.visibility === "private"\) sets\.push\("catalog_published = 0"\)/,
  );
});

test("closing and reopening BotFather preserves the in-session dialogue and creation step", () => {
  const closeStart = client.indexOf("function closeBotConversation(): void");
  const closeEnd = client.indexOf("async function loadBotMessages", closeStart);
  const closeBody = client.slice(closeStart, closeEnd);
  const openStart = client.indexOf("function openBotFatherConversation(): void");
  const openEnd = client.indexOf("async function openBotConversation", openStart);
  const openBody = client.slice(openStart, openEnd);

  assert.doesNotMatch(closeBody, /botFatherMessages\s*=\s*\[\]/);
  assert.doesNotMatch(closeBody, /botFatherFlow\s*=\s*\{\s*step:\s*"idle"\s*\}/);
  assert.doesNotMatch(openBody, /botFatherFlow\s*=\s*\{\s*step:\s*"idle"\s*\}/);
  assert.match(openBody, /if \(botFatherMessages\.length === 0\)/);
});
