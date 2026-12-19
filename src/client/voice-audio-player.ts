export interface VoiceAudioPlayerOptions {
  source: string;
  durationMs?: number;
  samples?: readonly number[];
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

/** Builds the same seekable voice player for both the composer preview and chat history. */
export function createVoiceAudioPlayer(options: VoiceAudioPlayerOptions): HTMLDivElement {
  const root = document.createElement("div");
  root.className = "sky-voice-audio";

  const playButton = document.createElement("button");
  playButton.className = "sky-voice-play";
  playButton.type = "button";
  playButton.textContent = "▶";
  playButton.setAttribute("aria-label", "Воспроизвести голосовое сообщение");
  playButton.title = "Воспроизвести";

  const track = document.createElement("div");
  track.className = "sky-voice-track";

  const bars = document.createElement("div");
  bars.className = "sky-voice-waveform-bars";
  bars.setAttribute("aria-hidden", "true");
  const sourceSamples = options.samples ?? [];
  const barCount = Math.max(32, Math.min(48, sourceSamples.length || 40));
  for (let index = 0; index < barCount; index += 1) {
    const sampleIndex = sourceSamples.length === 0
      ? -1
      : Math.min(
        sourceSamples.length - 1,
        Math.floor((index / Math.max(1, barCount - 1)) * sourceSamples.length),
      );
    const level = sampleIndex < 0
      ? 18 + Math.round(Math.abs(Math.sin(index * 0.73)) * 30)
      : Math.max(8, Math.min(100, sourceSamples[sampleIndex] ?? 12));
    const bar = document.createElement("span");
    bar.className = "sky-voice-waveform-bar";
    bar.style.height = (5 + level * 0.25).toFixed(1) + "px";
    bars.append(bar);
  }

  const seek = document.createElement("input");
  seek.className = "sky-voice-seek";
  seek.type = "range";
  seek.min = "0";
  seek.max = String(SEEK_STEPS);
  seek.step = "1";
  seek.value = "0";
  seek.setAttribute("aria-label", "Перемотка голосового сообщения");
  seek.setAttribute("aria-valuetext", "00:00");

  track.append(bars, seek);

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

  const audio = document.createElement("audio");
  audio.className = "sky-voice-audio-source";
  audio.preload = "metadata";
  audio.hidden = true;
  audio.src = options.source;
  audio.setAttribute("aria-hidden", "true");

  let pendingSeek: number | null = null;
  const knownDuration = Math.max(0, (options.durationMs ?? 0) / 1000);
  const getDuration = (): number => Number.isFinite(audio.duration) && audio.duration > 0
    ? audio.duration
    : knownDuration;

  const updateUi = (): void => {
    const duration = getDuration();
    const progress = voiceAudioProgress(audio.currentTime, duration);
    const currentLabel = formatVoiceAudioTime(audio.currentTime);
    const totalLabel = formatVoiceAudioTime(duration);
    seek.value = String(progress);
    seek.setAttribute("aria-valuetext", currentLabel + " из " + totalLabel);
    current.textContent = currentLabel;
    total.textContent = totalLabel;
    const playedBars = Math.round((progress / SEEK_STEPS) * bars.childElementCount);
    Array.from(bars.children).forEach((bar, index) => {
      bar.classList.toggle("is-played", index < playedBars);
    });
    root.style.setProperty("--voice-progress", String(progress / 10) + "%");
    playButton.textContent = audio.paused ? "▶" : "Ⅱ";
    playButton.setAttribute(
      "aria-label",
      audio.paused ? "Воспроизвести голосовое сообщение" : "Приостановить голосовое сообщение",
    );
    playButton.title = audio.paused ? "Воспроизвести" : "Пауза";
    root.classList.toggle("is-playing", !audio.paused);
  };

  const applySeek = (progress: number): void => {
    const duration = getDuration();
    if (duration <= 0) return;
    if (audio.readyState < HTMLMediaElement.HAVE_METADATA) {
      pendingSeek = progress;
      return;
    }
    try {
      audio.currentTime = voiceAudioSeekTime(progress, duration);
      pendingSeek = null;
      updateUi();
    } catch {
      pendingSeek = progress;
    }
  };

  playButton.addEventListener("click", () => {
    if (audio.paused) {
      if (audio.ended) audio.currentTime = 0;
      void audio.play().catch(() => {
        playButton.setAttribute("aria-label", "Не удалось воспроизвести. Нажми, чтобы повторить.");
      });
    } else {
      audio.pause();
    }
  });

  seek.addEventListener("input", () => applySeek(Number(seek.value)));

  audio.addEventListener("loadedmetadata", () => {
    if (pendingSeek !== null) applySeek(pendingSeek);
    updateUi();
  });
  audio.addEventListener("durationchange", updateUi);
  audio.addEventListener("timeupdate", updateUi);
  audio.addEventListener("play", () => {
    document.querySelectorAll<HTMLAudioElement>("audio.sky-voice-audio-source").forEach((other) => {
      if (other !== audio) other.pause();
    });
    updateUi();
  });
  audio.addEventListener("pause", updateUi);
  audio.addEventListener("ended", updateUi);
  audio.addEventListener("error", () => {
    root.classList.add("is-error");
    playButton.setAttribute("aria-label", "Не удалось загрузить голосовое сообщение");
    playButton.title = "Не удалось загрузить аудио";
  });

  root.append(playButton, track, time, audio);
  updateUi();
  return root;
}
