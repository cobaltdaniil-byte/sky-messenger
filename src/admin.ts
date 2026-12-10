import type { Env } from "./env.js";
import {
  originIsAllowed,
  resolveAuthenticatedAccount,
} from "./auth/handlers.js";

type Plan = "free" | "paid";
type MetricStatus = "ready" | "not_connected" | "unavailable";

interface Metric {
  key: string;
  label: string;
  group: "workers" | "d1" | "durable_objects";
  used: number | null;
  limit: number | null;
  remaining: number | null;
  unit: string;
  period: string;
  status: MetricStatus;
  note?: string;
}

interface GraphqlResponse<T> {
  data?: { viewer?: { accounts?: T[] } };
  errors?: Array<{ message?: string }>;
}

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
const MEBIBYTE = 1024 * 1024;
const GIGABYTE = 1_000_000_000;
const FREE = {
  workersRequestsDaily: 100_000,
  d1RowsReadDaily: 5_000_000,
  d1RowsWrittenDaily: 100_000,
  d1StorageBytes: 5 * GIGABYTE,
  d1DatabaseBytes: 500 * MEBIBYTE,
  d1Databases: 10,
  workersCpuMsPerRequest: 10,
  workersMemoryBytes: 128 * MEBIBYTE,
  workersSubrequests: 50,
  durableObjectRequestsDaily: 100_000,
  durableObjectDurationGbSecondsDaily: 13_000,
  durableObjectStorageBytes: 5 * GIGABYTE,
  durableObjectClasses: 100,
} as const;
const PAID = {
  workersRequestsMonthly: 10_000_000,
  d1RowsReadMonthly: 25_000_000_000,
  d1RowsWrittenMonthly: 50_000_000,
  d1StorageBytes: 5 * GIGABYTE,
  d1DatabaseBytes: 10 * GIGABYTE,
  d1Databases: 100_000,
  workersCpuMsPerRequest: 30_000,
  workersMemoryBytes: 128 * MEBIBYTE,
  workersSubrequests: 10_000,
  durableObjectRequestsMonthly: 1_000_000,
  durableObjectDurationGbSecondsMonthly: 400_000,
  durableObjectStorageBytes: 5 * GIGABYTE,
  durableObjectClasses: 500,
} as const;

let cachedPayload: { expiresAt: number; body: Record<string, unknown> } | null = null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    },
  });
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function sumField(groups: unknown, field: string): number | null {
  if (!Array.isArray(groups)) return null;
  let total = 0;
  let found = false;
  for (const group of groups) {
    if (!group || typeof group !== "object") continue;
    const sum = (group as Record<string, unknown>).sum;
    if (!sum || typeof sum !== "object") continue;
    const value = numberValue((sum as Record<string, unknown>)[field]);
    if (value !== null) {
      total += value;
      found = true;
    }
  }
  return found ? total : 0;
}

function maxQuantile(groups: unknown, field: string): number | null {
  if (!Array.isArray(groups)) return null;
  let maximum = 0;
  let found = false;
  for (const group of groups) {
    if (!group || typeof group !== "object") continue;
    const quantiles = (group as Record<string, unknown>).quantiles;
    if (!quantiles || typeof quantiles !== "object") continue;
    const value = numberValue((quantiles as Record<string, unknown>)[field]);
    if (value !== null) {
      maximum = Math.max(maximum, value);
      found = true;
    }
  }
  return found ? maximum : null;
}

function d1StorageTotal(groups: unknown): number | null {
  if (!Array.isArray(groups)) return null;
  const byDatabase = new Map<string, number>();
  for (const group of groups) {
    if (!group || typeof group !== "object") continue;
    const record = group as Record<string, unknown>;
    const dimensions = record.dimensions;
    const maximum = record.max;
    if (!dimensions || typeof dimensions !== "object" || !maximum || typeof maximum !== "object") continue;
    const databaseId = (dimensions as Record<string, unknown>).databaseId;
    const size = numberValue((maximum as Record<string, unknown>).databaseSizeBytes);
    if (typeof databaseId !== "string" || size === null) continue;
    byDatabase.set(databaseId, Math.max(byDatabase.get(databaseId) ?? 0, size));
  }
  return byDatabase.size > 0
    ? [...byDatabase.values()].reduce((total, size) => total + size, 0)
    : null;
}

