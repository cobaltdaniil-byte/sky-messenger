import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("the chat exposes audio and video calls only on direct chats", async () => {
  const source = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  assert.match(source, /id="conversation-audio-call"[^>]*aria-label="Голосовой звонок"/);
  assert.match(source, /id="conversation-video-call"[^>]*aria-label="Видеозвонок"/);
  assert.match(source, /conversationHeaderActions\.hidden = conversation\.kind === "group"/);
  assert.match(source, /value\.type\.startsWith\("call\."\)/);
});

test("the WebRTC controller uses media capture and encrypted peer connection signalling", async () => {
  const source = await readFile(new URL("../src/client/calls.ts", import.meta.url), "utf8");
  assert.match(source, /navigator\.mediaDevices\.getUserMedia/);
  assert.match(source, /new RTCPeerConnection/);
  assert.match(source, /createOffer\(\)/);
  assert.match(source, /createAnswer\(\)/);
  assert.match(source, /setRemoteDescription/);
  assert.match(source, /addIceCandidate/);
  assert.match(source, /track\.stop\(\)/);
  assert.match(source, /type: "call\.ice"/);
  assert.match(source, /type === "call\.accepted"[\s\S]*?renderActions\("active"/);
});

test("call signalling is separated from MLS message payloads", async () => {
  const backend = await readFile(new URL("../server/calls.ts", import.meta.url), "utf8");
  assert.match(backend, /call\.invite/);
  assert.match(backend, /call\.answer/);
  assert.match(backend, /call\.ice/);
  assert.doesNotMatch(backend, /encrypted_messages|envelope_json|mls_deliveries/);
});
