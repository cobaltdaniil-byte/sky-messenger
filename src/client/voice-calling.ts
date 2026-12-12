export interface VoiceCall {
  id: string;
  conversationId: string;
  direction: "incoming" | "outgoing";
  peer: { publicId: string; displayName: string };
  status: "ringing" | "accepted" | "declined" | "missed" | "cancelled" | "ended";
  createdAt: number;
  expiresAt: number;
  acceptedAt: number | null;
  offer: RTCSessionDescriptionInit | null;
  answer: RTCSessionDescriptionInit | null;
}

export interface VoiceCallSnapshot {
  phase: "idle" | "ringing" | "connecting" | "connected" | "error";
  activeCall: VoiceCall | null;
  incomingCall: VoiceCall | null;
  muted: boolean;
  message: string | null;
  relayAvailable: boolean;
}

interface VoiceApiResult {
  call?: VoiceCall;
  calls?: VoiceCall[];
  signals?: Array<{ id: string; type: "offer" | "answer" | "ice"; payload: unknown }>;
  nextCursor?: string | null;
  iceServers?: RTCIceServer[];
  relayAvailable?: boolean;
  error?: string;
  message?: string;
}

interface VoiceCallingOptions {
  getRemoteAudio: () => HTMLAudioElement | null;
  onChange: (snapshot: VoiceCallSnapshot) => void;
  fetcher?: typeof fetch;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createPeerConnection?: (configuration: RTCConfiguration) => RTCPeerConnection;
  pollIntervalMs?: number;
}

const idleSnapshot = (): VoiceCallSnapshot => ({
  phase: "idle",
  activeCall: null,
  incomingCall: null,
  muted: false,
  message: null,
  relayAvailable: false,
});

function friendlyError(error: unknown): string {
  const name = error && typeof error === "object" && "name" in error
    ? String((error as { name?: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Разреши доступ к микрофону в браузере.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "На устройстве не найден микрофон.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "Микрофон занят другим приложением.";
  }
  return error instanceof Error && error.message
    ? error.message
    : "Не удалось выполнить голосовой звонок.";
}

function isAnswer(value: unknown): value is RTCSessionDescriptionInit {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
    (value as Record<string, unknown>).type === "answer" &&
    typeof (value as Record<string, unknown>).sdp === "string");
}

function isCandidate(value: unknown): value is RTCIceCandidateInit {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).candidate === "string");
}

export class VoiceCallingClient {
  private readonly fetcher: typeof fetch;
  private readonly getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  private readonly createPeerConnection: (configuration: RTCConfiguration) => RTCPeerConnection;
  private readonly pollIntervalMs: number;
  private snapshot = idleSnapshot();
  private peer: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private localCandidates: RTCIceCandidateInit[] = [];
  private remoteCandidates: RTCIceCandidateInit[] = [];
  private seenSignals = new Set<string>();
  private cursor: string | null = null;
  private pollTimer: number | null = null;
  private pollBusy = false;
  private disposed = false;

