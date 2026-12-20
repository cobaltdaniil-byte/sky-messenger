import { detectVoiceAudioContentType, type VoiceMessageMetadata } from "../voice-message-format.js";

export interface VoiceAudioPlayerOptions {
  source: string;
  durationMs?: number;
  samples?: readonly number[];
  contentType?: VoiceMessageMetadata["contentType"];
}

const SEEK_STEPS = 1_000;

export function formatVoiceAudioTime(totalSeconds: number): string {
  const safeSeconds = Number.isFinite(totalSeconds)
    ? Math.max(0, Math.floor(totalSeconds))
    : 0;
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0");
}

export function voiceAudioProgress(currentTime: number, duration: number): number {
  if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 0) return 0;
  return Math.max(0, Math.min(SEEK_STEPS, Math.round((currentTime / duration) * SEEK_STEPS)));
}

export function voiceAudioSeekTime(progress: number, duration: number): number {
  if (!Number.isFinite(progress) || !Number.isFinite(duration) || duration <= 0) return 0;
  const boundedProgress = Math.max(0, Math.min(SEEK_STEPS, progress));
  return (boundedProgress / SEEK_STEPS) * duration;
}

export function voiceAudioProgressFromPointer(
  clientX: number,
  trackLeft: number,
  trackWidth: number,
): number {
  if (!Number.isFinite(clientX) || !Number.isFinite(trackLeft) ||
      !Number.isFinite(trackWidth) || trackWidth <= 0) return 0;
  const fraction = Math.max(0, Math.min(1, (clientX - trackLeft) / trackWidth));
  return Math.round(fraction * SEEK_STEPS);
}

export function voiceAudioWaveformHeight(sample: number): number {
  const safeSample = Number.isFinite(sample) ? Math.max(0, Math.min(100, sample)) : 0;
  const amplitude = Math.sqrt(safeSample / 100);
  const level = 14 + amplitude * 82;
  return 6 + level * 0.28;
}

