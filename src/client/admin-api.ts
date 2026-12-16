export type AdminMetricGroup = "workers" | "d1" | "durable_objects";
export type AdminMetricStatus = "ready" | "partial" | "not_connected" | "unavailable";
export interface AdminMetric {
  key: string;
  label: string;
  group: AdminMetricGroup;
  used: number | null;
  limit: number | null;
  remaining: number | null;
  unit: string;
  period: string;
  status: AdminMetricStatus;
  limitKind: "hard" | "included";
  note?: string;
}
export interface AdminLimitsResult {
  ok: true;
  plan: "free" | "paid";
  accountId: string | null;
  analyticsConnected: boolean;
  sources: { workers: AdminMetricStatus; d1: AdminMetricStatus; durableObjects: AdminMetricStatus };
  asOf: string;
  metrics: AdminMetric[];
  notes: string[];
  error?: string;
}
export async function loadAdminLimits(): Promise<AdminLimitsResult> {
  const response = await fetch("/api/v1/admin/limits", {
    method: "GET", credentials: "same-origin", cache: "no-store",
    headers: { Accept: "application/json", "Cache-Control": "no-store" },
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    throw new Error(typeof error.message === "string" ? error.message : "Не удалось загрузить данные админ-панели.");
  }
  if (!payload || typeof payload !== "object" || (payload as Record<string, unknown>).ok !== true) {
    throw new Error("Cloudflare вернула некорректный ответ.");
  }
  return payload as AdminLimitsResult;
}
