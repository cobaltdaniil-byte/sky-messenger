import { Buffer } from "node:buffer";
import { createCallIceServerConfiguration } from "./call-ice.js";
import { access, readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, types } from "pg";
import { WebSocketServer } from "ws";
import app from "../src/index.js";
import { originIsAllowed, resolveAuthenticatedAccount } from "../src/auth/handlers.js";
import type { Env } from "../src/env.js";
import { NodeLiveEventsHub } from "./live-events.js";
import { NodeCallSignalingHub } from "./calls.js";
import { PostgresD1Database } from "./postgres-d1-adapter.js";
import { RuntimeMetricsCollector } from "./runtime-metrics.js";

const HOST = process.env.HOST ?? "127.0.0.1";
const PORT = Number(process.env.PORT ?? "3000");
const MAX_REQUEST_BYTES = 10 * 1024 * 1024;
const DIST_DIR = resolve(fileURLToPath(new URL("../dist/", import.meta.url)));

types.setTypeParser(20, (value) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : value;
});

function readSecretEnvironment(name: string): string | undefined {
  const encoded = process.env[name + "_B64"];
  if (encoded !== undefined) {
    const decoded = Buffer.from(encoded, "base64").toString("utf8");
    if (!decoded || Buffer.from(decoded, "utf8").toString("base64") !== encoded) {
      throw new Error("Invalid protected authentication configuration: " + name);
    }
    return decoded;
  }
  return process.env[name];
}

const MIME_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function nodeHeadersToWeb(headers: IncomingMessage["headers"]): Headers {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return result;
}

async function toWebRequest(request: IncomingMessage): Promise<{ request: Request; bodyBytes: number }> {
  const headers = nodeHeadersToWeb(request.headers);
  const forwardedProto = headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const protocol = forwardedProto === "https" ? "https" : "http";
  const host = headers.get("host") ?? "localhost";
  const url = protocol + "://" + host + (request.url ?? "/");
  const method = (request.method ?? "GET").toUpperCase();
  const bodyAllowed = method !== "GET" && method !== "HEAD";

  let body: ArrayBuffer | undefined;
  if (bodyAllowed) {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.byteLength;
      if (total > MAX_REQUEST_BYTES) {
        throw new Error("request_body_too_large");
      }
      chunks.push(buffer);
    }
    const combined = Buffer.concat(chunks);
    if (combined.byteLength > 0) {
      const bodyBuffer = new ArrayBuffer(combined.byteLength);
      new Uint8Array(bodyBuffer).set(combined);
      body = bodyBuffer;
    }
  }

  return {
    request: new Request(url, {
      method,
      headers,
      ...(body ? { body } : {}),
      redirect: "manual",
    }),
    bodyBytes: body?.byteLength ?? 0,
  };
}

async function sendNodeResponse(response: Response, target: ServerResponse): Promise<number> {
  target.statusCode = response.status;
  response.headers.forEach((value, key) => target.setHeader(key, value));
  if (response.body === null) {
    target.end();
    return 0;
  }
  const body = await response.arrayBuffer();
  target.end(Buffer.from(body));
  return body.byteLength;
}

async function assetsFetch(request: Request): Promise<Response> {
  const pathname = decodeURIComponent(new URL(request.url).pathname);
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const target = resolve(DIST_DIR, relative);
  if (target !== DIST_DIR && !target.startsWith(DIST_DIR + sep)) {
    return new Response("Not found", { status: 404 });
  }

  let selected = target;
  try {
    await access(selected);
    const metadata = await stat(selected);
    if (!metadata.isFile()) selected = resolve(DIST_DIR, "index.html");
  } catch {
    if (extname(relative)) return new Response("Not found", { status: 404 });
    selected = resolve(DIST_DIR, "index.html");
  }

  try {
    const body = await readFile(selected);
    const extension = extname(selected).toLowerCase();
    const headers = new Headers({
      "Content-Type": MIME_TYPES[extension] ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    });
    // Only Vite's content-hashed build assets are immutable. Public files,
    // the PWA shell, manifest and service worker keep stable URLs and must be
    // revalidated so installed phones cannot pin an obsolete icon or worker.
    const isFingerprintedBuildAsset =
      relative.startsWith("assets/") && /-[a-z0-9_-]{8,}\.[a-z0-9]+$/i.test(relative);
    headers.set(
      "Cache-Control",
      isFingerprintedBuildAsset
        ? "public, max-age=31536000, immutable"
        : "no-cache, must-revalidate",
    );
    return new Response(body, { status: 200, headers });
  } catch {
    return new Response("Application assets are not built.", { status: 503 });
  }
}

