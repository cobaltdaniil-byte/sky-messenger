import { Capacitor, registerPlugin } from "@capacitor/core";

export type SkyCallMedia = "audio" | "video";
type SkyAudioRoute = "earpiece" | "speaker";

interface NativeSkyAudioRoutePlugin {
  setRoute(options: { route: SkyAudioRoute }): Promise<{ route?: string; deviceName?: string; success?: boolean }>;
  clearRoute(): Promise<void>;
}

const NativeSkyAudioRoute = registerPlugin<NativeSkyAudioRoutePlugin>("SkyAudioRoute");

export interface SkyCallSignal {
  type: string;
  [key: string]: unknown;
}

export interface CallIceConfiguration {
  iceServers: RTCIceServer[];
  relayAvailable: boolean;
  expiresAt: number;
}
export type CallHistoryStatus = "completed" | "missed" | "no-answer" | "declined" | "cancelled" | "failed";

export interface CallHistoryEntry {
  id: string;
  conversationId: string;
  peerName: string;
  direction: "incoming" | "outgoing";
  media: SkyCallMedia;
  status: CallHistoryStatus;
  startedAt: number;
  finishedAt: number;
  durationSeconds: number;
}

export interface WebRtcCallControllerOptions {
  dialog: HTMLDialogElement;
  isConnected: () => boolean;
  getIceConfiguration: () => Promise<CallIceConfiguration>;
  sendSignal: (signal: SkyCallSignal) => boolean;
  onCallHistory?: (entry: CallHistoryEntry) => void;
  /** Native Android diagnostic mode: use TURN-only ICE to avoid unreliable direct UDP paths. */
  iceTransportPolicy?: RTCIceTransportPolicy;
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
  remoteIceOperations: Promise<void>;
  accepted: boolean;
  cancelWhenIdArrives: boolean;
  iceServers: RTCIceServer[];
  relayAvailable: boolean;
  connectionTimer: number | null;
  durationTimer: number | null;
  connectedAt: number | null;
  startedAt: number;
  historySaved: boolean;
  historySuppressed: boolean;
  connectedSignalSent: boolean;
  selectedIceRouteReported: boolean;
  iceFailurePromise: Promise<void> | null;
  remoteAudioEnabled: boolean;
  cameraFacing: "user" | "environment";
  iceCandidateTypes: Set<string>;
  remoteIceCandidateTypes: Set<string>;
  relayCandidateMissingReported: boolean;
  relayProbeStarted: boolean;
  relayProbeDetached: boolean;
  relayProbeSucceeded: boolean | null;
  relayProbeConnection: RTCPeerConnection | null;
  relayProbeTimer: number | null;
  relayProbeCompleteTimer: number | null;
  relayProbeStartTimer: number | null;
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
  private readonly audioMuteButton: HTMLButtonElement;
  private readonly cameraButton: HTMLButtonElement;
  private readonly speakerButton: HTMLButtonElement;
  private readonly audioRouteMenu: HTMLElement;
  private readonly earpieceRouteButton: HTMLButtonElement;
  private readonly speakerRouteButton: HTMLButtonElement;
  private readonly switchCameraButton: HTMLButtonElement;
  private audioRoute: SkyAudioRoute;
  private audioRouteApplied = false;
  private remoteAudioMuted = false;
  private readonly minimizeButton: HTMLButtonElement;
  private readonly footerNote: HTMLElement;
  private readonly diagnosticsPanel: HTMLDetailsElement;
  private readonly diagnosticsSummary: HTMLElement;
  private readonly diagnosticsLog: HTMLElement;
  private readonly diagnosticsCopyButton: HTMLButtonElement;
  private diagnosticEntries: Array<{ at: string; level: "info" | "warning" | "error"; message: string }> = [];
  private diagnosticMetadata = new Map<string, string>();
  private detachedRelayProbeCall: ActiveCall | null = null;
  private readonly miniPanel: HTMLElement;
  private readonly miniOpenButton: HTMLButtonElement;
  private readonly miniEndButton: HTMLButtonElement;
  private readonly miniTitle: HTMLElement;
  private readonly miniStatus: HTMLElement;
  private readonly isConnected: () => boolean;
  private readonly getIceConfiguration: () => Promise<CallIceConfiguration>;
  private readonly sendSignal: (signal: SkyCallSignal) => boolean;
  private readonly onCallHistory: ((entry: CallHistoryEntry) => void) | undefined;
  private readonly iceTransportPolicy: RTCIceTransportPolicy;
  private call: ActiveCall | null = null;

