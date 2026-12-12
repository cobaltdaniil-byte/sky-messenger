export type SkyCallMedia = "audio" | "video";

export interface SkyCallSignal {
  type: string;
  [key: string]: unknown;
}

export interface WebRtcCallControllerOptions {
  dialog: HTMLDialogElement;
  isConnected: () => boolean;
  sendSignal: (signal: SkyCallSignal) => boolean;
}

interface ActiveCall {
  callId: string | null;
  conversationId: string;
  media: SkyCallMedia;
  peerName: string;
  role: "caller" | "callee";
  offerSdp?: string;
  pc: RTCPeerConnection | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream;
  remoteDescriptionReady: boolean;
  pendingLocalIce: RTCIceCandidateInit[];
  pendingRemoteIce: RTCIceCandidateInit[];
  accepted: boolean;
  cancelWhenIdArrives: boolean;
}

const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
];

function errorText(error: unknown): string {
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return "Разреши SKY доступ к микрофону и камере в настройках браузера.";
  }
  if (error instanceof DOMException && error.name === "NotFoundError") {
    return "На устройстве не найден микрофон или камера.";
  }
  if (error instanceof DOMException && error.name === "NotReadableError") {
    return "Микрофон или камера уже используются другим приложением.";
  }
  return error instanceof Error && error.message
    ? error.message
    : "Не удалось подготовить звонок. Попробуй ещё раз.";
}

function endedReason(reason: unknown): string {
  switch (reason) {
    case "rejected": return "Собеседник отклонил звонок.";
    case "timeout": return "Нет ответа. Звонок завершён.";
    case "unavailable": return "Собеседник сейчас не в сети.";
    case "connection_lost": return "Соединение было потеряно.";
    case "connection_error": return "Не удалось установить медиасоединение.";
    case "server_shutdown": return "Звонок завершён сервером.";
    default: return "Звонок завершён.";
  }
}

/**
 * Browser WebRTC client. Only signalling data is sent over the authenticated
 * SKY WebSocket; audio/video tracks stay on the peer connection.
 */
export class WebRtcCallController {
  private readonly dialog: HTMLDialogElement;
  private readonly title: HTMLElement;
  private readonly status: HTMLElement;
  private readonly localVideo: HTMLVideoElement;
  private readonly remoteVideo: HTMLVideoElement;
  private readonly remoteAudio: HTMLAudioElement;
  private readonly answerButton: HTMLButtonElement;
  private readonly rejectButton: HTMLButtonElement;
  private readonly endButton: HTMLButtonElement;
  private readonly muteButton: HTMLButtonElement;
  private readonly cameraButton: HTMLButtonElement;
  private readonly isConnected: () => boolean;
  private readonly sendSignal: (signal: SkyCallSignal) => boolean;
  private call: ActiveCall | null = null;

