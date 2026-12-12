export type SkyCallMedia = "audio" | "video";

export interface SkyCallSignal {
  type: string;
  [key: string]: unknown;
}

export interface CallIceConfiguration {
  iceServers: RTCIceServer[];
  relayAvailable: boolean;
  expiresAt: number;
}

export interface WebRtcCallControllerOptions {
  dialog: HTMLDialogElement;
  isConnected: () => boolean;
  getIceConfiguration: () => Promise<CallIceConfiguration>;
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
  iceServers: RTCIceServer[];
  relayAvailable: boolean;
  connectionTimer: number | null;
  durationTimer: number | null;
  connectedAt: number | null;
  connectedSignalSent: boolean;
  remoteAudioEnabled: boolean;
  cameraFacing: "user" | "environment";
  iceCandidateTypes: Set<string>;
}

function errorText(error: unknown, media: SkyCallMedia = "video"): string {
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return media === "audio"
      ? "Разреши SKY доступ к микрофону в настройках браузера."
      : "Разреши SKY доступ к микрофону и камере в настройках браузера.";
  }
  if (error instanceof DOMException && error.name === "NotFoundError") {
    return media === "audio"
      ? "На устройстве не найден микрофон."
      : "На устройстве не найден микрофон или камера.";
  }
  if (error instanceof DOMException && error.name === "NotReadableError") {
    return media === "audio"
      ? "Микрофон уже используется другим приложением."
      : "Микрофон или камера уже используются другим приложением.";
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
    case "connection_timeout": return "Не удалось соединить устройства. Попробуй ещё раз.";
    case "server_shutdown": return "Звонок завершён сервером.";
    default: return "Звонок завершён.";
  }
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 2).map((word) => Array.from(word)[0] ?? "").join("").toUpperCase() || "SKY";
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  return String(minutes).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
}

/**
 * Browser WebRTC client. Authenticated HTTPS fetch supplies short-lived TURN
 * credentials; the signalling socket carries SDP/ICE only; media is DTLS-SRTP.
 */
export class WebRtcCallController {
  private readonly dialog: HTMLDialogElement;
  private readonly title: HTMLElement;
  private readonly status: HTMLElement;
  private readonly avatar: HTMLElement;
  private readonly duration: HTMLElement;
  private readonly localVideo: HTMLVideoElement;
  private readonly remoteVideo: HTMLVideoElement;
  private readonly remoteAudio: HTMLAudioElement;
  private readonly answerButton: HTMLButtonElement;
  private readonly rejectButton: HTMLButtonElement;
  private readonly endButton: HTMLButtonElement;
  private readonly muteButton: HTMLButtonElement;
  private readonly cameraButton: HTMLButtonElement;
  private readonly speakerButton: HTMLButtonElement;
  private readonly switchCameraButton: HTMLButtonElement;
  private readonly minimizeButton: HTMLButtonElement;
  private readonly footerNote: HTMLElement;
  private readonly miniPanel: HTMLElement;
  private readonly miniOpenButton: HTMLButtonElement;
  private readonly miniEndButton: HTMLButtonElement;
  private readonly miniTitle: HTMLElement;
  private readonly miniStatus: HTMLElement;
  private readonly isConnected: () => boolean;
  private readonly getIceConfiguration: () => Promise<CallIceConfiguration>;
  private readonly sendSignal: (signal: SkyCallSignal) => boolean;
  private call: ActiveCall | null = null;

