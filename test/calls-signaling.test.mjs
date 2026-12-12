import test from "node:test";
import assert from "node:assert/strict";
import { NodeCallSignalingHub } from "../.test-build/server/calls.js";

class FakeSocket {
  readyState = 1;
  sent = [];
  send(value) { this.sent.push(JSON.parse(value)); }
  events(type) { return this.sent.filter((item) => item.type === type); }
}

const caller = { accountUuid: "account-a", publicId: "111111111", displayName: "Алиса" };
const peer = { accountUuid: "account-b", publicId: "222222222", displayName: "Борис" };
const conversationId = "123e4567-e89b-42d3-a456-426614174000";
const offerSdp = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";
const answerSdp = "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";

function setup({ online = 1, peerResult = peer } = {}) {
  const delivered = [];
  const hub = new NodeCallSignalingHub(
    (accountUuid, event) => {
      delivered.push({ accountUuid, event });
      return accountUuid === peer.accountUuid ? online : 0;
    },
    async (conversation, accountUuid) => {
      assert.equal(conversation, conversationId);
      assert.equal(accountUuid, caller.accountUuid);
      return peerResult;
    },
  );
  return { hub, delivered };
}

test("a direct-call invitation is sent only to the verified peer account", async () => {
  const { hub, delivered } = setup();
  const callerSocket = new FakeSocket();
  await hub.handleMessage(caller, callerSocket, JSON.stringify({
    type: "call.invite", conversationId, media: "audio", offerSdp,
  }));
  assert.equal(callerSocket.events("call.outgoing").length, 1);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].accountUuid, peer.accountUuid);
  assert.equal(delivered[0].event.type, "call.ringing");
  assert.equal(delivered[0].event.callerDisplayName, caller.displayName);
});

test("accepted calls relay answers and ICE only between selected devices", async () => {
  const { hub, delivered } = setup();
  const callerSocket = new FakeSocket();
  const calleeSocket = new FakeSocket();
  await hub.handleMessage(caller, callerSocket, JSON.stringify({
    type: "call.invite", conversationId, media: "video", offerSdp,
  }));
  const callId = callerSocket.events("call.outgoing")[0].callId;
  await hub.handleMessage(peer, calleeSocket, JSON.stringify({ type: "call.accept", callId }));
  assert.equal(callerSocket.events("call.accepted").length, 1);
  await hub.handleMessage(peer, calleeSocket, JSON.stringify({
    type: "call.answer", callId, sdp: answerSdp,
  }));
  assert.equal(callerSocket.events("call.answer")[0].sdp, answerSdp);
  const candidate = { candidate: "candidate:1 1 UDP 1 192.0.2.1 1234 typ host", sdpMid: "0", sdpMLineIndex: 0 };
  await hub.handleMessage(caller, callerSocket, JSON.stringify({ type: "call.ice", callId, candidate }));
  assert.deepEqual(calleeSocket.events("call.ice")[0].candidate, candidate);
  await hub.handleMessage(peer, calleeSocket, JSON.stringify({ type: "call.ice", callId, candidate }));
  assert.deepEqual(callerSocket.events("call.ice")[0].candidate, candidate);
  assert.equal(delivered.some((item) => item.event.type === "call.ice"), false);
});

test("a second device cannot take an already answered call", async () => {
  const { hub } = setup();
  const callerSocket = new FakeSocket();
  const firstDevice = new FakeSocket();
  const secondDevice = new FakeSocket();
  await hub.handleMessage(caller, callerSocket, JSON.stringify({
    type: "call.invite", conversationId, media: "audio", offerSdp,
  }));
  const callId = callerSocket.events("call.outgoing")[0].callId;
  await hub.handleMessage(peer, firstDevice, JSON.stringify({ type: "call.accept", callId }));
  await hub.handleMessage(peer, secondDevice, JSON.stringify({ type: "call.accept", callId }));
  assert.equal(secondDevice.events("call.error")[0].code, "call_already_answered");
});

test("non-member or blocked conversations are not callable", async () => {
  const { hub } = setup({ peerResult: null });
  const callerSocket = new FakeSocket();
  await hub.handleMessage(caller, callerSocket, JSON.stringify({
    type: "call.invite", conversationId, media: "audio", offerSdp,
  }));
  assert.equal(callerSocket.events("call.error")[0].code, "conversation_not_callable");
});

test("offline peer receives no stale ringing record", async () => {
  const { hub } = setup({ online: 0 });
  const callerSocket = new FakeSocket();
  await hub.handleMessage(caller, callerSocket, JSON.stringify({
    type: "call.invite", conversationId, media: "audio", offerSdp,
  }));
  assert.equal(callerSocket.events("call.error")[0].code, "contact_offline");
  assert.equal(callerSocket.events("call.outgoing").length, 0);
});

test("an unrelated account cannot inject ICE into an existing call", async () => {
  const { hub } = setup();
  const callerSocket = new FakeSocket();
  const calleeSocket = new FakeSocket();
  const strangerSocket = new FakeSocket();
  await hub.handleMessage(caller, callerSocket, JSON.stringify({
    type: "call.invite", conversationId, media: "audio", offerSdp,
  }));
  const callId = callerSocket.events("call.outgoing")[0].callId;
  await hub.handleMessage(peer, calleeSocket, JSON.stringify({ type: "call.accept", callId }));
  await hub.handleMessage(
    { accountUuid: "account-c", publicId: "333333333", displayName: "Чужой" },
    strangerSocket,
    JSON.stringify({
      type: "call.ice", callId,
      candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 },
    }),
  );
  assert.equal(callerSocket.events("call.ice").length, 0);
  assert.equal(strangerSocket.events("call.error")[0].code, "call_not_allowed");
});

test("call connection confirmation is accepted only from the actual call sockets", async () => {
  const { hub } = setup();
  const callerSocket = new FakeSocket();
  const calleeSocket = new FakeSocket();
  const strangerSocket = new FakeSocket();
  await hub.handleMessage(caller, callerSocket, JSON.stringify({
    type: "call.invite", conversationId, media: "audio", offerSdp,
  }));
  const callId = callerSocket.events("call.outgoing")[0].callId;
  await hub.handleMessage(peer, calleeSocket, JSON.stringify({ type: "call.accept", callId }));
  await hub.handleMessage(caller, callerSocket, JSON.stringify({ type: "call.connected", callId }));
  await hub.handleMessage(peer, strangerSocket, JSON.stringify({ type: "call.connected", callId }));
  assert.equal(strangerSocket.events("call.error").length, 0);
  assert.equal(callerSocket.events("call.ended").length, 0);
  await hub.handleMessage(peer, calleeSocket, JSON.stringify({ type: "call.connected", callId }));
  await hub.handleMessage(caller, callerSocket, JSON.stringify({ type: "call.end", callId }));
  assert.equal(callerSocket.events("call.ended").length, 1);
  assert.equal(calleeSocket.events("call.ended").length, 1);
});
