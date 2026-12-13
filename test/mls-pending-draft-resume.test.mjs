import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const main = readFileSync(new URL("../src/client/main.ts", import.meta.url), "utf8");

test("a draft saved during Welcome acceptance is retried after the current send action unlocks", () => {
  assert.match(main, /schedulePendingMlsDraftAutoResume\(conversationId\);[\s\S]{0,220}return;/);
  assert.match(main, /\.finally\(\(\) => \{\s*mlsMessageActionInFlight = false;\s*const conversationId = activeConversationId;\s*if \(conversationId\) schedulePendingMlsDraftAutoResume/);
});

test("pending drafts auto-resume only after the same conversation is joined and no MLS work is active", () => {
  const start = main.indexOf("function schedulePendingMlsDraftAutoResume(");
  const end = main.indexOf("\nfunction triggerMlsMessageSend", start);
  assert.ok(start >= 0 && end > start);
  const resume = main.slice(start, end);
  assert.match(resume, /activeConversationId !== conversationId/);
  assert.match(resume, /!activeMlsJoined/);
  assert.match(resume, /pendingMlsDraftSendConversationId !== conversationId/);
  assert.match(resume, /isMlsSendBusy\(conversationId\)/);
  assert.match(resume, /isMlsInvitationBusy\(conversationId\)/);
  assert.match(resume, /mlsSyncInFlight\.has\(conversationId\)/);
  assert.match(resume, /mlsMessageForm\.requestSubmit\(\)/);
  assert.match(resume, /pendingMlsDraftSendConversationId = null/);
});


test("send-action in-flight state is isolated per conversation", () => {
  assert.match(main, /const mlsMessageActionInFlight = new Set<string>\(\)/);
  assert.match(main, /mlsMessageActionInFlight\.has\(conversationId\)/);
  assert.match(main, /mlsMessageActionInFlight\.add\(conversationId\)/);
  assert.match(main, /mlsMessageActionInFlight\.delete\(conversationId\)/);
  assert.doesNotMatch(main, /(?:let|var) mlsMessageActionInFlight = (?:true|false)/);
});


test("finishing an old conversation send cannot clear the newly active composer", () => {
  const start = main.indexOf("async function sendMlsMessageFromComposer(): Promise<void> {");
  const end = main.indexOf("\nasync function openConversation", start);
  assert.ok(start >= 0 && end > start);
  const send = main.slice(start, end);
  assert.match(send, /if \(pendingMlsDraftSendConversationId === conversationId\)\s*\{\s*pendingMlsDraftSendConversationId = null/);
  assert.match(send, /if \(activeConversationId === conversationId\) \{\s*if \(mlsMessageInput\.value === submissionText\) mlsMessageInput\.value = ""/);
  assert.match(send, /if \(activeConversationId === conversationId\) \{\s*if \(mlsMessageInput\.value === submissionText\) mlsMessageInput\.value = ""/);
});