  constructor(options: WebRtcCallControllerOptions) {
    this.dialog = options.dialog;
    this.isConnected = options.isConnected;
    this.getIceConfiguration = options.getIceConfiguration;
    this.sendSignal = options.sendSignal;
    this.onCallHistory = options.onCallHistory;
    this.iceTransportPolicy = options.iceTransportPolicy ?? "all";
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
    this.audioMuteButton = this.required<HTMLButtonElement>("#sky-call-audio-mute");
    this.cameraButton = this.required<HTMLButtonElement>("#sky-call-camera");
    this.speakerButton = this.required<HTMLButtonElement>("#sky-call-speaker");
    this.audioRouteMenu = this.required<HTMLElement>("#sky-call-audio-route-menu");
    this.earpieceRouteButton = this.required<HTMLButtonElement>("#sky-call-route-earpiece");
    this.speakerRouteButton = this.required<HTMLButtonElement>("#sky-call-route-speaker");
    this.audioRoute = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
      ? "earpiece" : "speaker";
    this.updateAudioRouteUi();
    this.switchCameraButton = this.required<HTMLButtonElement>("#sky-call-switch-camera");
    this.minimizeButton = this.required<HTMLButtonElement>("#sky-call-minimize");
    this.footerNote = this.required<HTMLElement>("#sky-call-footer-note");
    this.diagnosticsPanel = this.required<HTMLDetailsElement>("#sky-call-diagnostics");
    this.diagnosticsSummary = this.required<HTMLElement>("#sky-call-diagnostics-summary");
    this.diagnosticsLog = this.required<HTMLElement>("#sky-call-diagnostics-log");
    this.diagnosticsCopyButton = this.required<HTMLButtonElement>("#sky-call-diagnostics-copy");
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

    document.addEventListener("visibilitychange", () => {
      const call = this.call;
      if (!call) return;
      const state = document.visibilityState;
      this.setDiagnosticMetadata("Видимость приложения", state);
      this.recordDiagnostic(
        "warning",
        "Во время звонка изменена видимость WebView: " + state + ".",
      );
    });
    window.addEventListener("offline", () => {
      const call = this.call;
      if (!call) return;
      this.setDiagnosticMetadata("Сеть устройства", "offline");
      this.recordDiagnostic("error", "Android сообщил об отключении сетевого соединения во время звонка.");
    });
    window.addEventListener("online", () => {
      const call = this.call;
      if (!call) return;
      this.setDiagnosticMetadata("Сеть устройства", "online");
      this.recordDiagnostic("info", "Android сообщил о восстановлении сетевого соединения во время звонка.");
    });

    this.answerButton.addEventListener("click", () => { void this.acceptIncoming(); });
    this.rejectButton.addEventListener("click", () => this.rejectIncoming());
    this.endButton.addEventListener("click", () => this.end());
    this.muteButton.addEventListener("click", () => this.toggleMute());
    this.audioMuteButton.addEventListener("click", () => this.toggleRemoteSound());
    this.cameraButton.addEventListener("click", () => this.toggleCamera());
    this.speakerButton.addEventListener("click", () => this.toggleAudioRouteMenu());
    this.earpieceRouteButton.addEventListener("click", () => { void this.selectAudioRoute("earpiece"); });
    this.speakerRouteButton.addEventListener("click", () => { void this.selectAudioRoute("speaker"); });
    this.dialog.addEventListener("click", (event) => {
      const target = event.target;
      if (target instanceof Node &&
          !this.audioRouteMenu.contains(target) &&
          !this.speakerButton.contains(target)) this.closeAudioRouteMenu();
    });
    this.switchCameraButton.addEventListener("click", () => { void this.switchCamera(); });
    this.minimizeButton.addEventListener("click", () => this.minimize());
    this.miniOpenButton.addEventListener("click", () => this.openDialog());
    this.miniEndButton.addEventListener("click", () => this.end());
    this.diagnosticsCopyButton.addEventListener("click", () => { void this.copyDiagnostics(); });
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

  private configureAudioSession(active: boolean): void {
    const navigatorWithAudioSession = navigator as Navigator & {
      audioSession?: { type: string };
    };
    const audioSession = navigatorWithAudioSession.audioSession;
    if (!audioSession) {
      this.setDiagnosticMetadata(
        "Audio session",
        active
          ? "браузер не поддерживает выбор разговорного аудиорежима; используется системная маршрутизация"
          : "не активна",
      );
      return;
    }
    try {
      audioSession.type = active ? "play-and-record" : "auto";
      this.setDiagnosticMetadata(
        "Audio session",
        active ? "play-and-record: запрос разговорного режима отправлен ОС" : "auto: сброшена после звонка",
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : "режим недоступен";
      this.setDiagnosticMetadata("Audio session", "не удалось изменить: " + detail);
    }
  }

  private reportMicrophoneProcessing(track: MediaStreamTrack): void {
    const settings = track.getSettings();
    const describe = (value: boolean | undefined): string =>
      value === true ? "включено" : value === false ? "выключено" : "не сообщается браузером";
    this.setDiagnosticMetadata("Эхоподавление", describe(settings.echoCancellation));
    this.setDiagnosticMetadata("Шумоподавление", describe(settings.noiseSuppression));
    this.setDiagnosticMetadata("Автоусиление микрофона", describe(settings.autoGainControl));
    this.recordDiagnostic(
      "info",
      "Обработка микрофона: эхоподавление — " + describe(settings.echoCancellation) +
        "; шумоподавление — " + describe(settings.noiseSuppression) +
        "; автоусиление — " + describe(settings.autoGainControl) + ".",
    );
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
    this.resetDiagnostics(call);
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
      this.setDiagnosticMetadata("TURN", ice.relayAvailable
        ? `настройки получены, ICE-серверов: ${ice.iceServers.length}`
        : "сервер не подтвердил наличие ретрансляции");
      this.recordDiagnostic("info", "Настройки TURN получены; проверяем доступность ретрансляции.");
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
      const name = error instanceof Error ? error.name : "UnknownError";
      this.recordDiagnostic("error", `${name}: ${errorText(error, call.media)}`);
      this.finish(errorText(error, call.media), true, "failed");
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
        this.finish(undefined, false, "cancelled");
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
        call.historySuppressed = true;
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
        this.recordDiagnostic("info", "Ответ собеседника принят браузером.");
        this.setDiagnosticMetadata("Удалённое описание", "установлено");
        call.remoteDescriptionReady = true;
        await this.flushRemoteIce(call);
        this.beginConnectionTimeout(call);
        this.setStatus("Подбираем сетевой маршрут…");
      } catch (error) {
        const detail = error instanceof Error ? error.message : "неизвестная ошибка";
        this.recordDiagnostic("error", "Ошибка обработки ответа собеседника: " + detail);
        this.finish("Не удалось принять ответ собеседника.", true);
      }
      return;
    }

    if (type === "call.ice") {
      const call = this.call;
      const candidate = signal.candidate;
      if (!call || !candidate || typeof candidate !== "object" || Array.isArray(candidate)) return;
      const ice = candidate as RTCIceCandidateInit;
      const candidateParts = typeof ice.candidate === "string" ? ice.candidate.toLowerCase().split(" ") : [];
      const markerIndex = candidateParts.indexOf("typ");
      const possibleRemoteType = markerIndex >= 0 ? candidateParts[markerIndex + 1] : undefined;
      const remoteType = possibleRemoteType &&
        ["host", "srflx", "prflx", "relay"].includes(possibleRemoteType)
        ? possibleRemoteType : undefined;
      if (remoteType) {
        call.remoteIceCandidateTypes.add(remoteType);
        this.setDiagnosticMetadata("Удалённые кандидаты", this.candidateTypesText(call.remoteIceCandidateTypes));
        this.recordDiagnostic("info", `Получен удалённый ${remoteType} ICE-адрес.`);
      }
      if (!call.pc || !call.remoteDescriptionReady) {
        call.pendingRemoteIce.push(ice);
      } else {
        await this.queueRemoteIceCandidates(call, [ice]);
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
      const call = this.call;
      const reason = endedReason(signal.reason);
      const connectionFailure = signal.reason === "connection_timeout" ||
        signal.reason === "connection_lost" || signal.reason === "connection_error";
      const outcome: CallHistoryStatus = call?.connectedAt !== null && call?.connectedAt !== undefined
        ? "completed"
        : signal.reason === "timeout"
          ? call?.role === "callee" ? "missed" : "no-answer"
          : signal.reason === "rejected"
            ? "declined"
            : signal.reason === "unavailable" || connectionFailure
              ? "failed" : "cancelled";
      if (connectionFailure) {
        await this.finalizeIceFailure(call, reason, false, outcome);
      } else {
        this.finish(reason, false, outcome);
      }
      return;
    }

    if (type === "call.error") {
      const message = typeof signal.message === "string" && signal.message.trim()
        ? signal.message : "Не удалось выполнить звонок.";
      const code = typeof signal.code === "string" ? signal.code : "unknown";
      this.recordDiagnostic("error", `Ошибка сервера звонков [${code}]: ${message}`);
      const call = this.call;
      if (call?.pc && /connection|ice/i.test(code)) {
        await this.finalizeIceFailure(call, message, false, "failed");
      } else {
        this.finish(message, true, "failed");
      }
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
    this.finish(undefined, false, call.connectedAt !== null ? "completed" : "cancelled");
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
      remoteIceOperations: Promise.resolve(),
      accepted: false,
      cancelWhenIdArrives: false,
      iceServers: [],
      relayAvailable: false,
      connectionTimer: null,
      durationTimer: null,
      connectedAt: null,
      startedAt: Date.now(),
      historySaved: false,
      historySuppressed: false,
      connectedSignalSent: false,
      selectedIceRouteReported: false,
      iceFailurePromise: null,
      remoteAudioEnabled: true,
      cameraFacing: "user",
      iceCandidateTypes: new Set<string>(),
      remoteIceCandidateTypes: new Set<string>(),
      relayCandidateMissingReported: false,
      relayProbeStarted: false,
      relayProbeDetached: false,
      relayProbeSucceeded: null,
      relayProbeConnection: null,
      relayProbeTimer: null,
      relayProbeCompleteTimer: null,
      relayProbeStartTimer: null,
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
    this.resetDiagnostics(call);
    this.recordDiagnostic("info", "Входящий вызов получен от сервера.");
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
      this.setDiagnosticMetadata("TURN", ice.relayAvailable
        ? `настройки получены, ICE-серверов: ${ice.iceServers.length}`
        : "сервер не подтвердил наличие ретрансляции");
      this.recordDiagnostic("info", "Настройки TURN получены; проверяем доступность ретрансляции.");
      await this.acquireMedia(call);
      const pc = this.createPeerConnection(call);
      await pc.setRemoteDescription({ type: "offer", sdp: call.offerSdp });
      this.recordDiagnostic("info", "Предложение собеседника принято браузером.");
      this.setDiagnosticMetadata("Удалённое описание", "установлено");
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
      const name = error instanceof Error ? error.name : "UnknownError";
      this.recordDiagnostic("error", `${name}: ${errorText(error, call.media)}`);
      if (call.callId) this.sendSignal({ type: "call.end", callId: call.callId });
      this.finish(errorText(error, call.media), true, "failed");
    }
  }

  private rejectIncoming(): void {
    const call = this.call;
    if (call?.role !== "callee" || !call.callId) return;
    this.sendSignal({ type: "call.reject", callId: call.callId });
    this.finish(undefined, false, "declined");
  }

  private async acquireMedia(call: ActiveCall): Promise<void> {
    // Native Android builds route calls to the selected communication device.
    // The browser PWA falls back to the platform's standard audio route.
    this.configureAudioSession(true);
    await this.applyInitialAudioRoute(call);
    if (this.call !== call) throw new Error("Звонок уже завершён.");

    const supported = navigator.mediaDevices.getSupportedConstraints();
    const audio: MediaTrackConstraints = {};
    if (supported.echoCancellation) audio.echoCancellation = { ideal: true };
    if (supported.noiseSuppression) audio.noiseSuppression = { ideal: true };
    if (supported.autoGainControl) audio.autoGainControl = { ideal: true };
    if (supported.channelCount) audio.channelCount = { ideal: 1 };

    const stream = await navigator.mediaDevices.getUserMedia({
      audio,
      video: call.media === "video"
        ? { width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, facingMode: call.cameraFacing }
        : false,
    });
    if (this.call !== call) {
      for (const track of stream.getTracks()) track.stop();
      throw new Error("Звонок уже завершён.");
    }
    call.localStream = stream;
    const microphoneTrack = stream.getAudioTracks()[0];
    if (microphoneTrack) this.reportMicrophoneProcessing(microphoneTrack);
    this.localVideo.srcObject = stream;
    this.localVideo.hidden = call.media !== "video";
    if (call.media === "video") void this.localVideo.play().catch(() => undefined);
  }

  private createPeerConnection(call: ActiveCall): RTCPeerConnection {
    if (!call.iceServers.length) throw new Error("Сервер не выдал настройки сетевого соединения.");
    const pc = new RTCPeerConnection({
      iceServers: call.iceServers,
      iceTransportPolicy: this.iceTransportPolicy,
      bundlePolicy: "max-bundle",
    });
    this.setDiagnosticMetadata("ICE policy", this.iceTransportPolicy);
    const configuredUrls = call.iceServers.flatMap((server) =>
      (Array.isArray(server.urls) ? server.urls : [server.urls])
        .filter((url): url is string => typeof url === "string")
        .map((url) => this.safeIceServerAddress(url))
    );
    this.setDiagnosticMetadata("ICE server URLs", configuredUrls.join(" | ") || "не указаны");
    call.pc = pc;
    call.localStream?.getTracks().forEach((track) => pc.addTrack(track, call.localStream!));
    this.setDiagnosticMetadata("Peer connection", pc.connectionState);
    this.setDiagnosticMetadata("Сбор ICE", pc.iceGatheringState);
    this.setDiagnosticMetadata("ICE connection", pc.iceConnectionState);
    this.recordDiagnostic("info", "Защищённый медиаканал создан; начинаем поиск сетевых маршрутов.");

    pc.onicecandidate = (event) => {
      if (this.call !== call) return;
      if (!event.candidate) {
        this.setDiagnosticMetadata("Сбор ICE", pc.iceGatheringState);
        this.recordDiagnostic("info", "Сбор локальных ICE-адресов завершён.");
        this.noteMissingRelayCandidate(call);
        return;
      }
      const candidateType = event.candidate.type;
      if (candidateType) call.iceCandidateTypes.add(candidateType);
      if (candidateType === "relay" && call.relayProbeStartTimer !== null) {
        window.clearTimeout(call.relayProbeStartTimer);
        call.relayProbeStartTimer = null;
      }
      this.setDiagnosticMetadata("Локальные кандидаты", this.candidateTypesText(call.iceCandidateTypes));
      this.recordDiagnostic("info", candidateType
        ? `Найден локальный ${candidateType} ICE-адрес (${event.candidate.protocol ?? "?"}).`
        : "Браузер сообщил ICE-адрес без типа.");
      console.info("[SKY calls] ICE candidate:", {
        type: candidateType ?? "unknown",
        protocol: event.candidate.protocol,
      });
      const candidate = event.candidate.toJSON();
      if (!call.callId) call.pendingLocalIce.push(candidate);
      else if (!this.sendSignal({ type: "call.ice", callId: call.callId, candidate })) {
        this.recordDiagnostic("error", "Не удалось передать ICE-адрес собеседнику через сервер сигнализации.");
      }
    };
    pc.onicegatheringstatechange = () => {
      if (this.call !== call) return;
      this.setDiagnosticMetadata("Сбор ICE", pc.iceGatheringState);
      this.recordDiagnostic("info", "Состояние сбора ICE: " + pc.iceGatheringState + ".");
      if (pc.iceGatheringState === "complete") this.noteMissingRelayCandidate(call);
    };
    pc.onicecandidateerror = (event) => {
      if (this.call !== call) return;
      const serverAddress = event.url ? this.safeIceServerAddress(event.url) : "адрес не указан";
      const errorCode = Number.isFinite(event.errorCode) ? String(event.errorCode) : "без кода";
      const errorMessage = event.errorText?.trim() || "сервер не ответил на ICE-проверку";
      const mediaAlreadyConnected = call.connectedAt !== null ||
        pc.connectionState === "connected" ||
        pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed";
      this.recordDiagnostic(
        mediaAlreadyConnected ? "warning" : "error",
        mediaAlreadyConnected
          ? `Запасной STUN/TURN-маршрут не ответил после подключения; текущий звонок продолжает работать. ICE ${errorCode}: ${errorMessage} [${serverAddress}]`
          : `ICE ${errorCode}: ${errorMessage} [${serverAddress}]`,
      );
      console.warn("[SKY calls] ICE candidate error:", {
        url: serverAddress,
        code: event.errorCode,
        text: errorMessage,
      });
    };
    pc.ontrack = (event) => {
      if (this.call !== call) return;
      this.recordDiagnostic("info", event.track.kind === "audio"
        ? "Получен аудиопоток собеседника."
        : "Получен видеопоток собеседника.");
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
        this.recordDiagnostic("warning", "Браузер заблокировал воспроизведение звука. Нажми «Звук».");
        this.setStatus("Нажми «Звук», чтобы разрешить воспроизведение собеседника.");
      });
    };
    pc.oniceconnectionstatechange = () => {
      if (this.call !== call) return;
      const state = pc.iceConnectionState;
      this.setDiagnosticMetadata("ICE connection", state);
      this.recordDiagnostic(state === "failed" ? "error" : "info", "Состояние ICE: " + state + ".");
      console.info("[SKY calls] ICE state:", state);
      if (state === "checking") {
        this.setStatus(call.media === "audio"
          ? "Подбираем сетевой маршрут для аудиозвонка…"
          : "Подбираем сетевой маршрут для видеозвонка…");
      } else if (state === "connected" || state === "completed") {
        this.markConnected(call);
      } else if (state === "disconnected") {
        this.setStatus("Связь прервалась. Пытаемся восстановить…");
        void this.recordIceConnectionStats(call, "disconnected");
      } else if (state === "failed") {
        void this.finalizeIceFailure(call, this.connectionFailureText(call), true);
      }
    };
    pc.onconnectionstatechange = () => {
      if (this.call !== call) return;
      this.setDiagnosticMetadata("Peer connection", pc.connectionState);
      if (pc.connectionState === "connected") {
        this.markConnected(call);
      } else if (pc.connectionState === "connecting") {
        this.recordDiagnostic("info", "Медиаканал устанавливается.");
        this.setStatus(call.media === "audio"
          ? "Подключаем аудиосвязь…"
          : "Подключаем аудио и видео…");
      } else if (pc.connectionState === "failed") {
        this.recordDiagnostic("error", "Браузер сообщил, что медиасоединение не удалось.");
        void this.finalizeIceFailure(call, this.connectionFailureText(call), true);
      } else if (pc.connectionState === "disconnected") {
        this.recordDiagnostic("warning", "Медиасоединение потеряно; браузер пытается восстановить его.");
        this.setStatus("Восстанавливаем соединение…");
      }
    };
    if (call.relayAvailable) {
      call.relayProbeStartTimer = window.setTimeout(() => {
        call.relayProbeStartTimer = null;
        if (this.call !== call || call.connectedAt !== null || call.iceCandidateTypes.has("relay")) return;
        this.recordDiagnostic(
          "warning",
          "За 8 секунд ICE не получил relay-кандидат. Проверяем TURN отдельно, не прерывая звонок.",
        );
        this.probeTurnRelay(call);
      }, 8_000);
    }
    return pc;
  }

  private beginConnectionTimeout(call: ActiveCall): void {
    if (call.connectionTimer !== null) window.clearTimeout(call.connectionTimer);
    call.connectionTimer = window.setTimeout(() => {
      if (this.call !== call || call.connectedAt !== null) return;
      void this.finalizeIceFailure(call, this.connectionFailureText(call), true);
    }, 35_000);
  }

  private markConnected(call: ActiveCall): void {
    if (this.call !== call || call.connectedAt !== null) return;
    call.connectedAt = Date.now();
    if (!call.selectedIceRouteReported) {
      call.selectedIceRouteReported = true;
      void this.recordSelectedIceRoute(call);
    }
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
    this.setDiagnosticMetadata("Результат", "соединение установлено");
    this.recordDiagnostic("info", "Соединение установлено; аудио/видео можно передавать.");
    this.diagnosticsPanel.open = false;
  }

  private async finalizeIceFailure(
    call: ActiveCall,
    message: string,
    notifyPeer: boolean,
    historyStatus: CallHistoryStatus = call.connectedAt !== null ? "completed" : "failed",
  ): Promise<void> {
    if (this.call !== call) return;
    if (!call.iceFailurePromise) {
      call.iceFailurePromise = (async () => {
        await this.recordIceConnectionStats(call, "failure");
        if (this.call !== call) return;
        if (notifyPeer && call.callId) {
          this.sendSignal({ type: "call.end", callId: call.callId });
        }
        this.finish(message, true, historyStatus);
      })();
    }
    await call.iceFailurePromise;
  }

  /**
   * Capture the ICE candidate-pair state before closing a failed peer connection.
   * Candidate IP addresses are intentionally omitted; ports and transport types
   * are enough to compare the paths without copying private network addresses.
   */
  private async recordIceConnectionStats(
    call: ActiveCall,
    trigger: "disconnected" | "failure",
  ): Promise<void> {
    const pc = call.pc;
    if (!pc) {
      this.setDiagnosticMetadata("ICE getStats", "Peer connection недоступен");
      return;
    }
    try {
      const report = await pc.getStats();
      if (this.call !== call) return;
      const rows = Array.from(report.values()) as unknown as Array<Record<string, unknown>>;
      const reportTypes = [...new Set(rows
        .map((entry) => typeof entry.type === "string" ? entry.type : "unknown"))].sort();
      const transports = rows.filter((entry) => entry.type === "transport");
      this.setDiagnosticMetadata("ICE stats types", reportTypes.join(", ") || "нет записей");
      this.setDiagnosticMetadata(
        "ICE transports",
        transports.length
          ? transports.map((entry) =>
            "state=" + String(entry.iceState ?? entry.dtlsState ?? "?") +
            "; pair=" + String(entry.selectedCandidatePairId ?? "нет")
          ).join(" | ")
          : "не возвращены",
      );
      const selectedPairId = transports
        .map((entry) => entry.selectedCandidatePairId)
        .find((value): value is string => typeof value === "string");
      const pairs = rows.filter((entry) => entry.type === "candidate-pair");
      const selectedPair = (selectedPairId
        ? pairs.find((entry) => entry.id === selectedPairId)
        : undefined) ?? pairs.find((entry) =>
          entry.selected === true ||
          (entry.state === "succeeded" && entry.nominated === true)
        );
      const candidateById = new Map(
        rows
          .filter((entry) =>
            entry.type === "local-candidate" || entry.type === "remote-candidate"
          )
          .map((entry) => [String(entry.id), entry] as const),
      );
      const candidateLabel = (candidateId: unknown): string => {
        const candidate = typeof candidateId === "string"
          ? candidateById.get(candidateId)
          : undefined;
        if (!candidate) return "unknown";
        const type = typeof candidate.candidateType === "string"
          ? candidate.candidateType : "unknown";
        const protocol = typeof candidate.protocol === "string"
          ? candidate.protocol.toLowerCase() : "?";
        const port = typeof candidate.port === "number"
          ? ":" + String(candidate.port) : "";
        const relayProtocol = typeof candidate.relayProtocol === "string"
          ? candidate.relayProtocol.toLowerCase() : "?";
        const turnServerPort = typeof candidate.url === "string"
          ? /:(\d{1,5})(?:[?#]|$)/.exec(candidate.url)?.[1] : undefined;
        const relayTransport = type === "relay"
          ? " (TURN " + relayProtocol + (turnServerPort ? ":" + turnServerPort : "") + ")"
          : "";
        const tcpType = typeof candidate.tcpType === "string"
          ? " tcpType=" + candidate.tcpType : "";
        return type + "/" + protocol + port + relayTransport + tcpType;
      };
      const count = (value: unknown): string =>
        typeof value === "number" && Number.isFinite(value) ? String(Math.round(value)) : "?";
      const routeLabel = (pair: Record<string, unknown>): string =>
        candidateLabel(pair.localCandidateId) + " ↔ " +
        candidateLabel(pair.remoteCandidateId);
      const pairScore = (pair: Record<string, unknown>): number =>
        (pair.id === selectedPairId || pair.selected === true ? 100 : 0) +
        (pair.nominated === true ? 30 : 0) +
        (pair.state === "succeeded" ? 20 : 0) +
        (pair.state === "in-progress" ? 10 : 0);
      const visiblePairs = [...pairs]
        .sort((left, right) => pairScore(right) - pairScore(left))
        .slice(0, 6);
      this.setDiagnosticMetadata(
        "Выбранный ICE-маршрут",
        selectedPair ? routeLabel(selectedPair) : "не выбран (нет успешной nominated-пары)",
      );
      this.setDiagnosticMetadata(
        "ICE getStats",
        pairs.length + " candidate-pair; " +
          (selectedPair ? "выбранная пара найдена" : "выбранная пара отсутствует"),
      );
      this.recordDiagnostic(
        trigger === "failure" ? "error" : "warning",
        "Снимок ICE getStats (" + trigger + "): " + pairs.length +
          " candidate-pair; selectedCandidatePairId=" + (selectedPairId ?? "нет") + ".",
      );
      if (!visiblePairs.length) {
        this.recordDiagnostic(
          "warning",
          "Браузер не вернул статистику candidate-pair; локальных/удалённых адресов для сравнения нет.",
        );
        return;
      }
      for (const [index, pair] of visiblePairs.entries()) {
        const rtt = typeof pair.currentRoundTripTime === "number" &&
          Number.isFinite(pair.currentRoundTripTime)
          ? Math.round(pair.currentRoundTripTime * 1000) + "ms" : "?";
        this.recordDiagnostic(
          selectedPair === pair ? "info" : "warning",
          "ICE-пара " + (index + 1) + ": state=" + String(pair.state ?? "?") +
            "; selected=" + String(pair.id === selectedPairId || pair.selected === true) +
            "; nominated=" + String(pair.nominated ?? "?") +
            "; writable=" + String(pair.writable ?? "?") +
            "; local=" + candidateLabel(pair.localCandidateId) +
            "; remote=" + candidateLabel(pair.remoteCandidateId) +
            "; requests=" + count(pair.requestsSent) + "/" + count(pair.requestsReceived) +
            "; responses=" + count(pair.responsesSent) + "/" + count(pair.responsesReceived) +
            "; RTT=" + rtt +
            "; bytes=" + count(pair.bytesSent) + "/" + count(pair.bytesReceived) + ".",
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "статистика недоступна";
      this.setDiagnosticMetadata("ICE getStats", "ошибка чтения статистики");
      this.recordDiagnostic("warning", "Не удалось получить ICE getStats перед закрытием: " + message);
    }
  }

  private async recordSelectedIceRoute(call: ActiveCall): Promise<void> {
    const pc = call.pc;
    if (!pc || this.call !== call) return;
    try {
      const report = await pc.getStats();
      if (this.call !== call) return;
      const rows = Array.from(report.values()) as unknown as Array<Record<string, unknown>>;
      const selectedPairId = rows
        .filter((entry) => entry.type === "transport")
        .map((entry) => entry.selectedCandidatePairId)
        .find((value): value is string => typeof value === "string");
      const pair = (selectedPairId
        ? rows.find((entry) => entry.id === selectedPairId && entry.type === "candidate-pair")
        : undefined) ?? rows.find((entry) =>
        entry.type === "candidate-pair" && entry.state === "succeeded" && entry.nominated === true
      );
      if (!pair) {
        this.setDiagnosticMetadata("Выбранный ICE-маршрут", "браузер не предоставил статистику пары");
        return;
      }
      const local = rows.find((entry) => entry.id === pair.localCandidateId && entry.type === "local-candidate");
      const remote = rows.find((entry) => entry.id === pair.remoteCandidateId && entry.type === "remote-candidate");
      const describe = (candidate: Record<string, unknown> | undefined): string => {
        if (!candidate) return "неизвестный";
        const type = typeof candidate.candidateType === "string" ? candidate.candidateType : "unknown";
        const protocol = typeof candidate.protocol === "string" ? candidate.protocol.toLowerCase() : "?";
        return type + "/" + protocol;
      };
      const localRoute = describe(local);
      const remoteRoute = describe(remote);
      this.setDiagnosticMetadata("Выбранный ICE-маршрут", localRoute + " ↔ " + remoteRoute);
      this.recordDiagnostic("info", "Фактически выбранный маршрут: " + localRoute + " ↔ " + remoteRoute + ". IP-адреса не записываются.");
    } catch {
      this.setDiagnosticMetadata("Выбранный ICE-маршрут", "статистика браузера недоступна");
    }
  }

  private flushLocalIce(call: ActiveCall): void {
    if (!call.callId) return;
    for (const candidate of call.pendingLocalIce.splice(0)) {
      this.sendSignal({ type: "call.ice", callId: call.callId, candidate });
    }
  }

  private async flushRemoteIce(call: ActiveCall): Promise<void> {
    if (!call.pc || !call.remoteDescriptionReady) return;
    const pending = call.pendingRemoteIce.splice(0);
    await this.queueRemoteIceCandidates(call, pending);
  }

  /**
   * Android WebView can deliver trickled ICE events while the initial pending
   * candidates are still being applied. Serialize every addIceCandidate call
   * so the native ICE agent never receives overlapping candidate mutations.
   */
  private queueRemoteIceCandidates(
    call: ActiveCall,
    candidates: RTCIceCandidateInit[],
  ): Promise<void> {
    if (!candidates.length) return call.remoteIceOperations;

    const operation = call.remoteIceOperations.then(async () => {
      if (this.call !== call) return;
      if (!call.pc || !call.remoteDescriptionReady) {
        call.pendingRemoteIce.push(...candidates);
        return;
      }

      for (const candidate of candidates) {
        if (this.call !== call || !call.pc) return;
        try {
          await call.pc.addIceCandidate(candidate);
        } catch (error) {
          const message = error instanceof Error ? error.message : "неизвестная ошибка";
          this.recordDiagnostic("error", "Удалённый ICE-адрес отклонён браузером: " + message);
          console.warn("[SKY calls] Remote ICE candidate was rejected:", error);
        }
      }
    });

    call.remoteIceOperations = operation.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "неизвестная ошибка";
      if (this.call === call) {
        this.recordDiagnostic("error", "Очередь удалённых ICE-адресов остановилась: " + message);
      }
    });
    return call.remoteIceOperations;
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

  private getNativeAudioRoutePlugin(): NativeSkyAudioRoutePlugin | null {
    // Custom Capacitor plugins are exposed to JavaScript through registerPlugin(),
    // not by reading the legacy window.Capacitor.Plugins namespace.
    return Capacitor.getPlatform() === "android" ? NativeSkyAudioRoute : null;
  }

  private updateAudioRouteUi(): void {
    const earpiece = this.audioRoute === "earpiece";
    const routeConfirmed = this.audioRouteApplied;
    this.speakerButton.classList.toggle("is-selected", routeConfirmed && !earpiece);
    this.speakerButton.setAttribute("aria-pressed", String(routeConfirmed && !earpiece));
    this.speakerButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent =
      routeConfirmed ? (earpiece ? "Телефон у уха" : "Громкая связь") : "Системный звук";
    this.earpieceRouteButton.setAttribute("aria-checked", String(routeConfirmed && earpiece));
    this.speakerRouteButton.setAttribute("aria-checked", String(routeConfirmed && !earpiece));
    this.earpieceRouteButton.classList.toggle("is-selected", routeConfirmed && earpiece);
    this.speakerRouteButton.classList.toggle("is-selected", routeConfirmed && !earpiece);
  }

  private toggleAudioRouteMenu(): void {
    const open = this.audioRouteMenu.hidden;
    this.audioRouteMenu.hidden = !open;
    this.speakerButton.setAttribute("aria-expanded", String(open));
    if (open) {
      const selected = this.audioRoute === "earpiece"
        ? this.earpieceRouteButton : this.speakerRouteButton;
      selected.focus();
    }
  }

  private closeAudioRouteMenu(): void {
    this.audioRouteMenu.hidden = true;
    this.speakerButton.setAttribute("aria-expanded", "false");
  }

  private toggleRemoteSound(): void {
    if (!this.call) return;
    this.remoteAudioMuted = !this.remoteAudioMuted;
    this.remoteAudio.muted = this.remoteAudioMuted;
    this.audioMuteButton.classList.toggle("is-selected", this.remoteAudioMuted);
    this.audioMuteButton.setAttribute("aria-pressed", String(this.remoteAudioMuted));
    this.audioMuteButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent =
      this.remoteAudioMuted ? "Включить звук" : "Звук";
    this.setStatus(this.remoteAudioMuted
      ? "Звук собеседника выключен. Твой микрофон продолжает работать."
      : "Звук собеседника включён.");
    this.recordDiagnostic("info", this.remoteAudioMuted
      ? "Пользователь выключил входящий звук; микрофон не затронут."
      : "Пользователь включил входящий звук.");
  }

  private async applyInitialAudioRoute(call: ActiveCall): Promise<void> {
    const nativeRoute = this.getNativeAudioRoutePlugin();
    if (!nativeRoute) {
      this.setDiagnosticMetadata(
        "Вывод звука",
        this.audioRoute === "earpiece"
          ? "запрошен режим телефона; браузерная версия не имеет доступа к разговорному динамику"
          : "системный аудиовыход браузера",
      );
      return;
    }
    try {
      const result = await nativeRoute.setRoute({ route: this.audioRoute });
      if (this.call !== call) return;
      this.audioRouteApplied = true;
      this.updateAudioRouteUi();
      const routeName = this.audioRoute === "earpiece" ? "Телефон у уха" : "Громкая связь";
      this.setDiagnosticMetadata("Вывод звука", result.deviceName || routeName);
      this.recordDiagnostic("info", "Android выбрал аудиовыход: " + (result.deviceName || routeName) + ".");
    } catch (error) {
      const detail = error instanceof Error ? error.message : "устройство недоступно";
      this.setDiagnosticMetadata("Вывод звука", "ошибка выбора: " + detail);
      this.recordDiagnostic("warning", "Не удалось выбрать аудиовыход Android: " + detail);
    }
  }

  private async selectAudioRoute(route: SkyAudioRoute): Promise<void> {
    const call = this.call;
    if (!call) return;
    const nativeRoute = this.getNativeAudioRoutePlugin();
    if (nativeRoute) {
      try {
        const result = await nativeRoute.setRoute({ route });
        if (this.call !== call) return;
        this.audioRoute = route;
        this.audioRouteApplied = true;
        this.updateAudioRouteUi();
        this.closeAudioRouteMenu();
        const routeName = route === "earpiece" ? "Телефон у уха" : "Громкая связь";
        this.setStatus("Режим звука: " + (result.deviceName || routeName) + ".");
        this.setDiagnosticMetadata("Вывод звука", result.deviceName || routeName);
        this.recordDiagnostic("info", "Android переключил аудио на " + (result.deviceName || routeName) + ".");
        return;
      } catch (error) {
        const detail = error instanceof Error ? error.message : "устройство недоступно";
        this.setStatus("Не удалось переключить аудиовыход: " + detail);
        this.recordDiagnostic("warning", "Переключение аудио Android не выполнено: " + detail);
        return;
      }
    }

    const audio = this.remoteAudio as HTMLAudioElement & {
      setSinkId?: (deviceId: string) => Promise<void>;
    };
    const devices = navigator.mediaDevices as MediaDevices & {
      selectAudioOutput?: () => Promise<MediaDeviceInfo>;
    };
    if (typeof audio.setSinkId !== "function") {
      this.closeAudioRouteMenu();
      this.setStatus(
        "Эта версия браузера не управляет разговорным и основным динамиками телефона. Нужен нативный Android-мост; пока звук использует системный маршрут.",
      );
      this.recordDiagnostic("warning", "Выбор аудиовыхода недоступен в этом браузере: setSinkId отсутствует.");
      return;
    }

    try {
      const outputs = (await devices.enumerateDevices()).filter((device) => device.kind === "audiooutput");
      const pattern = route === "earpiece"
        ? /earpiece|receiver|handset|телефон|разговорн|слухов/i
        : /speaker|loudspeaker|динамик/i;
      let selected = outputs.find((device) => pattern.test(device.label)) ?? null;
      if (!selected && route === "speaker" && typeof devices.selectAudioOutput === "function") {
        selected = await devices.selectAudioOutput();
      }
      if (this.call !== call) return;
      if (!selected) {
        this.setStatus(route === "earpiece"
          ? "Браузер не предоставил разговорный динамик телефона."
          : "Браузер не предоставил отдельный громкий динамик.");
        this.recordDiagnostic("warning", "Аудиовыход не найден для режима " + route + ".");
        return;
      }
      await audio.setSinkId(selected.deviceId);
      if (this.call !== call) return;
      this.audioRoute = route;
      this.audioRouteApplied = true;
      this.updateAudioRouteUi();
      this.closeAudioRouteMenu();
      this.setStatus("Вывод звука: " + (selected.label || (route === "earpiece" ? "телефон" : "динамик")) + ".");
      this.setDiagnosticMetadata("Вывод звука", selected.label || route);
      this.recordDiagnostic("info", "Выбран аудиовыход браузера: " + (selected.label || route) + ".");
    } catch (error) {
      const message = error instanceof Error ? error.message : "устройство не выбрано";
      this.setStatus("Не удалось переключить аудиовыход: " + message);
    }
  }

  private clearNativeAudioRoute(): void {
    const nativeRoute = this.getNativeAudioRoutePlugin();
    if (!nativeRoute) return;
    void nativeRoute.clearRoute().catch((error: unknown) => {
      console.warn("[SKY calls] Could not reset Android audio route:", error);
    });
  }

  private renderActions(state: "closed" | "incoming" | "outgoing" | "active", media: SkyCallMedia): void {
    this.dialog.dataset.callState = state;
    this.answerButton.hidden = state !== "incoming";
    this.rejectButton.hidden = state !== "incoming";
    this.muteButton.hidden = state !== "active";
    this.speakerButton.hidden = state !== "active";
    this.audioMuteButton.hidden = state !== "active";
    this.cameraButton.hidden = state !== "active" || media !== "video";
    this.switchCameraButton.hidden = state !== "active" || media !== "video";
    this.minimizeButton.hidden = state !== "outgoing" && state !== "active";
    this.endButton.hidden = state === "closed" || state === "incoming";
    this.endButton.disabled = false;
    this.answerButton.disabled = false;
    this.duration.textContent = "";
    this.remoteAudioMuted = false;
    this.remoteAudio.muted = false;
    this.closeAudioRouteMenu();
    this.muteButton.classList.remove("is-selected");
    this.audioMuteButton.classList.remove("is-selected");
    this.cameraButton.classList.remove("is-selected");
    this.muteButton.setAttribute("aria-pressed", "false");
    this.audioMuteButton.setAttribute("aria-pressed", "false");
    this.cameraButton.setAttribute("aria-pressed", "false");
    this.muteButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent = "Микрофон";
    this.audioMuteButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent = "Звук";
    this.updateAudioRouteUi();
    this.cameraButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent = "Камера";
    this.endButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent =
      state === "outgoing" ? "Отменить вызов" : "Завершить";
  }

  private setIdentity(name: string): void {
    this.title.textContent = name;
    this.avatar.textContent = initials(name);
    this.avatar.setAttribute("aria-label", "Аватар " + name);
  }

  private resetStandaloneDiagnostics(message: string): void {
    this.diagnosticEntries = [];
    this.diagnosticMetadata = new Map<string, string>([
      ["Тип звонка", "не начат"],
      ["TURN", "настройки ещё не запрошены"],
      ["Peer connection", "не создан"],
    ]);
    this.diagnosticsPanel.open = true;
    this.renderDiagnosticEntries();
    this.recordDiagnostic("error", message);
  }

  private resetDiagnostics(call: ActiveCall): void {
    this.cancelDetachedRelayProbe();
    this.diagnosticEntries = [];
    this.diagnosticMetadata = new Map<string, string>([
      ["Тип звонка", call.media === "audio" ? "аудио" : "видео"],
      ["Роль устройства", call.role === "caller" ? "инициатор" : "ответивший"],
      ["TURN", "настройки ещё не получены"],
      ["Отдельная проверка TURN", "не запускалась"],
      ["Peer connection", "ещё не создан"],
      ["Сбор ICE", "new"],
      ["ICE connection", "new"],
      ["ICE policy", this.iceTransportPolicy],
      ["ICE server URLs", "ожидают получения настроек"],
      ["Локальные кандидаты", "пока нет"],
      ["Удалённые кандидаты", "пока нет"],
    ]);
    this.diagnosticsPanel.open = true;
    this.renderDiagnosticEntries();
    this.recordDiagnostic("info", "Диагностика включена; ожидаем сетевые события.");
  }

  private cancelDetachedRelayProbe(): void {
    const call = this.detachedRelayProbeCall;
    if (!call) return;
    if (call.relayProbeTimer !== null) window.clearTimeout(call.relayProbeTimer);
    if (call.relayProbeCompleteTimer !== null) window.clearTimeout(call.relayProbeCompleteTimer);
    if (call.relayProbeStartTimer !== null) window.clearTimeout(call.relayProbeStartTimer);
    call.relayProbeTimer = null;
    call.relayProbeCompleteTimer = null;
    call.relayProbeStartTimer = null;
    call.relayProbeDetached = false;
    if (call.relayProbeConnection) {
      call.relayProbeConnection.onicecandidate = null;
      call.relayProbeConnection.onicecandidateerror = null;
      call.relayProbeConnection.onicegatheringstatechange = null;
      call.relayProbeConnection.close();
      call.relayProbeConnection = null;
    }
    this.detachedRelayProbeCall = null;
  }

  private setDiagnosticMetadata(key: string, value: string): void {
    this.diagnosticMetadata.set(key, value);
  }

  private candidateTypesText(types: Set<string>): string {
    return types.size ? [...types].sort().join(", ") : "не обнаружены";
  }

  private noteMissingRelayCandidate(call: ActiveCall): void {
    if (this.call !== call || call.iceCandidateTypes.has("relay") ||
        !call.relayAvailable || call.relayCandidateMissingReported ||
        call.pc?.iceGatheringState !== "complete") return;
    call.relayCandidateMissingReported = true;
    this.recordDiagnostic(
      "error",
      "TURN не выдал relay-адрес браузеру. Ни одного локального relay-кандидата нет после завершения ICE-сбора.",
    );
    this.setDiagnosticMetadata("Отдельная проверка TURN", "запускается");
    this.probeTurnRelay(call);
  }

  private probeTurnRelay(call: ActiveCall): void {
    if (this.call !== call || call.relayProbeStarted || !call.iceServers.length) return;
    if (call.relayProbeStartTimer !== null) window.clearTimeout(call.relayProbeStartTimer);
    call.relayProbeStartTimer = null;
    call.relayProbeStarted = true;

    const turnUrls = call.iceServers.flatMap((server) => {
      const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
      return urls
        .filter((url): url is string => typeof url === "string" && /^turns?:/i.test(url))
        .map((url) => ({ server, url }));
    });
    const transports = (["udp", "tcp"] as const).map((transport) => ({
      transport,
      entry: turnUrls.find(({ url }) =>
        new RegExp("(?:[?&])transport=" + transport + "(?:&|$)", "i").test(url)
      ),
    })).filter((item): item is {
      transport: "udp" | "tcp";
      entry: { server: RTCIceServer; url: string };
    } => Boolean(item.entry));

    const results = new Map<"udp" | "tcp", string>();
    const hasUdp = transports.some((item) => item.transport === "udp");
    const hasTcp = transports.some((item) => item.transport === "tcp");
    const portFor = (transport: "udp" | "tcp"): string => {
      const url = transports.find((item) => item.transport === transport)?.entry.url;
      return url ? /:(\d+)(?:[/?#]|$)/.exec(url)?.[1] ?? "неизвестен" : "нет";
    };
    const statusText = (): string => {
      const udp = results.get("udp") ?? (hasUdp ? "проверяется" : "нет в настройках");
      const tcp = results.get("tcp") ?? (hasTcp ? "ожидает проверки" : "нет в настройках");
      return "UDP (" + portFor("udp") + "): " + udp + "; TCP (" + portFor("tcp") + "): " + tcp;
    };

    this.setDiagnosticMetadata("Отдельная проверка TURN", statusText());
    this.recordDiagnostic(
      "warning",
      "Проверяем TURN по отдельности: сначала UDP, затем TCP. Ошибка одного транспорта не смешивается с результатом другого.",
    );

    if (!transports.length) {
      call.relayProbeSucceeded = false;
      this.setDiagnosticMetadata("Отдельная проверка TURN", "UDP и TCP: адреса отсутствуют в настройках");
      this.recordDiagnostic("error", "В настройках нет отдельных TURN URL с transport=udp или transport=tcp.");
      return;
    }

    const runTransport = (index: number): void => {
      if (this.call !== call &&
          !(call.relayProbeDetached && this.detachedRelayProbeCall === call)) return;
      if (index >= transports.length) {
        const anyRelay = [...results.values()].includes("relay получен");
        call.relayProbeSucceeded = anyRelay;
        this.setDiagnosticMetadata(
          "Отдельная проверка TURN",
          statusText(),
        );
        const primaryCallConnected = this.call === call && call.connectedAt !== null;
        this.recordDiagnostic(
          anyRelay ? "info" : primaryCallConnected ? "warning" : "error",
          anyRelay
            ? "Итог TURN: как минимум один транспорт выдал relay-кандидат. Основной звонок проверяем отдельно."
            : primaryCallConnected
              ? "Запасной TURN-маршрут не ответил, но основной звонок уже подключён и продолжает работать."
              : "Итог TURN: ни UDP, ни TCP не выдали relay-кандидат на этом устройстве.",
        );
        if (this.detachedRelayProbeCall === call) this.detachedRelayProbeCall = null;
        call.relayProbeDetached = false;
        if (this.call !== call) {
          this.setStatus("Звонок завершён. Отдельная проверка TURN завершена; результаты сохранены в отчёте.");
        }
        return;
      }

      const selectedTransport = transports[index];
      if (!selectedTransport) return;
      const { transport, entry } = selectedTransport;
      const port = /:(\d+)(?:[/?#]|$)/.exec(entry.url)?.[1] ?? "unknown";
      const transportLabel = transport.toUpperCase() + ":" + port;
      let probe: RTCPeerConnection;
      try {
        probe = new RTCPeerConnection({
          iceServers: [{ ...entry.server, urls: entry.url }],
          iceTransportPolicy: "relay",
        });
        call.relayProbeConnection = probe;
        probe.createDataChannel("sky-turn-probe-" + transport);
      } catch (error) {
        const detail = error instanceof Error ? error.message : "неизвестная ошибка";
        results.set(transport, "ошибка запуска");
        this.setDiagnosticMetadata("Отдельная проверка TURN", statusText());
        this.recordDiagnostic("error", "TURN/" + transportLabel + ": проверка не запустилась: " + detail);
        runTransport(index + 1);
        return;
      }

      let completed = false;
      const complete = (success: boolean, message: string): void => {
        if (completed) return;
        completed = true;
        results.set(transport, success ? "relay получен" : "relay не получен");
        if (call.relayProbeTimer !== null) window.clearTimeout(call.relayProbeTimer);
        if (call.relayProbeCompleteTimer !== null) window.clearTimeout(call.relayProbeCompleteTimer);
        call.relayProbeTimer = null;
        call.relayProbeCompleteTimer = null;
        if (call.relayProbeConnection === probe) call.relayProbeConnection = null;
        probe.onicecandidate = null;
        probe.onicecandidateerror = null;
        probe.onicegatheringstatechange = null;
        try {
          probe.close();
        } catch {
          // The probe may already have been closed by browser shutdown.
        }
        this.setDiagnosticMetadata("Отдельная проверка TURN", statusText());
        const primaryCallConnected = this.call === call && call.connectedAt !== null;
        this.recordDiagnostic(
          success ? "info" : primaryCallConnected ? "warning" : "error",
          !success && primaryCallConnected
            ? message + " Основной звонок уже подключён; запасной маршрут на него не влияет."
            : message,
        );
        runTransport(index + 1);
      };

      probe.onicecandidate = (event) => {
        if (!event.candidate || event.candidate.type !== "relay") return;
        complete(
          true,
          "TURN/" + transportLabel + ": получен relay-кандидат (ICE protocol " +
            (event.candidate.protocol ?? "неизвестен") + ").",
        );
      };
      probe.onicegatheringstatechange = () => {
        if (probe.iceGatheringState !== "complete" || call.relayProbeCompleteTimer !== null) return;
        call.relayProbeCompleteTimer = window.setTimeout(() => {
          complete(
            false,
            "TURN/" + transportLabel + ": сбор ICE завершился без relay-кандидата.",
          );
        }, 250);
      };
      probe.onicecandidateerror = (event) => {
        const serverAddress = event.url ? this.safeIceServerAddress(event.url) : "адрес не указан";
        const errorCode = Number.isFinite(event.errorCode) ? String(event.errorCode) : "без кода";
        const errorMessage = event.errorText?.trim() || "сервер не ответил на ICE-проверку";
        const interfaceMismatch = event.errorCode === 701 &&
          /address not associated with (the )?desired network interface/i.test(errorMessage);
        const primaryCallConnected = this.call === call && call.connectedAt !== null;
        this.recordDiagnostic(
          primaryCallConnected ? "warning" : "error",
          primaryCallConnected
            ? "Запасной TURN/" + transportLabel + " не ответил (ICE " + errorCode + "): " +
              errorMessage + ". Основной звонок уже подключён и продолжает работать."
            : interfaceMismatch && transport === "tcp"
              ? "TURN/TCP отклонён браузером: локальный адрес сокета не совпал с выбранным сетевым интерфейсом. ICE 701 [" + serverAddress + "]"
              : "Отдельная проверка TURN/" + transportLabel + " — ICE " +
                errorCode + ": " + errorMessage + " [" + serverAddress + "]",
        );
      };
      call.relayProbeTimer = window.setTimeout(() => {
        complete(
          false,
          "TURN/" + transportLabel + ": relay-кандидат не получен за 10 секунд.",
        );
      }, 10_000);

      void probe.createOffer()
        .then((offer) => {
          if (completed ||
              (this.call !== call && !(call.relayProbeDetached && this.detachedRelayProbeCall === call)) ||
              call.relayProbeConnection !== probe) return;
          return probe.setLocalDescription(offer);
        })
        .catch((error: unknown) => {
          if (completed ||
              (this.call !== call && !(call.relayProbeDetached && this.detachedRelayProbeCall === call))) return;
          const detail = error instanceof Error ? error.message : "неизвестная ошибка";
          complete(false, "TURN/" + transport.toUpperCase() + ": ошибка проверки: " + detail);
        });
    };

    runTransport(0);
  }

  private safeIceServerAddress(value: string): string {
    const separator = value.indexOf(":");
    if (separator <= 0) return "адрес скрыт";
    const protocol = value.slice(0, separator).toLowerCase();
    if (!["stun", "stuns", "turn", "turns"].includes(protocol)) return "адрес скрыт";
    let authority = value.slice(separator + 1);
    if (authority.startsWith("//")) authority = authority.slice(2);
    const queryIndex = authority.indexOf("?");
    const query = queryIndex >= 0 ? authority.slice(queryIndex + 1) : "";
    if (queryIndex >= 0) authority = authority.slice(0, queryIndex);
    const hashIndex = authority.indexOf("#");
    if (hashIndex >= 0) authority = authority.slice(0, hashIndex);
    const pathStart = authority.indexOf("/");
    if (pathStart >= 0) authority = authority.slice(0, pathStart);
    const userInfoEnd = authority.lastIndexOf("@");
    if (userInfoEnd >= 0) authority = authority.slice(userInfoEnd + 1);
    authority = [...authority].filter((character) => character.charCodeAt(0) > 32).join("");
    const transport = /(?:^|&)transport=(udp|tcp)(?:&|$)/i.exec(query)?.[1]?.toLowerCase();
    return authority
      ? protocol + ":" + authority + (transport ? "?transport=" + transport : "")
      : "адрес скрыт";
  }

  private renderDiagnosticEntries(): void {
    const last = this.diagnosticEntries[this.diagnosticEntries.length - 1];
    this.diagnosticsSummary.textContent = last
      ? (last.level === "error" ? "Ошибка: " : "Диагностика: ") + last.message
      : "Диагностика подключения включена.";
    this.diagnosticsLog.textContent = this.diagnosticEntries
      .map((entry) => `${entry.at} [${entry.level.toUpperCase()}] ${entry.message}`)
      .join("\n");
    this.diagnosticsPanel.dataset.hasErrors = String(this.diagnosticEntries.some((entry) => entry.level === "error"));
  }

  private recordDiagnostic(level: "info" | "warning" | "error", message: string): void {
    const at = new Date().toLocaleTimeString("ru-RU", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    this.diagnosticEntries.push({ at, level, message });
    if (this.diagnosticEntries.length > 40) this.diagnosticEntries.splice(0, this.diagnosticEntries.length - 40);
    this.renderDiagnosticEntries();
    if (level === "error") this.diagnosticsPanel.open = true;
  }

  private async copyDiagnostics(): Promise<void> {
    const metadata = [...this.diagnosticMetadata.entries()].map(([key, value]) => `${key}: ${value}`);
    const events = this.diagnosticEntries.map((entry) =>
      `${entry.at} [${entry.level.toUpperCase()}] ${entry.message}`
    );
    const report = [
      "SKY — отчёт диагностики звонка",
      "Дата: " + new Date().toISOString(),
      ...metadata,
      "",
      "События:",
      ...(events.length ? events : ["Событий пока нет."]),
    ].join("\n");
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(report);
      } else {
        const input = document.createElement("textarea");
        input.value = report;
        input.setAttribute("readonly", "");
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.append(input);
        input.select();
        const copied = document.execCommand("copy");
        input.remove();
        if (!copied) throw new Error("clipboard_unavailable");
      }
      this.diagnosticsSummary.textContent = "Отчёт скопирован. Можно вставить его сюда.";
    } catch {
      this.recordDiagnostic("warning", "Не удалось скопировать отчёт автоматически; выдели текст диагностики вручную.");
    }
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
    if (call.relayProbeSucceeded === true && !call.iceCandidateTypes.has("relay")) {
      return call.media === "audio"
        ? "TURN на этом устройстве отвечает, но основной звонок не собрал сетевой маршрут. Не удалось согласовать соединение между устройствами."
        : "TURN на этом устройстве отвечает, но основной звонок не собрал сетевой маршрут. Не удалось согласовать медиасоединение между устройствами.";
    }
    if (call.relayProbeSucceeded === false) {
      return call.media === "audio"
        ? "Отдельная проверка на этом устройстве не получила TURN-адрес. Открой отчёт диагностики и проверь ICE-ошибку."
        : "Отдельная проверка на этом устройстве не получила TURN-адрес. Открой отчёт диагностики и проверь ICE-ошибку.";
    }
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
    this.resetStandaloneDiagnostics(message);
    this.setIdentity("Звонок");
    this.setStatus(message);
    this.duration.textContent = "";
    this.renderActions("closed", "audio");
    this.endButton.hidden = false;
    this.endButton.querySelector<HTMLElement>(".sky-call-control-label")!.textContent = "Закрыть";
    this.openDialog();
  }

  private finish(message?: string, keepDialog = false, historyStatus?: CallHistoryStatus): void {
    const call = this.call;
    if (call && !call.historySaved && !call.historySuppressed) {
      call.historySaved = true;
      const finishedAt = Date.now();
      const status = historyStatus ?? (call.connectedAt !== null ? "completed" : "cancelled");
      const durationSeconds = call.connectedAt === null
        ? 0 : Math.max(0, Math.floor((finishedAt - call.connectedAt) / 1000));
      try {
        this.onCallHistory?.({
          id: call.callId ?? crypto.randomUUID(),
          conversationId: call.conversationId,
          peerName: call.peerName,
          direction: call.role === "caller" ? "outgoing" : "incoming",
          media: call.media,
          status,
          startedAt: call.startedAt,
          finishedAt,
          durationSeconds,
        });
      } catch (error) {
        console.warn("[SKY calls] Could not save call history:", error);
      }
    }
    const preserveRelayProbe = Boolean(call?.relayProbeStarted && call.relayProbeConnection);
    if (call && preserveRelayProbe) {
      // The diagnostic probe outlives the media call so UDP/TCP results remain available.
      call.relayProbeDetached = true;
      this.detachedRelayProbeCall = call;
      keepDialog = true;
      message = message ?? "Звонок завершён. Дожидаемся результатов проверки TURN…";
      this.recordDiagnostic(
        "warning",
        "Медиазвонок завершён; диагностическая проверка UDP/TCP продолжает работу и сохранит оба результата в этом отчёте.",
      );
    }
    this.call = null;
    this.clearNativeAudioRoute();
    this.configureAudioSession(false);
    this.miniPanel.hidden = true;
    if (call) {
      if (call.connectionTimer !== null) window.clearTimeout(call.connectionTimer);
      if (call.durationTimer !== null) window.clearInterval(call.durationTimer);
      if (call.relayProbeStartTimer !== null) window.clearTimeout(call.relayProbeStartTimer);
      if (!preserveRelayProbe) {
        if (call.relayProbeTimer !== null) window.clearTimeout(call.relayProbeTimer);
        if (call.relayProbeCompleteTimer !== null) window.clearTimeout(call.relayProbeCompleteTimer);
        call.relayProbeTimer = null;
        call.relayProbeCompleteTimer = null;
        if (call.relayProbeConnection) {
          call.relayProbeConnection.onicecandidate = null;
          call.relayProbeConnection.onicecandidateerror = null;
          call.relayProbeConnection.onicegatheringstatechange = null;
          call.relayProbeConnection.close();
          call.relayProbeConnection = null;
        }
      }
      if (call.pc) {
        call.pc.onicecandidate = null;
        call.pc.ontrack = null;
        call.pc.onconnectionstatechange = null;
        call.pc.oniceconnectionstatechange = null;
        call.pc.onicecandidateerror = null;
        call.pc.onicegatheringstatechange = null;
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
    this.remoteAudioMuted = false;
    this.audioMuteButton.setAttribute("aria-pressed", "false");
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
