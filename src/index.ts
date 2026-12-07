import type { Env } from "./env.js";
import { handleMessagingRequest } from "./messaging.js";
import { handleDeviceRequest } from "./devices.js";
import { handleMlsRequest } from "./mls/handlers.js";
import { handleMlsTransportRequest } from "./mls/transport.js";
import { handleMlsHistoryBackupRequest } from "./mls/history-backup-handlers.js";
import {
  authenticationConfigured,
  handleAuthRequest,
} from "./auth/handlers.js";

const API_VERSION = "v1";
const SERVICE_NAME = "sky-messenger-api";

const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

function jsonResponse(
  body: unknown,
  status = 200,
  additionalHeaders: Record<string, string> = {},
): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    ...SECURITY_HEADERS,
    ...additionalHeaders,
  });

  return new Response(JSON.stringify(body), { status, headers });
}

function methodNotAllowed(allow: string): Response {
  return jsonResponse(
    { error: "method_not_allowed", message: "Метод запроса не поддерживается." },
    405,
    { Allow: allow },
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      return jsonResponse({
        ok: true,
        service: SERVICE_NAME,
        stage: "authentication-foundation",
      });
    }

    if (url.pathname === "/api/" + API_VERSION + "/status") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      const authConfigured = authenticationConfigured(env);
      const authEnabled = authConfigured && env.AUTH_ENABLED === "true";
      return jsonResponse({
        service: SERVICE_NAME,
        apiVersion: API_VERSION,
        stage: "private-messaging-api-foundation",
        message: "Authentication requires D1, OPAQUE secrets and the explicit AUTH_ENABLED flag.",
        authenticationConfigured: authConfigured,
        features: {
          registration: authEnabled,
          authentication: authEnabled,
          privateMessaging: true,
          endToEndEncryption: false,
          contacts: true,
          stories: false,
          calls: false,
          bots: false,
        },
      });
    }

    const deviceResponse = await handleDeviceRequest(request, url, env);
    if (deviceResponse) return deviceResponse;

    const mlsHistoryBackupResponse = await handleMlsHistoryBackupRequest(request, url, env);
    if (mlsHistoryBackupResponse) return mlsHistoryBackupResponse;

    const mlsTransportResponse = await handleMlsTransportRequest(request, url, env);
    if (mlsTransportResponse) return mlsTransportResponse;

    const mlsResponse = await handleMlsRequest(request, url, env);
    if (mlsResponse) return mlsResponse;

    const messagingResponse = await handleMessagingRequest(request, url, env);
    if (messagingResponse) return messagingResponse;

    const authResponse = await handleAuthRequest(request, url, env);
    if (authResponse) return authResponse;

    if (url.pathname.startsWith("/api/")) {
      return jsonResponse(
        { error: "not_found", message: "Маршрут API не найден." },
        404,
      );
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);

    return jsonResponse(
      { error: "not_found", message: "Страница не найдена." },
      404,
    );
  },
};
