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

// Capacitor can report the Android platform before isNativePlatform() has
// settled inside the WebView. Platform identity is the reliable APK signal;
 // browser/PWA runtimes report "web".
export const isSkyAndroidNativeApp =
  typeof window !== "undefined" &&
  Capacitor.getPlatform() === "android";

/**
 * Browser/PWA stays on the software-key path. The installed Android package
 * alone opts into the account/device-scoped native AndroidKeyStore bridge.
 */
const nativeMlsKeyPlugin = isSkyAndroidNativeApp
  ? registerPlugin<CapacitorNativeMlsKeyPlugin>("SkyNativeMlsKey")
  : null;

export async function getNativeAndroidDeviceInfo() {
  if (!nativeMlsKeyPlugin) return null;
  try {
    return await nativeMlsKeyPlugin.getDeviceInfo();
  } catch {
    // Device labels are informative only; failure must never block registration.
    return null;
  }
}

export const androidNativeMlsKeyBridge: NativeMlsKeyBridge | null = nativeMlsKeyPlugin
  ? createCapacitorNativeMlsKeyBridge(nativeMlsKeyPlugin)
  : null;

if (isSkyAndroidNativeApp) {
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
