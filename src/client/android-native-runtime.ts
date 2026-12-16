import { Capacitor, registerPlugin } from "@capacitor/core";
import {
  createCapacitorNativeMlsKeyBridge,
  type CapacitorNativeMlsKeyPlugin,
} from "./capacitor-mls-key-bridge.js";
import type { NativeMlsKeyBridge } from "./mls-native-key-handles.js";

interface NativeSkyAudioRoutePlugin {
  setRoute(options: { route: "earpiece" | "speaker" }): Promise<{
    success?: boolean;
    route?: string;
    deviceName?: string;
  }>;
  clearRoute(): Promise<{ success?: boolean; cleared?: boolean }>;
}

const isAndroidNativeApp =
  typeof window !== "undefined" &&
  Capacitor.isNativePlatform() &&
  Capacitor.getPlatform() === "android";

/**
 * Browser/PWA stays on the software-key path. The installed Android package
 * alone opts into the account/device-scoped native AndroidKeyStore bridge.
 */
export const androidNativeMlsKeyBridge: NativeMlsKeyBridge | null = isAndroidNativeApp
  ? createCapacitorNativeMlsKeyBridge(
      registerPlugin<CapacitorNativeMlsKeyPlugin>("SkyNativeMlsKey"),
    )
  : null;

if (isAndroidNativeApp) {
  Object.defineProperty(window, "__SKY_NATIVE_ANDROID_APP__", {
    configurable: false,
    enumerable: false,
    writable: false,
    value: true,
  });

  const routePlugin = registerPlugin<NativeSkyAudioRoutePlugin>("SkyAudioRoute");
  Object.defineProperty(window, "SkyNativeAudioRoute", {
    configurable: false,
    enumerable: false,
    writable: false,
    value: routePlugin,
  });
}
