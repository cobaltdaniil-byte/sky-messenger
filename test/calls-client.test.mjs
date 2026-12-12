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
  assert.match(source, /private async recordIceConnectionStats/);
  assert.match(source, /pc\.getStats\(\)/);
  assert.match(source, /selectedCandidatePairId/);
  assert.match(source, /relayProtocol/);
  assert.match(source, /private async finalizeIceFailure/);
  assert.match(source, /void this\.recordIceConnectionStats\(call, "disconnected"\)/);
    assert.match(source, /type === "call\.accepted"[\s\S]*?renderActions\("active"/);
  assert.match(source, /connection_timeout/);
  assert.match(source, /type: "call\.connected"/);
  assert.match(source, /track\.stop\(\)/);
});

test("Android WebView serializes remote ICE candidate updates and reports lifecycle/network transitions", async () => {
  const controller = await readFile(new URL("../src/client/calls.ts", import.meta.url), "utf8");
  assert.match(controller, /remoteIceOperations: Promise<void>/);
  assert.match(controller, /private queueRemoteIceCandidates\(/);
  assert.match(controller, /call\.remoteIceOperations\.then\(async \(\) =>/);
  assert.match(controller, /await call\.pc\.addIceCandidate\(candidate\)/);
  assert.match(controller, /await this\.queueRemoteIceCandidates\(call, pending\)/);
  assert.match(controller, /await this\.queueRemoteIceCandidates\(call, \[ice\]\)/);
  assert.match(controller, /document\.addEventListener\("visibilitychange"/);
  assert.match(controller, /window\.addEventListener\("offline"/);
  assert.match(controller, /window\.addEventListener\("online"/);
  assert.match(controller, /ICE stats types/);
  assert.match(controller, /ICE transports/);
});

test("native Android calls can isolate TURN relay routing without changing browser calls", async () => {
  const controller = await readFile(new URL("../src/client/calls.ts", import.meta.url), "utf8");
  const main = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  assert.match(controller, /iceTransportPolicy\?: RTCIceTransportPolicy/);
  assert.match(controller, /iceTransportPolicy: this\.iceTransportPolicy/);
  assert.match(controller, /ICE server URLs/);
  assert.match(main, /Capacitor\?\.getPlatform\?\.\(\)/);
  assert.match(main, /iceTransportPolicy: isSkyNativeAndroidApp \? "relay" : "all"/);
});


test("SKY Android audio routing uses the Capacitor 9 registered native plugin proxy", async () => {
  const source = await readFile(new URL("../src/client/calls.ts", import.meta.url), "utf8");
  assert.match(source, /import \{ Capacitor, registerPlugin \} from "@capacitor\/core"/);
  assert.match(source, /registerPlugin<NativeSkyAudioRoutePlugin>\("SkyAudioRoute"\)/);
  assert.match(source, /Capacitor\.getPlatform\(\) === "android" \? NativeSkyAudioRoute : null/);
  assert.doesNotMatch(source, /Capacitor\?\.Plugins\?\.SkyAudioRoute/);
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
  assert.match(source, /id="call-history-list"/);
  assert.match(source, /saveCallHistoryEntry/);
  assert.match(controller, /export interface CallHistoryEntry/);
  assert.match(controller, /onCallHistory\?: \(entry: CallHistoryEntry\) => void/);
  assert.match(controller, /call\.historySuppressed/);
  assert.match(controller, /private toggleAudioRouteMenu/);
  assert.match(controller, /private async selectAudioRoute/);
  assert.match(controller, /private toggleRemoteSound/);
  assert.match(controller, /this\.remoteAudio\.muted = this\.remoteAudioMuted/);
  assert.match(controller, /this\.audioMuteButton\.hidden = state !== "active"/);
  assert.match(controller, /selectAudioOutput/);
  assert.match(controller, /setSinkId/);
  assert.match(styles, /\.call-history-item\.is-missed/);
  assert.match(controller, /onicecandidateerror/);
  assert.match(controller, /private async recordSelectedIceRoute/);
  assert.match(controller, /selectedCandidatePairId/);
  assert.match(controller, /Выбранный ICE-маршрут/);
  assert.match(controller, /Запасной STUN\/TURN-маршрут не ответил после подключения/);
  assert.match(controller, /mediaAlreadyConnected \? "warning" : "error"/);
  assert.match(controller, /noteMissingRelayCandidate/);
  assert.match(controller, /private probeTurnRelay/);
  assert.match(controller, /iceTransportPolicy:\s*"relay"/);
  assert.match(controller, /relayProbeStartTimer/);
  assert.match(controller, /8_000/);
  assert.match(controller, /Отдельная проверка TURN/);
  assert.ok(controller.includes("TURN/TCP отклонён браузером"));
  assert.ok(controller.includes("transport=(udp|tcp)"));
  assert.match(controller, /Проверяем TURN по отдельности/);
  assert.match(controller, /\["udp", "tcp"\] as const/);
  assert.match(controller, /private detachedRelayProbeCall: ActiveCall \| null = null/);
  assert.match(controller, /private cancelDetachedRelayProbe\(\): void/);
  assert.match(controller, /const preserveRelayProbe = Boolean\(call\?\.relayProbeStarted && call\.relayProbeConnection\)/);
  assert.match(controller, /call\.relayProbeDetached = true/);
  assert.match(controller, /call\.relayProbeDetached && this\.detachedRelayProbeCall === call/);
  assert.match(controller, /диагностическая проверка UDP\/TCP продолжает работу/);
  assert.match(controller, /TURN\/TCP отклонён браузером/);
  assert.ok(controller.includes("UDP (") && controller.includes("TCP ("));
  assert.match(controller, /const transportLabel = transport\.toUpperCase\(\) \+ ":" \+ port/);
  assert.match(controller, /TURN\/" \+ transportLabel/);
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


test("failed WebRTC calls capture ICE candidate pairs and transport counters before closing", async () => {
  const controller = await readFile(new URL("../src/client/calls.ts", import.meta.url), "utf8");
  assert.match(controller, /candidate-pair/);
  assert.match(controller, /localCandidateId/);
  assert.match(controller, /remoteCandidateId/);
  assert.match(controller, /requestsSent/);
  assert.match(controller, /responsesReceived/);
  assert.match(controller, /currentRoundTripTime/);
  assert.match(controller, /bytesReceived/);
  assert.match(controller, /ICE-пара/);
  assert.match(controller, /await this\.recordIceConnectionStats\(call, "failure"\)/);
  assert.match(controller, /await call\.iceFailurePromise/);
  assert.ok(controller.includes("turnServerPort"));
  assert.ok(controller.includes('historyStatus: CallHistoryStatus = call.connectedAt !== null ? "completed" : "failed"'));
  assert.doesNotMatch(controller, /candidate\.address/);
});

test("secondary TURN probe timeouts after connection are reported as non-fatal warnings", async () => {
  const source = await readFile(new URL("../src/client/calls.ts", import.meta.url), "utf8");
  assert.match(source, /const primaryCallConnected = this\.call === call && call\.connectedAt !== null/);
  assert.match(source, /primaryCallConnected \? "warning" : "error"/);
  assert.match(source, /Запасной TURN\/["] \+ transportLabel \+ " не ответил/);
  assert.match(source, /Основной звонок уже подключён и продолжает работать/);
});

test("calls request mobile communication audio mode and verify microphone noise processing", async () => {
  const source = await readFile(new URL("../src/client/calls.ts", import.meta.url), "utf8");
  assert.match(source, /audioSession\.type = active \? "play-and-record" : "auto"/);
  assert.match(source, /this\.configureAudioSession\(true\)/);
  assert.match(source, /this\.configureAudioSession\(false\)/);
  assert.match(source, /getSupportedConstraints\(\)/);
  assert.match(source, /audio\.echoCancellation = \{ ideal: true \}/);
  assert.match(source, /audio\.noiseSuppression = \{ ideal: true \}/);
  assert.match(source, /audio\.autoGainControl = \{ ideal: true \}/);
  assert.match(source, /settings\.noiseSuppression/);
  assert.match(source, /settings\.echoCancellation/);
  assert.match(source, /settings\.autoGainControl/);
});

test("the call UI separates phone/speaker route selection from remote sound mute", async () => {
  const markup = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  const controller = await readFile(new URL("../src/client/calls.ts", import.meta.url), "utf8");
  const styles = await readFile(new URL("../src/client/styles.css", import.meta.url), "utf8");
  assert.match(markup, /id="sky-call-audio-route-menu"/);
  assert.match(markup, /id="sky-call-route-earpiece"/);
  assert.match(markup, /Телефон у уха/);
  assert.match(markup, /id="sky-call-route-speaker"/);
  assert.match(markup, /id="sky-call-audio-mute"/);
  assert.match(controller, /this\.audioRoute = \/Android\|iPhone\|iPad\|iPod\|Mobile\//);
  assert.match(controller, /this\.audioMuteButton\.addEventListener\("click", \(\) => this\.toggleRemoteSound\(\)\)/);
  assert.match(controller, /this\.muteButton\.addEventListener\("click", \(\) => this\.toggleMute\(\)\)/);
  assert.match(controller, /getNativeAudioRoutePlugin/);
  assert.match(controller, /nativeRoute\.setRoute\(\{ route \}\)/);
  assert.match(controller, /nativeRoute\.clearRoute\(\)/);
  assert.match(styles, /\.sky-call-route-menu/);
  assert.match(styles, /\.sky-call-route-option/);
});

test("the Android audio route plugin selects the earpiece or loudspeaker and restores audio mode", async () => {
  const plugin = await readFile(new URL("../android-app/app/src/main/kotlin/com/sky/messenger/android/SkyAudioRoutePlugin.kt", import.meta.url), "utf8");
  const activity = await readFile(new URL("../android-app/app/src/main/kotlin/com/sky/messenger/android/MainActivity.kt", import.meta.url), "utf8");
  const manifest = await readFile(new URL("../android-app/app/src/main/AndroidManifest.xml", import.meta.url), "utf8");
  assert.match(plugin, /AudioDeviceInfo\.TYPE_BUILTIN_EARPIECE/);
  assert.match(plugin, /AudioDeviceInfo\.TYPE_BUILTIN_SPEAKER/);
  assert.match(plugin, /AudioManager\.MODE_IN_COMMUNICATION/);
  assert.match(plugin, /setCommunicationDevice\(target\)/);
  assert.match(plugin, /clearCommunicationDevice\(\)/);
  assert.match(plugin, /AudioManager\.MODE_NORMAL/);
  assert.match(activity, /registerPlugin\(SkyAudioRoutePlugin::class\.java\)/);
  assert.match(manifest, /android\.permission\.MODIFY_AUDIO_SETTINGS/);
});


test("call history uses the authenticated live identity as a storage-key fallback and reports write failures", async () => {
  const source = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  assert.match(source, /const accountPublicId = activeAccountPublicId \|\| liveAccountPublicId/);
  assert.match(source, /Call history was not saved: no active account identity/);
  assert.match(source, /Could not persist local call history/);
});
