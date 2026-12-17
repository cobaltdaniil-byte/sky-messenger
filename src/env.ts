export interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

export interface D1PreparedStatement {
  bind(...values: Array<string | number | null | Uint8Array | ArrayBuffer>): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run<T = unknown>(): Promise<{ success: boolean; meta: { changes: number }; results?: T[] }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<
    Array<{ success: boolean; meta: { changes: number }; results?: T[] }>
  >;
}

export interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStub;
}

export interface RuntimeUsageCounters {
  requests: number;
  httpRequestBytes: number;
  httpResponseBytes: number;
  websocketInBytes: number;
  websocketOutBytes: number;
  clientErrors: number;
  serverErrors: number;
  durationMsTotal: number;
  durationMsMax: number;
}

export interface RuntimeMetricsSnapshot {
  ok: true;
  asOf: string;
  dayStartAt: number;
  today: RuntimeUsageCounters;
  lifetime: RuntimeUsageCounters;
  process: {
    startedAt: number;
    uptimeSeconds: number;
    cpuUserMs: number;
    cpuSystemMs: number;
    memoryRssBytes: number;
  };
  database: {
    activeConnections: number;
    idleConnections: number;
    waitingConnections: number;
    maxConnections: number;
  };
}

export interface RuntimeMetricsBinding {
  snapshot(): Promise<RuntimeMetricsSnapshot>;
}

export interface Env {
  ASSETS?: AssetsBinding;
  DB?: D1Database;
  LIVE_EVENTS?: DurableObjectNamespace;
  OPAQUE_SERVER_SETUP?: string;
  OPAQUE_DUMMY_REGISTRATION_RECORD?: string;
  AUTH_INDEX_SECRET?: string;
  OWNER_BOOTSTRAP_TOKEN?: string;
  AUTH_ENABLED?: string;
  PUSH_TOKEN_ENCRYPTION_KEY?: string;
  MESSAGE_ENCRYPTION_PUBLIC_KEY?: string;
  MESSAGE_ENCRYPTION_PRIVATE_KEY?: string;
  FCM_PROJECT_ID?: string;
  FCM_SERVICE_ACCOUNT_EMAIL?: string;
  FCM_SERVICE_ACCOUNT_PRIVATE_KEY?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_PLAN?: "free" | "paid";
  CLOUDFLARE_ANALYTICS_API_TOKEN?: string;
  RUNTIME_METRICS?: RuntimeMetricsBinding;
}
