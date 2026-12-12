import type { Env } from "./env.js";

const LIVE_FANOUT_LOOKUP_BATCH_SIZE = 80;

type ActiveDeviceRow = {
  account_uuid: string;
  device_uuid: string;
};

async function activeDevicesForAccounts(
  db: NonNullable<Env["DB"]>,
  accountUuids: readonly string[],
  now: number,
): Promise<LiveEventDeviceTarget[]> {
  const active: LiveEventDeviceTarget[] = [];
  for (let offset = 0; offset < accountUuids.length; offset += LIVE_FANOUT_LOOKUP_BATCH_SIZE) {
    const chunk = accountUuids.slice(offset, offset + LIVE_FANOUT_LOOKUP_BATCH_SIZE);
    if (chunk.length === 0) continue;
    const placeholders = chunk.map(() => "?").join(", ");
    try {
      const rows = await db.prepare(`
        SELECT DISTINCT device.account_uuid, device.device_uuid
        FROM account_devices device
        INNER JOIN sessions session
          ON session.device_uuid = device.device_uuid
         AND session.account_uuid = device.account_uuid
        WHERE device.account_uuid IN (${placeholders})
          AND device.revoked_at IS NULL
          AND session.expires_at > ?
      `).bind(...chunk, now).all<ActiveDeviceRow>();
      active.push(...rows.results.map((row) => ({
        accountUuid: row.account_uuid,
        deviceId: row.device_uuid,
      })));
    } catch {
      // A failed chunk does not block notifications for other chunks.
    }
  }
  return active;
}

async function activeTargetsForDevices(
  db: NonNullable<Env["DB"]>,
  targets: readonly LiveEventDeviceTarget[],
  now: number,
): Promise<LiveEventDeviceTarget[]> {
  const requested = new Map(
    targets.map((target) => [target.accountUuid + ":" + target.deviceId, target]),
  );
  const active: LiveEventDeviceTarget[] = [];
  const deviceIds = [...new Set(targets.map((target) => target.deviceId))];
  for (let offset = 0; offset < deviceIds.length; offset += LIVE_FANOUT_LOOKUP_BATCH_SIZE) {
    const chunk = deviceIds.slice(offset, offset + LIVE_FANOUT_LOOKUP_BATCH_SIZE);
    if (chunk.length === 0) continue;
    const placeholders = chunk.map(() => "?").join(", ");
    try {
      const rows = await db.prepare(`
        SELECT DISTINCT device.account_uuid, device.device_uuid
        FROM account_devices device
        INNER JOIN sessions session
          ON session.device_uuid = device.device_uuid
         AND session.account_uuid = device.account_uuid
        WHERE device.device_uuid IN (${placeholders})
          AND device.revoked_at IS NULL
          AND session.expires_at > ?
      `).bind(...chunk, now).all<ActiveDeviceRow>();
      for (const row of rows.results) {
        const target = requested.get(row.account_uuid + ":" + row.device_uuid);
        if (target) active.push(target);
      }
    } catch {
      // A failed chunk does not block notifications for other chunks.
    }
  }
  return active;
}

export interface SkyLiveEvent {
  type: "message.created" | "conversation.changed" | "receipt.updated" | "call.changed";
  conversationId: string | null;
  createdAt: number;
}

interface DurableObjectWebSocketState {
  acceptWebSocket(socket: WebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): WebSocket[];
}

interface WebSocketPairLike {
  0: WebSocket;
  1: WebSocket;
}

type WebSocketPairConstructor = new () => WebSocketPairLike;

function isLiveEvent(value: unknown): value is SkyLiveEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  return (event.type === "message.created" ||
      event.type === "conversation.changed" || event.type === "receipt.updated" ||
      event.type === "call.changed") &&
    (event.conversationId === null ||
      (typeof event.conversationId === "string" &&
       /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.conversationId))) &&
    typeof event.createdAt === "number" &&
    Number.isSafeInteger(event.createdAt) && event.createdAt > 0;
}

/**
 * One isolated live-event room per authenticated, active device.
 *
 * The Durable Object stores no message contents and no long-lived account
 * secrets. It only forwards small invalidation events to that device's
 * currently connected browser tabs.
 */
