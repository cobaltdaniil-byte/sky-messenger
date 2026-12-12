import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("MLS setup stays invisible and automatically resumes the direct-chat handshake", async () => {
  const source = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /Готовим чат\. Сообщения появятся автоматически/);
  assert.doesNotMatch(source, /Загружаем историю…/);
  assert.doesNotMatch(source, /Повторить загрузку/);
  assert.doesNotMatch(source, /function renderMlsHistoryNotice/);

  assert.match(source, /function runAutomaticMlsConversationSetup\(conversationId: string\)/);
  assert.match(source, /await syncActiveMlsConversation\(\);[\s\S]*?await publishActiveMlsKeyPackage\(\);/);
  assert.match(source, /await refreshAvailableMlsKeyPackages\(\);/);
  assert.match(source, /function canQueueDirectConversationMessage/);
  assert.match(source, /activeConversation\?\.kind === "direct"[\s\S]*?activeInvitationRole !== null[\s\S]*?archiveAllowsDraft/);
  assert.doesNotMatch(source, /function canQueueRecoveredDirectMessage/);
  assert.match(source, /pendingMlsDraftSendConversationId = conversationId[\s\S]*?Отправим сообщение автоматически после (?:защищённого )?подключения/);
  assert.match(source, /void runAutomaticMlsConversationSetup\(activeConversation\.conversation_uuid\)/);
  assert.match(source, /Background MLS synchronization failed/);
  assert.match(source, /Background MLS invitation failed/);
  assert.match(source, /scheduleMlsConversationSyncRetry\(conversation\.conversation_uuid\)/);
  assert.match(source, /retryDueMlsConversationSyncs\(\)/);
});
