import test from "node:test";
import assert from "node:assert/strict";
import { createDeviceDisplayMetadata } from "../.test-build/src/client/device-metadata.js";

test("Android native metadata displays the actual phone manufacturer and model", () => {
  const result = createDeviceDisplayMetadata(
    "Mozilla/5.0 (Linux; Android 16; wv) AppleWebKit/537.36 Chrome/154.0.0.0 Mobile Safari/537.36",
    {
      manufacturer: "samsung",
      model: "SM-S721B",
      androidRelease: "16",
      isTablet: false,
    },
  );
  assert.deepEqual(result, {
    deviceType: "phone",
    platformName: "Android 16",
    modelName: "Samsung SM-S721B",
    browserName: "Приложение SKY",
  });
});

test("Windows browser metadata shows the operating system and Yandex Browser", () => {
  const result = createDeviceDisplayMetadata(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/154.0.0.0 YaBrowser/26.11.0 Safari/537.36",
  );
  assert.equal(result.deviceType, "computer");
  assert.equal(result.platformName, "Windows");
  assert.equal(result.browserName, "Яндекс Браузер");
  assert.equal(result.modelName, "");
});

test("iPhone browser metadata does not invent an exact hardware model", () => {
  const result = createDeviceDisplayMetadata(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1",
  );
  assert.equal(result.deviceType, "phone");
  assert.equal(result.platformName, "iOS");
  assert.equal(result.modelName, "iPhone");
  assert.equal(result.browserName, "Safari");
});
