export type MessagingDiagnosticLevel = "info" | "warning" | "error";

export interface MessagingDiagnosticContext {
  conversationKind?: "direct" | "group" | undefined;
  controlId?: string | undefined;
  controlName?: string | undefined;
  controlAction?: string | undefined;
  online?: boolean;
  mlsJoined?: boolean;
  groupRejoinPending?: boolean;
  rosterVerified?: boolean;
  pendingInviteStage?: string;
  httpStatus?: number;
  packetCount?: number;
  processed?: number;
  acknowledged?: number;
  acceptedWelcomes?: number;
  skippedWelcomes?: number;
}

export interface MessagingDiagnosticEntry {
  at: string;
  level: MessagingDiagnosticLevel;
  stage: string;
  message: string;
  context: MessagingDiagnosticContext;
}

const STORAGE_KEY = "sky-messenger.messaging-diagnostics.v1";
const MAX_ENTRIES = 250;
const MAX_MESSAGE_LENGTH = 500;

function sanitizeText(value: unknown): string {
  const text = value instanceof Error
    ? (value.name && value.name !== "Error" ? value.name + ": " : "") + value.message
    : typeof value === "string" ? value : String(value ?? "unknown error");

  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/giu, "Bearer [скрыто]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]{5,})?\b/gu, "[токен скрыт]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/giu, "[идентификатор скрыт]")
    .replace(/\b(?:\+?\d[\d\s().-]{7,}\d)\b/gu, "[номер скрыт]")
    .replace(/([?&](?:token|key|secret|signature|authorization)=)[^&\s]+/giu, "$1[скрыто]")
    .replace(/[\r\n\t]+/gu, " ")
    .slice(0, MAX_MESSAGE_LENGTH);
}

function safeContext(input: MessagingDiagnosticContext = {}): MessagingDiagnosticContext {
  const output: MessagingDiagnosticContext = {};
  if (input.conversationKind === "direct" || input.conversationKind === "group") {
    output.conversationKind = input.conversationKind;
  }
  for (const key of ["controlId", "controlName", "controlAction"] as const) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) {
      output[key] = sanitizeText(value).slice(0, 100);
    }
  }
  for (const key of [
    "online", "mlsJoined", "groupRejoinPending", "rosterVerified",
  ] as const) {
    if (typeof input[key] === "boolean") output[key] = input[key];
  }
  if (typeof input.pendingInviteStage === "string") {
    output.pendingInviteStage = sanitizeText(input.pendingInviteStage).slice(0, 80);
  }
  for (const key of [
    "httpStatus", "packetCount", "processed", "acknowledged",
    "acceptedWelcomes", "skippedWelcomes",
  ] as const) {
    const value = input[key];
    if (typeof value === "number" && Number.isFinite(value)) output[key] = value;
  }
  return output;
}

function readSavedEntries(): MessagingDiagnosticEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is MessagingDiagnosticEntry => {
      if (!entry || typeof entry !== "object") return false;
      const item = entry as Partial<MessagingDiagnosticEntry>;
      return typeof item.at === "string" &&
        (item.level === "info" || item.level === "warning" || item.level === "error") &&
        typeof item.stage === "string" &&
        typeof item.message === "string";
    }).slice(-MAX_ENTRIES);
  } catch {
    return [];
  }
}

const entries = readSavedEntries();

function persistEntries(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
  } catch {
    // The in-memory report remains available if WebView storage is unavailable.
  }
}

export function hasMessagingDiagnostics(): boolean {
  return entries.length > 0;
}

/** Returns recent privacy-filtered events for the open conversation's inline diagnostic panel. */
export function listMessagingDiagnostics(limit = 40): MessagingDiagnosticEntry[] {
  if (!Number.isInteger(limit) || limit < 1) return [];
  return entries.slice(-Math.min(limit, MAX_ENTRIES)).map((entry) => ({
    ...entry,
    context: { ...entry.context },
  }));
}

/**
 * Stores a bounded, privacy-filtered trace of the message-send lifecycle.
 * Message text, account/device IDs, conversation IDs, keys and tokens are
 * deliberately not accepted as diagnostic context.
 */
