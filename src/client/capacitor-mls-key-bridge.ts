import {
  encodeNativeMlsKeyHandle,
  type NativeMlsKeyBridge,
  type NativeMlsKeyHandle,
  type NativeMlsKeyInfo,
  type NativeMlsKeyScope,
} from "./mls-native-key-handles.js";

/**
 * JSON-only transport surface exported by the native Capacitor plugin.
 *
 * Bytes cross the Capacitor bridge as canonical base64url strings because
 * Uint8Array is not a stable JSON transport type. The implementation is
 * injected so the browser/PWA runtime does not import or require Capacitor.
 */
export interface CapacitorNativeMlsKeyPlugin {
  getDeviceInfo(): Promise<{
    manufacturer?: string;
    model?: string;
    androidRelease?: string;
    isTablet?: boolean;
  }>;

  generateKeyPair(input: {
    scope: NativeMlsKeyScope;
    purpose: "device-signing";
  }): Promise<{
    handle: NativeMlsKeyHandle;
    publicKeyBase64Url: string;
    info: NativeMlsKeyInfo;
  }>;
  sign(input: {
    scope: NativeMlsKeyScope;
    handle: NativeMlsKeyHandle;
    messageBase64Url: string;
  }): Promise<{ signatureBase64Url: string }>;
  inspect(input: {
    scope: NativeMlsKeyScope;
    handle: NativeMlsKeyHandle;
  }): Promise<NativeMlsKeyInfo>;
  delete(input: {
    scope: NativeMlsKeyScope;
    handle: NativeMlsKeyHandle;
  }): Promise<void>;
}

const ACCOUNT_ID_PATTERN = /^(?:1|[0-9]{9})$/u;
const DEVICE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const MAX_MESSAGE_BYTES = 64 * 1024;
const ED25519_PUBLIC_KEY_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;

function assertScope(scope: NativeMlsKeyScope): void {
  if (
    !scope ||
    !ACCOUNT_ID_PATTERN.test(scope.accountPublicId) ||
    !DEVICE_ID_PATTERN.test(scope.deviceId)
  ) {
    throw new Error("Invalid native device-key scope");
  }
}

function assertHandle(handle: NativeMlsKeyHandle): void {
  const encoded = encodeNativeMlsKeyHandle(handle);
  encoded.fill(0);
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.byteLength; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return globalThis.btoa(binary)
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/gu, "");
}

function decodeBase64Url(value: unknown, expectedBytes?: number): Uint8Array {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    !/^[A-Za-z0-9_-]+$/u.test(value) ||
    value.length % 4 === 1
  ) {
    throw new Error("Native key plugin returned invalid base64url data");
  }

  let decoded: Uint8Array;
  try {
    const base64 = value.replace(/-/gu, "+").replace(/_/gu, "/");
    const binary = globalThis.atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
    decoded = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    throw new Error("Native key plugin returned invalid base64url data");
  }

  if (
    (expectedBytes !== undefined && decoded.byteLength !== expectedBytes) ||
    encodeBase64Url(decoded) !== value
  ) {
    decoded.fill(0);
    throw new Error("Native key plugin returned non-canonical or incorrectly sized data");
  }
  return decoded;
}

function validateInfo(value: NativeMlsKeyInfo): NativeMlsKeyInfo {
  if (
    !value ||
    value.algorithm !== "Ed25519" ||
    value.purpose !== "device-signing" ||
    !["software", "trusted-environment", "strongbox", "unknown"].includes(value.securityLevel) ||
    typeof value.hardwareBacked !== "boolean"
  ) {
    throw new Error("Native key plugin returned invalid key information");
  }

  const expectedHardwareBacked =
    value.securityLevel === "trusted-environment" || value.securityLevel === "strongbox";
  if (value.hardwareBacked !== expectedHardwareBacked) {
    throw new Error("Native key plugin returned inconsistent hardware security information");
  }
  return {
    algorithm: value.algorithm,
    purpose: value.purpose,
    securityLevel: value.securityLevel,
    hardwareBacked: value.hardwareBacked,
  };
}

/**
 * Adapts the native Capacitor plugin to the narrow MLS key bridge contract.
 * It has no Capacitor package dependency and is safe to keep out of the PWA
 * entrypoint; the Android host injects its registered plugin implementation.
 */
export function createCapacitorNativeMlsKeyBridge(
  plugin: CapacitorNativeMlsKeyPlugin,
): NativeMlsKeyBridge {
  return {
    async generateKeyPair({ scope, purpose }) {
      assertScope(scope);
      if (purpose !== "device-signing") {
        throw new Error("Unsupported native device-key purpose");
      }

      const generated = await plugin.generateKeyPair({
        scope: { ...scope },
        purpose,
      });
      if (!generated || !generated.handle) {
        throw new Error("Native key plugin returned an incomplete key result");
      }

      const handle = { ...generated.handle };
      assertHandle(handle);
      try {
        const publicKey = decodeBase64Url(
          generated.publicKeyBase64Url,
          ED25519_PUBLIC_KEY_BYTES,
        );
        const info = validateInfo(generated.info);
        return { handle, publicKey, info };
      } catch (error) {
        // A malformed result must not strand a freshly created native alias.
        try {
          await plugin.delete({ scope: { ...scope }, handle });
        } catch {
          // Preserve the original validation failure.
        }
        throw error;
      }
    },

    async sign({ scope, handle, message }) {
      assertScope(scope);
      assertHandle(handle);
      if (!(message instanceof Uint8Array) || message.byteLength > MAX_MESSAGE_BYTES) {
        throw new Error("Native device-key signing message is invalid or too large");
      }

      const result = await plugin.sign({
        scope: { ...scope },
        handle: { ...handle },
        messageBase64Url: encodeBase64Url(message),
      });
      return decodeBase64Url(result?.signatureBase64Url, ED25519_SIGNATURE_BYTES);
    },

    async inspect({ scope, handle }) {
      assertScope(scope);
      assertHandle(handle);
      return validateInfo(await plugin.inspect({
        scope: { ...scope },
        handle: { ...handle },
      }));
    },

    async delete({ scope, handle }) {
      assertScope(scope);
      assertHandle(handle);
      await plugin.delete({
        scope: { ...scope },
        handle: { ...handle },
      });
    },
  };
}