/** Builds the same custom, pointer-seekable player for composer previews and chat history. */
export function createVoiceAudioPlayer(options: VoiceAudioPlayerOptions): HTMLDivElement {
  const root = document.createElement("div");
  root.className = "sky-voice-audio";

  const playButton = document.createElement("button");
  playButton.className = "sky-voice-play";
  playButton.type = "button";
  const playIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  playIcon.classList.add("sky-voice-icon", "sky-voice-icon-play");
  playIcon.setAttribute("viewBox", "0 0 24 24");
  playIcon.setAttribute("aria-hidden", "true");
  playIcon.setAttribute("focusable", "false");
  const playShape = document.createElementNS("http://www.w3.org/2000/svg", "path");
  playShape.setAttribute("d", "M8 5.8a1.2 1.2 0 0 1 1.82-1.03l10.1 6.05a1.38 1.38 0 0 1 0 2.36l-10.1 6.05A1.2 1.2 0 0 1 8 18.2V5.8Z");
  playIcon.append(playShape);

  const pauseIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  pauseIcon.classList.add("sky-voice-icon", "sky-voice-icon-pause");
  pauseIcon.setAttribute("viewBox", "0 0 24 24");
  pauseIcon.setAttribute("aria-hidden", "true");
  pauseIcon.setAttribute("focusable", "false");
  const pauseBarLeft = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  pauseBarLeft.setAttribute("x", "5.5");
  pauseBarLeft.setAttribute("y", "4.5");
  pauseBarLeft.setAttribute("width", "4.8");
  pauseBarLeft.setAttribute("height", "15");
  pauseBarLeft.setAttribute("rx", "1.5");
  const pauseBarRight = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  pauseBarRight.setAttribute("x", "13.7");
  pauseBarRight.setAttribute("y", "4.5");
  pauseBarRight.setAttribute("width", "4.8");
  pauseBarRight.setAttribute("height", "15");
  pauseBarRight.setAttribute("rx", "1.5");
  pauseIcon.append(pauseBarLeft, pauseBarRight);
  playButton.append(playIcon, pauseIcon);
  playButton.setAttribute("aria-label", "Воспроизвести голосовое сообщение");
  playButton.title = "Воспроизвести";

  const track = document.createElement("div");
  track.className = "sky-voice-track";
  track.setAttribute("role", "slider");
  track.setAttribute("tabindex", "0");
  track.setAttribute("aria-label", "Перемотка голосового сообщения");
  track.setAttribute("aria-valuemin", "0");
  track.setAttribute("aria-valuemax", String(SEEK_STEPS));
  track.setAttribute("aria-valuenow", "0");
  track.setAttribute("aria-valuetext", "00:00 из 00:00");

  const bars = document.createElement("div");
  bars.className = "sky-voice-waveform-bars";
  bars.setAttribute("aria-hidden", "true");
  const sourceSamples = options.samples ?? [];
  const barCount = 56;
  for (let index = 0; index < barCount; index += 1) {
    const sampleIndex = sourceSamples.length === 0
      ? -1
      : Math.min(
        sourceSamples.length - 1,
        Math.floor((index / Math.max(1, barCount - 1)) * sourceSamples.length),
      );
    const sample = sampleIndex < 0
      ? 16 + Math.round(Math.abs(Math.sin(index * 0.73)) * 34)
      : sourceSamples[sampleIndex] ?? 12;
    const bar = document.createElement("span");
    bar.className = "sky-voice-waveform-bar";
    bar.style.height = voiceAudioWaveformHeight(sample).toFixed(1) + "px";
    bars.append(bar);
  }

  const playhead = document.createElement("span");
  playhead.className = "sky-voice-playhead";
  playhead.setAttribute("aria-hidden", "true");
  track.append(bars, playhead);

  const time = document.createElement("span");
  time.className = "sky-voice-time";
  const current = document.createElement("span");
  current.className = "sky-voice-time-current";
  current.textContent = "00:00";
  const separator = document.createElement("span");
  separator.className = "sky-voice-time-separator";
  separator.textContent = "/";
  separator.setAttribute("aria-hidden", "true");
  const total = document.createElement("span");
  total.className = "sky-voice-time-total";
  total.textContent = formatVoiceAudioTime((options.durationMs ?? 0) / 1000);
  time.append(current, separator, total);

  const error = document.createElement("span");
  error.className = "sky-voice-error";
  error.setAttribute("role", "status");
  error.hidden = true;

  const audio = document.createElement("audio");
  audio.className = "sky-voice-audio-source";
  const isRemoteVoice = options.source.startsWith("/api/v1/conversations/");
  const isPreparedRecording = options.source.startsWith("blob:");
  audio.preload = isRemoteVoice ? "none" : isPreparedRecording ? "auto" : "metadata";
  if (!isRemoteVoice) audio.src = options.source;
  audio.setAttribute("playsinline", "");
  audio.setAttribute("aria-hidden", "true");

  let remoteObjectUrl: string | null = null;
  let remoteLoadPromise: Promise<void> | null = null;
  let playbackStartInFlight = false;

  const ensureRemoteVoiceLoaded = async (): Promise<void> => {
    if (!isRemoteVoice || remoteObjectUrl) return;
    if (remoteLoadPromise) return remoteLoadPromise;

    const loading = (async () => {
      const response = await fetch(options.source, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "audio/webm, audio/ogg, audio/mp4, audio/mpeg" },
      });
      if (!response.ok) {
        throw new Error("Сервер не отдал голосовой файл (HTTP " + response.status + ").");
      }

      const responseType = (response.headers.get("Content-Type") ?? "")
        .split(";")[0]?.trim().toLowerCase() ?? "";
      const contentType = options.contentType ?? responseType;
      const supportedTypes = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg"];
      if (!supportedTypes.includes(contentType)) {
        throw new Error("Сервер вернул не аудиофайл. Тип ответа: " + (responseType || "не указан") + ".");
      }
      if (responseType && supportedTypes.includes(responseType) && responseType !== contentType) {
        throw new Error("Формат файла не совпадает с метаданными голосового сообщения.");
      }

      const bytes = await response.arrayBuffer();
      if (bytes.byteLength < 64 || bytes.byteLength > 6 * 1024 * 1024) {
        throw new Error("Размер загруженного голосового файла некорректен.");
      }
      const signature = detectVoiceAudioContentType(
        new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 32)),
      );
      if (!signature) {
        throw new Error("Загруженный файл не распознан как поддерживаемое аудио.");
      }
      if (signature !== contentType) {
        throw new Error("Содержимое аудиофайла не совпадает с указанным форматом.");
      }

      const blob = new Blob([bytes], { type: contentType });
      remoteObjectUrl = URL.createObjectURL(blob);
      audio.src = remoteObjectUrl;

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (error?: Error): void => {
          if (settled) return;
          settled = true;
          audio.removeEventListener("canplay", onCanPlay);
          audio.removeEventListener("error", onLoadError);
          if (error) reject(error);
          else resolve();
        };
        const onCanPlay = (): void => finish();
        const onLoadError = (): void => finish(new Error(
          "Браузер скачал файл, но не смог декодировать аудиодорожку (кодек или контейнер не поддерживается).",
        ));
        audio.addEventListener("canplay", onCanPlay, { once: true });
        audio.addEventListener("error", onLoadError, { once: true });
        audio.load();
        if (audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) finish();
      });
    })();

    remoteLoadPromise = loading;
    try {
      await loading;
    } finally {
      if (remoteLoadPromise === loading) remoteLoadPromise = null;
    }
  };

  let pendingSeek: number | null = null;
  let activePointerId: number | null = null;
  const knownDuration = Math.max(0, (options.durationMs ?? 0) / 1000);
  const getDuration = (): number => Number.isFinite(audio.duration) && audio.duration > 0
    ? audio.duration
    : knownDuration;

  const renderProgress = (progress: number, currentTime: number): void => {
    const duration = getDuration();
    const shownTime = pendingSeek === null
      ? currentTime
      : voiceAudioSeekTime(pendingSeek, duration);
    const currentLabel = formatVoiceAudioTime(shownTime);
    const totalLabel = formatVoiceAudioTime(duration);
    const boundedProgress = Math.max(0, Math.min(SEEK_STEPS, progress));
    const percent = (boundedProgress / SEEK_STEPS) * 100;
    track.setAttribute("aria-valuenow", String(boundedProgress));
    track.setAttribute("aria-valuetext", currentLabel + " из " + totalLabel);
    current.textContent = currentLabel;
    total.textContent = totalLabel;
    playhead.style.left = percent + "%";
    const playedBars = Math.round((boundedProgress / SEEK_STEPS) * bars.childElementCount);
    Array.from(bars.children).forEach((bar, index) => {
      bar.classList.toggle("is-played", index < playedBars);
    });
    root.style.setProperty("--voice-progress", percent + "%");
  };

  const updateUi = (): void => {
    const audioProgress = voiceAudioProgress(audio.currentTime, getDuration());
    renderProgress(pendingSeek ?? audioProgress, audio.currentTime);
    playButton.setAttribute(
      "aria-label",
      audio.paused ? "Воспроизвести голосовое сообщение" : "Приостановить голосовое сообщение",
    );
    playButton.title = audio.paused ? "Воспроизвести" : "Пауза";
    root.classList.toggle("is-playing", !audio.paused);
  };

  // timeupdate is intentionally retained as a fallback, but it fires only a few
  // times per second. Animate the playhead from the media clock on each frame.
  let playbackAnimationFrame: number | null = null;
  const stopPlaybackAnimation = (): void => {
    if (playbackAnimationFrame === null) return;
    window.cancelAnimationFrame(playbackAnimationFrame);
    playbackAnimationFrame = null;
  };
  const animatePlaybackProgress = (): void => {
    playbackAnimationFrame = null;
    if (audio.paused || audio.ended) return;
    updateUi();
    playbackAnimationFrame = window.requestAnimationFrame(animatePlaybackProgress);
  };
  const startPlaybackAnimation = (): void => {
    if (playbackAnimationFrame !== null || audio.paused || audio.ended) return;
    playbackAnimationFrame = window.requestAnimationFrame(animatePlaybackProgress);
  };

  const applySeek = (progress: number): void => {
    const boundedProgress = Math.max(0, Math.min(SEEK_STEPS, progress));
    const duration = getDuration();
    if (duration <= 0) return;
    if (audio.readyState < HTMLMediaElement.HAVE_METADATA) {
      pendingSeek = boundedProgress;
      renderProgress(boundedProgress, voiceAudioSeekTime(boundedProgress, duration));
      return;
    }
    try {
      audio.currentTime = voiceAudioSeekTime(boundedProgress, duration);
      pendingSeek = null;
      updateUi();
    } catch {
      pendingSeek = boundedProgress;
      renderProgress(boundedProgress, voiceAudioSeekTime(boundedProgress, duration));
    }
  };

  const seekFromPointer = (clientX: number): void => {
    const bounds = track.getBoundingClientRect();
    applySeek(voiceAudioProgressFromPointer(clientX, bounds.left, bounds.width));
  };

  playButton.addEventListener("click", () => {
    if (!audio.paused) {
      audio.pause();
      return;
    }
    if (playbackStartInFlight) return;
    playbackStartInFlight = true;
    playButton.disabled = true;
    error.hidden = true;
    root.classList.remove("is-error");
    void (async () => {
      try {
        // [deploy-vds] Fetch the complete authenticated voice file first. This avoids browser
        // media engines mis-handling encrypted-endpoint byte-range responses.
        await ensureRemoteVoiceLoaded();
        if (audio.ended) audio.currentTime = 0;
        await audio.play();
      } catch (reason) {
        const name = reason instanceof DOMException ? reason.name : "";
        error.textContent = name === "NotAllowedError"
          ? "Браузер заблокировал запуск аудио. Нажми воспроизведение ещё раз."
          : reason instanceof Error && reason.message
            ? reason.message
            : "Не удалось загрузить голосовое сообщение. Проверь соединение и повтори попытку.";
        error.hidden = false;
        root.classList.add("is-error");
      } finally {
        playbackStartInFlight = false;
        playButton.disabled = false;
      }
    })();
  });

  track.addEventListener("pointerdown", (event: PointerEvent) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    activePointerId = event.pointerId;
    try { track.setPointerCapture(event.pointerId); } catch { /* capture is optional */ }
    seekFromPointer(event.clientX);
  });
  track.addEventListener("pointermove", (event: PointerEvent) => {
    if (activePointerId !== event.pointerId) return;
    event.preventDefault();
    seekFromPointer(event.clientX);
  });
  const finishPointerSeek = (event: PointerEvent): void => {
    if (activePointerId !== event.pointerId) return;
    seekFromPointer(event.clientX);
    activePointerId = null;
    try {
      if (track.hasPointerCapture(event.pointerId)) track.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture may already have been released by the browser.
    }
  };
  track.addEventListener("pointerup", finishPointerSeek);
  track.addEventListener("pointercancel", (event: PointerEvent) => {
    if (activePointerId === event.pointerId) activePointerId = null;
  });

  track.addEventListener("keydown", (event: KeyboardEvent) => {
    const currentProgress = pendingSeek ??
      voiceAudioProgress(audio.currentTime, getDuration());
    let nextProgress = currentProgress;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowDown":
        nextProgress -= 50;
        break;
      case "ArrowRight":
      case "ArrowUp":
        nextProgress += 50;
        break;
      case "PageDown":
        nextProgress -= 100;
        break;
      case "PageUp":
        nextProgress += 100;
        break;
      case "Home":
        nextProgress = 0;
        break;
      case "End":
        nextProgress = SEEK_STEPS;
        break;
      default:
        return;
    }
    event.preventDefault();
    applySeek(nextProgress);
  });

  const applyPendingSeek = (): void => {
    if (pendingSeek === null || audio.readyState < HTMLMediaElement.HAVE_METADATA) return;
    const value = pendingSeek;
    try {
      audio.currentTime = voiceAudioSeekTime(value, getDuration());
      pendingSeek = null;
    } catch {
      // A browser may not expose seekable ranges until it has buffered media data.
    }
    updateUi();
  };

  audio.addEventListener("loadedmetadata", applyPendingSeek);
  audio.addEventListener("durationchange", applyPendingSeek);
  audio.addEventListener("canplay", applyPendingSeek);
  audio.addEventListener("timeupdate", updateUi);
  audio.addEventListener("play", () => {
    document.querySelectorAll<HTMLAudioElement>("audio.sky-voice-audio-source").forEach((other) => {
      if (other !== audio) other.pause();
    });
    updateUi();
    startPlaybackAnimation();
  });
  audio.addEventListener("pause", () => {
    stopPlaybackAnimation();
    updateUi();
  });
  audio.addEventListener("ended", () => {
    stopPlaybackAnimation();
    updateUi();
  });
  audio.addEventListener("error", () => {
    const errorCode = audio.error?.code;
    if (isRemoteVoice && !remoteObjectUrl) return;
    error.textContent = isPreparedRecording
      ? errorCode === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
        ? "Формат подготовленной записи не поддерживается браузером. Перезапиши голосовое сообщение."
        : "Не удалось загрузить подготовленную запись. Повтори запись голосового сообщения."
      : errorCode === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
        ? "Браузер не поддерживает аудиокодек этой записи."
        : errorCode === MediaError.MEDIA_ERR_DECODE
          ? "Аудиофайл загружен, но браузер не смог его декодировать."
          : "Не удалось прочитать загруженный аудиофайл.";
    error.title = "MediaError: " + String(errorCode ?? "unknown");
    error.hidden = false;
    root.classList.add("is-error");
  });

  root.append(playButton, track, time, error, audio);
  if (!isRemoteVoice) audio.load();
  updateUi();
  return root;
}
