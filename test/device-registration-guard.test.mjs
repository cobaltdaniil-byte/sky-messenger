import test from "node:test";
import assert from "node:assert/strict";
import { createDeviceRegistrationManager } from "../.test-build/src/client/device-registration.js";

test("device registration rejects an invalid account identifier before touching storage", async () => {
  let touched = false;
  const manager = createDeviceRegistrationManager({
    store: {
      async get() { touched = true; return null; },
      async put() { touched = true; },
      async remove() { touched = true; },
    },
    fetcher: async () => { throw new Error("network must not be used"); },
  });

  await assert.rejects(
    () => manager.ensureRegistered("invalid", {} as CryptoKey),
    /Идентификатор аккаунта некорректен/,
  );
  assert.equal(touched, false);
});
