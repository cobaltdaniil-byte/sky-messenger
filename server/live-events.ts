import type { WebSocket } from "ws";
import { WebSocket as WebSocketClass } from "ws";
import type { DurableObjectNamespace, DurableObjectStub } from "../src/env.js";

export interface SkyLiveEventPayload {
  type: "message.created" | "conversation.changed" | "receipt.updated";
  conversationId: string | null;
  createdAt: number;
}

export class NodeLiveEventsHub {
  private readonly rooms = new Map<string, Set<WebSocket>>();

  accept(room: string, socket: WebSocket): void {
    const sockets = this.rooms.get(room) ?? new Set<WebSocket>();
    sockets.add(socket);
    this.rooms.set(room, sockets);

    const remove = () => {
      const current = this.rooms.get(room);
      current?.delete(socket);
      if (current?.size === 0) this.rooms.delete(room);
    };
    socket.on("close", remove);
    socket.on("error", remove);
    socket.on("message", (data) => {
      if (data.toString() === "ping" && socket.readyState === WebSocketClass.OPEN) {
        socket.send("pong");
      }
    });
  }

  publish(room: string, event: SkyLiveEventPayload): number {
    const sockets = this.rooms.get(room);
    if (!sockets) return 0;
    const serialized = JSON.stringify(event);
    let delivered = 0;
    for (const socket of sockets) {
      if (socket.readyState !== WebSocketClass.OPEN) continue;
      try {
        socket.send(serialized);
        delivered += 1;
      } catch {
        try { socket.close(1011, "Live delivery failed"); } catch { /* closed */ }
      }
    }
    return delivered;
  }

  closeAll(): void {
    for (const sockets of this.rooms.values()) {
      for (const socket of sockets) {
        try { socket.close(1001, "Server shutting down"); } catch { /* closed */ }
      }
    }
    this.rooms.clear();
  }

  namespace(): DurableObjectNamespace {
    const hub = this;
    return {
      idFromName(name: string): string {
        return name;
      },
      get(id: unknown): DurableObjectStub {
        const room = String(id);
        return {
          async fetch(request: Request): Promise<Response> {
            if (new URL(request.url).pathname !== "/publish" || request.method !== "POST") {
              return new Response("Not found", { status: 404 });
            }
            let event: unknown;
            try {
              event = await request.json();
            } catch {
              return new Response("Invalid event", { status: 400 });
            }
            if (!event || typeof event !== "object") {
              return new Response("Invalid event", { status: 400 });
            }
            const value = event as SkyLiveEventPayload;
            if (!["message.created", "conversation.changed", "receipt.updated"].includes(value.type) ||
                !(value.conversationId === null || typeof value.conversationId === "string") ||
                !Number.isSafeInteger(value.createdAt) || value.createdAt <= 0) {
              return new Response("Invalid event", { status: 400 });
            }
            return Response.json({ ok: true, delivered: hub.publish(room, value) });
          },
        };
      },
    };
  }
}
