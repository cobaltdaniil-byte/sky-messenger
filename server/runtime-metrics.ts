import type { Pool } from "pg";
import type { RuntimeMetricsBinding, RuntimeMetricsSnapshot, RuntimeUsageCounters } from "../src/env.js";

const HOUR_MS = 60 * 60 * 1000;

function emptyCounters(): RuntimeUsageCounters {
  return { requests: 0, httpRequestBytes: 0, httpResponseBytes: 0, websocketInBytes: 0, websocketOutBytes: 0, clientErrors: 0, serverErrors: 0, durationMsTotal: 0, durationMsMax: 0 };
}

function addCounters(target: RuntimeUsageCounters, source: RuntimeUsageCounters): void {
  target.requests += source.requests;
  target.httpRequestBytes += source.httpRequestBytes;
  target.httpResponseBytes += source.httpResponseBytes;
  target.websocketInBytes += source.websocketInBytes;
  target.websocketOutBytes += source.websocketOutBytes;
  target.clientErrors += source.clientErrors;
  target.serverErrors += source.serverErrors;
  target.durationMsTotal += source.durationMsTotal;
  target.durationMsMax = Math.max(target.durationMsMax, source.durationMsMax);
}

function hourStart(timestamp: number): number { return Math.floor(timestamp / HOUR_MS) * HOUR_MS; }
function utcDayStart(timestamp: number): number {
  const date = new Date(timestamp);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}
function asNumber(value: number | string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}
type StoredTotals = Record<string, number | string>;

/** Stores aggregate byte/request counters only; message bodies and headers are never persisted. */
export class RuntimeMetricsCollector implements RuntimeMetricsBinding {
  private readonly startedAt = Date.now();
  private readonly cpuAtStart = process.cpuUsage();
  private readonly pending = new Map<number, RuntimeUsageCounters>();
  private flushing: Promise<void> | null = null;
  private readonly timer: NodeJS.Timeout | null;

  constructor(private readonly pool: Pool, flushIntervalMs = 15_000) {
    this.timer = flushIntervalMs > 0
      ? setInterval(() => { void this.flush().catch(() => undefined); }, flushIntervalMs)
      : null;
    this.timer?.unref();
  }

  private bucket(): RuntimeUsageCounters {
    const key = hourStart(Date.now());
    const current = this.pending.get(key);
    if (current) return current;
    const created = emptyCounters();
    this.pending.set(key, created);
    return created;
  }

  recordRequest(requestBytes: number, responseBytes: number, status: number, durationMs: number): void {
    const counters = this.bucket();
    counters.requests += 1;
    counters.httpRequestBytes += Math.max(0, Math.floor(requestBytes));
    counters.httpResponseBytes += Math.max(0, Math.floor(responseBytes));
    if (status >= 400 && status < 500) counters.clientErrors += 1;
    if (status >= 500) counters.serverErrors += 1;
    const duration = Math.max(0, Math.round(durationMs));
    counters.durationMsTotal += duration;
    counters.durationMsMax = Math.max(counters.durationMsMax, duration);
  }

