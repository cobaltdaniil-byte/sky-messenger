import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";

export interface CallPeer {
  accountUuid: string;
  publicId: string;
  displayName: string;
}

export interface CallAccount {
  accountUuid: string;
  publicId: string;
  displayName: string;
}

interface CallSocket {
  readyState: number;
  send(data: string): void;
}

interface CallSession {
  callId: string;
  conversationId: string;
  media: "audio" | "video";
  caller: CallAccount;
  callerSocket: CallSocket;
  callee: CallPeer;
  calleeSocket: CallSocket | null;
  ringTimeout: ReturnType<typeof setTimeout> | null;
  connectedAccounts: Set<string>;
}

type CallEvent = Record<string, unknown> & { type: string };
type ResolveCallPeer = (conversationId: string, callerAccountUuid: string) => Promise<CallPeer | null>;
type PublishToAccount = (accountUuid: string, event: CallEvent) => number;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_SIGNAL_BYTES = 60_000;
const MAX_SDP_LENGTH = 48_000;
const RING_TIMEOUT_MS = 45_000;
const CONNECT_TIMEOUT_MS = 35_000;

function isOpen(socket: CallSocket): boolean {
  return socket.readyState === 1;
}

function send(socket: CallSocket, event: CallEvent): boolean {
  if (!isOpen(socket)) return false;
  try {
    socket.send(JSON.stringify(event));
    return true;
  } catch {
    return false;
  }
}

function validSdp(value: unknown): value is string {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_SDP_LENGTH &&
    value.includes("v=0");
}

function validCandidate(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.candidate === "string" &&
    candidate.candidate.length <= 4_096 &&
    (candidate.sdpMid === undefined || candidate.sdpMid === null ||
      (typeof candidate.sdpMid === "string" && candidate.sdpMid.length <= 256)) &&
    (candidate.sdpMLineIndex === undefined || candidate.sdpMLineIndex === null ||
      (typeof candidate.sdpMLineIndex === "number" &&
       Number.isInteger(candidate.sdpMLineIndex) &&
       candidate.sdpMLineIndex >= 0 && candidate.sdpMLineIndex <= 32)) &&
    (candidate.usernameFragment === undefined || candidate.usernameFragment === null ||
      (typeof candidate.usernameFragment === "string" && candidate.usernameFragment.length <= 256));
}

function callError(code: string, message: string): CallEvent {
  return { type: "call.error", code, message };
}

/**
 * Ephemeral one-to-one call signalling.
 * The server forwards validated SDP and ICE data only; it never receives media.
 */
export class NodeCallSignalingHub {
  private readonly calls = new Map<string, CallSession>();
  private readonly busyAccounts = new Map<string, string>();
  private readonly pendingAccounts = new Set<string>();

  constructor(
    private readonly publishToAccount: PublishToAccount,
    private readonly resolvePeer: ResolveCallPeer,
  ) {}

  async handleMessage(account: CallAccount, socket: WebSocket, raw: string): Promise<void> {
    if (raw.length > MAX_SIGNAL_BYTES) {
      send(socket, callError("signal_too_large", "Сигнал звонка слишком большой."));
      return;
    }

    let event: unknown;
    try {
      event = JSON.parse(raw);
    } catch {
      return;
    }
    if (!event || typeof event !== "object" || Array.isArray(event)) return;
    const value = event as CallEvent;

    switch (value.type) {
      case "call.invite":
        await this.startCall(account, socket, value);
        return;
      case "call.accept":
        this.acceptCall(account, socket, value);
        return;
      case "call.answer":
        this.answerCall(account, socket, value);
        return;
      case "call.ice":
        this.relayIce(account, socket, value);
        return;
      case "call.connected":
        this.markConnected(account, socket, value);
        return;
      case "call.reject":
        this.rejectCall(account, socket, value);
        return;
      case "call.cancel":
      case "call.end":
        this.endCall(account, socket, value);
        return;
      default:
        return;
    }
  }

