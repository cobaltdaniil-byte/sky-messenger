import type { Env } from "./env.js";
export { LiveEventsDurableObject } from "./live-events.js";
import { handleMessagingRequest } from "./messaging.js";
import { handleDeviceRequest } from "./devices.js";
import { handleMlsRequest } from "./mls/handlers.js";
import { handleMlsTransportRequest } from "./mls/transport.js";
import { handleAdminRequest } from "./admin.js";
import { handleAdminConsoleRequest } from "./admin-console.js";
import { handleAdminAuthRequest } from "./admin-auth.js";
import { handleMlsHistoryBackupRequest } from "./mls/history-backup-handlers.js";
import { handleBotRequest } from "./bots.js";\nimport { handleStoriesRequest } from "./stories.js";
import {
  authenticationConfigured,
  handleAuthRequest,
  originIsAllowed,
  resolveAuthenticatedAccount,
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

async function handleLiveEventsRequest(request: Request, url: URL, env: Env): Promise<Response | null> {
  if (url.pathname !== "/api/v1/live") return null;
  if (request.method !== "GET") return methodNotAllowed("GET");
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return jsonResponse({ error: "websocket_upgrade_required" }, 426);
  }
  if (!originIsAllowed(request)) {
    return jsonResponse({ error: "origin_not_allowed" }, 403);
  }
  if (!env.LIVE_EVENTS) {
    return jsonResponse({ error: "live_events_not_configured" }, 503);
  }

  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) {
    return jsonResponse({ error: "not_authenticated", message: "Войди в аккаунт." }, 401);
  }

  if (!account.deviceId) {
    return jsonResponse({
      error: "registered_device_required",
      message: "Подключи это устройство к аккаунту.",
    }, 409);
  }

  const objectId = env.LIVE_EVENTS.idFromName(account.accountUuid + ":" + account.deviceId);
  return env.LIVE_EVENTS.get(objectId).fetch(request);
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
        liveEventsConfigured: Boolean(env.LIVE_EVENTS),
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
          bots: true,
        },
      });
    }

    const adminAuthResponse = await handleAdminAuthRequest(request, url, env);
    if (adminAuthResponse) return adminAuthResponse;

    const adminConsoleResponse = await handleAdminConsoleRequest(request, url, env);
    if (adminConsoleResponse) return adminConsoleResponse;

    const adminResponse = await handleAdminRequest(request, url, env);
    if (adminResponse) return adminResponse;

    const liveEventsResponse = await handleLiveEventsRequest(request, url, env);
    if (liveEventsResponse) return liveEventsResponse;

    const deviceResponse = await handleDeviceRequest(request, url, env);
    if (deviceResponse) return deviceResponse;

    const mlsHistoryBackupResponse = await handleMlsHistoryBackupRequest(request, url, env);
    if (mlsHistoryBackupResponse) return mlsHistoryBackupResponse;

    const mlsTransportResponse = await handleMlsTransportRequest(request, url, env);
    if (mlsTransportResponse) return mlsTransportResponse;

    const mlsResponse = await handleMlsRequest(request, url, env);
    if (mlsResponse) return mlsResponse;

    const storiesResponse = await handleStoriesRequest(request, url, env);\n    if (storiesResponse) return storiesResponse;\n\n    const botResponse = await handleBotRequest(request, url, env);
    if (botResponse) return botResponse;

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
