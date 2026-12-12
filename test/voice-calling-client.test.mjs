import assert from "node:assert/strict";
import test from "node:test";
import { createVoiceCallingClient } from "../.test-build/src/client/voice-calling.js";

globalThis.window = globalThis;

const conversationId = "a0000000-0000-4000-8000-000000000001";
const callId = "b0000000-0000-4000-8000-000000000002";
const offer = { type: "offer", sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=SKY voice test\r\n" };
const answer = { type: "answer", sdp: "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\ns=SKY voice test\r\n" };

function activeCall(direction = "outgoing") {
  return {
    id: callId,
    conversationId,
    direction,
    peer: { publicId: "123456789", displayName: "Тестовый контакт" },
    status: direction === "incoming" ? "ringing" : "ringing",
    createdAt: 1000,
    expiresAt: 46000,
    acceptedAt: null,
    offer: direction === "incoming" ? offer : null,
    answer: null,
  };
}

function fakeMedia() {
  const track = { enabled: true, stopped: false, stop() { this.stopped = true; } };
  const stream = {
    getAudioTracks() { return [track]; },
    getTracks() { return [track]; },
  };
  return { track, stream };
}

function fakePeerConnection() {
  const connection = {
    connectionState: "new",
    localDescription: null,
    remoteDescription: null,
    listeners: new Map(),
    addEventListener(name, callback) {
      this.listeners.set(name, callback);
    },
    addTrack() {},
    async createOffer() { return offer; },
    async createAnswer() { return answer; },
    async setLocalDescription(description) { this.localDescription = description; },
    async setRemoteDescription(description) {
      this.remoteDescription = description;
      this.listeners.get("icecandidate")?.({
        candidate: {
          toJSON() {
            return {
              candidate: "candidate:1 1 UDP 1 127.0.0.1 50000 typ host",
              sdpMid: "0",
              sdpMLineIndex: 0,
            };
          },
        },
      });
    },
    async addIceCandidate() {},
    close() { this.connectionState = "closed"; },
  };
  return connection;
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("outgoing voice call requests the microphone, creates an offer and ends cleanly", async () => {
  const requests = [];
  const media = fakeMedia();
  const peer = fakePeerConnection();
  const audio = { srcObject: null, pause() {}, async play() {} };
  const client = createVoiceCallingClient({
    getRemoteAudio: () => audio,
    getUserMedia: async () => media.stream,
    createPeerConnection: () => peer,
    pollIntervalMs: 60_000,
    onChange() {},
    fetcher: async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method ?? "GET", body: init.body ?? null });
      if (String(url).endsWith("/ice-servers")) {
        return jsonResponse({ iceServers: [{ urls: "stun:stun.example.test:3478" }], relayAvailable: false });
      }
      if (String(url) === "/api/v1/calls" && init.method === "POST") {
        return jsonResponse({ call: activeCall("outgoing") }, 201);
      }
      if (String(url).endsWith("/end")) return jsonResponse({ ok: true, status: "ended" });
      return jsonResponse({ error: "unexpected_request" }, 404);
    },
  });

  await client.start(conversationId);
  assert.equal(client.getState().phase, "ringing");
  assert.equal(client.getState().activeCall?.id, callId);
  const createRequest = requests.find((entry) => entry.url === "/api/v1/calls" && entry.method === "POST");
  assert.ok(createRequest);
  assert.deepEqual(JSON.parse(createRequest.body).offer, offer);
  assert.equal(requests[0].method, "GET");

  await client.end();
  assert.equal(client.getState().phase, "idle");
  assert.equal(media.track.stopped, true);
  assert.equal(audio.srcObject, null);
  assert.ok(requests.some((entry) => entry.url.endsWith("/end")));
});

test("incoming call is surfaced, accepted and closed with the exact call id", async () => {
  const requests = [];
  const media = fakeMedia();
  const peer = fakePeerConnection();
  const incoming = activeCall("incoming");
  const client = createVoiceCallingClient({
    getRemoteAudio: () => ({ srcObject: null, pause() {}, async play() {} }),
    getUserMedia: async () => media.stream,
    createPeerConnection: () => peer,
    pollIntervalMs: 60_000,
    onChange() {},
    fetcher: async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method ?? "GET", body: init.body ?? null });
      if (String(url) === "/api/v1/calls") return jsonResponse({ calls: [incoming] });
      if (String(url).endsWith("/ice-servers")) {
        return jsonResponse({ iceServers: [{ urls: "stun:stun.example.test:3478" }], relayAvailable: false });
      }
      if (String(url).endsWith("/accept")) return jsonResponse({ ok: true });
      if (String(url).endsWith("/signals")) return jsonResponse({ ok: true });
      if (String(url).endsWith("/end")) return jsonResponse({ ok: true, status: "ended" });
      return jsonResponse({ error: "unexpected_request" }, 404);
    },
  });

  await client.refresh();
  assert.equal(client.getState().incomingCall?.id, callId);
  assert.equal(client.getState().phase, "ringing");

  await client.answer();
  assert.equal(peer.remoteDescription.type, "offer");
  assert.equal(client.getState().activeCall?.status, "accepted");
  const acceptRequest = requests.find((entry) => entry.url.endsWith("/accept"));
  assert.ok(acceptRequest);
  assert.deepEqual(JSON.parse(acceptRequest.body).answer, answer);
  const iceRequest = requests.find((entry) => entry.url.endsWith("/signals"));
  assert.ok(iceRequest, "early callee ICE candidate must be sent after acceptance");
  assert.ok(
    requests.findIndex((entry) => entry.url.endsWith("/accept")) <
      requests.findIndex((entry) => entry.url.endsWith("/signals")),
    "the server must accept the callee device before it can publish ICE",
  );

  await client.end();
  assert.equal(media.track.stopped, true);
  assert.equal(client.getState().phase, "idle");
});

test("microphone denial returns a clear user-facing error and does not create a call", async () => {
  let createCallRequests = 0;
  const denied = Object.assign(new Error("permission denied"), { name: "NotAllowedError" });
  const client = createVoiceCallingClient({
    getRemoteAudio: () => null,
    getUserMedia: async () => { throw denied; },
    createPeerConnection: () => fakePeerConnection(),
    onChange() {},
    fetcher: async (url, init = {}) => {
      if (String(url).endsWith("/ice-servers")) {
        return jsonResponse({ iceServers: [{ urls: "stun:stun.example.test:3478" }] });
      }
      if (String(url) === "/api/v1/calls" && init.method === "POST") {
        createCallRequests += 1;
      }
      return jsonResponse({ ok: true });
    },
  });

  await assert.rejects(client.start(conversationId), denied);
  assert.equal(client.getState().phase, "error");
  assert.match(client.getState().message, /Разреши доступ к микрофону/);
  assert.equal(createCallRequests, 0);
});
