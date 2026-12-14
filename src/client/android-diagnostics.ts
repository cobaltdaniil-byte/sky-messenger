import { Capacitor, registerPlugin } from "@capacitor/core";

type DiagnosticSeverity = "debug" | "info" | "warning" | "error";
type DiagnosticMetadata = Record<string, string | number | boolean | null>;

interface NativeDiagnosticsPlugin {
  logEvent(options: {
    category: string;
    event: string;
    severity?: DiagnosticSeverity;
    correlationId?: string;
    metadata?: DiagnosticMetadata;
  }): Promise<{ stored: boolean }>;
  getReport(): Promise<Record<string, unknown>>;
  clearReport(): Promise<{ cleared: boolean }>;
  exportReport(): Promise<{ exported: boolean; eventCount: number }>;
}

const nativeDiagnostics = registerPlugin<NativeDiagnosticsPlugin>("SkyDiagnostics");
const active = Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
let installed = false;
let sequence = 0;

function correlationId(): string {
  sequence += 1;
  return "sky-" + Date.now().toString(36) + "-" + sequence.toString(36) + "-" +
    Math.random().toString(36).slice(2, 8);
}

function redactSensitiveText(value: string): string {
  return value
    .replace(/Bearer\\s+[A-Za-z0-9._~+\\/-]+=*/giu, "Bearer [REDACTED]")
    .replace(/(authorization|cookie|set-cookie|token|password|secret|pin|recovery|private.?key)\\s*[:=]\\s*[^,\\s;]+/giu, "$1=[REDACTED]")
    .replace(/\\b[A-Za-z0-9_-]{80,}\\b/gu, "[REDACTED_LONG_VALUE]")
    .replace(/\\b(?:\\+?\\d[\\d ()-]{8,}\\d)\\b/gu, "[REDACTED_PHONE]");
}

function safeError(error: unknown): { name: string; message: string; stack: string } {
  if (error instanceof Error) {
    return {
      name: error.name.slice(0, 120),
      message: redactSensitiveText(error.message).slice(0, 1000),
      stack: redactSensitiveText(error.stack || "").slice(0, 6000),
    };
  }
  return { name: typeof error, message: redactSensitiveText(String(error)).slice(0, 1000), stack: "" };
}

function redactPath(input: string): string {
  try {
    const url = new URL(input, window.location.origin);
    return url.pathname.slice(0, 240);
  } catch {
    return "[invalid-url]";
  }
}

function log(
  category: string,
  event: string,
  metadata: DiagnosticMetadata = {},
  severity: DiagnosticSeverity = "info",
  id?: string,
): void {
  if (!active) return;
  // Metadata is an allow-listed, value-only contract. Never pass bodies,
  // headers, cookies, tokens, plaintext, keys, or recovery material here.
  void nativeDiagnostics.logEvent({
    category,
    event,
    severity,
    correlationId: id || correlationId(),
    metadata,
  }).catch(() => {
    // The diagnostic system must never break the messenger when storage fails.
  });
}

function installFetchProbe(): void {
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : null;
    const rawUrl = request?.url || String(input);
    const path = redactPath(rawUrl);
    const method = (init?.method || request?.method || "GET").toUpperCase();
    const isApi = path.startsWith("/api/v1/");
    const isMls = path.startsWith("/api/v1/mls/");
    if (!isApi) return originalFetch(input, init);

    const id = correlationId();
    const started = performance.now();
    log(isMls ? "mls-http" : "http", "request_started", {
      httpMethod: method,
      path,
      operation: isMls ? "mls_transport" : "api_request",
    }, "debug", id);

    try {
      const response = await originalFetch(input, init);
      const durationMs = Math.max(0, Math.round(performance.now() - started));
      let errorCode = "";
      if (!response.ok) {
        try {
          const payload = await response.clone().json() as Record<string, unknown>;
          if (typeof payload.error === "string") errorCode = redactSensitiveText(payload.error).slice(0, 160);
          else if (typeof payload.code === "string") errorCode = redactSensitiveText(payload.code).slice(0, 160);
        } catch {
          errorCode = "non_json_error_response";
        }
      }
      log(isMls ? "mls-http" : "http", response.ok ? "response_received" : "http_error", {
        httpMethod: method,
        path,
        httpStatus: response.status,
        durationMs,
        errorCode,
        retryable: response.status === 408 || response.status === 409 ||
          response.status === 425 || response.status === 429 || response.status >= 500,
      }, response.ok ? "debug" : "warning", id);
      return response;
    } catch (error) {
      const details = safeError(error);
      log(isMls ? "mls-http" : "http", "request_failed", {
        httpMethod: method,
        path,
        durationMs: Math.max(0, Math.round(performance.now() - started)),
        errorName: details.name,
        errorMessage: details.message,
        stack: details.stack,
      }, "error", id);
      throw error;
    }
  };
}

function installGlobalErrorCapture(): void {
  window.addEventListener("error", (event) => {
    const details = safeError(event.error || event.message);
    log("javascript", "window_error", {
      errorName: details.name,
      errorMessage: details.message,
      stack: details.stack,
      source: redactPath(event.filename || ""),
      count: event.lineno || 0,
    }, "error");
  });
  window.addEventListener("unhandledrejection", (event) => {
    const details = safeError(event.reason);
    log("javascript", "unhandled_rejection", {
      errorName: details.name,
      errorMessage: details.message,
      stack: details.stack,
    }, "error");
  });
  window.addEventListener("online", () => log("lifecycle", "network_online", { online: true }));
  window.addEventListener("offline", () => log("lifecycle", "network_offline", { online: false }, "warning"));
  document.addEventListener("visibilitychange", () =>
    log("lifecycle", "visibility_changed", { source: document.visibilityState }));
  window.addEventListener("pagehide", () => log("lifecycle", "page_hidden"));
  window.addEventListener("pageshow", () => log("lifecycle", "page_visible"));
}

export const androidDiagnostics = {
  active,
  install(): void {
    if (!active || installed) return;
    installed = true;
    installGlobalErrorCapture();
    installFetchProbe();
    log("lifecycle", "diagnostics_initialized", {
      platform: "android",
      appVersion: "bundled-client",
      webView: navigator.userAgent.slice(0, 240),
      online: navigator.onLine,
    });
  },
  log,
  async report(): Promise<Record<string, unknown>> {
    if (!active) throw new Error("Android diagnostics are available only in the Android app");
    return nativeDiagnostics.getReport();
  },
  async clear(): Promise<void> {
    if (!active) throw new Error("Android diagnostics are available only in the Android app");
    await nativeDiagnostics.clearReport();
    log("diagnostics", "journal_cleared");
  },
  async exportJson(): Promise<void> {
    if (!active) throw new Error("Android diagnostics are available only in the Android app");
    await nativeDiagnostics.exportReport();
    log("diagnostics", "report_exported");
  },
};