  constructor(options: WebRtcCallControllerOptions) {
    this.dialog = options.dialog;
    this.isConnected = options.isConnected;
    this.sendSignal = options.sendSignal;
    this.title = this.required<HTMLElement>("#sky-call-title");
    this.status = this.required<HTMLElement>("#sky-call-status");
    this.localVideo = this.required<HTMLVideoElement>("#sky-call-local-video");
    this.remoteVideo = this.required<HTMLVideoElement>("#sky-call-remote-video");
    this.remoteAudio = this.required<HTMLAudioElement>("#sky-call-remote-audio");
    this.answerButton = this.required<HTMLButtonElement>("#sky-call-answer");
    this.rejectButton = this.required<HTMLButtonElement>("#sky-call-reject");
    this.endButton = this.required<HTMLButtonElement>("#sky-call-end");
    this.muteButton = this.required<HTMLButtonElement>("#sky-call-mute");
    this.cameraButton = this.required<HTMLButtonElement>("#sky-call-camera");

    this.answerButton.addEventListener("click", () => { void this.acceptIncoming(); });
    this.rejectButton.addEventListener("click", () => this.rejectIncoming());
    this.endButton.addEventListener("click", () => this.end());
    this.muteButton.addEventListener("click", () => this.toggleMute());
    this.cameraButton.addEventListener("click", () => this.toggleCamera());
    this.dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      this.end();
    });
    this.renderActions("closed", "audio");
  }

  private required<T extends Element>(selector: string): T {
    const element = this.dialog.querySelector<T>(selector);
    if (!element) throw new Error("Missing call UI element: " + selector);
    return element;
  }

  async start(conversationId: string, peerName: string, media: SkyCallMedia): Promise<void> {
    if (this.call) {
      this.setStatus("Сначала заверши текущий звонок.");
      this.openDialog();
      return;
    }
    if (typeof RTCPeerConnection === "undefined" ||
        !navigator.mediaDevices?.getUserMedia) {
      this.showFailure("Браузер или устройство не поддерживает аудио- и видеозвонки.");
      return;
    }
    if (!this.isConnected()) {
      this.showFailure("Нет соединения с сервером. Переподключись и попробуй снова.");
      return;
    }

    const call: ActiveCall = {
      callId: null,
      conversationId,
      media,
      peerName,
      role: "caller",
      pc: null,
      localStream: null,
      remoteStream: new MediaStream(),
      remoteDescriptionReady: false,
      pendingLocalIce: [],
      pendingRemoteIce: [],
      accepted: false,
      cancelWhenIdArrives: false,
    };
    this.call = call;
    this.title.textContent = peerName;
    this.setStatus(media === "video" ? "Подготавливаем видеозвонок…" : "Подготавливаем аудиозвонок…");
    this.renderActions("outgoing", media);
    this.openDialog();

    try {
      await this.acquireMedia(call);
      const pc = this.createPeerConnection(call);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const offerSdp = pc.localDescription?.sdp;
      if (!offerSdp || !this.sendSignal({
        type: "call.invite",
        conversationId,
        media,
        offerSdp,
      })) {
        throw new Error("Не удалось связаться с сервером звонков.");
      }
      this.setStatus("Вызываем " + peerName + "…");
    } catch (error) {
      this.finish(errorText(error), true);
    }
  }

  async handleSignal(signal: Record<string, unknown>): Promise<void> {
    const type = signal.type;
    if (typeof type !== "string" || !type.startsWith("call.")) return;

    if (type === "call.ringing") {
      this.receiveInvite(signal);
      return;
    }

    if (type === "call.outgoing") {
      const call = this.call;
      if (!call || call.role !== "caller" || typeof signal.callId !== "string") return;
      call.callId = signal.callId;
      if (call.cancelWhenIdArrives) {
        this.sendSignal({ type: "call.cancel", callId: call.callId });
        this.finish();
        return;
      }
      this.flushLocalIce(call);
      return;
    }

    if (type === "call.accepted") {
      const call = this.call;
      if (call?.role === "caller") {
        this.renderActions("active", call.media);
        this.setStatus("Собеседник ответил. Подключаем звук…");
      }
      return;
    }

    if (type === "call.taken") {
      const call = this.call;
      if (call?.role === "callee" && !call.accepted) {
        this.finish("На звонок ответили с другого устройства.");
      }
      return;
    }

    if (type === "call.answer") {
      const call = this.call;
      if (!call || call.role !== "caller" || !call.pc ||
          typeof signal.sdp !== "string") return;
      try {
        await call.pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
        call.remoteDescriptionReady = true;
        await this.flushRemoteIce(call);
        this.setStatus("Соединяем устройства…");
      } catch {
        this.finish("Не удалось принять ответ собеседника.");
      }
      return;
    }

    if (type === "call.ice") {
      const call = this.call;
      const candidate = signal.candidate;
      if (!call || !candidate || typeof candidate !== "object" || Array.isArray(candidate)) return;
      const ice = candidate as RTCIceCandidateInit;
      if (!call.pc || !call.remoteDescriptionReady) {
        call.pendingRemoteIce.push(ice);
      } else {
        try {
          await call.pc.addIceCandidate(ice);
        } catch {
          this.finish("Не удалось согласовать сетевое соединение.");
        }
      }
      return;
    }

    if (type === "call.ended") {
      this.finish(endedReason(signal.reason));
      return;
    }

    if (type === "call.error") {
      this.finish(
        typeof signal.message === "string" && signal.message.trim()
          ? signal.message : "Не удалось выполнить звонок.",
        true,
      );
    }
  }

  end(): void {
    const call = this.call;
    if (!call) {
      if (this.dialog.open) this.dialog.close();
      return;
    }

    if (call.role === "caller" && call.callId === null) {
      call.cancelWhenIdArrives = true;
      this.setStatus("Отменяем вызов…");
      this.endButton.disabled = true;
      return;
    }

    if (call.callId) {
      const type = call.role === "callee" && !call.accepted
        ? "call.reject"
        : call.role === "caller" && !call.accepted
          ? "call.cancel" : "call.end";
      this.sendSignal({ type, callId: call.callId });
    }
    this.finish();
  }

  stop(): void {
    this.end();
  }

  private receiveInvite(signal: Record<string, unknown>): void {
    const callId = signal.callId;
    const conversationId = signal.conversationId;
    const media = signal.media;
    const offerSdp = signal.offerSdp;
    if (typeof callId !== "string" || typeof conversationId !== "string" ||
        (media !== "audio" && media !== "video") ||
        typeof offerSdp !== "string" || !offerSdp.includes("v=0")) return;

    if (this.call) {
      this.sendSignal({ type: "call.reject", callId });
      return;
    }
    const callerName = typeof signal.callerDisplayName === "string" &&
      signal.callerDisplayName.trim()
      ? signal.callerDisplayName.trim() : "Контакт SKY";
    this.call = {
      callId,
      conversationId,
      media,
      peerName: callerName,
      role: "callee",
      offerSdp,
      pc: null,
      localStream: null,
      remoteStream: new MediaStream(),
      remoteDescriptionReady: false,
      pendingLocalIce: [],
      pendingRemoteIce: [],
      accepted: false,
      cancelWhenIdArrives: false,
    };
    this.title.textContent = callerName;
    this.setStatus(media === "video"
      ? "Входящий видеозвонок"
      : "Входящий аудиозвонок");
    this.renderActions("incoming", media);
    this.openDialog();
  }

  private async acceptIncoming(): Promise<void> {
    const call = this.call;
    if (!call || call.role !== "callee" || !call.callId || !call.offerSdp || call.accepted) return;
    if (typeof RTCPeerConnection === "undefined" ||
        !navigator.mediaDevices?.getUserMedia) {
      this.setStatus("Это устройство не поддерживает звонки.");
      return;
    }

    this.answerButton.disabled = true;
    this.setStatus("Подключаем микрофон и камеру…");
    try {
      await this.acquireMedia(call);
      const pc = this.createPeerConnection(call);
      await pc.setRemoteDescription({ type: "offer", sdp: call.offerSdp });
      call.remoteDescriptionReady = true;
      await this.flushRemoteIce(call);
      call.accepted = true;
      if (!this.sendSignal({ type: "call.accept", callId: call.callId })) {
        throw new Error("Соединение с сервером прервано.");
      }
      this.renderActions("active", call.media);
      this.setStatus("Подключаемся к собеседнику…");
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      const sdp = pc.localDescription?.sdp;
      if (!sdp || !this.sendSignal({ type: "call.answer", callId: call.callId, sdp })) {
        throw new Error("Не удалось отправить ответ на звонок.");
      }
    } catch (error) {
      this.sendSignal({ type: "call.end", callId: call.callId });
      this.finish(errorText(error), true);
    }
  }

  private rejectIncoming(): void {
    const call = this.call;
    if (call?.role !== "callee" || !call.callId) return;
    this.sendSignal({ type: "call.reject", callId: call.callId });
    this.finish();
  }

  private async acquireMedia(call: ActiveCall): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: call.media === "video"
        ? { width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, facingMode: "user" }
        : false,
    });
    if (this.call !== call) {
      for (const track of stream.getTracks()) track.stop();
      throw new Error("Звонок уже завершён.");
    }
    call.localStream = stream;
    this.localVideo.srcObject = stream;
    this.localVideo.hidden = call.media !== "video";
    if (call.media === "video") void this.localVideo.play().catch(() => undefined);
  }

  private createPeerConnection(call: ActiveCall): RTCPeerConnection {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    call.pc = pc;
    call.localStream?.getTracks().forEach((track) => pc.addTrack(track, call.localStream!));
    pc.onicecandidate = (event) => {
      if (!event.candidate || this.call !== call) return;
      const candidate = event.candidate.toJSON();
      if (!call.callId) call.pendingLocalIce.push(candidate);
      else this.sendSignal({ type: "call.ice", callId: call.callId, candidate });
    };
    pc.ontrack = (event) => {
      if (this.call !== call) return;
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      this.remoteVideo.srcObject = stream;
      this.remoteAudio.srcObject = stream;
      if (call.media === "video") {
        this.remoteVideo.hidden = false;
        void this.remoteVideo.play().catch(() => this.setStatus("Нажми на видео, чтобы включить воспроизведение."));
      } else {
        this.remoteVideo.hidden = true;
        void this.remoteAudio.play().catch(() => this.setStatus("Нажми, чтобы включить звук собеседника."));
      }
    };
    pc.onconnectionstatechange = () => {
      if (this.call !== call) return;
      if (pc.connectionState === "connected") {
        this.setStatus("На связи");
      } else if (pc.connectionState === "connecting") {
        this.setStatus("Устанавливаем защищённое соединение…");
      } else if (pc.connectionState === "failed") {
        this.finish("Не удалось соединить устройства. Проверь подключение к интернету и попробуй снова.");
      } else if (pc.connectionState === "disconnected") {
        this.setStatus("Восстанавливаем соединение…");
      }
    };
    return pc;
  }

  private flushLocalIce(call: ActiveCall): void {
    if (!call.callId) return;
    for (const candidate of call.pendingLocalIce.splice(0)) {
      this.sendSignal({ type: "call.ice", callId: call.callId, candidate });
    }
  }

  private async flushRemoteIce(call: ActiveCall): Promise<void> {
    if (!call.pc || !call.remoteDescriptionReady) return;
    for (const candidate of call.pendingRemoteIce.splice(0)) {
      await call.pc.addIceCandidate(candidate);
    }
  }

  private toggleMute(): void {
    const call = this.call;
    const track = call?.localStream?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    this.muteButton.textContent = track.enabled ? "Выключить микрофон" : "Включить микрофон";
    this.muteButton.setAttribute("aria-pressed", String(!track.enabled));
  }

  private toggleCamera(): void {
    const call = this.call;
    const track = call?.localStream?.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    this.cameraButton.textContent = track.enabled ? "Выключить камеру" : "Включить камеру";
    this.cameraButton.setAttribute("aria-pressed", String(!track.enabled));
  }

  private renderActions(state: "closed" | "incoming" | "outgoing" | "active", media: SkyCallMedia): void {
    this.answerButton.hidden = state !== "incoming";
    this.rejectButton.hidden = state !== "incoming";
    this.muteButton.hidden = state !== "active";
    this.cameraButton.hidden = state !== "active" || media !== "video";
    this.endButton.hidden = state === "closed" || state === "incoming";
    this.endButton.disabled = false;
    this.endButton.textContent = state === "outgoing" ? "Отменить" : "Завершить";
    this.answerButton.disabled = false;
    this.muteButton.textContent = "Выключить микрофон";
    this.cameraButton.textContent = "Выключить камеру";
    this.muteButton.setAttribute("aria-pressed", "false");
    this.cameraButton.setAttribute("aria-pressed", "false");
  }

  private openDialog(): void {
    if (!this.dialog.open) this.dialog.showModal();
  }

  private setStatus(message: string): void {
    this.status.textContent = message;
  }

  private showFailure(message: string): void {
    this.call = null;
    this.title.textContent = "Звонок";
    this.setStatus(message);
    this.renderActions("closed", "audio");
    this.endButton.hidden = false;
    this.endButton.textContent = "Закрыть";
    this.openDialog();
  }

  private finish(message?: string, keepDialog = false): void {
    const call = this.call;
    this.call = null;
    if (call) {
      if (call.pc) {
        call.pc.onicecandidate = null;
        call.pc.ontrack = null;
        call.pc.onconnectionstatechange = null;
        call.pc.close();
      }
      for (const track of call.localStream?.getTracks() ?? []) track.stop();
      for (const track of call.remoteStream.getTracks()) track.stop();
    }
    this.localVideo.pause();
    this.remoteVideo.pause();
    this.remoteAudio.pause();
    this.localVideo.srcObject = null;
    this.remoteVideo.srcObject = null;
    this.remoteAudio.srcObject = null;
    this.localVideo.hidden = true;
    this.remoteVideo.hidden = true;
    this.renderActions("closed", "audio");
    if (keepDialog && message) {
      this.title.textContent = "Звонок";
      this.setStatus(message);
      this.endButton.hidden = false;
      this.endButton.textContent = "Закрыть";
      this.openDialog();
    } else {
      this.dialog.close();
    }
  }
}