export function recordMessagingDiagnostic(
  level: MessagingDiagnosticLevel,
  stage: string,
  message: string,
  context: MessagingDiagnosticContext = {},
): void {
  const entry: MessagingDiagnosticEntry = {
    at: new Date().toISOString(),
    level,
    stage: sanitizeText(stage).slice(0, 80),
    message: sanitizeText(message),
    context: safeContext(context),
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  persistEntries();

  const prefix = "[SKY messaging] " + entry.stage + ":";
  if (level === "error") console.error(prefix, entry.message, entry.context);
  else if (level === "warning") console.warn(prefix, entry.message, entry.context);
  else console.info(prefix, entry.message, entry.context);

  window.dispatchEvent(new Event("sky:messaging-diagnostics-updated"));
}

/**
 * Records visible interface actions without reading form values or message text.
 * Element IDs/names/data-action are used instead of user-entered content.
 */
function installMessagingInteractionDiagnostics(): void {
  if (typeof document === "undefined") return;

  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const control = target.closest(
      'button, input[type="button"], input[type="submit"], [role="button"], a[href]',
    );
    if (!control) return;

    const controlId = control.id || undefined;
    const controlName = control.getAttribute("name") || undefined;
    const controlAction = control.getAttribute("data-action") ||
      control.getAttribute("data-profile-action") ||
      control.getAttribute("data-view") ||
      undefined;
    const tag = control.tagName.toLowerCase();
    const stageKey = controlId || controlAction || controlName || tag;
    recordMessagingDiagnostic(
      "info",
      "ui.tap." + stageKey,
      "Нажат элемент интерфейса (" + tag + ").",
      {
        controlId,
        controlName,
        controlAction,
        online: navigator.onLine,
      },
    );
  }, true);

  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    recordMessagingDiagnostic(
      "info",
      "ui.form_submit." + (form.id || form.getAttribute("name") || "unnamed"),
      "Отправлена форма интерфейса.",
      {
        controlId: form.id || undefined,
        controlName: form.getAttribute("name") || undefined,
        online: navigator.onLine,
      },
    );
  }, true);
}

installMessagingInteractionDiagnostics();

export function buildMessagingDiagnosticReport(): string {
  const userAgent = navigator.userAgent || "unknown";
  const runtime = /Android/i.test(userAgent) && /wv|Capacitor|Version\//i.test(userAgent)
    ? "Android WebView / Capacitor candidate"
    : /Android/i.test(userAgent) ? "Android browser" : "Web browser";
  const viewport = typeof window !== "undefined"
    ? String(window.innerWidth) + "x" + String(window.innerHeight)
    : "unknown";

  const eventLines = entries.map((entry) => {
    const context = Object.entries(entry.context)
      .map(([key, value]) => key + "=" + String(value))
      .join(" ");
    return entry.at + " [" + entry.level.toUpperCase() + "] [" + entry.stage + "] " +
      entry.message + (context ? " {" + context + "}" : "");
  });

  return [
    "SKY — отчёт диагностики действий и отправки сообщений",
    "Сформирован: " + new Date().toISOString(),
    "Среда: " + runtime,
    "WebView UA: " + userAgent,
    "Адрес приложения: " + location.origin,
    "Сеть: " + (navigator.onLine ? "online" : "offline"),
    "Видимость окна: " + document.visibilityState,
    "Размер окна: " + viewport,
    "Часовой пояс: " + (Intl.DateTimeFormat().resolvedOptions().timeZone || "unknown"),
    "Записей в журнале: " + String(entries.length),
    "Нажатия кнопок и отправки форм записываются без значений полей.",
    "",
    "События (старые сверху):",
    ...(eventLines.length ? eventLines : ["Пока нет записей."]),
    "",
    "Примечание: текст сообщений, ключи, токены и идентификаторы аккаунтов/устройств не записываются.",
  ].join("\n");
}

export function saveMessagingDiagnosticReport(): void {
  const report = buildMessagingDiagnosticReport();
  const blob = new Blob([report], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "sky-messaging-diagnostics-" +
    new Date().toISOString().replace(/[:.]/gu, "-") + ".txt";
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function copyMessagingDiagnosticReport(): Promise<void> {
  const report = buildMessagingDiagnosticReport();
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(report);
    return;
  }

  const field = document.createElement("textarea");
  field.value = report;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  if (!copied) throw new Error("Clipboard access is unavailable in this Android WebView");
}

if (typeof window !== "undefined") {
  window.addEventListener("offline", () => {
    recordMessagingDiagnostic("warning", "network.offline", "Устройство сообщило об отключении сети.", {
      online: false,
    });
  });
  window.addEventListener("online", () => {
    recordMessagingDiagnostic("info", "network.online", "Сетевое соединение восстановлено.", {
      online: true,
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    recordMessagingDiagnostic("error", "runtime.unhandled_rejection", sanitizeText(event.reason));
  });
  window.addEventListener("error", (event) => {
    recordMessagingDiagnostic("error", "runtime.window_error", event.message || "Необработанная ошибка WebView.");
  });
}
