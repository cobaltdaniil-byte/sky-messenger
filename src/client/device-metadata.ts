export type DeviceType = "unknown" | "phone" | "tablet" | "computer" | "browser";

export interface NativeAndroidDeviceInfo {
  manufacturer?: string;
  model?: string;
  androidRelease?: string;
  isTablet?: boolean;
}

export interface DeviceDisplayMetadata {
  deviceType: DeviceType;
  platformName: string;
  modelName: string;
  browserName: string;
}

function cleanLabel(value: unknown, maximum: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/gu, "").trim().slice(0, maximum);
}

function browserName(userAgent: string): string {
  if (/YaBrowser\//iu.test(userAgent)) return "Яндекс Браузер";
  if (/SamsungBrowser\//iu.test(userAgent)) return "Samsung Internet";
  if (/EdgA?\//iu.test(userAgent)) return "Microsoft Edge";
  if (/OPR\//iu.test(userAgent)) return "Opera";
  if (/FxiOS\//iu.test(userAgent) || /Firefox\//iu.test(userAgent)) return "Firefox";
  if (/CriOS\//iu.test(userAgent) || /Chrome\//iu.test(userAgent)) return "Google Chrome";
  if (/Version\/[^ ]+.*Safari\//iu.test(userAgent)) return "Safari";
  if (/Safari\//iu.test(userAgent)) return "Safari";
  return "Браузер";
}

function androidModelFromUserAgent(userAgent: string): string {
  const match = userAgent.match(/Android[^;)]*;\s*([^;)]+?)(?:\s+Build\/[^;)]+)?[;)]/iu);
  const candidate = cleanLabel(match?.[1], 70);
  if (!candidate || /^(?:K|wv|mobile|linux|unknown)$/iu.test(candidate)) return "";
  return candidate;
}

/**
 * Builds display-only device metadata. These labels are never used as identity,
 * authorization, cryptographic scope or a trust decision.
 */
export function createDeviceDisplayMetadata(
  userAgent: string,
  nativeAndroid: NativeAndroidDeviceInfo | null = null,
  isNativeAndroidApp = false,
): DeviceDisplayMetadata {
  const ua = cleanLabel(userAgent, 1024);
  if (nativeAndroid || isNativeAndroidApp) {
    const rawManufacturer = cleanLabel(nativeAndroid?.manufacturer, 32);
    const manufacturer = rawManufacturer
      ? rawManufacturer.charAt(0).toUpperCase() + rawManufacturer.slice(1).toLowerCase()
      : "";
    const model = cleanLabel(nativeAndroid?.model, 64) || androidModelFromUserAgent(ua);
    const combinedModel = [manufacturer, model]
      .filter(Boolean)
      .filter((part, index, all) => index === 0 || part.toLowerCase() !== all[0]?.toLowerCase())
      .join(" ");
    const release = cleanLabel(nativeAndroid?.androidRelease, 20) ||
      cleanLabel(ua.match(/Android\\s+([0-9.]+)/iu)?.[1], 20);
    const isTablet = nativeAndroid?.isTablet ??
      /\\bTablet\\b|SM-T[0-9]|SM-X[0-9]/iu.test(ua);
    return {
      deviceType: isTablet ? "tablet" : "phone",
      platformName: release ? "Android " + release : "Android",
      modelName: combinedModel || model || "Android-телефон",
      browserName: "Приложение SKY",
    };
  }

  if (/iPhone|iPod/iu.test(ua)) {
    return { deviceType: "phone", platformName: "iOS", modelName: "iPhone", browserName: browserName(ua) };
  }
  if (/iPad/iu.test(ua) || (/Macintosh/iu.test(ua) && /Mobile/iu.test(ua))) {
    return { deviceType: "tablet", platformName: "iPadOS", modelName: "iPad", browserName: browserName(ua) };
  }
  if (/Android/iu.test(ua)) {
    const release = cleanLabel(ua.match(/Android\s+([0-9.]+)/iu)?.[1], 20);
    return {
      deviceType: /Mobile|\\bwv\\b/iu.test(ua)
        ? "phone"
        : /\\bTablet\\b|SM-T[0-9]|SM-X[0-9]/iu.test(ua) ? "tablet" : "tablet",
      platformName: release ? "Android " + release : "Android",
      modelName: androidModelFromUserAgent(ua) || "Android-устройство",
      browserName: browserName(ua),
    };
  }

  let platformName = "Компьютер";
  if (/Windows NT/iu.test(ua)) platformName = "Windows";
  else if (/Macintosh|Mac OS X/iu.test(ua)) platformName = "macOS";
  else if (/X11|Linux/iu.test(ua)) platformName = "Linux";

  return {
    deviceType: /Windows|Macintosh|Mac OS X|X11|Linux/iu.test(ua) ? "computer" : "browser",
    platformName,
    modelName: "",
    browserName: browserName(ua),
  };
}
