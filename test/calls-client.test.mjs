import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("the chat exposes audio and video calls only on direct chats", async () => {
  const source = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  assert.match(source, /id="conversation-audio-call"[^>]*aria-label="Голосовой звонок"/);
  assert.match(source, /id="conversation-video-call"[^>]*aria-label="Видеозвонок"/);
  assert.match(source, /conversationHeaderActions\.hidden = conversation\.kind === "group"/);
  assert.match(source, /value\.type\.startsWith\("call\."\)/);
  assert.match(source, /\/api\/v1\/calls\/ice-servers/);
});

test("the WebRTC controller loads TURN settings and handles ICE state changes", async () => {
  const source = await readFile(new URL("../src/client/calls.ts", import.meta.url), "utf8");
  assert.match(source, /navigator\.mediaDevices\.getUserMedia/);
  assert.match(source, /new RTCPeerConnection/);
  assert.match(source, /createOffer\(\)/);
  assert.match(source, /createAnswer\(\)/);
  assert.match(source, /setRemoteDescription/);
  assert.match(source, /addIceCandidate/);
  assert.match(source, /iceConnectionState/);
    assert.match(source, /type === "call\.accepted"[\s\S]*?renderActions\("active"/);
  assert.match(source, /connection_timeout/);
  assert.match(source, /type: "call\.connected"/);
  assert.match(source, /track\.stop\(\)/);
});

test("the call screen is full-screen and exposes reachable controls", async () => {
  const source = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  const styles = await readFile(new URL("../src/client/styles.css", import.meta.url), "utf8");
  const controller = await readFile(new URL("../src/client/calls.ts", import.meta.url), "utf8");
  assert.match(source, /id="sky-call-avatar"/);
  assert.match(source, /id="sky-call-duration"/);
  assert.match(source, /id="sky-call-speaker"/);
  assert.match(source, /id="sky-call-switch-camera"/);
  assert.match(source, /id="sky-call-minimize"/);
  assert.match(source, /id="sky-call-mini-open"/);
  assert.match(source, /id="sky-call-mini-end"/);
  assert.match(source, /id="sky-call-footer-note"/);
  assert.match(source, /id="sky-call-diagnostics"/);
  assert.match(source, /id="sky-call-diagnostics-log"/);
  assert.match(source, /id="sky-call-diagnostics-copy"/);
  assert.match(controller, /onicecandidateerror/);
  assert.match(controller, /noteMissingRelayCandidate/);
  assert.match(controller, /private probeTurnRelay/);
  assert.match(controller, /iceTransportPolicy:\s*"relay"/);
  assert.match(controller, /relayProbeStartTimer/);
  assert.match(controller, /8_000/);
  assert.match(controller, /Отдельная TURN-проверка/);
  assert.ok(controller.includes("TURN/TCP отклонён браузером"));
  assert.ok(controller.includes("transport=(udp|tcp)"));
  assert.match(controller, /Проверяем TURN по отдельности/);
  assert.match(controller, /transport: "udp"/);
  assert.match(controller, /transport: "tcp"/);
  assert.match(controller, /TURN\/TCP отклонён браузером/);
  assert.match(controller, /UDP: " \+ udp \+ "; TCP: " \+ tcp/);
  assert.match(controller, /remoteIceCandidateTypes/);
  assert.match(controller, /copyDiagnostics/);
  assert.match(controller, /TURN не выдал relay-адрес браузеру/);
  assert.match(controller, /Подключаем аудиосвязь/);
  assert.match(controller, /call\.media === "audio"\s*\? "Подготавливаем микрофон/);
  assert.match(controller, /private async switchCamera/);
  assert.match(controller, /private minimize\(\)/);
  assert.match(controller, /call\.iceCandidateTypes\.add/);
  assert.match(styles, /\.sky-call-dialog\s*\{[\s\S]*?inset: 0/);
  assert.match(styles, /\.sky-call-control-icon/);
  assert.match(styles, /\.sky-call-mini\s*\{/);
});