function rejectUpgrade(socket: import("node:stream").Duplex, status: number, message: string): void {
  const statusText = status === 401 ? "Unauthorized" :
    status === 403 ? "Forbidden" :
    status === 404 ? "Not Found" :
    status === 426 ? "Upgrade Required" : "Service Unavailable";
  socket.write(
    "HTTP/1.1 " + status + " " + statusText + "\r\n" +
    "Connection: close\r\n" +
    "Content-Type: text/plain; charset=utf-8\r\n" +
    "Content-Length: " + Buffer.byteLength(message) + "\r\n\r\n" +
    message,
  );
  socket.destroy();
}

async function start(): Promise<void> {
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
    throw new Error("PORT must be a valid TCP port.");
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required; refusing to start without PostgreSQL.");
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    application_name: "sky-messenger-api",
  });
  await pool.query("SELECT 1");

  const runtimeMetrics = new RuntimeMetricsCollector(pool);
  const hub = new NodeLiveEventsHub((incomingBytes, outgoingBytes) => {
    runtimeMetrics.recordWebSocketTraffic(incomingBytes, outgoingBytes);
  });
  const callSignaling = new NodeCallSignalingHub(
    (accountUuid, event) => hub.publishAccount(accountUuid, event),
    async (conversationId, callerAccountUuid) => {
      const result = await pool.query<{
        accountUuid: string;
        publicId: string;
        displayName: string;
      }>(`
        SELECT
          peer.account_uuid AS "accountUuid",
          peer_account.public_id AS "publicId",
          peer_account.display_name AS "displayName"
        FROM conversations conversation
        INNER JOIN conversation_members mine
          ON mine.conversation_uuid = conversation.conversation_uuid
         AND mine.account_uuid = $2
        INNER JOIN conversation_members peer
          ON peer.conversation_uuid = conversation.conversation_uuid
         AND peer.account_uuid <> mine.account_uuid
        INNER JOIN accounts peer_account
          ON peer_account.account_uuid = peer.account_uuid
        WHERE conversation.conversation_uuid = $1
          AND conversation.kind = 'direct'
          AND (
            SELECT COUNT(*) FROM conversation_members member
            WHERE member.conversation_uuid = conversation.conversation_uuid
          ) = 2
          AND NOT EXISTS (
            SELECT 1 FROM contact_requests blocked
            WHERE blocked.status = 'blocked'
              AND (
                (blocked.requester_uuid = mine.account_uuid AND blocked.recipient_uuid = peer.account_uuid)
                OR (blocked.requester_uuid = peer.account_uuid AND blocked.recipient_uuid = mine.account_uuid)
              )
          )
          AND NOT EXISTS (
            SELECT 1 FROM admin_principals principal
            WHERE principal.opaque_user_identifier = peer.account_uuid
          )
          AND NOT EXISTS (
            SELECT 1 FROM account_controls control
            WHERE control.account_uuid = peer.account_uuid
              AND control.status <> 'active'
              AND (control.expires_at IS NULL OR control.expires_at > $3)
          )
        LIMIT 1
      `,
      [conversationId, callerAccountUuid, Date.now()]);
      return result.rows[0] ?? null;
    },
  );
  const opaqueServerSetup = readSecretEnvironment("OPAQUE_SERVER_SETUP");
  const opaqueDummyRegistrationRecord = readSecretEnvironment("OPAQUE_DUMMY_REGISTRATION_RECORD");
  const authIndexSecret = readSecretEnvironment("AUTH_INDEX_SECRET");
  const ownerBootstrapToken = readSecretEnvironment("OWNER_BOOTSTRAP_TOKEN");
  const turnSharedSecret = readSecretEnvironment("TURN_SHARED_SECRET");
  const pushTokenEncryptionKey = readSecretEnvironment("PUSH_TOKEN_ENCRYPTION_KEY");
  const messageEncryptionPublicKey = readSecretEnvironment("MESSAGE_ENCRYPTION_PUBLIC_KEY");
  const messageEncryptionPrivateKey = readSecretEnvironment("MESSAGE_ENCRYPTION_PRIVATE_KEY");
  const fcmServiceAccountPrivateKey = readSecretEnvironment("FCM_SERVICE_ACCOUNT_PRIVATE_KEY");
  const fcmServiceAccountEmail = process.env.FCM_SERVICE_ACCOUNT_EMAIL;
  const fcmProjectId = process.env.FCM_PROJECT_ID;
  const turnPublicIp = process.env.TURN_PUBLIC_IP ?? "194.147.114.241";
  const env: Env = {
    DB: new PostgresD1Database(pool),
    LIVE_EVENTS: hub.namespace(),
    RUNTIME_METRICS: runtimeMetrics,
    ASSETS: { fetch: assetsFetch },
    AUTH_ENABLED: process.env.AUTH_ENABLED ?? "false",
    ...(opaqueServerSetup !== undefined ? { OPAQUE_SERVER_SETUP: opaqueServerSetup } : {}),
    ...(opaqueDummyRegistrationRecord !== undefined
      ? { OPAQUE_DUMMY_REGISTRATION_RECORD: opaqueDummyRegistrationRecord } : {}),
    ...(authIndexSecret !== undefined ? { AUTH_INDEX_SECRET: authIndexSecret } : {}),
    ...(ownerBootstrapToken !== undefined ? { OWNER_BOOTSTRAP_TOKEN: ownerBootstrapToken } : {}),
    ...(pushTokenEncryptionKey !== undefined ? { PUSH_TOKEN_ENCRYPTION_KEY: pushTokenEncryptionKey } : {}),
    ...(messageEncryptionPublicKey !== undefined ? { MESSAGE_ENCRYPTION_PUBLIC_KEY: messageEncryptionPublicKey } : {}),
    ...(messageEncryptionPrivateKey !== undefined ? { MESSAGE_ENCRYPTION_PRIVATE_KEY: messageEncryptionPrivateKey } : {}),
    ...(fcmServiceAccountPrivateKey !== undefined ? { FCM_SERVICE_ACCOUNT_PRIVATE_KEY: fcmServiceAccountPrivateKey } : {}),
    ...(fcmServiceAccountEmail !== undefined ? { FCM_SERVICE_ACCOUNT_EMAIL: fcmServiceAccountEmail } : {}),
    ...(fcmProjectId !== undefined ? { FCM_PROJECT_ID: fcmProjectId } : {}),
  };

  const server = createServer(async (incoming, outgoing) => {
    const started = performance.now();
    let requestBytes = 0;
    try {
      const converted = await toWebRequest(incoming);
      requestBytes = converted.bodyBytes;
      const request = converted.request;
      let response: Response;
      const requestPath = new URL(request.url).pathname;
      if (requestPath === "/api/v1/calls/ice-servers" && request.method === "GET") {
        if (request.headers.has("Origin") && !originIsAllowed(request)) {
          response = Response.json({ error: "origin_not_allowed" }, {
            status: 403, headers: { "Cache-Control": "no-store" },
          });
        } else {
          const account = await resolveAuthenticatedAccount(request, env);
          if (!account || !account.deviceId) {
            response = Response.json({ error: "not_authenticated" }, {
              status: 401, headers: { "Cache-Control": "no-store" },
            });
          } else if (!turnSharedSecret) {
            response = Response.json({ error: "turn_relay_unavailable" }, {
              status: 503, headers: { "Cache-Control": "no-store" },
            });
          } else {
            const ice = createCallIceServerConfiguration({
              accountPublicId: account.publicId,
              sharedSecret: turnSharedSecret,
              publicIp: turnPublicIp,
              udp443Enabled: process.env.TURN_UDP443_ENABLED === "1",
            });
            response = Response.json(ice, { headers: { "Cache-Control": "no-store" } });
          }
        }
      } else if (requestPath === "/health") {
        const dbCheck = await pool.query<{ accounts_table: string | null }>(
          "SELECT to_regclass('public.accounts') AS accounts_table",
        );
        const ready = Boolean(dbCheck.rows[0]?.accounts_table);
        response = Response.json({
          ok: ready,
          service: "sky-messenger-api",
          stage: "vds-postgresql",
          database: "postgresql",
          databaseSchemaReady: ready,
          liveEventsConfigured: true,
          callSignalingConfigured: true,
          turnRelayConfigured: Boolean(turnSharedSecret),
          turnUdp443Configured: process.env.TURN_UDP443_ENABLED === "1",
          pushNotificationsConfigured: Boolean(
            env.PUSH_TOKEN_ENCRYPTION_KEY &&
            env.FCM_PROJECT_ID &&
            env.FCM_SERVICE_ACCOUNT_EMAIL &&
            env.FCM_SERVICE_ACCOUNT_PRIVATE_KEY
          ),
        }, { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } });
      } else {
        response = await app.fetch(request, env);
      }
      const outputBytes = await sendNodeResponse(response, outgoing);
      runtimeMetrics.recordRequest(requestBytes, outputBytes, response.status, performance.now() - started);
    } catch (error) {
      const tooLarge = error instanceof Error && error.message === "request_body_too_large";
      if (!tooLarge) {
        const details = error && typeof error === "object"
          ? error as {
              name?: unknown;
              message?: unknown;
              code?: unknown;
              constraint?: unknown;
              table?: unknown;
              column?: unknown;
            }
          : {};
        const route = (incoming.url ?? "/").split("?")[0]!
          .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ":id")
          .replace(/\/[0-9]{9,}(?=\/|$)/g, "/:id");
        console.error("[sky-api] request failed", {
          method: (incoming.method ?? "GET").toUpperCase(),
          route,
          errorName: typeof details.name === "string" ? details.name : "UnknownError",
          databaseCode: typeof details.code === "string" && /^[A-Z0-9]{5}$/.test(details.code)
            ? details.code : undefined,
          databaseConstraint: typeof details.constraint === "string" ? details.constraint : undefined,
          databaseTable: typeof details.table === "string" ? details.table : undefined,
          databaseColumn: typeof details.column === "string" ? details.column : undefined,
          message: typeof details.message === "string" ? details.message : "unknown error",
        });
      }
      const response = Response.json(
        { error: tooLarge ? "payload_too_large" : "internal_error" },
        { status: tooLarge ? 413 : 500, headers: { "Cache-Control": "no-store" } },
      );
      const outputBytes = await sendNodeResponse(response, outgoing);
      runtimeMetrics.recordRequest(requestBytes, outputBytes, response.status, performance.now() - started);
    }
  });

  const webSockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  server.on("upgrade", (incoming, socket, head) => {
    void (async () => {
      try {
        const converted = await toWebRequest(incoming);
        const request = converted.request;
        const url = new URL(request.url);
        if (url.pathname !== "/api/v1/live") {
          rejectUpgrade(socket, 404, "Not found");
          return;
        }
        if (request.method !== "GET" ||
            request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
          rejectUpgrade(socket, 426, "WebSocket upgrade required");
          return;
        }
        if (!originIsAllowed(request)) {
          rejectUpgrade(socket, 403, "Origin not allowed");
          return;
        }

        const account = await resolveAuthenticatedAccount(request, env);
        if (!account) {
          rejectUpgrade(socket, 401, "Authentication required");
          return;
        }
        if (!account.deviceId) {
          rejectUpgrade(socket, 403, "Registered device required");
          return;
        }

        webSockets.handleUpgrade(incoming, socket, head, (webSocket) => {
          hub.accept(account.accountUuid + ":" + account.deviceId, webSocket);
          webSocket.on("message", (data) => {
            const payload = Array.isArray(data)
              ? Buffer.concat(data).toString("utf8")
              : Buffer.isBuffer(data)
                ? data.toString("utf8")
                : Buffer.from(data as ArrayBuffer).toString("utf8");
            if (payload === "ping") return;
            void callSignaling.handleMessage(account, webSocket, payload);
          });
          webSocket.on("close", () => callSignaling.onDisconnect(webSocket));
          webSocket.on("error", () => callSignaling.onDisconnect(webSocket));
        });
      } catch {
        rejectUpgrade(socket, 503, "Live service unavailable");
      }
    })();
  });

  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.listen(PORT, HOST, () => {
    console.log("[sky] API listening on " + HOST + ":" + PORT);
  });

  const shutdown = async () => {
    server.close();
    callSignaling.closeAll();
    hub.closeAll();
    webSockets.close();
    await runtimeMetrics.close();
    await pool.end();
  };
  process.once("SIGTERM", () => { void shutdown(); });
  process.once("SIGINT", () => { void shutdown(); });
}

start().catch((error: unknown) => {
  console.error("[sky] startup failed:", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
});
