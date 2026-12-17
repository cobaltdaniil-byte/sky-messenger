import {
  storiesApi,
  storyAudienceCandidates,
  type StoryEntry,
  type StoryExclusionEntry,
  type StoryPresentation,
  type StoryTextBackground,
  type StoryTextPosition,
  type StoryTextSize,
} from "./stories-api.js";
import { messagingApi } from "./messaging-api.js";

export interface StoriesUIController {
  setAccount(publicId: string | null): void;
  refresh(): Promise<void>;
  dispose(): void;
}

interface StoriesUIOptions {
  onReply(publicId: string, text: string): Promise<void> | void;
  onAuthorsChange?(publicIds: string[]): void;
}

interface StoryGroup {
  authorPublicId: string;
  authorName: string;
  stories: StoryEntry[];
}

const REACTIONS = ["❤️", "👍", "😂", "🔥", "👏", "😮", "😢"] as const;
const MAX_STORY_BYTES = 6 * 1024 * 1024;
const MAX_VIDEO_SECONDS = 60;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function safeObjectUrl(blob: Blob): string {
  return URL.createObjectURL(blob);
}

function bytesOf(blob: Blob): Promise<Uint8Array> {
  return blob.arrayBuffer().then((buffer) => new Uint8Array(buffer));
}

function canvasBlob(canvas: HTMLCanvasElement, quality = 0.86): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Не удалось обработать изображение."));
    }, "image/jpeg", quality);
  });
}

