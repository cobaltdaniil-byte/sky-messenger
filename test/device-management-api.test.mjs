import test from "node:test";
import assert from "node:assert/strict";
import {
  createDeviceManagementApi,
  DeviceManagementApiError,
} from "../.test-build/src/client/device-management-api.js";

const deviceId = "123e4567-e89b-42d3-a456-426614174001";

function device(overrides = {}) {
  return {
    id: deviceId,
    fingerprint: "a".repeat(43),
    createdAt: 1_700_000_000_000,
    lastSeenAt: 1_700_000_100_000,
    revokedAt: null,
    isCurrentDevice: true,
    deviceType: "phone",
    platformName: "Android 16",
    modelName: "Samsung SM-S721B",
    browserName: "Приложение SKY",
    ...overrides,
  };
}

test("device management lists only validated public device metadata through same-origin GET", async () => {
  const calls = [];
  const api = createDeviceManagementApi(async (input, init) => {
    calls.push({ input, init });
    return new Response(JSON.stringify({ devices: [device()] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  const result = await api.listDevices();
  assert.deepEqual(result, [device()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, "/api/v1/devices");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.credentials, "same-origin");
});

test("device management preserves human-readable platform, phone model and browser labels", async () => {
  const api = createDeviceManagementApi(async () => new Response(JSON.stringify({
    devices: [device({
      deviceType: "computer",
      platformName: "Windows",
      modelName: "",
      browserName: "Яндекс Браузер",
    })],
  }), { status: 200 }));
  const [result] = await api.listDevices();
  assert.equal(result.deviceType, "computer");
  assert.equal(result.platformName, "Windows");
  assert.equal(result.browserName, "Яндекс Браузер");
});

test("an Android app device saved by an older client is not displayed as a browser", async () => {
  const api = createDeviceManagementApi(async () => new Response(JSON.stringify({
    devices: [device({
      deviceType: "browser",
      platformName: "Android 17",
      modelName: "Samsung SM-S721B",
      browserName: "Приложение SKY",
    })],
  }), { status: 200 }));
  const [result] = await api.listDevices();
  assert.equal(result.deviceType, "phone");
});

test("device management rejects malformed metadata instead of rendering untrusted values", async () => {
  const api = createDeviceManagementApi(async () => new Response(JSON.stringify({
    devices: [device({ isCurrentDevice: "yes" })],
  }), { status: 200 }));
  await assert.rejects(() => api.listDevices(), (error) =>
    error instanceof DeviceManagementApiError && error.code === "invalid_response");
});

test("device management keeps legacy devices visible when type metadata is missing or platform-shaped", async () => {
  const api = createDeviceManagementApi(async () => new Response(JSON.stringify({
    devices: [
      device({ deviceType: null }),
      device({ deviceType: "android" }),
      device({ deviceType: "Windows" }),
    ],
  }), { status: 200 }));
  const result = await api.listDevices();
  assert.deepEqual(result.map((item) => item.deviceType), ["unknown", "phone", "computer"]);
});

test("device management revokes a validated UUID using a same-origin POST and checks the result", async () => {
  const calls = [];
  const api = createDeviceManagementApi(async (input, init) => {
    calls.push({ input, init });
    return new Response(JSON.stringify({
      ok: true,
      revoked: true,
      alreadyRevoked: false,
      deviceId,
      revokedAt: 1_700_000_200_000,
    }), { status: 200 });
  });
  const result = await api.revokeDevice(deviceId);
  assert.equal(result.revoked, true);
  assert.equal(calls[0].input, `/api/v1/devices/${deviceId}/revoke`);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "same-origin");
});

test("device management refuses malformed IDs and surfaces server-side revoke guards", async () => {
  let called = false;
  const api = createDeviceManagementApi(async () => {
    called = true;
    return new Response("{}");
  });
  await assert.rejects(() => api.revokeDevice("../current"), (error) =>
    error instanceof DeviceManagementApiError && error.code === "invalid_device_id");
  assert.equal(called, false);

  const guardedApi = createDeviceManagementApi(async () => new Response(
    JSON.stringify({ error: "current_device_cannot_be_revoked" }),
    { status: 409 },
  ));
  await assert.rejects(() => guardedApi.revokeDevice(deviceId), (error) =>
    error instanceof DeviceManagementApiError &&
      error.status === 409 &&
      error.code === "current_device_cannot_be_revoked");
});
