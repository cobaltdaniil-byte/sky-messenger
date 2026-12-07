import {
  ciphersuites,
  defaultCryptoProvider,
  type CryptoProvider,
} from "ts-mls";
import {
  decodeNativeMlsKeyHandle,
  encodeNativeMlsKeyHandle,
  type NativeMlsKeyBridge,
  type NativeMlsKeyScope,
} from "./mls-native-key-handles.js";

/**
 * Signature-only POC provider. HPKE deliberately remains the standard
 * ts-mls implementation; this is not a complete Android MLS provider.
 */
export interface NativeEd25519SignatureProviderOptions {
  bridge: NativeMlsKeyBridge;
  scope: NativeMlsKeyScope;
  baseProvider?: CryptoProvider;
}

const ED25519_CIPHERSUITE_ID =
  ciphersuites.MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;

export function createNativeEd25519SignatureProvider(
  options: NativeEd25519SignatureProviderOptions,
): CryptoProvider {
  const baseProvider = options.baseProvider ?? defaultCryptoProvider;

  return {
    async getCiphersuiteImpl(id) {
      if (id !== ED25519_CIPHERSUITE_ID) {
        throw new Error("Native Ed25519 POC provider supports only the current SKY MLS ciphersuite");
      }

      const base = await baseProvider.getCiphersuiteImpl(id);
      const signature = {
        async sign(signKey: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
          const handle = decodeNativeMlsKeyHandle(signKey);
          if (handle.algorithm !== "Ed25519" || handle.purpose !== "device-signing") {
            throw new Error("Native MLS signature key handle has the wrong purpose");
          }
          return options.bridge.sign({
            scope: options.scope,
            handle,
            message: message.slice(),
          });
        },

        async verify(
          publicKey: Uint8Array,
          message: Uint8Array,
          signatureBytes: Uint8Array,
        ): Promise<boolean> {
          return base.signature.verify(publicKey, message, signatureBytes);
        },

        async keygen(): Promise<{ publicKey: Uint8Array; signKey: Uint8Array }> {
          const generated = await options.bridge.generateKeyPair({
            scope: options.scope,
            purpose: "device-signing",
          });
          if (
            generated.handle.algorithm !== "Ed25519" ||
            generated.handle.purpose !== "device-signing" ||
            generated.info.algorithm !== "Ed25519" ||
            generated.info.purpose !== "device-signing" ||
            generated.publicKey.byteLength !== 32
          ) {
            await options.bridge.delete({
              scope: options.scope,
              handle: generated.handle,
            });
            throw new Error("Native bridge returned an invalid Ed25519 key");
          }

          return {
            publicKey: generated.publicKey.slice(),
            signKey: encodeNativeMlsKeyHandle(generated.handle),
          };
        },
      };

      return { ...base, signature };
    },
  };
}