function createSquareThumbnail(source: CanvasImageSource, width: number, height: number): Promise<Blob> {
  const canvas = document.createElement("canvas");
  const side = Math.min(width, height);
  canvas.width = 480;
  canvas.height = 480;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Редактор изображений недоступен.");
  context.drawImage(
    source,
    (width - side) / 2,
    (height - side) / 2,
    side,
    side,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  return canvasBlob(canvas, 0.82);
}

// Keep crop source coordinates identical to the live object-position preview.
type StoryPhotoFrame = "original" | "portrait" | "square";

async function preparePhoto(
  file: File,
  frame: StoryPhotoFrame,
  focusX: number,
  focusY: number,
): Promise<{ content: Blob; thumbnail: Blob }> {
  const bitmap = await createImageBitmap(file);
  try {
    let sourceX = 0;
    let sourceY = 0;
    let sourceWidth = bitmap.width;
    let sourceHeight = bitmap.height;
    const targetRatio = frame === "portrait" ? 9 / 16 : frame === "square" ? 1 : 0;

    if (targetRatio > 0) {
      const sourceRatio = bitmap.width / bitmap.height;
      if (sourceRatio > targetRatio) {
        sourceWidth = bitmap.height * targetRatio;
        sourceX = (bitmap.width - sourceWidth) * Math.max(0, Math.min(100, focusX)) / 100;
      } else {
        sourceHeight = bitmap.width / targetRatio;
        sourceY = (bitmap.height - sourceHeight) * Math.max(0, Math.min(100, focusY)) / 100;
      }
    }

    const scale = Math.min(1, 1920 / Math.max(sourceWidth, sourceHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(sourceWidth * scale));
    canvas.height = Math.max(1, Math.round(sourceHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Редактор изображений недоступен.");
    context.drawImage(
      bitmap,
      sourceX,
      sourceY,
      sourceWidth,
      sourceHeight,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const content = await canvasBlob(canvas, 0.88);
    const thumbnail = await createSquareThumbnail(canvas, canvas.width, canvas.height);
    if (content.size > MAX_STORY_BYTES) {
      throw new Error("Фотография слишком большая даже после сжатия. Выбери другое фото.");
    }
    return { content, thumbnail };
  } finally {
    bitmap.close();
  }
}

async function prepareVideo(file: File): Promise<{ content: Blob; thumbnail: Blob; duration: number }> {
  if (!["video/mp4", "video/webm"].includes(file.type)) {
    throw new Error("Пока поддерживаются видео MP4 и WebM. На iPhone выбери совместимый MP4-файл.");
  }
  if (file.size > MAX_STORY_BYTES) {
    throw new Error("Видео должно быть не больше 6 МБ. Обрежь его или выбери более короткий ролик.");
  }
  const url = safeObjectUrl(file);
  const video = document.createElement("video");
  video.preload = "metadata";
  video.muted = true;
  video.playsInline = true;
  video.src = url;
  try {
    await new Promise<void>((resolve, reject) => {
      video.addEventListener("loadedmetadata", () => resolve(), { once: true });
      video.addEventListener("error", () => reject(new Error("Не удалось прочитать видео.")), { once: true });
    });
    if (!Number.isFinite(video.duration) || video.duration <= 0 || video.duration > MAX_VIDEO_SECONDS) {
      throw new Error("Длительность видео должна быть не больше 60 секунд.");
    }
    video.currentTime = Math.min(0.25, video.duration / 2);
    await new Promise<void>((resolve, reject) => {
      video.addEventListener("seeked", () => resolve(), { once: true });
      video.addEventListener("error", () => reject(new Error("Не удалось подготовить первый кадр видео.")), { once: true });
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, video.videoWidth);
    canvas.height = Math.max(1, video.videoHeight);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Редактор видео недоступен.");
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const thumbnail = await createSquareThumbnail(canvas, canvas.width, canvas.height);
    return { content: file, thumbnail, duration: video.duration };
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

function formatTime(milliseconds: number): string {
  return new Date(milliseconds).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

function buildGroups(stories: StoryEntry[]): StoryGroup[] {
  const groups = new Map<string, StoryGroup>();
  for (const story of stories) {
    let group = groups.get(story.authorPublicId);
    if (!group) {
      group = {
        authorPublicId: story.authorPublicId,
        authorName: story.authorName,
        stories: [],
      };
      groups.set(story.authorPublicId, group);
    }
    group.stories.push(story);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    stories: group.stories.sort((left, right) => left.createdAt - right.createdAt),
  })).sort((left, right) => {
    if (left.authorPublicId === ownPublicId) return -1;
    if (right.authorPublicId === ownPublicId) return 1;
    const leftUnseen = left.stories.some((story) => !story.viewed);
    const rightUnseen = right.stories.some((story) => !story.viewed);
    if (leftUnseen !== rightUnseen) return leftUnseen ? -1 : 1;
    return right.stories[right.stories.length - 1]!.createdAt -
      left.stories[left.stories.length - 1]!.createdAt;
  });
}

let ownPublicId: string | null = null;

export function mountStoriesUI(
  panel: HTMLElement | null,
  options: StoriesUIOptions,
): StoriesUIController {
  if (!panel) {
    return { setAccount() {}, async refresh() {}, dispose() {} };
  }

  panel.innerHTML = `
    <div class="stories-heading">
      <div>
        <h2>Истории</h2>
        <p>Фото, видео и короткие моменты от контактов</p>
      </div>
      <button class="stories-refresh" type="button" aria-label="Обновить истории" title="Обновить истории">
        <svg class="stories-refresh-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 7v5h-5M4 17v-5h5"/>
          <path d="M5.5 9A7 7 0 0 1 17.2 6.8L20 12M4 12l2.8 5.2A7 7 0 0 0 18.5 15"/>
        </svg>
      </button>
    </div>
    <div class="stories-rail" id="stories-rail">
      <p class="stories-empty">Истории появятся здесь</p>
    </div>
    <p class="stories-status" id="stories-status" role="status" aria-live="polite"></p>
  `;

  const rail = panel.querySelector<HTMLElement>("#stories-rail")!;
  const status = panel.querySelector<HTMLElement>("#stories-status")!;
  const refreshButton = panel.querySelector<HTMLButtonElement>(".stories-refresh")!;

  const composer = document.createElement("dialog");
  composer.className = "sky-dialog story-composer-dialog";
  composer.innerHTML = `
    <section class="story-composer-card">
      <header class="story-composer-header">
        <div><p class="eyebrow">SKY STORIES</p><h2>Новая история</h2></div>
        <button class="dialog-close-button" type="button" data-close-composer aria-label="Закрыть">×</button>
      </header>
      <div class="story-kind-switch" role="group" aria-label="Тип истории">
        <button type="button" data-story-kind="media" class="is-active">Фото / видео</button>
        <button type="button" data-story-kind="text">Текст</button>
      </div>
      <div class="story-editor-preview" id="story-editor-preview">
        <span>Выбери фото или видео</span>
      </div>
      <div class="story-file-label" id="story-file-label">
        <div class="story-media-actions">
          <button type="button" class="story-source-button" id="story-camera-button">
            <span aria-hidden="true">◎</span> Камера
          </button>
          <button type="button" class="story-source-button" id="story-gallery-button">
            <span aria-hidden="true">▧</span> Галерея
          </button>
        </div>
        <input id="story-camera-input" type="file" accept="image/*,video/*" capture="environment" hidden />
        <input id="story-file-input" type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" hidden />
        <div class="story-photo-tools" id="story-photo-tools" hidden>
          <label>Формат кадра
            <select id="story-photo-frame">
              <option value="original">Оригинал</option>
              <option value="portrait" selected>Вертикальный 9:16</option>
              <option value="square">Квадрат 1:1</option>
            </select>
          </label>
          <label>Фокус по горизонтали
            <input id="story-photo-focus-x" type="range" min="0" max="100" step="1" value="50" />
          </label>
          <label>Фокус по вертикали
            <input id="story-photo-focus-y" type="range" min="0" max="100" step="1" value="50" />
          </label>
        </div>
      </div>
      <label class="story-text-label" id="story-text-label" hidden>
        Текст истории
        <textarea id="story-text-input" maxlength="2000" rows="4" placeholder="Напиши, чем хочешь поделиться…"></textarea>
      </label>
      <label class="story-caption-label" id="story-caption-label">
        Подпись или текст поверх фото
        <textarea id="story-caption-input" maxlength="500" rows="2" placeholder="Добавь подпись (необязательно)"></textarea>
      </label>
      <div class="story-presentation-tools" id="story-presentation-tools">
        <label>Расположение текста
          <select id="story-caption-position">
            <option value="top">Сверху</option>
            <option value="center">По центру</option>
            <option value="bottom" selected>Снизу</option>
          </select>
        </label>
        <label>Размер текста
          <select id="story-caption-size">
            <option value="small">Маленький</option>
            <option value="normal" selected>Обычный</option>
            <option value="large">Крупный</option>
          </select>
        </label>
        <label id="story-text-background-label">Фон текста и подписи
          <select id="story-text-background">
            <option value="none">Графитовый</option>
            <option value="blue" selected>Голубой</option>
            <option value="violet">Фиолетовый</option>
            <option value="dark">Тёмный</option>
            <option value="sunset">Закат</option>
            <option value="green">Зелёный</option>
          </select>
        </label>
      </div>
      <div class="story-editor-hint" id="story-editor-hint">Перетаскивай фокус кадра и настрой подпись перед публикацией.</div>
      <div class="story-audience-options">
        <label>Кто увидит историю
          <select id="story-audience-mode">
            <option value="contacts">Мои контакты и личные собеседники</option>
            <option value="selected">Выбрать людей</option>
          </select>
        </label>
        <div id="story-audience-list" class="story-audience-list" hidden></div>
        <div class="story-exclusions">
          <div class="story-exclusions-heading">
            <strong>Скрыть истории от</strong>
            <span>по SKY ID</span>
          </div>
          <div class="story-exclusion-add">
            <input id="story-exclusion-id" inputmode="numeric" maxlength="9" placeholder="9-значный SKY ID" />
            <button type="button" id="story-exclusion-add-button">Скрыть</button>
          </div>
          <div id="story-exclusion-list" class="story-exclusion-list"></div>
        </div>
      </div>
      <p class="story-editor-privacy">Публикация хранится в зашифрованном виде и автоматически исчезнет через 24 часа. Сервер SKY может расшифровать облачную историю для доставки и просмотра.</p>
      <p class="story-editor-status" id="story-editor-status" role="status" aria-live="polite"></p>
      <button class="install-button story-publish-button" type="button" id="story-publish-button" disabled>Опубликовать историю</button>
    </section>
  `;
  document.body.append(composer);

  const viewer = document.createElement("dialog");
  viewer.className = "story-viewer-dialog";
  viewer.innerHTML = `
    <section class="story-viewer-shell">
      <div class="story-viewer-progress" id="story-viewer-progress"></div>
      <header class="story-viewer-top">
        <div class="story-viewer-author">
          <span class="story-viewer-avatar" id="story-viewer-avatar"></span>
          <span><strong id="story-viewer-author-name"></strong><small id="story-viewer-time"></small></span>
        </div>
        <div class="story-viewer-actions">
          <button type="button" id="story-viewer-mute" aria-label="Включить звук">Звук выкл.</button>
          <button type="button" id="story-viewer-close" aria-label="Закрыть истории">×</button>
        </div>
      </header>
      <div class="story-viewer-stage" id="story-viewer-stage">
        <button class="story-viewer-hit story-viewer-prev" type="button" aria-label="Предыдущая история"></button>
        <div class="story-viewer-content" id="story-viewer-content"></div>
        <button class="story-viewer-hit story-viewer-next" type="button" aria-label="Следующая история"></button>
        <p class="story-viewer-caption" id="story-viewer-caption"></p>
      </div>
      <footer class="story-viewer-bottom">
        <div class="story-viewer-reactions" id="story-viewer-reactions"></div>
        <form class="story-viewer-reply" id="story-viewer-reply-form">
          <input id="story-viewer-reply-input" maxlength="1000" placeholder="Ответить в личный чат…" />
          <button type="submit">Ответить</button>
        </form>
        <div class="story-viewer-owner-actions" id="story-viewer-owner-actions"></div>
      </footer>
      <section class="story-viewers-panel" id="story-viewers-panel" hidden></section>
    </section>
  `;
  document.body.append(viewer);

  const fileInput = composer.querySelector<HTMLInputElement>("#story-file-input")!;
  const cameraInput = composer.querySelector<HTMLInputElement>("#story-camera-input")!;
  const cameraButton = composer.querySelector<HTMLButtonElement>("#story-camera-button")!;
  const galleryButton = composer.querySelector<HTMLButtonElement>("#story-gallery-button")!;
  const photoTools = composer.querySelector<HTMLElement>("#story-photo-tools")!;
  const photoFrame = composer.querySelector<HTMLSelectElement>("#story-photo-frame")!;
  const photoFocusX = composer.querySelector<HTMLInputElement>("#story-photo-focus-x")!;
  const photoFocusY = composer.querySelector<HTMLInputElement>("#story-photo-focus-y")!;
  const captionPosition = composer.querySelector<HTMLSelectElement>("#story-caption-position")!;
  const captionSize = composer.querySelector<HTMLSelectElement>("#story-caption-size")!;
  const textBackground = composer.querySelector<HTMLSelectElement>("#story-text-background")!;
  const textBackgroundLabel = composer.querySelector<HTMLElement>("#story-text-background-label")!;
  const preview = composer.querySelector<HTMLElement>("#story-editor-preview")!;
  const textInput = composer.querySelector<HTMLTextAreaElement>("#story-text-input")!;
  const captionInput = composer.querySelector<HTMLTextAreaElement>("#story-caption-input")!;
  const captionLabel = composer.querySelector<HTMLElement>("#story-caption-label")!;
  const textLabel = composer.querySelector<HTMLElement>("#story-text-label")!;
  const fileLabel = composer.querySelector<HTMLElement>("#story-file-label")!;
  const audienceMode = composer.querySelector<HTMLSelectElement>("#story-audience-mode")!;
  const audienceList = composer.querySelector<HTMLElement>("#story-audience-list")!;
  const editorStatus = composer.querySelector<HTMLElement>("#story-editor-status")!;
  const publishButton = composer.querySelector<HTMLButtonElement>("#story-publish-button")!;
  const exclusionId = composer.querySelector<HTMLInputElement>("#story-exclusion-id")!;
  const exclusionList = composer.querySelector<HTMLElement>("#story-exclusion-list")!;
  const exclusionAddButton = composer.querySelector<HTMLButtonElement>("#story-exclusion-add-button")!;

  const viewerStage = viewer.querySelector<HTMLElement>("#story-viewer-stage")!;
  const viewerContent = viewer.querySelector<HTMLElement>("#story-viewer-content")!;
  const viewerCaption = viewer.querySelector<HTMLElement>("#story-viewer-caption")!;
  const viewerProgress = viewer.querySelector<HTMLElement>("#story-viewer-progress")!;
  const viewerName = viewer.querySelector<HTMLElement>("#story-viewer-author-name")!;
  const viewerTime = viewer.querySelector<HTMLElement>("#story-viewer-time")!;
  const viewerAvatar = viewer.querySelector<HTMLElement>("#story-viewer-avatar")!;
  const viewerMute = viewer.querySelector<HTMLButtonElement>("#story-viewer-mute")!;
  const viewerReactions = viewer.querySelector<HTMLElement>("#story-viewer-reactions")!;
  const viewerOwnerActions = viewer.querySelector<HTMLElement>("#story-viewer-owner-actions")!;
  const viewerReplyForm = viewer.querySelector<HTMLFormElement>("#story-viewer-reply-form")!;
  const viewerReplyInput = viewer.querySelector<HTMLInputElement>("#story-viewer-reply-input")!;
  const viewerList = viewer.querySelector<HTMLElement>("#story-viewers-panel")!;

  let accountPublicId: string | null = null;
  let stories: StoryEntry[] = [];
  let groups: StoryGroup[] = [];
  let activeGroupIndex = -1;
  let activeStoryIndex = -1;
  let activeStory: StoryEntry | null = null;
  let selectedKind: "media" | "text" = "media";
  let selectedFile: File | null = null;
  let previewUrl: string | null = null;
  let currentMediaUrl: string | null = null;
  let autoAdvanceTimer: number | null = null;
  let progressStartedAt = 0;
  let progressRemaining = 5_000;
  let progressPaused = false;
  let isMuted = true;
  let touchStartX: number | null = null;
  let holdTimer: number | null = null;
  let railRefreshTimer: number | null = null;
  let selectedCandidates: Array<{ publicId: string; displayName: string }> = [];

  function clearTimer(): void {
    if (autoAdvanceTimer !== null) window.clearTimeout(autoAdvanceTimer);
    autoAdvanceTimer = null;
  }

  function revokePreview(): void {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
  }

  function revokeCurrentMedia(): void {
    if (currentMediaUrl) URL.revokeObjectURL(currentMediaUrl);
    currentMediaUrl = null;
  }

  function stopViewer(): void {
    clearTimer();
    progressPaused = false;
    viewerContent.querySelector("video")?.pause();
    revokeCurrentMedia();
  }

  function setEditorStatus(message: string, error = false): void {
    editorStatus.textContent = message;
    editorStatus.dataset.state = error ? "error" : "normal";
  }

  function currentPresentation(): StoryPresentation {
    return {
      position: captionPosition.value as StoryTextPosition,
      size: captionSize.value as StoryTextSize,
      background: textBackground.value as StoryTextBackground,
    };
  }

  function updatePresentationPreview(): void {
    const presentation = currentPresentation();
    preview.dataset.position = presentation.position;
    preview.dataset.size = presentation.size;
    preview.dataset.background = presentation.background;

    const mainText = preview.querySelector<HTMLElement>(".story-editor-text-preview");
    if (mainText) {
      mainText.dataset.position = presentation.position;
      mainText.dataset.size = presentation.size;
      mainText.dataset.background = presentation.background;
    }

    let overlay = preview.querySelector<HTMLElement>(".story-editor-caption-preview");
    const caption = captionInput.value.trim();
    if (selectedKind === "media" && caption) {
      if (!overlay) {
        overlay = element("span", "story-editor-caption-preview");
        preview.append(overlay);
      }
      overlay.textContent = caption;
      overlay.dataset.position = presentation.position;
      overlay.dataset.size = presentation.size;
      overlay.dataset.background = presentation.background;
    } else {
      overlay?.remove();
    }
  }

  function renderTextPreview(): void {
    preview.replaceChildren(
      element("span", "story-editor-text-preview", textInput.value.trim() || "Твоя текстовая история"),
    );
    preview.classList.add("is-text");
    photoTools.hidden = true;
    updatePresentationPreview();
    publishButton.disabled = !textInput.value.trim();
  }

  function updatePhotoCropPreview(): void {
    const image = preview.querySelector<HTMLImageElement>(".story-editor-image");
    if (!image || !selectedFile?.type.startsWith("image/")) return;
    const frame = photoFrame.value as StoryPhotoFrame;
    preview.dataset.frame = frame;
    image.style.objectPosition = photoFocusX.value + "% " + photoFocusY.value + "%";
    image.style.objectFit = frame === "original" ? "contain" : "cover";
  }

  function setKind(kind: "media" | "text"): void {
    selectedKind = kind;
    for (const button of composer.querySelectorAll<HTMLButtonElement>("[data-story-kind]")) {
      button.classList.toggle("is-active", button.dataset.storyKind === kind);
    }
    fileLabel.hidden = kind !== "media";
    textLabel.hidden = kind !== "text";
    captionLabel.hidden = kind === "text";
    preview.classList.toggle("is-text", kind === "text");
    preview.replaceChildren();
    delete preview.dataset.frame;
    revokePreview();
    selectedFile = null;
    fileInput.value = "";
    cameraInput.value = "";
    photoTools.hidden = true;
    if (kind === "text") {
      captionInput.value = "";
      textBackgroundLabel.hidden = false;
      if (textBackground.value === "none") textBackground.value = "blue";
      renderTextPreview();
    } else {
      textBackgroundLabel.hidden = false;
      if (textBackground.value === "blue" && captionInput.value.trim() === "") textBackground.value = "none";
      preview.append(element("span", "", "Выбери фото или видео"));
      updatePresentationPreview();
      publishButton.disabled = true;
    }
  }

  function renderSelectedAudience(): void {
    audienceList.hidden = audienceMode.value !== "selected";
    audienceList.replaceChildren();
    if (audienceMode.value !== "selected") return;
    if (selectedCandidates.length === 0) {
      audienceList.append(element("p", "stories-empty", "Нет доступных контактов и личных собеседников."));
      return;
    }
    for (const candidate of selectedCandidates) {
      const label = element("label", "story-audience-option");
      const checkbox = element("input");
      checkbox.type = "checkbox";
      checkbox.value = candidate.publicId;
      checkbox.checked = true;
      label.append(checkbox, element("span", "", candidate.displayName), element("small", "", candidate.publicId));
      audienceList.append(label);
    }
  }

  async function refreshExclusions(): Promise<void> {
    exclusionList.replaceChildren();
    try {
      const exclusions = await storiesApi.exclusions();
      if (exclusions.length === 0) {
        exclusionList.append(element("p", "stories-empty", "Никому не скрыто."));
        return;
      }
      for (const exclusion of exclusions) {
        const row = element("div", "story-exclusion-row");
        row.append(element("span", "", exclusion.displayName + " · " + exclusion.publicId));
        const remove = element("button", "", "Вернуть");
        remove.type = "button";
        remove.addEventListener("click", async () => {
          try {
            await storiesApi.removeExclusion(exclusion.publicId);
            await refreshExclusions();
            await refresh();
          } catch (error) {
            setEditorStatus(error instanceof Error ? error.message : "Не удалось обновить исключения.", true);
          }
        });
        row.append(remove);
        exclusionList.append(row);
      }
    } catch (error) {
      exclusionList.append(element("p", "stories-empty", error instanceof Error ? error.message : "Не удалось загрузить список."));
    }
  }

  async function openComposer(): Promise<void> {
    if (!accountPublicId) return;
    setKind("media");
    textInput.value = "";
    captionInput.value = "";
    textBackground.value = "none";
    photoFrame.value = "portrait";
    photoFocusX.value = "50";
    photoFocusY.value = "50";
    captionPosition.value = "bottom";
    captionSize.value = "normal";
    textBackground.value = "none";
    captionLabel.hidden = selectedKind === "text";
    photoTools.hidden = true;
    audienceMode.value = "contacts";
    setEditorStatus("");
    try {
      const [contacts, conversationResult] = await Promise.all([
        messagingApi.contacts(),
        messagingApi.conversations(),
        refreshExclusions(),
      ]);
      selectedCandidates = storyAudienceCandidates(
        contacts,
        conversationResult.conversations,
        accountPublicId,
      );
      renderSelectedAudience();
      composer.showModal();
    } catch (error) {
      setEditorStatus(error instanceof Error ? error.message : "Не удалось подготовить редактор.", true);
      composer.showModal();
    }
  }

  async function addExclusion(): Promise<void> {
    const publicId = exclusionId.value.trim();
    if (!/^(?:1|[0-9]{9})$/u.test(publicId)) {
      setEditorStatus("Введи корректный SKY ID.", true);
      return;
    }
    try {
      await storiesApi.exclude(publicId);
      exclusionId.value = "";
      setEditorStatus("Истории будут скрыты от выбранного пользователя.");
      await refreshExclusions();
      await refresh();
    } catch (error) {
      setEditorStatus(error instanceof Error ? error.message : "Не удалось добавить исключение.", true);
    }
  }

  async function refresh(): Promise<void> {
    if (!accountPublicId) {
      rail.replaceChildren(element("p", "stories-empty", "Войди, чтобы видеть истории."));
      return;
    }
    refreshButton.disabled = true;
    refreshButton.classList.add("is-refreshing");
    refreshButton.setAttribute("aria-busy", "true");
    try {
      stories = await storiesApi.list();
      groups = buildGroups(stories);
      options.onAuthorsChange?.(groups.map((group) => group.authorPublicId));
      renderRail();
      status.textContent = "";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "Не удалось загрузить истории.";
    } finally {
      refreshButton.disabled = false;
      refreshButton.classList.remove("is-refreshing");
      refreshButton.removeAttribute("aria-busy");
    }
  }

  function createBubble(group: StoryGroup, own = false): HTMLElement {
    const wrapper = element("div", "story-bubble-wrap");
    const button = element("button", "story-bubble" + (group.stories.some((story) => !story.viewed) ? " is-unseen" : " is-viewed"));
    button.type = "button";
    button.setAttribute("aria-label", own
      ? "Открыть мою историю"
      : "Открыть историю " + group.authorName);
    const imageStory = [...group.stories].reverse().find((story) => story.thumbnailUrl);
    const circle = element("span", "story-bubble-circle");
    if (imageStory?.thumbnailUrl) {
      const image = element("img", "story-bubble-image");
      image.alt = "";
      image.loading = "lazy";
      image.src = imageStory.thumbnailUrl;
      image.addEventListener("error", () => {
        image.remove();
        circle.append(element("span", "story-bubble-placeholder", group.authorName.slice(0, 1).toUpperCase()));
      }, { once: true });
      circle.append(image);
    } else {
      circle.append(element("span", "story-bubble-placeholder", group.stories.some((story) => story.kind === "text") ? "Aa" : group.authorName.slice(0, 1).toUpperCase()));
    }
    button.append(circle, element("span", "story-bubble-name", own ? "Моя история" : group.authorName));
    button.addEventListener("click", () => {
      openViewer(group, own);
    });
    wrapper.append(button);
    if (own) {
      const addButton = element("button", "story-bubble-add", "+");
      addButton.type = "button";
      addButton.setAttribute("aria-label", "Добавить ещё одну историю");
      addButton.title = "Добавить историю";
      addButton.addEventListener("click", () => void openComposer());
      wrapper.append(addButton);
    }
    return wrapper;
  }

  function renderRail(): void {
    rail.replaceChildren();
    const ownGroup = groups.find((group) => group.authorPublicId === accountPublicId) ?? null;
    if (ownGroup) {
      rail.append(createBubble(ownGroup, true));
    } else {
      const button = element("button", "story-create");
      button.type = "button";
      button.setAttribute("aria-label", "Добавить историю");
      const circle = element("span", "story-create-circle");
      circle.append(element("span", "story-create-plus", "+"));
      button.append(circle, element("span", "", "Моя история"));
      button.addEventListener("click", () => void openComposer());
      rail.append(button);
    }
    const others = groups.filter((group) => group.authorPublicId !== accountPublicId);
    for (const group of others) rail.append(createBubble(group));
    if (others.length === 0 && !ownGroup) {
      rail.append(element("p", "stories-empty", "Здесь появятся истории твоих контактов"));
    }
  }

  function renderProgress(group: StoryGroup, index: number): void {
    viewerProgress.replaceChildren();
    group.stories.forEach((_story, storyIndex) => {
      const track = element("span", "story-progress-track");
      const fill = element("span", "story-progress-fill");
      if (storyIndex < index) fill.classList.add("is-complete");
      if (storyIndex === index) fill.classList.add("is-current");
      track.append(fill);
      viewerProgress.append(track);
    });
  }

  async function loadStoryContent(story: StoryEntry): Promise<void> {
    viewerContent.replaceChildren(element("span", "story-viewer-loading", "Загрузка…"));
    viewerCaption.textContent = "";
    delete viewerCaption.dataset.position;
    delete viewerCaption.dataset.size;
    delete viewerCaption.dataset.background;
    viewerList.hidden = true;
    viewerList.replaceChildren();
    viewerOwnerActions.replaceChildren();
    viewerName.textContent = story.authorName;
    viewerTime.textContent = formatTime(story.createdAt);
    viewerAvatar.textContent = story.authorName.slice(0, 1).toUpperCase();
    viewerMute.hidden = story.kind !== "video";
    viewerMute.textContent = "Звук выкл.";
    isMuted = true;

    try {
      const [content, caption] = await Promise.all([
        storiesApi.content(story.id),
        storiesApi.caption(story.id),
      ]);
      if (activeStory?.id !== story.id) return;
      revokeCurrentMedia();
      currentMediaUrl = safeObjectUrl(content);
      viewerContent.replaceChildren();
      if (story.kind === "photo") {
        const image = element("img", "story-viewer-image");
        image.src = currentMediaUrl;
        image.alt = "История " + story.authorName;
        viewerContent.append(image);
      } else if (story.kind === "video") {
        const video = element("video", "story-viewer-video");
        video.src = currentMediaUrl;
        video.autoplay = true;
        video.loop = false;
        video.muted = true;
        video.playsInline = true;
        video.addEventListener("ended", () => advance(1), { once: true });
        viewerContent.append(video);
        void video.play().catch(() => undefined);
      } else {
        const text = await content.text();
        const textStory = element("div", "story-viewer-text", text);
        textStory.dataset.position = caption?.position ?? "center";
        textStory.dataset.size = caption?.size ?? "normal";
        textStory.dataset.background = caption?.background ?? "blue";
        viewerContent.append(textStory);
      }
      if (story.kind === "text") {
        viewerCaption.textContent = "";
        delete viewerCaption.dataset.position;
        delete viewerCaption.dataset.size;
        delete viewerCaption.dataset.background;
      } else {
        viewerCaption.textContent = caption?.text ?? "";
        viewerCaption.dataset.position = caption?.position ?? "bottom";
        viewerCaption.dataset.size = caption?.size ?? "normal";
        viewerCaption.dataset.background = caption?.background ?? "none";
      }
      const own = story.authorPublicId === accountPublicId;
      viewerReplyForm.hidden = own;
      if (!own) {
        for (const reaction of REACTIONS) {
          const button = element("button", "story-reaction-button", reaction);
          button.type = "button";
          button.classList.toggle("is-selected", story.myReaction === reaction);
          button.addEventListener("click", async () => {
            try {
              if (story.myReaction === reaction) await storiesApi.removeReaction(story.id);
              else await storiesApi.react(story.id, reaction);
              await refresh();
              story.myReaction = story.myReaction === reaction ? null : reaction;
              for (const candidate of viewerReactions.querySelectorAll("button")) {
                candidate.classList.toggle("is-selected", candidate.textContent === story.myReaction);
              }
            } catch (error) {
              status.textContent = error instanceof Error ? error.message : "Не удалось поставить реакцию.";
            }
          });
          viewerReactions.append(button);
        }
      } else {
        const viewers = element("button", "story-owner-viewers", "Просмотры · " + (story.viewerCount ?? 0));
        viewers.type = "button";
        viewers.addEventListener("click", () => void loadViewers(story));
        const remove = element("button", "story-owner-delete", "Удалить");
        remove.type = "button";
        remove.addEventListener("click", async () => {
          if (!window.confirm("Удалить эту историю?")) return;
          try {
            await storiesApi.remove(story.id);
            await refresh();
            closeViewer();
          } catch (error) {
            status.textContent = error instanceof Error ? error.message : "Не удалось удалить историю.";
          }
        });
        viewerOwnerActions.append(viewers, remove);
      }
      renderProgress(groups[activeGroupIndex]!, activeStoryIndex);
      clearTimer();
      const duration = story.kind === "video" ? 0 : 5_000;
      progressRemaining = duration;
      progressStartedAt = Date.now();
      if (duration > 0) autoAdvanceTimer = window.setTimeout(() => advance(1), duration);
    } catch (error) {
      viewerContent.replaceChildren(element("span", "story-viewer-error",
        error instanceof Error ? error.message : "Не удалось открыть историю."));
    }
  }

  async function loadViewers(story: StoryEntry): Promise<void> {
    viewerList.hidden = false;
    viewerList.replaceChildren(element("p", "", "Загружаем просмотры…"));
    try {
      const viewers = await storiesApi.viewers(story.id);
      viewerList.replaceChildren(element("strong", "", "Посмотрели историю"));
      if (viewers.length === 0) viewerList.append(element("p", "stories-empty", "Пока нет просмотров."));
      for (const entry of viewers) {
        const row = element("div", "story-viewer-person");
        row.append(element("span", "", entry.displayName));
        row.append(element("small", "", entry.publicId + " · " + formatTime(entry.viewedAt)));
        viewerList.append(row);
      }
    } catch (error) {
      viewerList.replaceChildren(element("p", "story-viewer-error",
        error instanceof Error ? error.message : "Не удалось загрузить просмотры."));
    }
  }

  function openViewer(group: StoryGroup, own: boolean): void {
    activeGroupIndex = groups.indexOf(group);
    const unseen = group.stories.findIndex((story) => !story.viewed);
    activeStoryIndex = unseen >= 0 ? unseen : group.stories.length - 1;
    if (activeStoryIndex < 0) activeStoryIndex = 0;
    viewerReactions.replaceChildren();
    viewer.showModal();
    void showCurrentStory();
  }

  async function showCurrentStory(): Promise<void> {
    stopViewer();
    const group = groups[activeGroupIndex];
    if (!group) return closeViewer();
    const story = group.stories[activeStoryIndex];
    if (!story) return closeViewer();
    activeStory = story;
    viewerReactions.replaceChildren();
    renderProgress(group, activeStoryIndex);
    await loadStoryContent(story);
    story.viewed = true;
    renderRail();
  }

  function advance(direction: -1 | 1): void {
    const group = groups[activeGroupIndex];
    if (!group) return closeViewer();
    const next = activeStoryIndex + direction;
    if (next >= 0 && next < group.stories.length) {
      activeStoryIndex = next;
      void showCurrentStory();
      return;
    }
    const nextGroup = activeGroupIndex + direction;
    if (nextGroup >= 0 && nextGroup < groups.length) {
      activeGroupIndex = nextGroup;
      const nextUnseen = groups[nextGroup]!.stories.findIndex((story) => !story.viewed);
      activeStoryIndex = direction > 0
        ? (nextUnseen >= 0 ? nextUnseen : 0)
        : groups[nextGroup]!.stories.length - 1;
      void showCurrentStory();
      return;
    }
    closeViewer();
  }

  function pauseViewer(): void {
    if (progressPaused) return;
    progressPaused = true;
    if (autoAdvanceTimer !== null) {
      window.clearTimeout(autoAdvanceTimer);
      autoAdvanceTimer = null;
    }
    viewerContent.querySelector("video")?.pause();
    const elapsed = Date.now() - progressStartedAt;
    progressRemaining = Math.max(0, progressRemaining - elapsed);
    viewer.classList.add("is-paused");
  }

  function resumeViewer(): void {
    if (!progressPaused) return;
    progressPaused = false;
    viewer.classList.remove("is-paused");
    const video = viewerContent.querySelector("video");
    if (video) {
      void video.play().catch(() => undefined);
      return;
    }
    if (progressRemaining > 0) {
      progressStartedAt = Date.now();
      autoAdvanceTimer = window.setTimeout(() => advance(1), progressRemaining);
    }
  }

  function closeViewer(): void {
    stopViewer();
    viewer.close();
    activeStory = null;
    activeGroupIndex = -1;
    activeStoryIndex = -1;
    void refresh();
  }

  async function toggleMute(): Promise<void> {
    const video = viewerContent.querySelector("video");
    if (!video) return;
    isMuted = !isMuted;
    video.muted = isMuted;
    viewerMute.textContent = isMuted ? "Звук выкл." : "Звук вкл.";
    viewerMute.setAttribute("aria-label", isMuted ? "Включить звук" : "Отключить звук");
  }

  async function submitReply(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const story = activeStory;
    if (!story || story.authorPublicId === accountPublicId) return;
    const text = viewerReplyInput.value.trim();
    if (!text) {
      await options.onReply(story.authorPublicId, "");
      return;
    }
    await options.onReply(story.authorPublicId, text);
    viewerReplyInput.value = "";
    closeViewer();
  }

  function resetEditor(): void {
    revokePreview();
    selectedFile = null;
    fileInput.value = "";
    cameraInput.value = "";
    textInput.value = "";
    captionInput.value = "";
    photoFrame.value = "portrait";
    photoFocusX.value = "50";
    photoFocusY.value = "50";
    captionPosition.value = "bottom";
    captionSize.value = "normal";
    textBackground.value = "none";
    photoTools.hidden = true;
    preview.replaceChildren(element("span", "", "Выбери фото или видео"));
    preview.classList.remove("is-text");
    delete preview.dataset.frame;
    updatePresentationPreview();
    publishButton.disabled = true;
  }

  composer.querySelector("[data-close-composer]")?.addEventListener("click", () => composer.close());
  for (const button of composer.querySelectorAll<HTMLButtonElement>("[data-story-kind]")) {
    button.addEventListener("click", () => setKind(button.dataset.storyKind === "text" ? "text" : "media"));
  }
  cameraButton.addEventListener("click", () => cameraInput.click());
  galleryButton.addEventListener("click", () => fileInput.click());

  function renderSelectedFile(file: File | null): void {
    selectedFile = file;
    revokePreview();
    preview.replaceChildren();
    preview.classList.remove("is-text");
    delete preview.dataset.frame;

    if (!file) {
      photoTools.hidden = true;
      publishButton.disabled = true;
      preview.append(element("span", "", "Выбери фото или видео"));
      return;
    }

    if (file.type.startsWith("image/")) {
      previewUrl = safeObjectUrl(file);
      const image = element("img", "story-editor-image");
      image.src = previewUrl;
      image.alt = "Предпросмотр кадра истории";
      preview.append(image);
      photoTools.hidden = false;
      updatePhotoCropPreview();
    } else if (file.type.startsWith("video/")) {
      previewUrl = safeObjectUrl(file);
      const video = element("video", "story-editor-image");
      video.src = previewUrl;
      video.muted = true;
      video.playsInline = true;
      video.controls = true;
      preview.append(video);
      photoTools.hidden = true;
      preview.dataset.frame = "original";
    } else {
      photoTools.hidden = true;
      preview.append(element("span", "", "Этот тип файла не поддерживается"));
      publishButton.disabled = true;
      return;
    }
    updatePresentationPreview();
    publishButton.disabled = false;
    setEditorStatus(file.name + " · " + Math.ceil(file.size / 1024) + " КБ");
  }

  fileInput.addEventListener("change", () => {
    renderSelectedFile(fileInput.files?.[0] ?? null);
    if (fileInput.files?.[0]) cameraInput.value = "";
  });
  cameraInput.addEventListener("change", () => {
    renderSelectedFile(cameraInput.files?.[0] ?? null);
    if (cameraInput.files?.[0]) fileInput.value = "";
  });

  textInput.addEventListener("input", () => {
    renderTextPreview();
  });
  captionInput.addEventListener("input", () => updatePresentationPreview());
  captionPosition.addEventListener("change", () => updatePresentationPreview());
  captionSize.addEventListener("change", () => updatePresentationPreview());
  textBackground.addEventListener("change", () => updatePresentationPreview());
  photoFrame.addEventListener("change", () => updatePhotoCropPreview());
  photoFocusX.addEventListener("input", () => updatePhotoCropPreview());
  photoFocusY.addEventListener("input", () => updatePhotoCropPreview());
  audienceMode.addEventListener("change", renderSelectedAudience);
  exclusionAddButton.addEventListener("click", () => void addExclusion());

  publishButton.addEventListener("click", async () => {
    if (!accountPublicId || publishButton.disabled) return;
    publishButton.disabled = true;
    publishButton.textContent = "Подготавливаем и шифруем…";
    setEditorStatus("Обрабатываем контент и готовим защищённую публикацию.");
    try {
      let kind: "photo" | "video" | "text";
      let contentType: string;
      let content: Blob;
      let thumbnail: Blob | null = null;
      if (selectedKind === "text") {
        const text = textInput.value.trim();
        if (!text) throw new Error("Напиши текст истории.");
        kind = "text";
        contentType = "text/plain";
        content = new Blob([text], { type: contentType });
      } else {
        if (!selectedFile) throw new Error("Сначала выбери фото или видео.");
        if (selectedFile.type.startsWith("image/")) {
          const prepared = await preparePhoto(
            selectedFile,
            photoFrame.value as StoryPhotoFrame,
            Number(photoFocusX.value),
            Number(photoFocusY.value),
          );
          kind = "photo";
          contentType = "image/jpeg";
          content = prepared.content;
          thumbnail = prepared.thumbnail;
        } else {
          const prepared = await prepareVideo(selectedFile);
          kind = "video";
          contentType = selectedFile.type;
          content = prepared.content;
          thumbnail = prepared.thumbnail;
        }
      }
      const selectedIds = audienceMode.value === "selected"
        ? [...audienceList.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked')].map((checkbox) => checkbox.value)
        : undefined;
      if (audienceMode.value === "selected" && (!selectedIds || selectedIds.length === 0)) {
        throw new Error("Выбери хотя бы одного получателя.");
      }
      await storiesApi.publish({
        authorPublicId: accountPublicId,
        kind,
        contentType,
        content: await bytesOf(content),
        thumbnail: thumbnail ? await bytesOf(thumbnail) : null,
        caption: selectedKind === "text" ? null : (captionInput.value.trim() || null),
        presentation: currentPresentation(),
        audienceMode: audienceMode.value === "selected" ? "selected" : "contacts",
        ...(selectedIds ? { audiencePublicIds: selectedIds } : {}),
      });
      composer.close();
      resetEditor();
      await refresh();
      setEditorStatus("");
    } catch (error) {
      setEditorStatus(error instanceof Error ? error.message : "Не удалось опубликовать историю.", true);
    } finally {
      publishButton.disabled = false;
      publishButton.textContent = "Опубликовать историю";
    }
  });

  refreshButton.addEventListener("click", () => void refresh());
  viewer.querySelector("#story-viewer-close")?.addEventListener("click", closeViewer);
  viewer.querySelector(".story-viewer-prev")?.addEventListener("click", () => advance(-1));
  viewer.querySelector(".story-viewer-next")?.addEventListener("click", () => advance(1));
  viewerMute.addEventListener("click", () => void toggleMute());
  viewerReplyForm.addEventListener("submit", (event) => void submitReply(event));
  viewer.addEventListener("click", (event) => {
    if (event.target === viewer) closeViewer();
  });
  viewerStage.addEventListener("pointerdown", (event) => {
    touchStartX = event.clientX;
    holdTimer = window.setTimeout(pauseViewer, 180);
  });
  viewerStage.addEventListener("pointerup", (event) => {
    if (holdTimer !== null) window.clearTimeout(holdTimer);
    holdTimer = null;
    if (touchStartX !== null && Math.abs(event.clientX - touchStartX) > 70) {
      if (progressPaused) resumeViewer();
      advance(event.clientX < touchStartX ? 1 : -1);
      touchStartX = null;
      return;
    }
    touchStartX = null;
    if (progressPaused) resumeViewer();
  });
  viewerStage.addEventListener("pointercancel", () => {
    if (holdTimer !== null) window.clearTimeout(holdTimer);
    holdTimer = null;
    touchStartX = null;
    if (progressPaused) resumeViewer();
  });
  viewer.addEventListener("keydown", (event) => {
    if (event.key === "ArrowRight") advance(1);
    else if (event.key === "ArrowLeft") advance(-1);
    else if (event.key === " ") {
      event.preventDefault();
      if (progressPaused) resumeViewer();
      else pauseViewer();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && viewer.open) pauseViewer();
  });

  const setAccount = (publicId: string | null): void => {
    accountPublicId = publicId;
    ownPublicId = publicId;
    if (!publicId) {
      stories = [];
      groups = [];
      options.onAuthorsChange?.([]);
      rail.replaceChildren(element("p", "stories-empty", "Войди, чтобы видеть истории."));
      if (composer.open) composer.close();
      if (viewer.open) closeViewer();
      return;
    }
    if (railRefreshTimer !== null) window.clearInterval(railRefreshTimer);
    railRefreshTimer = publicId ? window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 60_000) : null;
    void refresh();
  };

  const handleVisibility = (): void => {
    if (!document.hidden && accountPublicId) void refresh();
  };
  document.addEventListener("visibilitychange", handleVisibility);

  return {
    setAccount,
    refresh,
    dispose() {
      stopViewer();
      if (railRefreshTimer !== null) window.clearInterval(railRefreshTimer);
      document.removeEventListener("visibilitychange", handleVisibility);
      revokePreview();
      revokeCurrentMedia();
      if (composer.open) composer.close();
      if (viewer.open) viewer.close();
      composer.remove();
      viewer.remove();
    },
  };
}