async function graphql<T>(
  token: string,
  accountId: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(GRAPHQL_URL, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ query, variables: { ...variables, accountTag: accountId } }),
    signal: AbortSignal.timeout(12_000),
  });
  const payload = await response.json().catch(() => null) as GraphqlResponse<T> | null;
  if (!response.ok || !payload || payload.errors?.length || !payload.data?.viewer?.accounts?.[0]) {
    throw new Error("Cloudflare Analytics API request failed");
  }
  return payload.data.viewer.accounts[0];
}

function metric(
  key: string,
  label: string,
  group: Metric["group"],
  used: number | null,
  limit: number | null,
  unit: string,
  period: string,
  status: MetricStatus,
  note?: string,
): Metric {
  return {
    key, label, group, used, limit,
    remaining: used === null || limit === null ? null : Math.max(0, limit - used),
    unit, period, status,
    ...(note ? { note } : {}),
  };
}

function buildMetrics(
  plan: Plan,
  usage: {
    workerRequests: number | null;
    workerCpuP99Us: number | null;
    d1RowsRead: number | null;
    d1RowsWritten: number | null;
    d1StorageBytes: number | null;
    durableObjectRequests: number | null;
    durableObjectStorageBytes: number | null;
  },
  connected: boolean,
): Metric[] {
  const status: MetricStatus = connected ? "ready" : "not_connected";
  const free = plan === "free";
  const workersLimit = free ? FREE.workersRequestsDaily : PAID.workersRequestsMonthly;
  const readLimit = free ? FREE.d1RowsReadDaily : PAID.d1RowsReadMonthly;
  const writeLimit = free ? FREE.d1RowsWrittenDaily : PAID.d1RowsWrittenMonthly;
  const d1StorageLimit = free ? FREE.d1StorageBytes : PAID.d1StorageBytes;
  const doRequestsLimit = free ? FREE.durableObjectRequestsDaily : PAID.durableObjectRequestsMonthly;
  const workerPeriod = free ? "за UTC-день" : "включено в месяц";
  const d1Period = free ? "за UTC-день" : "включено в месяц";
  const doPeriod = free ? "за UTC-день" : "включено в месяц";
  return [
    metric("workers_requests", "Workers — запросы", "workers", usage.workerRequests,
      workersLimit, "запросов", workerPeriod, status,
      free ? undefined : "Сверх включённого объёма тарифицируется дополнительно."),
    metric("workers_cpu_p99", "Workers — CPU P99", "workers",
      usage.workerCpuP99Us === null ? null : usage.workerCpuP99Us / 1000,
      free ? FREE.workersCpuMsPerRequest : PAID.workersCpuMsPerRequest,
      "мс", "на один запрос · P99", status,
      "P99 — 99-й перцентиль; предел применяется к отдельному вызову."),
    metric("d1_rows_read", "D1 — прочитанные строки", "d1",
      usage.d1RowsRead, readLimit, "строк", d1Period, status,
      free ? undefined : "Сверх включённого объёма тарифицируется по фактическому использованию."),
    metric("d1_rows_written", "D1 — записанные строки", "d1",
      usage.d1RowsWritten, writeLimit, "строк", d1Period, status,
      free ? undefined : "Сверх включённого объёма тарифицируется по фактическому использованию."),
    metric("d1_storage", "D1 — хранилище аккаунта", "d1",
      usage.d1StorageBytes, d1StorageLimit, "байт",
      free ? "общий предел" : "включено в месяц", status,
      "Сумма размеров D1-баз, видимых в Analytics за текущий период."),
    metric("d1_database_size", "D1 — размер одной базы", "d1", null,
      free ? FREE.d1DatabaseBytes : PAID.d1DatabaseBytes, "байт", "на одну базу", "unavailable",
      "Размер одной базы доступен в Cloudflare → D1 → Metrics."),
    metric("d1_databases", "D1 — количество баз", "d1", null,
      free ? FREE.d1Databases : PAID.d1Databases, "баз", "на аккаунт", "unavailable",
      "Точное число баз требует отдельного D1 Read API-доступа."),
    metric("durable_object_requests", "Durable Objects — вызовы", "durable_objects",
      usage.durableObjectRequests, doRequestsLimit, "вызовов", doPeriod, status,
      "WebSocket-соединения и сообщения отображаются в разных Analytics-наборах; это не полный биллинговый счётчик сообщений."),
    metric("durable_object_storage", "Durable Objects — хранилище", "durable_objects",
      usage.durableObjectStorageBytes,
      free ? FREE.durableObjectStorageBytes : PAID.durableObjectStorageBytes,
      "байт", free ? "общий предел" : "включено в месяц", status),
    metric("durable_object_duration", "Durable Objects — длительность", "durable_objects",
      null,
      free ? FREE.durableObjectDurationGbSecondsDaily : PAID.durableObjectDurationGbSecondsMonthly,
      "GB-с", doPeriod, "unavailable",
      "CPU time не равен оплачиваемой wall-clock длительности; здесь не подменяем одно другим."),
  ];
}

