import assert from "node:assert/strict";
import test from "node:test";
import { RuntimeMetricsCollector } from "../.test-build/server/runtime-metrics.js";

class FakePool {
  rows = new Map();
  totalCount = 3;
  idleCount = 1;
  waitingCount = 1;
  options = { max: 10 };

  async query(sql, values = []) {
    if (sql.includes("INSERT INTO runtime_usage_hourly")) {
      const [hour, requests, requestBytes, responseBytes, wsIn, wsOut, clientErrors, serverErrors, durationTotal, durationMax, updatedAt] = values;
      const row = this.rows.get(hour) ?? { requests: 0, requestBytes: 0, responseBytes: 0, wsIn: 0, wsOut: 0, clientErrors: 0, serverErrors: 0, durationTotal: 0, durationMax: 0 };
      row.requests += requests;
      row.requestBytes += requestBytes;
      row.responseBytes += responseBytes;
      row.wsIn += wsIn;
      row.wsOut += wsOut;
      row.clientErrors += clientErrors;
      row.serverErrors += serverErrors;
      row.durationTotal += durationTotal;
      row.durationMax = Math.max(row.durationMax, durationMax);
      row.updatedAt = updatedAt;
      this.rows.set(hour, row);
      return { rows: [] };
    }
    if (sql.includes("FROM runtime_usage_hourly")) {
      const [dayStart] = values;
      const totals = (filter) => {
        const rows = [...this.rows.entries()].filter(([hour]) => filter(hour)).map(([, row]) => row);
        const sum = (key) => rows.reduce((total, row) => total + row[key], 0);
        const max = (key) => rows.reduce((total, row) => Math.max(total, row[key]), 0);
        return { requests: sum("requests"), http_request_bytes: sum("requestBytes"), http_response_bytes: sum("responseBytes"), websocket_in_bytes: sum("wsIn"), websocket_out_bytes: sum("wsOut"), client_errors: sum("clientErrors"), server_errors: sum("serverErrors"), duration_ms_total: sum("durationTotal"), duration_ms_max: max("durationMax") };
      };
      const result = {};
      for (const [key, value] of Object.entries(totals(() => true))) result["lifetime_" + key] = value;
      for (const [key, value] of Object.entries(totals((hour) => hour >= dayStart))) result["today_" + key] = value;
      return { rows: [result] };
    }
    throw new Error("Unexpected fake SQL: " + sql);
  }
}

test("VDS metrics persist aggregate HTTP and WebSocket traffic across collector restarts", async () => {
  const pool = new FakePool();
  const first = new RuntimeMetricsCollector(pool, 0);
  first.recordRequest(100, 250, 200, 15);
  first.recordRequest(50, 80, 503, 35);
  first.recordWebSocketTraffic(10, 20);
  const snapshot = await first.snapshot();
  assert.equal(snapshot.today.requests, 2);
  assert.equal(snapshot.today.httpRequestBytes, 150);
  assert.equal(snapshot.today.httpResponseBytes, 330);
  assert.equal(snapshot.today.websocketInBytes, 10);
  assert.equal(snapshot.today.websocketOutBytes, 20);
  assert.equal(snapshot.today.serverErrors, 1);
  assert.equal(snapshot.today.durationMsTotal, 50);
  assert.equal(snapshot.today.durationMsMax, 35);
  assert.equal(snapshot.database.activeConnections, 2);
  await first.close();

  const second = new RuntimeMetricsCollector(pool, 0);
  const restored = await second.snapshot();
  assert.equal(restored.lifetime.requests, 2);
  assert.equal(restored.lifetime.httpRequestBytes, 150);
  assert.equal(restored.lifetime.websocketOutBytes, 20);
  await second.close();
});