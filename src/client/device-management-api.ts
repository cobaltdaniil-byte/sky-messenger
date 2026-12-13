export interface ManagedDevice {
  id: string;
  fingerprint: string;
  createdAt: number;
  lastSeenAt: number;
  revokedAt: number | null;
  isCurrentDevice: boolean;
  deviceType: "unknown" | "phone" | "tablet" | "computer" | "browser";
  platformName: string;
  modelName: string;
  browserName: string;
}

export interface DeviceRevocationResult {
  ok: true;
  revoked: boolean;
  alreadyRevoked: boolean;
  deviceId: string;
  revokedAt: number;
}

interface ApiRecord {
  [key: string]: unknown;
}

export class DeviceManagementApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "DeviceManagementApiError";
    this.status = status;
    this.code = code;
  }
}

function asRecord(value: unknown): ApiRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DeviceManagementApiError(502, "invalid_response", "Сервер вернул некорректный ответ управления устройствами.");
  }
  return value as ApiRecord;
}

function expectString(record: ApiRecord, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new DeviceManagementApiError(502, "invalid_response", "Сервер вернул некорректные данные устройства.");
  }
  return value;
}

function expectTimestamp(record: ApiRecord, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new DeviceManagementApiError(502, "invalid_response", "Сервер вернул некорректную дату устройства.");
  }
  return value;
}

function expectDisplayLabel(record: ApiRecord, key: string, maximum: number): string {
  const value = record[key] ?? "";
  if (typeof value !== "string" || value.length > maximum || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new DeviceManagementApiError(502, "invalid_response", "Сервер вернул некорректное название устройства.");
  }
  return value;
}

function normalizeDeviceType(
  value: unknown,
  platformName = "",
  modelName = "",
  browserName = "",
): ManagedDevice["deviceType"] {
  if (value === "browser" &&
      (/^Android(?:\\s|$)/iu.test(platformName) ||
       browserName === "Приложение SKY")) {
    return /\\bTablet\\b|SM-T[0-9]|SM-X[0-9]/iu.test(modelName) ? "tablet" : "phone";
  }
  if (value === "unknown" || value === "phone" || value === "tablet" ||
      value === "computer" || value === "browser") return value;

  // Older Workers may omit this display-only field or return a platform label.
  // Keep the device visible instead of failing the entire inventory response.
  if (typeof value !== "string") return "unknown";
  const normalized = value.trim().toLowerCase();
  if (/^(android|ios|iphone|mobile|smartphone|native)$/u.test(normalized)) return "phone";
  if (/^(ipad|ipados|tablet)$/u.test(normalized)) return "tablet";
  if (/^(windows|macos|linux|desktop|computer)$/u.test(normalized)) return "computer";
  if (/^(web|pwa|browser|capacitor)$/u.test(normalized)) return "browser";
  return "unknown";
}

function parseDevice(value: unknown): ManagedDevice {
  const device = asRecord(value);
  const revokedAt = device.revokedAt;
  if (revokedAt !== null &&
      (typeof revokedAt !== "number" || !Number.isSafeInteger(revokedAt) || revokedAt < 0)) {
    throw new DeviceManagementApiError(502, "invalid_response", "Сервер вернул некорректный статус устройства.");
  }
  if (typeof device.isCurrentDevice !== "boolean") {
    throw new DeviceManagementApiError(502, "invalid_response", "Сервер не подтвердил текущее устройство.");
  }
  const platformName = expectDisplayLabel(device, "platformName", 80);
  const modelName = expectDisplayLabel(device, "modelName", 100);
  const browserName = expectDisplayLabel(device, "browserName", 80);
  return {
    id: expectString(device, "id"),
    fingerprint: expectString(device, "fingerprint"),
    createdAt: expectTimestamp(device, "createdAt"),
    lastSeenAt: expectTimestamp(device, "lastSeenAt"),
    revokedAt,
    isCurrentDevice: device.isCurrentDevice,
    deviceType: normalizeDeviceType(device.deviceType, platformName, modelName, browserName),
    platformName,
    modelName,
    browserName,
  };
}

async function parseResponse(response: Response): Promise<ApiRecord> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new DeviceManagementApiError(response.status, "invalid_response", "Сервер вернул некорректный ответ управления устройствами.");
  }
  const body = asRecord(payload);
  if (!response.ok) {
    throw new DeviceManagementApiError(
      response.status,
      typeof body.error === "string" ? body.error : "request_failed",
      typeof body.message === "string" ? body.message : "Не удалось выполнить операцию с устройством.",
    );
  }
  return body;
}

const DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createDeviceManagementApi(fetcher: typeof fetch = fetch) {
  return {
    async listDevices(): Promise<ManagedDevice[]> {
      let response: Response;
      try {
        response = await fetcher("/api/v1/devices", {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
          headers: { Accept: "application/json", "Cache-Control": "no-store" },
        });
      } catch {
        throw new DeviceManagementApiError(0, "device_api_unavailable", "Не удалось получить список устройств. Проверь соединение.");
      }
      const body = await parseResponse(response);
      if (!Array.isArray(body.devices)) {
        throw new DeviceManagementApiError(502, "invalid_response", "Сервер вернул некорректный список устройств.");
      }
      return body.devices.map(parseDevice);
    },

    async revokeDevice(deviceId: string): Promise<DeviceRevocationResult> {
      if (!DEVICE_ID_PATTERN.test(deviceId)) {
        throw new DeviceManagementApiError(400, "invalid_device_id", "Идентификатор устройства некорректен.");
      }
      let response: Response;
      try {
        response = await fetcher(`/api/v1/devices/${deviceId}/revoke`, {
          method: "POST",
          cache: "no-store",
          credentials: "same-origin",
          headers: { Accept: "application/json", "Cache-Control": "no-store" },
        });
      } catch {
        throw new DeviceManagementApiError(0, "device_api_unavailable", "Не удалось связаться с сервером для отзыва устройства.");
      }
      const body = await parseResponse(response);
      if (body.ok !== true || typeof body.revoked !== "boolean" ||
          typeof body.alreadyRevoked !== "boolean" || body.deviceId !== deviceId) {
        throw new DeviceManagementApiError(502, "invalid_response", "Сервер не подтвердил отзыв устройства.");
      }
      const revokedAt = body.revokedAt;
      if (typeof revokedAt !== "number" || !Number.isSafeInteger(revokedAt) || revokedAt < 0) {
        throw new DeviceManagementApiError(502, "invalid_response", "Сервер вернул некорректное время отзыва устройства.");
      }
      return {
        ok: true,
        revoked: body.revoked,
        alreadyRevoked: body.alreadyRevoked,
        deviceId,
        revokedAt,
      };
    },
  };
}

export const deviceManagementApi = createDeviceManagementApi();