  constructor(options: WebRtcCallControllerOptions) {
    this.dialog = options.dialog;
    this.isConnected = options.isConnected;
    this.getIceConfiguration = options.getIceConfiguration;
    this.sendSignal = options.sendSignal;
    this.title = this.required<HTMLElement>("#sky-call-title");
    this.status = this.required<HTMLElement>("#sky-call-status");
    this.avatar = this.required<HTMLElement>("#sky-call-avatar");
    this.duration = this.required<HTMLElement>("#sky-call-duration");
    this.localVideo = this.required<HTMLVideoElement>("#sky-call-local-video");
    this.remoteVideo = this.required<HTMLVideoElement>("#sky-call-remote-video");
    this.remoteAudio = this.required<HTMLAudioElement>("#sky-call-remote-audio");
    this.answerButton = this.required<HTMLButtonElement>("#sky-call-answer");
    this.rejectButton = this.required<HTMLButtonElement>("#sky-call-reject");
    this.endButton = this.required<HTMLButtonElement>("#sky-call-end");
    this.muteButton = this.required<HTMLButtonElement>("#sky-call-mute");
    this.cameraButton = this.required<HTMLButtonElement>("#sky-call-camera");
    this.speakerButton = this.required<HTMLButtonElement>("#sky-call-speaker");
    this.switchCameraButton = this.required<HTMLButtonElement>("#sky-call-switch-camera");
    this.minimizeButton = this.required<HTMLButtonElement>("#sky-call-minimize");
    this.footerNote = this.required<HTMLElement>("#sky-call-footer-note");
    this.miniPanel = document.querySelector<HTMLElement>("#sky-call-mini") ??
      (() => { throw new Error("Missing call UI element: #sky-call-mini"); })();
    this.miniOpenButton = this.miniPanel.querySelector<HTMLButtonElement>("#sky-call-mini-open") ??
      (() => { throw new Error("Missing call UI element: #sky-call-mini-open"); })();
    this.miniEndButton = this.miniPanel.querySelector<HTMLButtonElement>("#sky-call-mini-end") ??
      (() => { throw new Error("Missing call UI element: #sky-call-mini-end"); })();
    this.miniTitle = this.miniPanel.querySelector<HTMLElement>("#sky-call-mini-title") ??
      (() => { throw new Error("Missing call UI element: #sky-call-mini-title"); })();
    this.miniStatus = this.miniPanel.querySelector<HTMLElement>("#sky-call-mini-status") ??
      (() => { throw new Error("Missing call UI element: #sky-call-mini-status"); })();

    this.answerButton.addEventListener("click", () => { void this.acceptIncoming(); });
    this.rejectButton.addEventListener("click", () => this.rejectIncoming());
    this.endButton.addEventListener("click", () => this.end());
    this.muteButton.addEventListener("click", () => this.toggleMute());
    this.cameraButton.addEventListener("click", () => this.toggleCamera());
    this.speakerButton.addEventListener("click", () => this.toggleRemoteAudio());
    this.switchCameraButton.addEventListener("click", () => { void this.switchCamera(); });
    this.minimizeButton.addEventListener("click", () => this.minimize());
    this.miniOpenButton.addEventListener("click", () => this.openDialog());
    this.miniEndButton.addEventListener("click", () => this.end());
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

    const call = this.createCallState(conversationId, peerName, media, "caller");
    this.call = call;
    this.setIdentity(peerName);
    this.setCallMedia(media);
    this.setStatus("Подготавливаем защищённый звонок…");
    this.renderActions("outgoing", media);
    this.openDialog();

    try {
      const ice = await this.getIceConfiguration();
      if (this.call !== call) return;
      call.iceServers = ice.iceServers;
      call.relayAvailable = ice.relayAvailable;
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
      this.finish(errorText(error, call.media), true);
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
        this.setStatus("Собеседник ответил. Подключаем устройства…");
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
        this.beginConnectionTimeout(call);
        this.setStatus("Подбираем сетевой маршрут…");
      } catch {
        this.finish("Не удалось принять ответ собеседника.", true);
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
        } catch (error) {
          console.warn("[SKY calls] Remote ICE candidate was rejected:", error);
        }
      }
      return;
    }

    if (type === "call.connected") {
      const call = this.call;
      if (call && call.connectedAt === null) this.markConnected(call);
      return;
    }

    if (type === "call.ended") {
      if (!this.call) return;
      const reason = endedReason(signal.reason);
      const connectionFailure = signal.reason === "connection_timeout" ||
        signal.reason === "connection_lost" || signal.reason === "connection_error";
      this.finish(reason, connectionFailure);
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

  private createCallState(
    conversationId: string,
    peerName: string,
    media: SkyCallMedia,
    role: "caller" | "callee",
  ): ActiveCall {
    return {
      callId: null,
      conversationId,
      media,
      peerName,
      role,
      pc: null,
      localStream: null,
      remoteStream: new MediaStream(),
      remoteDescriptionReady: false,
      pendingLocalIce: [],
      pendingRemoteIce: [],
      accepted: false,
      cancelWhenIdArrives: false,
      iceServers: [],
      relayAvailable: false,
      connectionTimer: null,
      durationTimer: null,
      connectedAt: null,
      connectedSignalSent: false,
      remoteAudioEnabled: true,
      cameraFacing: "user",
      iceCandidateTypes: new Set<string>(),
    };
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
    const call = this.createCallState(conversationId, callerName, media, "callee");
    call.callId = callId;
    call.offerSdp = offerSdp;
    this.call = call;
    this.setIdentity(callerName);
    this.setCallMedia(media);
    this.setStatus(media === "video" ? "Входящий видеозвонок" : "Входящий аудиозвонок");
    this.renderActions("incoming", media);
    this.openDialog();
  }

  private async acceptIncoming(): Promise<void> {
    const call = this.call;
    if (!call || call.role !== "callee" || !call.callId ||
        !call.offerSdp || call.accepted) return;
    if (typeof RTCPeerConnection === "undefined" ||
        !navigator.mediaDevices?.getUserMedia) {
      this.setStatus("Это устройство не поддерживает звонки.");
      return;
    }

    this.answerButton.disabled = true;
    this.setStatus(call.media === "audio"
      ? "Подготавливаем микрофон…"
      : "Подготавливаем микрофон и камеру…");
    try {
      const ice = await this.getIceConfiguration();
      if (this.call !== call) return;
      call.iceServers = ice.iceServers;
      call.relayAvailable = ice.relayAvailable;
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
      this.setStatus("Подбираем сетевой маршрут…");
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      const sdp = pc.localDescription?.sdp;
      if (!sdp || !this.sendSignal({ type: "call.answer", callId: call.callId, sdp })) {
        throw new Error("Не удалось отправить ответ на звонок.");
      }
      this.beginConnectionTimeout(call);
    } catch (error) {
      if (call.callId) this.sendSignal({ type: "call.end", callId: call.callId });
      this.finish(errorText(error, call.media), true);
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
        ? { width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, facingMode: call.cameraFacing }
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
    if (!call.iceServers.length) throw new Error("Сервер не выдал настройки сетевого соединения.");
    const pc = new RTCPeerConnection({
      iceServers: call.iceServers,
      iceTransportPolicy: "all",
      bundlePolicy: "max-bundle",
    });
    call.pc = pc;
    call.localStream?.getTracks().forEach((track) => pc.addTrack(track, call.localStream!));
    pc.onicecandidate = (event) => {
      if (!event.candidate || this.call !== call) return;
      const candidateType = event.candidate.type;
      if (candidateType) call.iceCandidateTypes.add(candidateType);
      console.info("[SKY calls] ICE candidate:", {
        type: candidateType ?? "unknown",
        protocol: event.candidate.protocol,
      });
      const candidate = event.candidate.toJSON();
      if (!call.callId) call.pendingLocalIce.push(candidate);
      else this.sendSignal({ type: "call.ice", callId: call.callId, candidate });
    };
    pc.onicecandidateerror = (event) => {
      console.warn("[SKY calls] ICE candidate error:", {
        url: event.url,
        code: event.errorCode,
        text: event.errorText,
      });
    };
    pc.ontrack = (event) => {
      if (this.call !== call) return;
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      this.remoteVideo.srcObject = stream;
      this.remoteAudio.srcObject = stream;
      // The audio element owns playback for both call types; mute video to avoid doubled audio.
      this.remoteVideo.muted = true;
      if (call.media === "video") {
        this.remoteVideo.hidden = false;
        void this.remoteVideo.play().catch(() => this.setStatus("Нажми на видео, чтобы включить изображение."));
      } else {
        this.remoteVideo.hidden = true;
      }
      void this.remoteAudio.play().catch(() => {
        this.setStatus("Нажми «Звук», чтобы разрешить воспроизведение собеседника.");
      });
    };
    pc.oniceconnectionstatechange = () => {
      if (this.call !== call) return;
      const state = pc.iceConnectionState;
      console.info("[SKY calls] ICE state:", state);
      if (state === "checking") {
        this.setStatus(call.media === "audio"
          ? "Подбираем сетевой маршрут для аудиозвонка…"
          : "Подбираем сетевой маршрут для видеозвонка…");
      } else if (state === "connected" || state === "completed") {
        this.markConnected(call);
      } else if (state === "disconnected") {
        this.setStatus("Связь прервалась. Пытаемся восстановить…");
      } else if (state === "failed") {
        if (call.callId) this.sendSignal({ type: "call.end", callId: call.callId });
        this.finish(this.connectionFailureText(call), true);
      }
    };
    pc.onconnectionstatechange = () => {
      if (this.call !== call) return;
      if (pc.connectionState === "connected") {
        this.markConnected(call);
      } else if (pc.connectionState === "connecting") {
        this.setStatus(call.media === "audio"
          ? "Подключаем аудиосвязь…"
          : "Подключаем аудио и видео…");
      } else if (pc.connectionState === "failed") {
        if (call.callId) this.sendSignal({ type: "call.end", callId: call.callId });
        this.finish(this.connectionFailureText(call), true);
      } else if (pc.connectionState === "disconnected") {
        this.setStatus("Восстанавливаем соединение…");
      }
    };
    return pc;
  }

  private beginConnectionTimeout(call: ActiveCall): void {
    if (call.connectionTimer !== null) window.clearTimeout(call.connectionTimer);
    call.connectionTimer = window.setTimeout(() => {
      if (this.call !== call || call.connectedAt !== null) return;
      this.finish(this.connectionFailureText(call), true);
      if (call.callId) this.sendSignal({ type: "call.end", callId: call.callId });
    }, 35_000);
  }

  private markConnected(call: ActiveCall): void {
    if (this.call !== call || call.connectedAt !== null) return;
    call.connectedAt = Date.now();
    if (call.connectionTimer !== null) window.clearTimeout(call.connectionTimer);
    call.connectionTimer = null;
    this.setStatus("На связи");
    this.duration.textContent = "00:00";
    call.durationTimer = window.setInterval(() => {
      if (this.call !== call || call.connectedAt === null) return;
      const elapsed = formatDuration(Date.now() - call.connectedAt);
      this.duration.textContent = elapsed;
      if (!this.miniPanel.hidden) this.miniStatus.textContent = "На связи · " + elapsed;
    }, 1000);
    if (!call.connectedSignalSent && call.callId) {
      call.connectedSignalSent = true;
      this.sendSignal({ type: "call.connected", callId: call.callId });
    }
    this.dialog.dataset.callState = "active";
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
    this.muteButton.classList.toggle("is-selected", !track.enabled);
    this.muteButton.setAttribute("aria-pressed", String(!track.enabled));
    this.muteButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent =
      track.enabled ? "Микрофон" : "Микрофон выкл.";
  }

  private toggleCamera(): void {
    const call = this.call;
    const track = call?.localStream?.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    this.cameraButton.classList.toggle("is-selected", !track.enabled);
    this.cameraButton.setAttribute("aria-pressed", String(!track.enabled));
    this.cameraButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent =
      track.enabled ? "Камера" : "Камера выкл.";
  }

  private async switchCamera(): Promise<void> {
    const call = this.call;
    if (!call || call.media !== "video" || !call.pc) return;
    const sender = call.pc.getSenders().find((item) => item.track?.kind === "video");
    const previousTrack = call.localStream?.getVideoTracks()[0];
    if (!sender || !previousTrack) return;

    const nextFacing = call.cameraFacing === "user" ? "environment" : "user";
    let temporaryStream: MediaStream | null = null;
    try {
      temporaryStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          width: { ideal: 1280, max: 1920 },
          height: { ideal: 720, max: 1080 },
          facingMode: { ideal: nextFacing },
        },
      });
      const nextTrack = temporaryStream.getVideoTracks()[0];
      if (!nextTrack || this.call !== call) {
        for (const track of temporaryStream.getTracks()) track.stop();
        return;
      }
      await sender.replaceTrack(nextTrack);
      call.localStream?.removeTrack(previousTrack);
      call.localStream?.addTrack(nextTrack);
      this.localVideo.srcObject = call.localStream;
      call.cameraFacing = nextFacing;
      previousTrack.stop();
      temporaryStream.removeTrack(nextTrack);
      void this.localVideo.play().catch(() => undefined);
      this.setStatus(call.connectedAt === null ? "Подключаем видеосвязь…" : "На связи");
    } catch (error) {
      for (const track of temporaryStream?.getTracks() ?? []) track.stop();
      this.setStatus("Не удалось переключить камеру: " + errorText(error, "video"));
    }
  }

  private toggleRemoteAudio(): void {
    const call = this.call;
    if (!call) return;
    call.remoteAudioEnabled = !call.remoteAudioEnabled;
    this.remoteAudio.muted = !call.remoteAudioEnabled;
    this.speakerButton.classList.toggle("is-selected", !call.remoteAudioEnabled);
    this.speakerButton.setAttribute("aria-pressed", String(!call.remoteAudioEnabled));
    this.speakerButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent =
      call.remoteAudioEnabled ? "Звук" : "Звук выкл.";
  }

  private renderActions(state: "closed" | "incoming" | "outgoing" | "active", media: SkyCallMedia): void {
    this.dialog.dataset.callState = state;
    this.answerButton.hidden = state !== "incoming";
    this.rejectButton.hidden = state !== "incoming";
    this.muteButton.hidden = state !== "active";
    this.speakerButton.hidden = state !== "active";
    this.cameraButton.hidden = state !== "active" || media !== "video";
    this.switchCameraButton.hidden = state !== "active" || media !== "video";
    this.minimizeButton.hidden = state !== "outgoing" && state !== "active";
    this.endButton.hidden = state === "closed" || state === "incoming";
    this.endButton.disabled = false;
    this.answerButton.disabled = false;
    this.duration.textContent = "";
    this.muteButton.classList.remove("is-selected");
    this.speakerButton.classList.remove("is-selected");
    this.cameraButton.classList.remove("is-selected");
    this.muteButton.setAttribute("aria-pressed", "false");
    this.speakerButton.setAttribute("aria-pressed", "false");
    this.cameraButton.setAttribute("aria-pressed", "false");
    this.muteButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent = "Микрофон";
    this.speakerButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent = "Звук";
    this.cameraButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent = "Камера";
    this.endButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent =
      state === "outgoing" ? "Отменить вызов" : "Завершить";
  }

  private setIdentity(name: string): void {
    this.title.textContent = name;
    this.avatar.textContent = initials(name);
    this.avatar.setAttribute("aria-label", "Аватар " + name);
  }

  private setCallMedia(media: SkyCallMedia): void {
    this.dialog.dataset.callMedia = media;
    this.footerNote.textContent = media === "audio"
      ? "Голосовой звонок. Аудио передаётся по защищённому медиаканалу."
      : "Звук и видео передаются по защищённому медиаканалу.";
  }

  private minimize(): void {
    if (!this.call || !this.dialog.open) return;
    this.miniTitle.textContent = this.call.peerName;
    this.miniStatus.textContent = this.call.connectedAt === null
      ? this.status.textContent || "Звонок соединяется…"
      : "На связи · " + this.duration.textContent;
    this.miniPanel.hidden = false;
    this.dialog.close();
  }

  private openDialog(): void {
    this.miniPanel.hidden = true;
    if (!this.dialog.open) this.dialog.showModal();
  }

  private setStatus(message: string): void {
    this.status.textContent = message;
    if (!this.miniPanel.hidden) this.miniStatus.textContent = message;
  }

  private connectionFailureText(call: ActiveCall): string {
    if (call.iceCandidateTypes.has("relay")) {
      return call.media === "audio"
        ? "TURN-маршрут найден, но аудиосвязь не установилась. Попробуй другую сеть."
        : "TURN-маршрут найден, но медиасвязь не установилась. Попробуй другую сеть.";
    }
    return call.media === "audio"
      ? "Не удалось найти сетевой маршрут для аудио. TURN-ретрансляция не выдала адрес. Попробуй Wi-Fi или другую сеть."
      : "Не удалось найти сетевой маршрут для аудио и видео. TURN-ретрансляция не выдала адрес. Попробуй Wi-Fi или другую сеть.";
  }

  private showFailure(message: string): void {
    this.call = null;
    this.setIdentity("Звонок");
    this.setStatus(message);
    this.duration.textContent = "";
    this.renderActions("closed", "audio");
    this.endButton.hidden = false;
    this.endButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent = "Закрыть";
    this.openDialog();
  }

  private finish(message?: string, keepDialog = false): void {
    const call = this.call;
    this.call = null;
    this.miniPanel.hidden = true;
    if (call) {
      if (call.connectionTimer !== null) window.clearTimeout(call.connectionTimer);
      if (call.durationTimer !== null) window.clearInterval(call.durationTimer);
      if (call.pc) {
        call.pc.onicecandidate = null;
        call.pc.ontrack = null;
        call.pc.onconnectionstatechange = null;
        call.pc.oniceconnectionstatechange = null;
        call.pc.onicecandidateerror = null;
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
    this.remoteAudio.muted = false;
    this.renderActions("closed", "audio");
    if (keepDialog && message) {
      this.setIdentity("Звонок");
      this.setStatus(message);
      this.endButton.hidden = false;
      this.endButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent = "Закрыть";
      this.openDialog();
    } else {
      this.dialog.close();
      delete this.dialog.dataset.callState;
      delete this.dialog.dataset.callMedia;
    }
  }
}