export class LiveEventsDurableObject {
  constructor(
    private readonly state: DurableObjectWebSocketState,
    _env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/v1/live") {
      if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }

      const Pair = (globalThis as typeof globalThis & {
        WebSocketPair?: WebSocketPairConstructor;
      }).WebSocketPair;
      if (!Pair) return new Response("WebSocket is not available", { status: 501 });

      const pair = new Pair();
      const client = pair[0];
      const server = pair[1];
      this.state.acceptWebSocket(server, ["sky-live"]);
      return new Response(null, {
        status: 101,
        webSocket: client,
      } as ResponseInit);
    }

    if (url.pathname === "/publish") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      let value: unknown;
      try {
        value = await request.json();
      } catch {
        return new Response("Invalid event", { status: 400 });
      }
      if (!isLiveEvent(value)) return new Response("Invalid event", { status: 400 });

      const serialized = JSON.stringify(value);
      let delivered = 0;
      for (const socket of this.state.getWebSockets("sky-live")) {
        if (socket.readyState !== WebSocket.OPEN) continue;
        try {
          socket.send(serialized);
          delivered += 1;
        } catch {
          try { socket.close(1011, "Live delivery failed"); } catch { /* already closed */ }
        }
      }
      return Response.json({ ok: true, delivered });
    }

    return new Response("Not found", { status: 404 });
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (message === "ping") {
      try { socket.send("pong"); } catch { /* connection is already closing */ }
    }
  }

  webSocketClose(socket: WebSocket, code: number, reason: string): void {
    try {
      if (socket.readyState === WebSocket.OPEN) socket.close(code, reason);
    } catch {
      // The runtime has already closed this socket.
    }
  }

  webSocketError(socket: WebSocket): void {
    try { socket.close(1011, "Live connection error"); } catch { /* already closed */ }
  }
}

export interface LiveEventDeviceTarget {
  accountUuid: string;
  deviceId: string;
}

async function sendLiveEvents(
  namespace: NonNullable<Env["LIVE_EVENTS"]>,
  targets: readonly LiveEventDeviceTarget[],
  event: SkyLiveEvent,
): Promise<void> {
  const uniqueTargets = new Set(
    targets.filter((target) => target.accountUuid && target.deviceId)
      .map((target) => target.accountUuid + ":" + target.deviceId),
  );

  await Promise.all([...uniqueTargets].map(async (name) => {
    try {
      const stub = namespace.get(namespace.idFromName(name));
      await stub.fetch(new Request("https://sky-live.internal/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(event),
      }));
    } catch {
      // Live delivery is best-effort. The durable MLS inbox remains the source
      // of truth and the browser reconciles it when a connection is restored.
    }
  }));
}

export async function publishLiveEventToDevices(
  env: Env,
  targets: readonly LiveEventDeviceTarget[],
  event: SkyLiveEvent,
): Promise<void> {
  const namespace = env.LIVE_EVENTS;
  const db = env.DB;
  if (!namespace || !db || targets.length === 0) return;

  const uniqueTargets = new Map<string, LiveEventDeviceTarget>();
  for (const target of targets) {
    if (target.accountUuid && target.deviceId) {
      uniqueTargets.set(target.accountUuid + ":" + target.deviceId, target);
    }
  }

  const activeTargets = await activeTargetsForDevices(
    db,
    [...uniqueTargets.values()],
    Date.now(),
  );
  await sendLiveEvents(namespace, activeTargets, event);
}

export async function publishLiveEvent(
  env: Env,
  accountUuids: readonly string[],
  event: SkyLiveEvent,
): Promise<void> {
  const namespace = env.LIVE_EVENTS;
  const db = env.DB;
  if (!namespace || !db || accountUuids.length === 0) return;
  const uniqueAccounts = [...new Set(accountUuids.filter((id) => typeof id === "string" && id.length > 0))];
  const targets = await activeDevicesForAccounts(db, uniqueAccounts, Date.now());
  await sendLiveEvents(namespace, targets, event);
}
