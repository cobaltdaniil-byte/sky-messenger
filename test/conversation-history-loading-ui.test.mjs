import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("MLS setup stays invisible and automatically resumes the direct-chat handshake", async () => {
  const source = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  const styles = await readFile(new URL("../src/client/styles.css", import.meta.url), "utf8");
  assert.match(styles, /#mls-setup-panel,\s*#mls-setup-status\s*\{\s*display: none !important;\s*\}/);
  assert.match(styles, /#mls-message-status:not\(:empty\)\s*\{[\s\S]*?display: block !important;/);
  assert.doesNotMatch(styles, /#mls-setup-panel,[\s\S]{0,100}#mls-message-status\s*\{/);
  assert.doesNotMatch(source, /Готовим чат\. Сообщения появятся автоматически/);
  assert.doesNotMatch(source, /Загружаем историю…/);
  assert.doesNotMatch(source, /Повторить загрузку/);
  assert.doesNotMatch(source, /function renderMlsHistoryNotice/);

  assert.match(source, /function runAutomaticMlsConversationSetup\(conversationId: string\)/);
  assert.match(source, /await syncActiveMlsConversation\(\);[\s\S]*?await publishActiveMlsKeyPackage\(\);/);
  assert.match(source, /await refreshAvailableMlsKeyPackages\(\);/);
  assert.match(source, /function canQueueDirectConversationMessage/);
  assert.match(source, /activeConversation\?\.kind === "direct"[\s\S]*?archiveAllowsDraft/);
  assert.doesNotMatch(source, /function canQueueRecoveredDirectMessage/);
  assert.match(source, /pendingMlsDraftSendConversationId = conversationId[\s\S]*?pendingMlsDraftStatus\(activeConversation\)/);
  assert.match(source, /savePendingMessageDraft/);
  assert.match(source, /loadPendingMlsDraft/);
  assert.match(source, /isMlsInvitationBusy\(conversationId\) && activeMlsJoined/);
  assert.match(source, /void runAutomaticMlsConversationSetup\(activeConversation\.conversation_uuid\)/);
  assert.match(source, /Background MLS synchronization failed/);
  assert.match(source, /Background MLS invitation failed/);
  assert.match(source, /scheduleMlsConversationSyncRetry\(conversation\.conversation_uuid\)/);
  assert.match(source, /retryDueMlsConversationSyncs\(\)/);
});


test("verified group members show a badge in the roster and beside every message author", async () => {
  const source = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  const historyView = await readFile(new URL("../src/client/mls-history-view.ts", import.meta.url), "utf8");
  const api = await readFile(new URL("../src/client/messaging-api.ts", import.meta.url), "utf8");
  const styles = await readFile(new URL("../src/client/styles.css", import.meta.url), "utf8");

  assert.ok(api.includes("is_verified?: boolean | number | string | null;"));
  assert.ok(source.includes("const groupMemberVerified = new Map<string, Map<string, boolean>>();"));
  assert.ok(source.includes("knownVerification.set(identityPublicId, verified);"));
  assert.ok(source.includes("verified: verifiedByPublicId.get(senderPublicId) === true,"));
  assert.ok(source.includes('if (Number(member.is_verified) === 1) memberName.append(createVerifiedBadge());'));
  assert.ok(historyView.includes("if (authorInfo?.verified) {"));
  assert.ok(historyView.includes('verifiedBadge.className = "verified-badge";'));
  assert.ok(historyView.includes('verifiedBadge.setAttribute("aria-label", "Подтверждённый аккаунт");'));
  assert.ok(styles.includes(".message-author .verified-badge"));
  assert.ok(styles.includes(".message-author-name"));
});