  constructor(private readonly options: VoiceCallingOptions) {
    this.fetcher = options.fetcher ?? fetch;
    this.getUserMedia = options.getUserMedia ?? ((constraints) => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        return Promise.reject(new Error("Браузер не поддерживает микрофон."));
      }
      return navigator.mediaDevices.getUserMedia(constraints);
    });
    this.createPeerConnection = options.createPeerConnection ??
      ((configuration) => new RTCPeerConnection(configuration));
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
  }

  getState(): VoiceCallSnapshot {
    return { ...this.snapshot };
  }

  private update(patch: Partial<VoiceCallSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.options.onChange(this.getState());
  }

  private async request(path: string, init: RequestInit = {}): Promise<VoiceApiResult> {
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    headers.set("Cache-Control", "no-store");
    if (init.body !== undefined) headers.set("Content-Type", "application/json; charset=utf-8");
    const response = await this.fetcher(path, {
      ...init,
      headers,
      credentials: "same-origin",
      cache: "no-store",
    });
    let payload: VoiceApiResult;
    try {
      payload = await response.json() as VoiceApiResult;
    } catch {
      throw new Error("Сервер голосовых звонков вернул некорректный ответ.");
    }
    if (!response.ok) {
      throw new Error(payload.message ||
        (payload.error === "voice_ice_not_configured"
          ? "Сервер медиасвязи ещё не настроен."
          : "Не удалось выполнить операцию звонка."));
    }
    return payload;
  }

  private async iceConfiguration(): Promise<{ iceServers: RTCIceServer[]; relayAvailable: boolean }> {
    const result = await this.request("/api/v1/calls/ice-servers");
    if (!Array.isArray(result.iceServers) || result.iceServers.length === 0) {
      throw new Error("Сервер медиасвязи ещё не настроен.");
    }
    return { iceServers: result.iceServers, relayAvailable: result.relayAvailable === true };
  }

  private async microphone(): Promise<MediaStream> {
    return this.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
  }

  private createConnection(configuration: RTCConfiguration): RTCPeerConnection {
    const connection = this.createPeerConnection({
      ...configuration,
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    });
    this.peer = connection;
    connection.addEventListener("icecandidate", (event) => {
      if (!event.candidate) return;
      const candidate = event.candidate.toJSON();
      const call = this.snapshot.activeCall;
      // The callee is not allowed to publish ICE until the server atomically
      // assigns this exact device and accepts its answer. Queue early candidates.
      if (!call || call.direction === "incoming" && call.status !== "accepted") {
        this.localCandidates.push(candidate);
      } else {
        void this.sendCandidate(call.id, candidate).catch((error: unknown) => {
          this.update({ message: friendlyError(error) });
        });
      }
    });
    connection.addEventListener("track", (event) => {
      const audio = this.options.getRemoteAudio();
      if (!audio) return;
      audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
      void audio.play().catch(() => {
        this.update({ message: "Нажми на воспроизведение звука, если собеседника не слышно." });
      });
    });
    const connectionChanged = () => {
      if (connection.connectionState === "connected") {
        this.update({ phase: "connected", message: null });
      } else if (connection.connectionState === "connecting") {
        this.update({ phase: "connecting" });
      } else if (connection.connectionState === "failed") {
        this.update({ phase: "error", message: "Не удалось соединиться. Проверь интернет или сеть." });
        void this.end();
      }
    };
    connection.addEventListener("connectionstatechange", connectionChanged);
    return connection;
  }

  private addLocalAudio(connection: RTCPeerConnection, stream: MediaStream): void {
    for (const track of stream.getAudioTracks()) connection.addTrack(track, stream);
  }

  private async sendCandidate(callId: string, candidate: RTCIceCandidateInit): Promise<void> {
    await this.request("/api/v1/calls/" + encodeURIComponent(callId) + "/signals", {
      method: "POST",
      body: JSON.stringify({ candidate }),
    });
  }

  private async flushLocalCandidates(): Promise<void> {
    const call = this.snapshot.activeCall;
    if (!call) return;
    const queued = this.localCandidates.splice(0);
    for (const candidate of queued) await this.sendCandidate(call.id, candidate);
  }

  private async flushRemoteCandidates(): Promise<void> {
    if (!this.peer || !this.peer.remoteDescription) return;
    const queued = this.remoteCandidates.splice(0);
    for (const candidate of queued) await this.peer.addIceCandidate(candidate);
  }

  async start(conversationId: string): Promise<void> {
    if (this.disposed) throw new Error("Звонки недоступны в этой сессии.");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(conversationId)) {
      throw new Error("Звонить можно только из личного чата.");
    }
    if (this.snapshot.activeCall || this.snapshot.incomingCall) {
      throw new Error("Сначала заверши текущий звонок.");
    }
    this.clearPolling();
    this.resetMedia();
    this.update({ phase: "connecting", message: "Запрашиваем доступ к микрофону…" });
    try {
      const ice = await this.iceConfiguration();
      this.localStream = await this.microphone();
      const connection = this.createConnection({ iceServers: ice.iceServers });
      this.addLocalAudio(connection, this.localStream);
      const offer = await connection.createOffer();
      await connection.setLocalDescription(offer);
      const result = await this.request("/api/v1/calls", {
        method: "POST",
        body: JSON.stringify({ conversationId, offer: connection.localDescription }),
      });
      if (!result.call) throw new Error("Сервер не подтвердил создание звонка.");
      this.cursor = null;
      this.seenSignals.clear();
      this.update({
        phase: "ringing",
        activeCall: result.call,
        incomingCall: null,
        muted: false,
        message: "Вызываем собеседника…",
        relayAvailable: ice.relayAvailable,
      });
      await this.flushLocalCandidates();
      this.schedulePoll(0);
    } catch (error) {
      this.resetMedia();
      this.update({
        phase: "error",
        activeCall: null,
        incomingCall: null,
        muted: false,
        message: friendlyError(error),
      });
      throw error;
    }
  }

  async answer(call?: VoiceCall): Promise<void> {
    const incoming = call ?? this.snapshot.incomingCall;
    if (!incoming || incoming.direction !== "incoming" || !incoming.offer) {
      throw new Error("Входящий звонок уже недоступен.");
    }
    if (this.snapshot.activeCall) throw new Error("У тебя уже есть активный звонок.");
    this.clearPolling();
    this.resetMedia();
    this.update({
      phase: "connecting",
      activeCall: incoming,
      incomingCall: null,
      message: "Подключаем микрофон…",
      muted: false,
    });
    try {
      const ice = await this.iceConfiguration();
      this.localStream = await this.microphone();
      const connection = this.createConnection({ iceServers: ice.iceServers });
      await connection.setRemoteDescription(incoming.offer);
      this.addLocalAudio(connection, this.localStream);
      await this.flushRemoteCandidates();
      const answer = await connection.createAnswer();
      await connection.setLocalDescription(answer);
      await this.request("/api/v1/calls/" + encodeURIComponent(incoming.id) + "/accept", {
        method: "POST",
        body: JSON.stringify({ answer: connection.localDescription }),
      });
      this.update({
        phase: "connecting",
        activeCall: { ...incoming, status: "accepted" },
        relayAvailable: ice.relayAvailable,
        message: "Соединяем с собеседником…",
      });
      await this.flushLocalCandidates();
      this.schedulePoll(0);
    } catch (error) {
      await this.request("/api/v1/calls/" + encodeURIComponent(incoming.id) + "/decline", {
        method: "POST",
      }).catch(() => undefined);
      this.resetMedia();
      this.update({
        phase: "error",
        activeCall: null,
        incomingCall: null,
        message: friendlyError(error),
      });
      throw error;
    }
  }

  async decline(call?: VoiceCall): Promise<void> {
    const incoming = call ?? this.snapshot.incomingCall;
    if (!incoming) return;
    await this.request("/api/v1/calls/" + encodeURIComponent(incoming.id) + "/decline", {
      method: "POST",
    });
    this.update({ phase: "idle", incomingCall: null, message: null });
  }

  async end(): Promise<void> {
    const call = this.snapshot.activeCall;
    const incoming = this.snapshot.incomingCall;
    this.clearPolling();
    if (call) {
      await this.request("/api/v1/calls/" + encodeURIComponent(call.id) + "/end", {
        method: "POST",
      }).catch(() => undefined);
    } else if (incoming) {
      await this.request("/api/v1/calls/" + encodeURIComponent(incoming.id) + "/decline", {
        method: "POST",
      }).catch(() => undefined);
    }
    this.resetMedia();
    this.update({
      phase: "idle",
      activeCall: null,
      incomingCall: null,
      muted: false,
      relayAvailable: false,
      message: null,
    });
  }

  toggleMute(): void {
    if (!this.localStream) return;
    const muted = !this.snapshot.muted;
    for (const track of this.localStream.getAudioTracks()) track.enabled = !muted;
    this.update({ muted });
  }

  async refresh(): Promise<void> {
    if (this.disposed) return;
    try {
      const result = await this.request("/api/v1/calls");
      const calls = Array.isArray(result.calls) ? result.calls : [];
      if (this.snapshot.activeCall) {
        const current = calls.find((call) => call.id === this.snapshot.activeCall?.id);
        if (!current) {
          this.finishRemote("Звонок завершён.");
          return;
        }
        this.update({ activeCall: current });
        return;
      }
      const incoming = calls.find((call) =>
        call.direction === "incoming" && call.status === "ringing",
      ) ?? null;
      if (incoming?.id !== this.snapshot.incomingCall?.id) {
        this.update({
          incomingCall: incoming,
          phase: incoming ? "ringing" : "idle",
          message: incoming ? "Входящий голосовой звонок" : null,
        });
      }
    } catch {
      // A missed live event is reconciled on the next foreground or socket event.
    }
  }

  private async pollActiveCall(): Promise<void> {
    if (this.pollBusy || !this.snapshot.activeCall || this.disposed) return;
    this.pollBusy = true;
    try {
      const callId = this.snapshot.activeCall.id;
      const result = await this.request("/api/v1/calls/" + encodeURIComponent(callId));
      const call = result.call;
      if (!call || (call.status !== "ringing" && call.status !== "accepted")) {
        const message = call?.status === "declined" ? "Собеседник отклонил звонок." :
          call?.status === "missed" ? "Нет ответа." :
          call?.status === "cancelled" ? "Вызов отменён." : "Звонок завершён.";
        this.finishRemote(message);
        return;
      }
      this.update({ activeCall: call });
      const suffix = this.cursor ? "?after=" + encodeURIComponent(this.cursor) : "";
      const received = await this.request(
        "/api/v1/calls/" + encodeURIComponent(callId) + "/signals" + suffix,
      );
      for (const signal of received.signals ?? []) {
        if (this.seenSignals.has(signal.id)) continue;
        this.seenSignals.add(signal.id);
        if (signal.type === "answer" && isAnswer(signal.payload) &&
            this.peer && !this.peer.remoteDescription) {
          await this.peer.setRemoteDescription(signal.payload);
          await this.flushRemoteCandidates();
        } else if (signal.type === "ice" && isCandidate(signal.payload)) {
          if (this.peer?.remoteDescription) await this.peer.addIceCandidate(signal.payload);
          else this.remoteCandidates.push(signal.payload);
        }
      }
      if (typeof received.nextCursor === "string") this.cursor = received.nextCursor;
    } catch (error) {
      this.update({ message: friendlyError(error) });
    } finally {
      this.pollBusy = false;
      if (this.snapshot.activeCall) this.schedulePoll();
    }
  }

  private schedulePoll(delay = this.pollIntervalMs): void {
    this.clearPolling();
    this.pollTimer = window.setTimeout(() => {
      this.pollTimer = null;
      void this.pollActiveCall();
    }, delay);
  }

  private clearPolling(): void {
    if (this.pollTimer !== null) window.clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private finishRemote(message: string): void {
    this.clearPolling();
    this.resetMedia();
    this.update({
      phase: "idle",
      activeCall: null,
      incomingCall: null,
      muted: false,
      relayAvailable: false,
      message,
    });
  }

  private resetMedia(): void {
    if (this.peer) {
      this.peer.close();
      this.peer = null;
    }
    for (const track of this.localStream?.getTracks() ?? []) track.stop();
    this.localStream = null;
    this.localCandidates = [];
    this.remoteCandidates = [];
    this.seenSignals.clear();
    this.cursor = null;
    const audio = this.options.getRemoteAudio();
    if (audio) {
      audio.pause();
      audio.srcObject = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    const call = this.snapshot.activeCall;
    const incoming = this.snapshot.incomingCall;
    if (call) {
      void this.fetcher("/api/v1/calls/" + encodeURIComponent(call.id) + "/end", {
        method: "POST",
        credentials: "same-origin",
      }).catch(() => undefined);
    } else if (incoming) {
      void this.fetcher("/api/v1/calls/" + encodeURIComponent(incoming.id) + "/decline", {
        method: "POST",
        credentials: "same-origin",
      }).catch(() => undefined);
    }
    this.clearPolling();
    this.resetMedia();
    this.snapshot = idleSnapshot();
    this.options.onChange(this.getState());
  }
}

export function createVoiceCallingClient(options: VoiceCallingOptions): VoiceCallingClient {
  return new VoiceCallingClient(options);
}