async function loadCloudflareUsage(env: Env): Promise<Record<string, unknown>> {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const plan: Plan = env.CLOUDFLARE_PLAN === "paid" ? "paid" : "free";
  const accountId = env.CLOUDFLARE_ACCOUNT_ID ?? "";
  const token = env.CLOUDFLARE_ANALYTICS_API_TOKEN ?? "";
  const connected = Boolean(accountId && token);
  const usage = {
    workerRequests: null as number | null,
    workerCpuP99Us: null as number | null,
    d1RowsRead: null as number | null,
    d1RowsWritten: null as number | null,
    d1StorageBytes: null as number | null,
    durableObjectRequests: null as number | null,
    durableObjectStorageBytes: null as number | null,
  };
  const sources: Record<string, MetricStatus> = {
    workers: connected ? "unavailable" : "not_connected",
    d1: connected ? "unavailable" : "not_connected",
    durableObjects: connected ? "unavailable" : "not_connected",
  };

  if (connected) {
    const startDate = plan === "free"
      ? day
      : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
    const startDateTime = startDate + "T00:00:00Z";
    const endDateTime = now.toISOString();
    const [d1Result, workersResult, doResult] = await Promise.allSettled([
      graphql<{
        d1AnalyticsAdaptiveGroups?: unknown;
        d1StorageAdaptiveGroups?: unknown;
      }>(
        token, accountId,
        `query SkyAdminD1Usage($accountTag: String!, $start: Date!, $end: Date!) {
          viewer {
            accounts(filter: { accountTag: $accountTag }) {
              d1AnalyticsAdaptiveGroups(
                limit: 10000
                filter: { date_geq: $start, date_leq: $end }
              ) { sum { rowsRead rowsWritten readQueries writeQueries } }
              d1StorageAdaptiveGroups(
                limit: 10000
                filter: { date_geq: $start, date_leq: $end }
              ) {
                dimensions { databaseId }
                max { databaseSizeBytes }
              }
            }
          }
        }`,
        { start: startDate, end: day },
      ),
      graphql<{ workersInvocationsAdaptive?: unknown }>(
        token, accountId,
        `query SkyAdminWorkersUsage($accountTag: String!, $start: Time!, $end: Time!) {
          viewer {
            accounts(filter: { accountTag: $accountTag }) {
              workersInvocationsAdaptive(
                limit: 10000
                filter: { datetime_geq: $start, datetime_leq: $end }
              ) {
                sum { requests errors }
                quantiles { cpuTimeP99 }
              }
            }
          }
        }`,
        { start: startDateTime, end: endDateTime },
      ),
      graphql<{
        durableObjectsInvocationsAdaptiveGroups?: unknown;
        durableObjectsStorageGroups?: unknown;
      }>(
        token, accountId,
        `query SkyAdminDurableObjectsUsage($accountTag: String!, $since: Date!) {
          viewer {
            accounts(filter: { accountTag: $accountTag }) {
              durableObjectsInvocationsAdaptiveGroups(
                limit: 10000
                filter: { date_gt: $since }
              ) { sum { requests } }
              durableObjectsStorageGroups(
                limit: 10000
                filter: { date_gt: $since }
              ) { max { storedBytes } }
            }
          }
        }`,
        { since: yesterday },
      ),
    ]);

    if (d1Result.status === "fulfilled") {
      usage.d1RowsRead = sumField(d1Result.value.d1AnalyticsAdaptiveGroups, "rowsRead");
      usage.d1RowsWritten = sumField(d1Result.value.d1AnalyticsAdaptiveGroups, "rowsWritten");
      usage.d1StorageBytes = d1StorageTotal(d1Result.value.d1StorageAdaptiveGroups);
      sources.d1 = "ready";
    }
    if (workersResult.status === "fulfilled") {
      usage.workerRequests = sumField(workersResult.value.workersInvocationsAdaptive, "requests");
      usage.workerCpuP99Us = maxQuantile(workersResult.value.workersInvocationsAdaptive, "cpuTimeP99");
      sources.workers = "ready";
    }
    if (doResult.status === "fulfilled") {
      usage.durableObjectRequests = sumField(
        doResult.value.durableObjectsInvocationsAdaptiveGroups, "requests",
      );
      const storage = doResult.value.durableObjectsStorageGroups;
      // Cloudflare exposes max storedBytes per analytics group. Only one group
      // can be treated as an account total without the per-namespace dimensions.
      if (Array.isArray(storage) && storage.length === 1) {
        const max = (storage[0] as Record<string, unknown>).max;
        if (max && typeof max === "object") {
          usage.durableObjectStorageBytes = numberValue((max as Record<string, unknown>).storedBytes);
        }
      }
      sources.durableObjects = "ready";
    }
  }

  return {
    ok: true,
    plan,
    accountId: accountId ? accountId.slice(0, 4) + "…" + accountId.slice(-4) : null,
    analyticsConnected: connected,
    sources,
    asOf: now.toISOString(),
    metrics: buildMetrics(plan, usage, connected),
    notes: [
      "Суточные лимиты сбрасываются в 00:00 UTC там, где это предусмотрено тарифом.",
      "Cloudflare Analytics может поступать с задержкой; это не мгновенный счётчик блокировки запросов.",
      "D1 rows read считает просканированные строки, а не количество HTTP-запросов.",
      "WebSocket-соединения и сообщения Durable Objects отражаются в разных Analytics-наборах; вызовы DO не являются полным биллинговым счётчиком сообщений.",
      "Для Durable Objects CPU time не равен wall-clock Duration (GB-с); остаток по Duration не рассчитывается без точной метрики.",
    ],
  };
}

