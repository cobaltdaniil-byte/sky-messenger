import { randomBytes } from "node:crypto";

const token = randomBytes(32).toString("base64url");

process.stdout.write(
  [
    "Создан одноразовый токен первоначального владельца SKY.",
    "Сохрани его в Cloudflare Worker Secret OWNER_BOOTSTRAP_TOKEN.",
    "Введи токен только при создании первого аккаунта владельца.",
    "Не публикуй токен и не добавляй его в Git.",
    "",
    `OWNER_BOOTSTRAP_TOKEN=${token}`,
    "",
  ].join("\n"),
);
