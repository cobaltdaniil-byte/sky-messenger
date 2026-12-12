import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createCallIceServerConfiguration } from "../.test-build/server/call-ice.js";

test("TURN credentials are short lived and account scoped", () => {
  const result = createCallIceServerConfiguration({
    accountPublicId: "123456789",
    sharedSecret: "a".repeat(64),
    publicIp: "194.147.114.241",
    nowSeconds: 1_800_000_000,
    lifetimeSeconds: 600,
  });
  assert.equal(result.relayAvailable, true);
  assert.equal(result.expiresAt, 1_800_000_600);
  assert.equal(result.iceServers.length, 2);
  const relay = result.iceServers[1];
  assert.deepEqual(relay.urls, [
    "turn:194.147.114.241:3478?transport=udp",
    "turn:194.147.114.241:3478?transport=tcp",
  ]);
  assert.equal(relay.username, "1800000600:123456789");
  assert.equal(
    relay.credential,
    createHmac("sha1", "a".repeat(64)).update("1800000600:123456789").digest("base64"),
  );
});

test("UDP 443 fallback is advertised only when explicitly verified", () => {
  const common = {
    accountPublicId: "123456789",
    sharedSecret: "a".repeat(64),
    publicIp: "194.147.114.241",
    nowSeconds: 1_800_000_000,
  };
  const disabled = createCallIceServerConfiguration(common);
  assert.equal(disabled.iceServers[1].urls.includes("turn:194.147.114.241:443?transport=udp"), false);

  const enabled = createCallIceServerConfiguration({ ...common, udp443Enabled: true });
  assert.deepEqual(enabled.iceServers[1].urls, [
    "turn:194.147.114.241:443?transport=udp",
    "turn:194.147.114.241:3478?transport=udp",
    "turn:194.147.114.241:3478?transport=tcp",
  ]);
});

test("TURN credentials differ between account identifiers", () => {
  const common = {
    sharedSecret: "b".repeat(64),
    publicIp: "194.147.114.241",
    nowSeconds: 1_800_000_000,
  };
  const alice = createCallIceServerConfiguration({ ...common, accountPublicId: "111111111" });
  const bob = createCallIceServerConfiguration({ ...common, accountPublicId: "222222222" });
  assert.notEqual(alice.iceServers[1].username, bob.iceServers[1].username);
  assert.notEqual(alice.iceServers[1].credential, bob.iceServers[1].credential);
});

test("invalid TURN deployment settings are rejected", () => {
  assert.throws(() => createCallIceServerConfiguration({
    accountPublicId: "123456789",
    sharedSecret: "short",
    publicIp: "194.147.114.241",
    nowSeconds: 1_800_000_000,
  }));
  assert.throws(() => createCallIceServerConfiguration({
    accountPublicId: "123456789",
    sharedSecret: "a".repeat(64),
    publicIp: "not-an-address",
    nowSeconds: 1_800_000_000,
  }));
});
