import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("cloud chat composer uses server-encrypted messages without an MLS handshake", async () => {
  const source = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  const styles = await readFile(new URL("../src/client/styles.css", import.meta.url), "utf8");
  assert.match(styles, /#mls-setup-panel,\s*#mls-setup-status\s*\{\s*display: none !important;\s*\}/);
  assert.ok(source.includes('class="form-message visually-hidden" id="mls-message-status"'),
    "routine send/delivery status must not render as a white strip");
  assert.match(styles, /#mls-message-status:not\(\.show-error\)[\s\S]*?clip: rect\(0, 0, 0, 0\) !important;/);
  assert.match(styles, /#mls-message-status\.show-error\s*\{[\s\S]*?background: transparent !important;/);
  assert.doesNotMatch(styles, /#mls-setup-panel,[\s\S]{0,100}#mls-message-status\s*\{/);
  assert.match(source, /function sendCloudMessageFromComposer\(\): Promise<void>/);
  assert.match(source, /encryptCloudMessage\(/);
  assert.match(source, /messagingApi\.messageEncryptionConfig\(\)/);
  assert.match(source, /messagingApi\.sendEncryptedMessage\(/);
  assert.match(source, /async function refreshCloudMessages\(conversationId: string\)/);
  assert.match(source, /await refreshCloudMessages\(conversation\.conversation_uuid\)/);
  assert.match(source, /function updateMlsComposerAvailability\(joined: boolean\)[\s\S]*?const canCompose = Boolean\(activeConversation\)/);
  assert.doesNotMatch(source, /ОЖИДАНИЕ MLS_DIRECT_DEVICE_WELCOME/);
  const openStart = source.indexOf("async function openConversation(");
  const openEnd = source.indexOf("document.addEventListener", openStart);
  const openBlock = source.slice(openStart, openEnd);
  assert.ok(openStart >= 0 && openEnd > openStart, "openConversation block must be present");
  assert.match(openBlock, /await refreshCloudMessages\(conversation\.conversation_uuid\)/);
  assert.match(openBlock, /mlsVoiceRecordButton\) mlsVoiceRecordButton\.disabled = cloudMessageActionInFlight/,
    "the microphone button must be re-enabled whenever a chat is opened");
  assert.doesNotMatch(openBlock, /runAutomaticMlsConversationSetup/);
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


test("conversation history loads older pages at the top without moving the reader", async () => {
  const source = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  const styles = await readFile(new URL("../src/client/styles.css", import.meta.url), "utf8");
  const api = await readFile(new URL("../src/client/messaging-api.ts", import.meta.url), "utf8");

  assert.match(source, /messageHistory\?\.addEventListener\("scroll"/);
  assert.match(source, /shouldLoadOlderConversationMessages\(/);
  assert.match(source, /messagingApi\.messages\(\s*conversationId,\s*cursor,\s*CONVERSATION_HISTORY_PAGE_SIZE,?\s*\)/);
  assert.match(source, /mergeConversationMessagePages\(cloudMessageHistoryRows, olderRows\)/);
  assert.match(source, /restoreMessageScrollTopAfterPrepend\(/);
  assert.match(source, /resetCloudMessageHistory\(null\)/);
  assert.match(api, /async messages\(conversationId: string, before\?: number, limit = 100\)/);
  assert.match(styles, /\.conversation-preview\s*\{[^}]*height: 100%/s);
  assert.match(styles, /#message-history\s*\{[^}]*flex: 1 1 0%[^}]*height: 0;[^}]*overflow-y: auto;/s);
});

test("web voice recording stops into a seekable preview instead of sending automatically", async () => {
  const source = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  const historyView = await readFile(new URL("../src/client/mls-history-view.ts", import.meta.url), "utf8");
  const player = await readFile(new URL("../src/client/voice-audio-player.ts", import.meta.url), "utf8");
  const styles = await readFile(new URL("../src/client/styles.css", import.meta.url), "utf8");
  assert.ok(source.includes('id="mls-voice-preview"'));
  assert.ok(source.includes('source: preview.objectUrl'));
  assert.match(source, /function renderVoicePreviewUi\(\): void[\s\S]*?createVoiceAudioPlayer\(/);
  assert.ok(historyView.includes("createVoiceAudioPlayer({"));
  assert.ok(historyView.includes('message.voiceUnavailable'));
  assert.ok(historyView.includes('"Голосовое сообщение недоступно"'));
  assert.ok(historyView.includes('contentType: message.voiceContentType'));
  assert.match(source, /resolveVoiceMessageDisplayState\(body, row\)/);
  assert.match(source, /message: encoder\.encode\(voiceDisplay \? "" : body\)/);
  assert.match(player, /fetch\(options\.source/);
  assert.match(player, /response\.arrayBuffer\(\)/);
  assert.match(player, /audio\.preload = isRemoteVoice \? "none"/);
  assert.ok(historyView.includes('item.classList.add("has-voice-message")'));
  assert.ok(historyView.includes('player.classList.add("voice-message-player")'));
  assert.ok(historyView.includes("item.append(player, meta)"));
  assert.doesNotMatch(historyView, /voice\.append\(label, player\)/);
  assert.match(source, /mlsMessageForm\.classList\.toggle\("has-voice-preview", hasPreview\)/);
  assert.match(styles, /\.message-placeholder\.message-bubble\.has-voice-message\s*\{[\s\S]*?width: min\(76%, 560px\)/);
  assert.match(styles, /\.message-placeholder\.message-bubble\.has-voice-message\s*>\s*\.voice-message-player\s*\{[\s\S]*?width: 100%/);
  assert.match(styles, /#mls-message-form\.has-voice-preview\s*\{[\s\S]*?grid-template-columns: minmax\(0, 1fr\) auto/);
  assert.match(styles, /#mls-message-form\.has-voice-preview \.mls-voice-action\.is-preview\s*\{[\s\S]*?place-items: center/);
  assert.match(styles, /\.mls-voice-delete-icon::before[\s\S]*?transform: rotate\(45deg\)/);
  assert.match(styles, /\.mls-voice-delete-icon::after[\s\S]*?transform: rotate\(-45deg\)/);
  assert.match(player, /window\.requestAnimationFrame\(animatePlaybackProgress\)/);
  assert.match(player, /window\.cancelAnimationFrame\(playbackAnimationFrame\)/);
  assert.match(player, /audio\.addEventListener\("play",[\s\S]*?startPlaybackAnimation\(\)/);
  assert.match(player, /audio\.addEventListener\("pause",[\s\S]*?stopPlaybackAnimation\(\)/);
  assert.match(player, /audio\.addEventListener\("ended",[\s\S]*?stopPlaybackAnimation\(\)/);
  assert.ok(player.includes('"sky-voice-icon-play"'));
  assert.ok(player.includes('"sky-voice-icon-pause"'));
  assert.ok(player.includes('playButton.append(playIcon, pauseIcon)'));
  assert.match(player, /pauseBarLeft\.setAttribute\("width", "4\.8"\)/);
  assert.match(player, /pauseBarRight\.setAttribute\("width", "4\.8"\)/);
  assert.match(player, /audio\.paused \? "Воспроизвести голосовое сообщение" : "Приостановить голосовое сообщение"/);
  assert.match(styles, /\.sky-voice-audio\.is-playing \.sky-voice-play \.sky-voice-icon-pause\s*\{\s*display: block/);
  assert.match(styles, /\.sky-voice-audio\.is-playing \.sky-voice-play \.sky-voice-icon-play\s*\{\s*display: none/);
  assert.match(player, /track\.setAttribute\("role", "slider"\)/);
  assert.match(player, /track\.addEventListener\("pointerdown"/);
  assert.match(player, /track\.addEventListener\("pointermove"/);
  assert.match(player, /track\.addEventListener\("pointerup"/);
  assert.match(player, /track\.addEventListener\("keydown"/);
  assert.match(player, /audio\.currentTime = voiceAudioSeekTime\(boundedProgress, duration\)/);
  assert.match(player, /aria-valuetext/);
  assert.doesNotMatch(player, /createElement\("input"\)[\s\S]{0,80}type = "range"/);
  assert.match(source, /if \(pendingVoicePreview && pendingVoicePreview\.conversationId === activeConversationId\)[\s\S]*?sendCloudVoiceMessage\(preview\.blob/);

  const stopStart = source.indexOf('recorder.addEventListener("stop", () => {');
  const stopEnd = source.indexOf('}, { once: true });', stopStart);
  assert.ok(stopStart >= 0 && stopEnd > stopStart, "voice recorder stop handler must exist");
  const stopHandler = source.slice(stopStart, stopEnd);
  assert.match(stopHandler, /pendingVoicePreview\s*=/);
  assert.match(stopHandler, /renderVoicePreviewUi\(\)/);
  assert.doesNotMatch(stopHandler, /sendCloudVoiceMessage\(/);
});
