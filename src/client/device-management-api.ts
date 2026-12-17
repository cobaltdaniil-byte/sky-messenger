export interface ManagedDevice {
  id: string;
  fingerprint: string;
  createdAt: number;
  lastSeenAt: number;
  revokedAt: number | null;
  isCurrentDevice: boolean;
  deviceName?: string | undefined;
  browser?: string | undefined;
  platform?: string | undefined;
  timezone?: string | undefined;
  ipAddress?: string | null | undefined;
  locationLatitude?: number | null | undefined;
  locationLongitude?: number | null | undefined;
  locationUpdatedAt?: number | null | undefined;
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

function optionalString(record: ApiRecord, key: string): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new DeviceManagementApiError(502, "invalid_response", "Сервер вернул некорректные сведения об устройстве.");
  }
  return value;
}

function optionalNullableString(record: ApiRecord, key: string): string | null | undefined {
  const value = record[key];
  if (value === undefined || value === null) return value;
  if (typeof value !== "string") {
    throw new DeviceManagementApiError(502, "invalid_response", "Сервер вернул некорректный IP-адрес устройства.");
  }
  return value;
}

function optionalNullableNumber(record: ApiRecord, key: string): number | null | undefined {
  const value = record[key];
  if (value === undefined || value === null) return value;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new DeviceManagementApiError(502, "invalid_response", "Сервер вернул некорректное местоположение устройства.");
  }
  return value;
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
  const deviceName = optionalString(device, "deviceName");
  const browser = optionalString(device, "browser");
  const platform = optionalString(device, "platform");
  const timezone = optionalString(device, "timezone");
  const ipAddress = optionalNullableString(device, "ipAddress");
  const locationLatitude = optionalNullableNumber(device, "locationLatitude");
  const locationLongitude = optionalNullableNumber(device, "locationLongitude");
  const locationUpdatedAt = optionalNullableNumber(device, "locationUpdatedAt");
  return {
    id: expectString(device, "id"),
    fingerprint: expectString(device, "fingerprint"),
    createdAt: expectTimestamp(device, "createdAt"),
    lastSeenAt: expectTimestamp(device, "lastSeenAt"),
    revokedAt,
    isCurrentDevice: device.isCurrentDevice,
    ...(deviceName !== undefined ? { deviceName } : {}),
    ...(browser !== undefined ? { browser } : {}),
    ...(platform !== undefined ? { platform } : {}),
    ...(timezone !== undefined ? { timezone } : {}),
    ...(ipAddress !== undefined ? { ipAddress } : {}),
    ...(locationLatitude !== undefined ? { locationLatitude } : {}),
    ...(locationLongitude !== undefined ? { locationLongitude } : {}),
    ...(locationUpdatedAt !== undefined ? { locationUpdatedAt } : {}),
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

    async updateDevice(deviceId: string, changes: {
      name?: string;
      browser?: string;
      platform?: string;
      timezone?: string;
      latitude?: number;
      longitude?: number;
    }): Promise<void> {
      if (!DEVICE_ID_PATTERN.test(deviceId)) {
        throw new DeviceManagementApiError(400, "invalid_device_id", "Идентификатор устройства некорректен.");
      }
      let response: Response;
      try {
        response = await fetcher(`/api/v1/devices/${deviceId}`, {
          method: "PATCH",
          cache: "no-store",
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Cache-Control": "no-store",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(changes),
        });
      } catch {
        throw new DeviceManagementApiError(0, "device_api_unavailable", "Не удалось сохранить сведения об устройстве. Проверь соединение.");
      }
      const body = await parseResponse(response);
      if (body.ok !== true || body.updated !== true || body.deviceId !== deviceId) {
        throw new DeviceManagementApiError(502, "invalid_response", "Сервер не подтвердил сохранение сведений об устройстве.");
      }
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
