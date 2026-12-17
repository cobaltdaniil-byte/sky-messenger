import test from "node:test";
import assert from "node:assert/strict";
import { handleBotRequest } from "../.test-build/src/bots.js";
import { sha256Base64Url } from "../.test-build/src/auth/encoding.js";

const ORIGIN = "https://sky.example";
const USER_COOKIE = "__Host-sky_session=" + "U".repeat(43);
const BOT_TOKEN = "A".repeat(43);
const BOT_UUID = "11111111-1111-4111-8111-111111111111";
const USER_UUID = "22222222-2222-4222-8222-222222222222";

function makeRequest(path, method = "GET", options = {}) {
  const headers = {
    Origin: ORIGIN,
    ...(options.user ? { Cookie: USER_COOKIE } : {}),
    ...(options.bot ? { Authorization: "Bearer " + BOT_TOKEN } : {}),
    ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
  };
  return new Request(ORIGIN + path, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

function makeEnv({ active = true, permissions = ["messages:read", "messages:send"] } = {}) {
  const bots = [{
    bot_uuid: BOT_UUID,
    bot_id: "skybot_abcdef123456",
    display_name: "SKY Helper",
    description: "Помощник",
    status: active ? "active" : "disabled",
    visibility: "public",
    catalog_published: 1,
    created_by_account_uuid: null,
    permissions_json: JSON.stringify(permissions),
  }];
  const chats = [];
  const messages = [];
  const updates = [];
  const rateLimits = new Map();
  const queries = [];
  let accountLookups = 0;

  const DB = {
    prepare(sql) {
      queries.push(sql);
      let values = [];
      const statement = {
        bind(...args) { values = args; return statement; },
        async first() {
          if (sql.includes("FROM sessions s INNER JOIN accounts a")) {
            accountLookups += 1;
            return {
              account_uuid: USER_UUID,
              public_id: "123456789",
              display_name: "Member",
              role: "user",
              device_uuid: null,
            };
          }
          if (sql.includes("FROM managed_bots") && sql.includes("token_digest")) {
            const digest = await sha256Base64Url(BOT_TOKEN);
            return bots.find((item) => item.status === "active" && item.token_digest === digest) ?? null;
          }
          if (sql.includes("FROM managed_bots") && sql.includes("WHERE bot_id = ?")) {
            return bots.find((item) => item.bot_id === values[0] && item.status === "active" &&
              (item.visibility === "public" || item.created_by_account_uuid === values[1])) ?? null;
          }
          if (sql.includes("FROM bot_chats chat") && sql.includes("WHERE chat.bot_uuid = ? AND chat.user_account_uuid = ?")) {
            const item = chats.find((row) => row.bot_uuid === values[0] && row.user_account_uuid === values[1]);
            return item ? { chat_uuid:item.chat_uuid, bot_id:item.bot_id, bot_name:item.bot_name, bot_description:item.bot_description, bot_user_id:item.bot_user_id, created_at:item.created_at, last_message_at:item.last_message_at } : null;
          }
          if (sql.includes("FROM bot_chats") && sql.includes("WHERE chat_uuid = ? AND bot_uuid = ?")) {
            return chats.find((item) => item.chat_uuid === values[0] && item.bot_uuid === values[1]) ?? null;
          }
          if (sql.includes("FROM bot_chats chat") && sql.includes("WHERE chat.chat_uuid = ? AND chat.user_account_uuid = ?")) {
            const item = chats.find((row) => row.chat_uuid === values[0] && row.user_account_uuid === values[1] && row.bot_status === "active");
            return item ? { chat_uuid:item.chat_uuid, bot_uuid:item.bot_uuid, bot_user_id:item.bot_user_id } : null;
          }
          if (sql.includes("FROM bot_messages") && sql.includes("client_message_id = ?")) {
            const senderKind = sql.includes("sender_kind = 'bot'") ? "bot" : "user";
            return messages.find((row) => row.chat_uuid === values[0] &&
              row.sender_kind === senderKind && row.client_message_id === values[1]) ?? null;
          }
          return null;
        },
        async all() {
          if (sql.includes("FROM managed_bots") && sql.includes("WHERE status = 'active'")) return { results: bots.filter(b=>b.status==="active" && b.visibility==="public" && b.catalog_published===1).map(b=>({bot_id:b.bot_id,bot_username:b.bot_username,display_name:b.display_name,description:b.description,commands_json:"[]",permissions_json:b.permissions_json})) };
          if (sql.includes("FROM bot_chats chat") && sql.includes("chat.user_account_uuid = ?")) return { results: chats.filter(c=>c.user_account_uuid===values[0]) };
          if (sql.includes("FROM bot_messages message")) return { results: updates.filter(u=>u.bot_uuid===values[0] && !u.bot_acknowledged_at).map(u=>({update_id:u.message_uuid,chat_id:u.chat_uuid,user_id:u.user_id,text:u.text,created_at:u.created_at})) };
          if (sql.includes("FROM bot_messages") && sql.includes("WHERE chat_uuid = ?")) return { results: messages.filter(m=>m.chat_uuid===values[0]).sort((a,b)=>a.created_at-b.created_at) };
          return { results: [] };
        },
        async run() {
          if (sql.includes("INSERT INTO auth_rate_limits")) {
            const key = values.slice(0,3).join(":");
            const [hash, action, time, max] = values;
            const key2=[hash,action,time].join(":");
            const current=rateLimits.get(key2)??0;
            if(current>=max) return {success:true,meta:{changes:0}};
            rateLimits.set(key2,current+1);
            return {success:true,meta:{changes:1}};
          }
          if (sql.includes("INSERT INTO bot_chats")) {
            if(chats.some(c=>c.bot_uuid===values[1]&&c.user_account_uuid===values[2])) return {success:true,meta:{changes:0}};
            const bot=bots.find(b=>b.bot_uuid===values[6]&&b.status==="active" &&
              (b.visibility==="public" || b.created_by_account_uuid===values[7]));
            if(!bot) return {success:true,meta:{changes:0}};
            chats.push({chat_uuid:values[0],bot_uuid:values[1],user_account_uuid:values[2],bot_user_id:values[3],created_at:values[4],last_message_at:values[5],bot_id:bot.bot_id,bot_name:bot.display_name,bot_description:bot.description,bot_status:bot.status});
            return {success:true,meta:{changes:1}};
          }
          if (sql.includes("INSERT INTO bot_messages")) {
            const isStartMessage = sql.includes("'/start'");
            const [id, chat, clientId, insertedText, insertedAt] = values;
            const text = isStartMessage ? "/start" : insertedText;
            const created = isStartMessage ? insertedText : insertedAt;
            const kind = sql.includes("'bot'") ? "bot" : "user";
            if (messages.some((item) => item.chat_uuid === chat &&
                item.sender_kind === kind && item.client_message_id === clientId)) {
              return {success:true,meta:{changes:0}};
            }
            const message={message_uuid:id,chat_uuid:chat,sender_kind:kind,client_message_id:clientId,text,created_at:created,bot_acknowledged_at:null};
            messages.push(message);
            if(kind==="user") updates.push({...message,bot_uuid:chats.find(c=>c.chat_uuid===chat)?.bot_uuid,user_id:chats.find(c=>c.chat_uuid===chat)?.bot_user_id});
            return {success:true,meta:{changes:1}};
          }
          if (sql.includes("UPDATE bot_messages")) {
            let changed=0;
            for(const msg of messages) {
              if(msg.message_uuid===values[1] && msg.sender_kind==="user" &&
                msg.bot_acknowledged_at===null &&
                chats.find(c=>c.chat_uuid===msg.chat_uuid)?.bot_uuid===values[2]) {
                msg.bot_acknowledged_at=values[0];
                changed=1;
              }
            }
            return {success:true,meta:{changes:changed}};
          }
          if (sql.includes("UPDATE bot_chats")) {
            const chat=chats.find(c=>c.chat_uuid===values[1]); if(chat) chat.last_message_at=values[0];
            return {success:true,meta:{changes:1}};
          }
          return {success:true,meta:{changes:1}};
        },
      };
      return statement;
    },
    async batch(statements) { const result=[]; for(const item of statements) result.push(await item.run()); return result; },
  };

  bots[0].token_digest = null;
  const env = {
    DB,
    async _setDigest(digest) { bots[0].token_digest = digest; },
    get counts() { return { accountLookups, chats:chats.length, messages:messages.length, updates:updates.length }; },
  };
  return env;
}

test("user bot APIs require authenticated same-origin user sessions", async () => {
  const env=makeEnv();
  let response=await handleBotRequest(makeRequest("/api/v1/bots"),new URL(ORIGIN+"/api/v1/bots"),env);
  assert.equal(response?.status,401);
  response=await handleBotRequest(new Request("https://sky.example/api/v1/bots",{headers:{Origin:"https://evil.example",Cookie:USER_COOKIE}}),new URL(ORIGIN+"/api/v1/bots"),env);
  assert.equal(response?.status,403);
});

test("bot API requires valid token and explicit permission", async () => {
  const env=makeEnv();
  let response=await handleBotRequest(makeRequest("/api/v1/bot-api/updates"),new URL(ORIGIN+"/api/v1/bot-api/updates"),env);
  assert.equal(response?.status,401);
  const denied=makeEnv({permissions:["messages:send"]});
  await denied._setDigest(await sha256Base64Url(BOT_TOKEN));
  response=await handleBotRequest(makeRequest("/api/v1/bot-api/updates","GET",{bot:true}),new URL(ORIGIN+"/api/v1/bot-api/updates"),denied);
  assert.equal(response?.status,403);
});

test("a bot without messages:send permission cannot be started", async () => {
  const env = makeEnv({ permissions: ["messages:read"] });
  const start = makeRequest("/api/v1/bots/skybot_abcdef123456/start", "POST", { user: true, body: {} });
  const response = await handleBotRequest(start, new URL(start.url), env);
  assert.equal(response?.status, 409);
  assert.equal((await response.json()).error, "bot_not_ready");
});

test("the public bot directory hides bots that cannot both receive and reply", async () => {
  const env = makeEnv({ permissions: ["messages:read"] });
  const req = makeRequest("/api/v1/bots", "GET", { user: true });
  const response = await handleBotRequest(req, new URL(req.url), env);
  assert.equal(response?.status, 200);
  assert.deepEqual((await response.json()).bots, []);
});

test("a bot without messages:read permission cannot be started", async () => {
  const env = makeEnv({ permissions: ["messages:send"] });
  const start = makeRequest("/api/v1/bots/skybot_abcdef123456/start", "POST", { user: true, body: {} });
  const response = await handleBotRequest(start, new URL(start.url), env);
  assert.equal(response?.status, 409);
  assert.equal((await response.json()).error, "bot_not_ready");
});

test("a user starts a bot chat; the bot receives only the explicitly sent /start and user messages", async () => {
  const env=makeEnv();
  await env._setDigest(await sha256Base64Url(BOT_TOKEN));
  const start=makeRequest("/api/v1/bots/skybot_abcdef123456/start","POST",{user:true,body:{}});
  const response=await handleBotRequest(start,new URL(start.url),env);
  assert.equal(response?.status,201);
  const payload=await response.json();
  assert.equal(payload.chat.bot_name,"SKY Helper");
  assert.equal(env.counts.chats,1);
  assert.equal(env.counts.updates,1);

  const chatSend=makeRequest("/api/v1/bot-chats/"+payload.chat.chat_uuid+"/messages","POST",{user:true,body:{text:"Hello",clientMessageId:"client-msg-0001"}});
  const sent=await handleBotRequest(chatSend,new URL(chatSend.url),env);
  assert.equal(sent?.status,201);
  assert.equal(env.counts.updates,2);
  const retryRequest=makeRequest("/api/v1/bot-chats/"+payload.chat.chat_uuid+"/messages","POST",{user:true,body:{text:"Hello",clientMessageId:"client-msg-0001"}});
  const retry=await handleBotRequest(retryRequest,new URL(retryRequest.url),env);
  assert.equal(retry?.status,200);
  assert.equal((await retry.json()).duplicate,true);
  assert.equal(env.counts.updates,2);
});

test("bot polls pending updates, acknowledges them and sends a reply", async () => {
  const env=makeEnv();
  await env._setDigest(await sha256Base64Url(BOT_TOKEN));
  const start=makeRequest("/api/v1/bots/skybot_abcdef123456/start","POST",{user:true,body:{}});
  const started=await handleBotRequest(start,new URL(start.url),env);
  const chat=await started.json();

  const poll=makeRequest("/api/v1/bot-api/updates?limit=10","GET",{bot:true});
  const updates=await handleBotRequest(poll,new URL(poll.url),env);
  assert.equal(updates?.status,200);
  const updateBody=await updates.json();
  assert.equal(updateBody.updates.length,1);
  assert.equal(updateBody.updates[0].message.text,"/start");

  const ack=makeRequest("/api/v1/bot-api/updates/ack","POST",{bot:true,body:{updateIds:[updateBody.updates[0].updateId]}});
  const acked=await handleBotRequest(ack,new URL(ack.url),env);
  assert.equal(acked?.status,200);
  const ackAgainRequest=makeRequest("/api/v1/bot-api/updates/ack","POST",{bot:true,body:{updateIds:[updateBody.updates[0].updateId]}});
  const ackAgain=await handleBotRequest(ackAgainRequest,new URL(ackAgainRequest.url),env);
  assert.equal(ackAgain?.status,200);
  assert.equal((await ackAgain.json()).acknowledged,0);

  const reply=makeRequest("/api/v1/bot-api/messages","POST",{bot:true,body:{chatId:chat.chat.chat_uuid,text:"Hello from bot",clientMessageId:"bot-reply-0001"}});
  const replied=await handleBotRequest(reply,new URL(reply.url),env);
  assert.equal(replied?.status,201);
  const retryReplyRequest=makeRequest("/api/v1/bot-api/messages","POST",{bot:true,body:{chatId:chat.chat.chat_uuid,text:"Hello from bot",clientMessageId:"bot-reply-0001"}});
  const retryReply=await handleBotRequest(retryReplyRequest,new URL(retryReplyRequest.url),env);
  assert.equal(retryReply?.status,200);
  assert.equal((await retryReply.json()).duplicate,true);

  const history=makeRequest("/api/v1/bot-chats/"+chat.chat.chat_uuid+"/messages","GET",{user:true});
  const messages=await handleBotRequest(history,new URL(history.url),env);
  assert.equal(messages?.status,200);
  const historyBody=await messages.json();
  assert.ok(historyBody.messages.some(m=>m.sender==="bot"&&m.text==="Hello from bot"));
});


function makeOwnerEnv() {
  const bots = [];
  const limits = new Map();
  const DB = {
    prepare(sql) {
      let values = [];
      const statement = {
        bind(...args) { values = args; return statement; },
        async first() {
          if (sql.includes("FROM sessions s INNER JOIN accounts a")) {
            return {
              account_uuid: USER_UUID,
              public_id: "123456789",
              display_name: "Member",
              role: "user",
              device_uuid: null,
            };
          }
          if (sql.includes("FROM managed_bots") && sql.includes("bot_username = ?")) {
            return bots.find((bot) => bot.bot_username === values[0]) ?? null;
          }
          if (sql.includes("FROM managed_bots") &&
              sql.includes("bot_uuid = ?") && sql.includes("created_by_account_uuid = ?")) {
            return bots.find((bot) => bot.bot_uuid === values[0] &&
              bot.created_by_account_uuid === values[1]) ?? null;
          }
          if (sql.includes("FROM managed_bots") && sql.includes("token_digest = ?")) {
            return bots.find((bot) => bot.token_digest === values[0] && bot.status === "active") ?? null;
          }
          return null;
        },
        async all() {
          if (sql.includes("FROM managed_bots") && sql.includes("created_by_account_uuid = ?")) {
            return { results: bots.filter((bot) => bot.created_by_account_uuid === values[0]).map((bot) => ({
              bot_uuid: bot.bot_uuid, bot_id: bot.bot_id, bot_username: bot.bot_username,
              display_name: bot.display_name, description: bot.description, status: bot.status,
              commands_json: bot.commands_json, rate_limit_per_minute: bot.rate_limit_per_minute,
              visibility: bot.visibility,
              created_at: bot.created_at, updated_at: bot.updated_at,
            })) };
          }
          if (sql.includes("FROM managed_bots") && sql.includes("WHERE status = 'active'")) {
            return { results: bots.filter((bot) =>
              bot.status === "active" && bot.visibility === "public" && bot.catalog_published === 1,
            ).map((bot) => ({
              bot_id: bot.bot_id, bot_username: bot.bot_username, display_name: bot.display_name,
              description: bot.description, commands_json: bot.commands_json,
              permissions_json: bot.permissions_json,
            })) };
          }
          if (sql.includes("FROM bot_messages message")) return { results: [] };
          return { results: [] };
        },
        async run() {
          if (sql.includes("INSERT INTO auth_rate_limits")) {
            let hash, action, windowStart, maximum;
            if (sql.includes("'create-bot'")) {
              [hash, windowStart, maximum] = values;
              action = "create-bot";
            } else {
              [hash, action, windowStart, maximum] = values;
            }
            const key = [hash, action, windowStart].join(":");
            const current = limits.get(key) ?? 0;
            if (current >= maximum) return { success: true, meta: { changes: 0 } };
            limits.set(key, current + 1);
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes("INSERT INTO managed_bots")) {
            const [bot_uuid, bot_id, bot_username, display_name, description, visibility, token_digest,
              commands_json, permissions_json, created_by_account_uuid, created_at, updated_at] = values;
            if (bots.some((bot) => bot.bot_username === bot_username)) {
              throw new Error("unique username");
            }
            bots.push({
              bot_uuid, bot_id, bot_username, display_name, description, status: "active",
              visibility, catalog_published: 0,
              token_digest, commands_json, permissions_json, rate_limit_per_minute: 30,
              created_by_account_uuid, created_at, updated_at,
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE managed_bots SET") && sql.includes("visibility = ?")) {
            const botUuid = values[values.length - 2];
            const accountUuid = values[values.length - 1];
            const bot = bots.find((item) => item.bot_uuid === botUuid && item.created_by_account_uuid === accountUuid);
            if (!bot) return { success: true, meta: { changes: 0 } };
            bot.visibility = values[0];
            if (sql.includes("catalog_published = 0")) bot.catalog_published = 0;
            bot.updated_at = values[values.length - 3];
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE managed_bots SET token_digest = ?")) {
            const bot = bots.find((item) => item.bot_uuid === values[2] &&
              item.created_by_account_uuid === values[3]);
            if (!bot) return { success: true, meta: { changes: 0 } };
            bot.token_digest = values[0];
            bot.updated_at = values[1];
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 1 } };
        },
      };
      return statement;
    },
  };
  return { DB, bots };
}

function makeOwnerRequest(path, method = "GET", body) {
  return new Request(ORIGIN + path, {
    method,
    headers: {
      Origin: ORIGIN,
      Cookie: USER_COOKIE,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function makeBotTokenRequest(path, token) {
  return new Request(ORIGIN + path, {
    headers: { Authorization: "Bearer " + token },
  });
}

test("BotFather creates private bots by default; public bots enter the catalog only after moderation", async () => {
  const env = makeOwnerEnv();
  const create = makeOwnerRequest("/api/v1/my-bots", "POST", {
    name: "My Helper",
    username: "my_helper_bot",
    description: "Test bot",
    commands: ["start", "help"],
  });
  const response = await handleBotRequest(create, new URL(create.url), env);
  assert.equal(response?.status, 201);
  const payload = await response.json();
  assert.equal(payload.bot.username, "my_helper_bot");
  assert.equal(payload.bot.status, "active");
  assert.equal(payload.bot.visibility, "private");
  assert.equal(payload.bot.commands.length, 2);
  assert.equal(typeof payload.token, "string");
  assert.equal(payload.token.length, 43);
  assert.equal(env.bots.length, 1);
  assert.notEqual(env.bots[0].token_digest, payload.token);
  assert.equal(env.bots[0].created_by_account_uuid, USER_UUID);
  assert.equal(env.bots[0].catalog_published, 0);

  const mine = makeOwnerRequest("/api/v1/my-bots");
  const mineResponse = await handleBotRequest(mine, new URL(mine.url), env);
  assert.equal(mineResponse?.status, 200);
  assert.equal((await mineResponse.json()).bots[0].visibility, "private");

  const directory = makeOwnerRequest("/api/v1/bots");
  const directoryResponse = await handleBotRequest(directory, new URL(directory.url), env);
  assert.equal(directoryResponse?.status, 200);
  assert.deepEqual((await directoryResponse.json()).bots, []);

  const setPublic = makeOwnerRequest("/api/v1/my-bots/" + payload.bot.id, "PATCH", { visibility: "public" });
  const changed = await handleBotRequest(setPublic, new URL(setPublic.url), env);
  assert.equal(changed?.status, 200);
  assert.deepEqual((await changed.json()).changed, ["visibility"]);
  assert.equal(env.bots[0].visibility, "public");
  assert.equal(env.bots[0].catalog_published, 0);

  const stillHidden = makeOwnerRequest("/api/v1/bots");
  const stillHiddenResponse = await handleBotRequest(stillHidden, new URL(stillHidden.url), env);
  assert.deepEqual((await stillHiddenResponse.json()).bots, []);

  // This flag is only writable through the administrator console endpoint.
  env.bots[0].catalog_published = 1;
  const published = makeOwnerRequest("/api/v1/bots");
  const publishedResponse = await handleBotRequest(published, new URL(published.url), env);
  assert.equal((await publishedResponse.json()).bots[0].username, "my_helper_bot");

  const makePrivate = makeOwnerRequest("/api/v1/my-bots/" + payload.bot.id, "PATCH", { visibility: "private" });
  const privatized = await handleBotRequest(makePrivate, new URL(makePrivate.url), env);
  assert.equal(privatized?.status, 200);
  assert.equal(env.bots[0].catalog_published, 0);
});

test("rotating a bot token invalidates the previous token immediately", async () => {
  const env = makeOwnerEnv();
  const create = makeOwnerRequest("/api/v1/my-bots", "POST", {
    name: "Token Test",
    username: "token_test_bot",
  });
  const created = await handleBotRequest(create, new URL(create.url), env);
  const payload = await created.json();
  const oldToken = payload.token;

  const oldPoll = makeBotTokenRequest("/api/v1/bot-api/updates", oldToken);
  const before = await handleBotRequest(oldPoll, new URL(oldPoll.url), env);
  assert.equal(before?.status, 200);

  const rotate = makeOwnerRequest(
    "/api/v1/my-bots/" + payload.bot.id + "/token/rotate",
    "POST",
    {},
  );
  const rotated = await handleBotRequest(rotate, new URL(rotate.url), env);
  assert.equal(rotated?.status, 200);
  const newToken = (await rotated.json()).token;
  assert.notEqual(newToken, oldToken);

  const oldAgain = makeBotTokenRequest("/api/v1/bot-api/updates", oldToken);
  const rejected = await handleBotRequest(oldAgain, new URL(oldAgain.url), env);
  assert.equal(rejected?.status, 401);

  const newPoll = makeBotTokenRequest("/api/v1/bot-api/updates", newToken);
  const accepted = await handleBotRequest(newPoll, new URL(newPoll.url), env);
  assert.equal(accepted?.status, 200);
});

test("bot usernames are unique and validated", async () => {
  const env = makeOwnerEnv();
  const bad = makeOwnerRequest("/api/v1/my-bots", "POST", {
    name: "Invalid",
    username: "not-valid",
  });
  const badResponse = await handleBotRequest(bad, new URL(bad.url), env);
  assert.equal(badResponse?.status, 400);

  const first = makeOwnerRequest("/api/v1/my-bots", "POST", {
    name: "First",
    username: "unique_bot",
  });
  assert.equal((await handleBotRequest(first, new URL(first.url), env))?.status, 201);

  const duplicate = makeOwnerRequest("/api/v1/my-bots", "POST", {
    name: "Second",
    username: "unique_bot",
  });
  const duplicateResponse = await handleBotRequest(duplicate, new URL(duplicate.url), env);
  assert.equal(duplicateResponse?.status, 409);
});
