import { Buffer } from "node:buffer";
import type { Pool, PoolClient, QueryResult } from "pg";
import type { D1Database, D1PreparedStatement } from "../src/env.js";
import { translateD1Query } from "./postgres-sql.js";

type SqlValue = string | number | null | Uint8Array | ArrayBuffer;

function normalizeValue(value: SqlValue): string | number | null | Buffer {
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return value;
}

class PgD1PreparedStatement implements D1PreparedStatement {
  constructor(
    private readonly pool: Pool,
    private readonly sql: string,
    private readonly values: SqlValue[] = [],
  ) {}

  bind(...values: SqlValue[]): D1PreparedStatement {
    return new PgD1PreparedStatement(this.pool, this.sql, values);
  }

  private query(client?: PoolClient): Promise<QueryResult<Record<string, unknown>>> {
    const sql = translateD1Query(this.sql);
    const values = this.values.map(normalizeValue);
    return client
      ? client.query(sql, values)
      : this.pool.query(sql, values);
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const result = await this.query();
    return (result.rows[0] as T | undefined) ?? null;
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
    const result = await this.query();
    return { results: result.rows as T[] };
  }

  async run<T = unknown>(): Promise<{
    success: boolean;
    meta: { changes: number };
    results?: T[];
  }> {
    const result = await this.query();
    return {
      success: true,
      meta: { changes: result.rowCount ?? 0 },
      ...(result.rows.length > 0 ? { results: result.rows as T[] } : {}),
    };
  }

  async runInTransaction(client: PoolClient): Promise<{
    success: boolean;
    meta: { changes: number };
    results?: unknown[];
  }> {
    const result = await this.query(client);
    return {
      success: true,
      meta: { changes: result.rowCount ?? 0 },
      ...(result.rows.length > 0 ? { results: result.rows } : {}),
    };
  }
}

/** Implements the small D1 surface used by the existing SKY request handlers. */
export class PostgresD1Database implements D1Database {
  constructor(private readonly pool: Pool) {}

  prepare(query: string): D1PreparedStatement {
    return new PgD1PreparedStatement(this.pool, query);
  }

  async batch<T = unknown>(
    statements: D1PreparedStatement[],
  ): Promise<Array<{ success: boolean; meta: { changes: number }; results?: T[] }>> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const results = [];
      for (const statement of statements) {
        if (!(statement instanceof PgD1PreparedStatement)) {
          throw new TypeError("PostgreSQL batch received a statement from another database adapter.");
        }
        results.push(await statement.runInTransaction(client));
      }
      await client.query("COMMIT");
      return results as Array<{
        success: boolean;
        meta: { changes: number };
        results?: T[];
      }>;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