  private async startCall(account: CallAccount, socket: WebSocket, event: CallEvent): Promise<void> {
    const conversationId = event.conversationId;
    const media = event.media;
    if (typeof conversationId !== "string" || !UUID_PATTERN.test(conversationId) ||
        (media !== "audio" && media !== "video") || !validSdp(event.offerSdp)) {
      send(socket, callError("invalid_call_request", "Не удалось начать звонок. Обнови чат и попробуй снова."));
      return;
    }
    if (this.busyAccounts.has(account.accountUuid) ||
        this.pendingAccounts.has(account.accountUuid)) {
      send(socket, callError("already_in_call", "Сначала заверши текущий звонок."));
      return;
    }

    this.pendingAccounts.add(account.accountUuid);
    try {
      let peer: CallPeer | null;
      try {
        peer = await this.resolvePeer(conversationId, account.accountUuid);
      } catch {
        send(socket, callError("call_lookup_failed", "Не удалось проверить доступность собеседника."));
        return;
      }
      if (!peer || peer.accountUuid === account.accountUuid) {
        send(socket, callError("conversation_not_callable", "Звонки доступны только в личной переписке с активным контактом."));
        return;
      }
      if (this.busyAccounts.has(peer.accountUuid) ||
          this.pendingAccounts.has(peer.accountUuid)) {
        send(socket, callError("contact_busy", "Собеседник уже разговаривает."));
        return;
      }

      const callId = randomUUID();
      const session: CallSession = {
        callId,
        conversationId,
        media,
        caller: account,
        callerSocket: socket,
        callee: peer,
        calleeSocket: null,
        ringTimeout: null,
        connectedAccounts: new Set<string>(),
      };
      this.calls.set(callId, session);
      this.busyAccounts.set(account.accountUuid, callId);
      this.busyAccounts.set(peer.accountUuid, callId);

      let delivered = 0;
      try {
        delivered = this.publishToAccount(peer.accountUuid, {
          type: "call.ringing",
          callId,
          conversationId,
          media,
          offerSdp: event.offerSdp as string,
          callerPublicId: account.publicId,
          callerDisplayName: account.displayName,
        });
      } catch {
        delivered = 0;
      }
      if (delivered === 0) {
        this.finish(session, "unavailable");
        send(socket, callError("contact_offline", "Собеседник сейчас не в сети."));
        return;
      }

      session.ringTimeout = setTimeout(() => this.finish(session, "timeout"), RING_TIMEOUT_MS);
      send(socket, { type: "call.outgoing", callId });
    } finally {
      this.pendingAccounts.delete(account.accountUuid);
    }
  }

  private findCall(account: CallAccount, socket: WebSocket, event: CallEvent): CallSession | null {
    if (typeof event.callId !== "string") {
      send(socket, callError("invalid_call", "Звонок больше недоступен."));
      return null;
    }
    const session = this.calls.get(event.callId);
    if (!session) {
      send(socket, callError("call_not_found", "Звонок уже завершён."));
      return null;
    }
    if (session.caller.accountUuid !== account.accountUuid &&
        session.callee.accountUuid !== account.accountUuid) {
      send(socket, callError("call_not_allowed", "Нет доступа к этому звонку."));
      return null;
    }
    return session;
  }

  private acceptCall(account: CallAccount, socket: WebSocket, event: CallEvent): void {
    const session = this.findCall(account, socket, event);
    if (!session || session.callee.accountUuid !== account.accountUuid) return;
    if (session.calleeSocket && session.calleeSocket !== socket) {
      send(socket, callError("call_already_answered", "На другом устройстве уже ответили на звонок."));
      return;
    }
    session.calleeSocket = socket;
    if (session.ringTimeout !== null) clearTimeout(session.ringTimeout);
    session.ringTimeout = setTimeout(
      () => this.finish(session, "connection_timeout"),
      CONNECT_TIMEOUT_MS,
    );
    this.publishToAccount(session.callee.accountUuid, {
      type: "call.taken",
      callId: session.callId,
    });
    send(session.callerSocket, { type: "call.accepted", callId: session.callId });
  }