  recordWebSocketTraffic(incomingBytes: number, outgoingBytes: number): void {
    const counters = this.bucket();
    counters.websocketInBytes += Math.max(0, Math.floor(incomingBytes));
    counters.websocketOutBytes += Math.max(0, Math.floor(outgoingBytes));
  }

  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    const job = this.flushPending();
    this.flushing = job;
    try { await job; } finally { if (this.flushing === job) this.flushing = null; }
  }

  private async flushPending(): Promise<void> {
    const batch = [...this.pending.entries()];
    for (const [start, snapshot] of batch) {
      // Detach this hour bucket: new requests now accumulate in a fresh bucket.
      if (this.pending.get(start) === snapshot) this.pending.delete(start);
      try {
        await this.pool.query(
          `INSERT INTO runtime_usage_hourly (
            hour_start, requests, http_request_bytes, http_response_bytes,
            websocket_in_bytes, websocket_out_bytes, client_errors, server_errors,
            duration_ms_total, duration_ms_max, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
          ON CONFLICT(hour_start) DO UPDATE SET
            requests = runtime_usage_hourly.requests + EXCLUDED.requests,
            http_request_bytes = runtime_usage_hourly.http_request_bytes + EXCLUDED.http_request_bytes,
            http_response_bytes = runtime_usage_hourly.http_response_bytes + EXCLUDED.http_response_bytes,
            websocket_in_bytes = runtime_usage_hourly.websocket_in_bytes + EXCLUDED.websocket_in_bytes,
            websocket_out_bytes = runtime_usage_hourly.websocket_out_bytes + EXCLUDED.websocket_out_bytes,
            client_errors = runtime_usage_hourly.client_errors + EXCLUDED.client_errors,
            server_errors = runtime_usage_hourly.server_errors + EXCLUDED.server_errors,
            duration_ms_total = runtime_usage_hourly.duration_ms_total + EXCLUDED.duration_ms_total,
            duration_ms_max = GREATEST(runtime_usage_hourly.duration_ms_max, EXCLUDED.duration_ms_max),
            updated_at = EXCLUDED.updated_at`,
          [start, snapshot.requests, snapshot.httpRequestBytes, snapshot.httpResponseBytes,
            snapshot.websocketInBytes, snapshot.websocketOutBytes, snapshot.clientErrors,
            snapshot.serverErrors, snapshot.durationMsTotal, snapshot.durationMsMax, Date.now()],
        );
      } catch (error) {
        const current = this.pending.get(start) ?? emptyCounters();
        addCounters(current, snapshot);
        this.pending.set(start, current);
        throw error;
      }
    }
  }

  async snapshot(): Promise<RuntimeMetricsSnapshot> {
    const now = Date.now();
    const dayStartAt = utcDayStart(now);
    await this.flush();
    const query = await this.pool.query<StoredTotals>(
      `SELECT
        COALESCE(SUM(requests),0) AS lifetime_requests,
        COALESCE(SUM(requests) FILTER (WHERE hour_start >= $1),0) AS today_requests,
        COALESCE(SUM(http_request_bytes),0) AS lifetime_http_request_bytes,
        COALESCE(SUM(http_request_bytes) FILTER (WHERE hour_start >= $1),0) AS today_http_request_bytes,
        COALESCE(SUM(http_response_bytes),0) AS lifetime_http_response_bytes,
        COALESCE(SUM(http_response_bytes) FILTER (WHERE hour_start >= $1),0) AS today_http_response_bytes,
        COALESCE(SUM(websocket_in_bytes),0) AS lifetime_websocket_in_bytes,
        COALESCE(SUM(websocket_in_bytes) FILTER (WHERE hour_start >= $1),0) AS today_websocket_in_bytes,
        COALESCE(SUM(websocket_out_bytes),0) AS lifetime_websocket_out_bytes,
        COALESCE(SUM(websocket_out_bytes) FILTER (WHERE hour_start >= $1),0) AS today_websocket_out_bytes,
        COALESCE(SUM(client_errors),0) AS lifetime_client_errors,
        COALESCE(SUM(client_errors) FILTER (WHERE hour_start >= $1),0) AS today_client_errors,
        COALESCE(SUM(server_errors),0) AS lifetime_server_errors,
        COALESCE(SUM(server_errors) FILTER (WHERE hour_start >= $1),0) AS today_server_errors,
        COALESCE(SUM(duration_ms_total),0) AS lifetime_duration_ms_total,
        COALESCE(SUM(duration_ms_total) FILTER (WHERE hour_start >= $1),0) AS today_duration_ms_total,
        COALESCE(MAX(duration_ms_max),0) AS lifetime_duration_ms_max,
        COALESCE(MAX(duration_ms_max) FILTER (WHERE hour_start >= $1),0) AS today_duration_ms_max
      FROM runtime_usage_hourly`, [dayStartAt],
    );
    const stored = query.rows[0] ?? {};
    const lifetime = emptyCounters();
    const today = emptyCounters();
    for (const scope of ["lifetime", "today"] as const) {
      const target = scope === "lifetime" ? lifetime : today;
      target.requests = asNumber(stored[scope + "_requests"]);
      target.httpRequestBytes = asNumber(stored[scope + "_http_request_bytes"]);
      target.httpResponseBytes = asNumber(stored[scope + "_http_response_bytes"]);
      target.websocketInBytes = asNumber(stored[scope + "_websocket_in_bytes"]);
      target.websocketOutBytes = asNumber(stored[scope + "_websocket_out_bytes"]);
      target.clientErrors = asNumber(stored[scope + "_client_errors"]);
      target.serverErrors = asNumber(stored[scope + "_server_errors"]);
      target.durationMsTotal = asNumber(stored[scope + "_duration_ms_total"]);
      target.durationMsMax = asNumber(stored[scope + "_duration_ms_max"]);
    }
    for (const [start, counters] of this.pending) {
      addCounters(lifetime, counters);
      if (start >= dayStartAt) addCounters(today, counters);
    }
    const cpu = process.cpuUsage(this.cpuAtStart);
    return {
      ok: true, asOf: new Date(now).toISOString(), dayStartAt, today, lifetime,
      process: { startedAt: this.startedAt, uptimeSeconds: Math.floor((now - this.startedAt) / 1000),
        cpuUserMs: Math.round(cpu.user / 1000), cpuSystemMs: Math.round(cpu.system / 1000),
        memoryRssBytes: process.memoryUsage().rss },
      database: { activeConnections: Math.max(0, this.pool.totalCount - this.pool.idleCount),
        idleConnections: this.pool.idleCount, waitingConnections: this.pool.waitingCount,
        maxConnections: this.pool.options.max ?? 10 },
    };
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }
}