export async function handleAdminRequest(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response | null> {
  if (!url.pathname.startsWith("/api/v1/admin/")) return null;
  if (!originIsAllowed(request)) {
    return json({ error: "origin_not_allowed", message: "Запрос отклонён политикой безопасности." }, 403);
  }
  if (url.pathname !== "/api/v1/admin/limits") {
    return json({ error: "not_found", message: "Раздел администрирования не найден." }, 404);
  }
  if (request.method !== "GET") {
    return json({ error: "method_not_allowed", message: "Метод запроса не поддерживается." }, 405);
  }

  const account = await resolveAuthenticatedAccount(request, env);
  if (!account) return json({ error: "not_authenticated", message: "Войди в аккаунт." }, 401);
  if (account.role !== "owner") {
    return json({ error: "owner_required", message: "Доступ разрешён только владельцу SKY." }, 403);
  }

  const now = Date.now();
  if (cachedPayload && cachedPayload.expiresAt > now) return json(cachedPayload.body);
  try {
    const body = await loadCloudflareUsage(env);
    cachedPayload = { expiresAt: now + 60_000, body };
    return json(body);
  } catch {
    return json({
      ok: true,
      plan: env.CLOUDFLARE_PLAN === "paid" ? "paid" : "free",
      accountId: null,
      analyticsConnected: Boolean(env.CLOUDFLARE_ANALYTICS_API_TOKEN && env.CLOUDFLARE_ACCOUNT_ID),
      sources: { workers: "unavailable", d1: "unavailable", durableObjects: "unavailable" },
      asOf: new Date().toISOString(),
      metrics: [],
      error: "cloudflare_analytics_unavailable",
      notes: ["Cloudflare Analytics временно недоступна. Повтори загрузку позже."],
    });
  }
}
