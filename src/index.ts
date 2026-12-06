export interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  ASSETS?: AssetsBinding;
}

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
      return jsonResponse({ ok: true, service: SERVICE_NAME, stage: "bootstrap" });
    }

    if (url.pathname === "/api/" + API_VERSION + "/status") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      return jsonResponse({
        service: SERVICE_NAME,
        apiVersion: API_VERSION,
        stage: "bootstrap",
        message: "Технический каркас развернут. Пользовательские функции ещё не включены.",
        features: {
          registration: false,
          authentication: false,
          privateMessaging: false,
          endToEndEncryption: false,
          contacts: false,
          stories: false,
          calls: false,
          bots: false
        }
      });
    }

    if (url.pathname.startsWith("/api/")) {
      return jsonResponse({ error: "not_found", message: "Маршрут API не найден." }, 404);
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return jsonResponse({ error: "not_found", message: "Страница не найдена." }, 404);
  }
};