  private answerCall(account: CallAccount, socket: WebSocket, event: CallEvent): void {
    const session = this.findCall(account, socket, event);
    if (!session || session.callee.accountUuid !== account.accountUuid ||
        session.calleeSocket !== socket) return;
    if (!validSdp(event.sdp)) {
      send(socket, callError("invalid_call_answer", "Не удалось подготовить ответ на звонок."));
      this.finish(session, "connection_error");
      return;
    }
    send(session.callerSocket, {
      type: "call.answer",
      callId: session.callId,
      sdp: event.sdp,
    });
  }

  private relayIce(account: CallAccount, socket: WebSocket, event: CallEvent): void {
    const session = this.findCall(account, socket, event);
    if (!session || !validCandidate(event.candidate)) return;
    const candidateEvent: CallEvent = {
      type: "call.ice",
      callId: session.callId,
      candidate: event.candidate,
    };
    if (session.caller.accountUuid === account.accountUuid &&
        session.callerSocket === socket) {
      if (session.calleeSocket) send(session.calleeSocket, candidateEvent);
      else this.publishToAccount(session.callee.accountUuid, candidateEvent);
      return;
    }
    if (session.callee.accountUuid === account.accountUuid &&
        session.calleeSocket === socket) {
      send(session.callerSocket, candidateEvent);
    }
  }

  private markConnected(account: CallAccount, socket: WebSocket, event: CallEvent): void {
    const session = this.findCall(account, socket, event);
    if (!session) return;
    const isCaller = session.caller.accountUuid === account.accountUuid &&
      session.callerSocket === socket;
    const isCallee = session.callee.accountUuid === account.accountUuid &&
      session.calleeSocket === socket;
    if (!isCaller && !isCallee) return;
    session.connectedAccounts.add(account.accountUuid);
    if (session.connectedAccounts.size >= 2 && session.ringTimeout !== null) {
      clearTimeout(session.ringTimeout);
      session.ringTimeout = null;
    }
  }

  private rejectCall(account: CallAccount, socket: WebSocket, event: CallEvent): void {
    const session = this.findCall(account, socket, event);
    if (!session || session.callee.accountUuid !== account.accountUuid) return;
    if (session.calleeSocket && session.calleeSocket !== socket) return;
    this.finish(session, "rejected");
  }

  private endCall(account: CallAccount, socket: WebSocket, event: CallEvent): void {
    const session = this.findCall(account, socket, event);
    if (!session) return;
    const caller = session.caller.accountUuid === account.accountUuid &&
      session.callerSocket === socket;
    const callee = session.callee.accountUuid === account.accountUuid &&
      session.calleeSocket === socket;
    if (!caller && !callee) return;
    this.finish(session, "ended");
  }

  onDisconnect(socket: WebSocket): void {
    for (const session of this.calls.values()) {
      if (session.callerSocket === socket || session.calleeSocket === socket) {
        this.finish(session, "connection_lost");
      }
    }
  }

  closeAll(): void {
    for (const session of [...this.calls.values()]) this.finish(session, "server_shutdown");
  }

  private finish(session: CallSession, reason: string): void {
    if (!this.calls.has(session.callId)) return;
    this.calls.delete(session.callId);
    if (this.busyAccounts.get(session.caller.accountUuid) === session.callId) {
      this.busyAccounts.delete(session.caller.accountUuid);
    }
    if (this.busyAccounts.get(session.callee.accountUuid) === session.callId) {
      this.busyAccounts.delete(session.callee.accountUuid);
    }
    if (session.ringTimeout !== null) clearTimeout(session.ringTimeout);
    session.ringTimeout = null;
    const event: CallEvent = { type: "call.ended", callId: session.callId, reason };
    send(session.callerSocket, event);
    if (session.calleeSocket) send(session.calleeSocket, event);
    else this.publishToAccount(session.callee.accountUuid, event);
  }
}
