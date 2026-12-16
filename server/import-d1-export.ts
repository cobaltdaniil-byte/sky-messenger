import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { Pool, types, type PoolClient } from "pg";

const execFileAsync = promisify(execFile);
const DEFAULT_DUMP = "/opt/sky-messenger/private-migration-inbox/sky-messenger-d1-export.sql";
const IMPORT_KEY = "cloudflare-d1-preview-db";
const LOCK_ID = 732_841_903;
const MAX_PYTHON_OUTPUT = 64 * 1024 * 1024;

types.setTypeParser(20, (value) => value);

type SqliteCell =
  | null
  | string
  | number
  | { __sky_sqlite_int__: string }
  | { __sky_sqlite_blob_base64__: string };

interface SourceTable {
  name: string;
  columns: string[];
  rows: SqliteCell[][];
}

interface SourceDump {
  tables: SourceTable[];
}

interface PgColumn {
  table_name: string;
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: "YES" | "NO";
  column_default: string | null;
  is_identity: "YES" | "NO";
}

function quoteIdentifier(identifier: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error("Unsafe database identifier in migration metadata.");
  }
  return '"' + identifier.replace(/"/g, '""') + '"';
}

function sourceInteger(value: SqliteCell): string | null {
  if (typeof value === "object" && value !== null && "__sky_sqlite_int__" in value) {
    return value.__sky_sqlite_int__;
  }
  return null;
}

function sourceBlob(value: SqliteCell): Buffer | null {
  if (typeof value === "object" && value !== null && "__sky_sqlite_blob_base64__" in value) {
    return Buffer.from(value.__sky_sqlite_blob_base64__, "base64");
  }
  return null;
}

function convertForPostgres(value: SqliteCell, column: PgColumn): unknown {
  if (value === null) return null;
  const integer = sourceInteger(value);
  const blob = sourceBlob(value);
  const type = column.data_type.toLowerCase();

  if (type === "bytea") {
    if (!blob) {
      throw new Error("Expected binary source value for PostgreSQL bytea column " +
        column.table_name + "." + column.column_name + ".");
    }
    return blob;
  }
  if (type === "boolean") {
    if (integer === "0") return false;
    if (integer === "1") return true;
    if (typeof value === "string" && (value === "0" || value === "1")) return value === "1";
    if (typeof value === "number" && (value === 0 || value === 1)) return value === 1;
    throw new Error("Invalid SQLite boolean value in " + column.table_name + "." + column.column_name + ".");
  }
  if (blob) {
    throw new Error("Binary source value maps to non-binary target column " +
      column.table_name + "." + column.column_name + ".");
  }
  if (integer !== null) {
    if (type === "text" || type === "character varying" || type === "character") return integer;
    return integer;
  }
  if (type === "text" || type === "character varying" || type === "character") {
    return typeof value === "string" ? value : String(value);
  }
  if (type === "json" || type === "jsonb") {
    return typeof value === "string" ? value : JSON.stringify(value);
  }
  if (type === "smallint" || type === "integer" || type === "bigint" ||
      type === "numeric" || type === "decimal" || type === "real" ||
      type === "double precision") {
    if (typeof value === "string" || typeof value === "number") return value;
    throw new Error("Unsupported numeric source value in " + column.table_name + "." + column.column_name + ".");
  }
  if (type === "date" || type.startsWith("timestamp") || type.startsWith("time")) {
    if (typeof value === "string") return value;
    throw new Error("Timestamp source column is not text in " + column.table_name + "." + column.column_name + ".");
  }
  if (typeof value === "string" || typeof value === "number") return value;
  throw new Error("Unsupported source value in " + column.table_name + "." + column.column_name + ".");
}

function canonicalSource(value: SqliteCell, column: PgColumn): unknown {
  if (value === null) return null;
  const integer = sourceInteger(value);
  const blob = sourceBlob(value);
  const type = column.data_type.toLowerCase();
  if (blob) return blob.toString("base64");
  if (integer !== null) {
    if (type === "boolean") return integer === "1";
    if (type === "text" || type === "character varying" || type === "character") return integer;
    return integer;
  }
  if (type === "boolean") {
    if (value === "0" || value === 0) return false;
    if (value === "1" || value === 1) return true;
  }
  if (type === "smallint" || type === "integer" || type === "bigint" ||
      type === "numeric" || type === "decimal") {
    return String(value);
  }
  if (type === "real" || type === "double precision") return Number(value);
  return value;
}

function canonicalTarget(value: unknown, column: PgColumn): unknown {
  if (value === null || value === undefined) return null;
  const type = column.data_type.toLowerCase();
  if (type === "bytea") {
    if (!Buffer.isBuffer(value)) {
      throw new Error("PostgreSQL returned a non-binary value for " +
        column.table_name + "." + column.column_name + ".");
    }
    return value.toString("base64");
  }
  if (type === "boolean") return value === true;
  if (type === "smallint" || type === "integer" || type === "bigint" ||
      type === "numeric" || type === "decimal") return String(value);
  if (type === "real" || type === "double precision") return Number(value);
  return value;
}

function canonicalRows(rows: unknown[][], columns: PgColumn[]): string[] {
  return rows.map((row) => JSON.stringify(row.map((value, index) =>
    canonicalTarget(value, columns[index]!),
  ))).sort();
}

function canonicalSourceRows(rows: SqliteCell[][], columns: PgColumn[]): string[] {
  return rows.map((row) => JSON.stringify(row.map((value, index) =>
    canonicalSource(value, columns[index]!),
  ))).sort();
}

async function parseDump(dumpPath: string): Promise<SourceDump> {
  const scriptPath = fileURLToPath(new URL("../scripts/read-d1-export.py", import.meta.url));
  const result = await execFileAsync("python3", [scriptPath, dumpPath], {
    encoding: "utf8",
    maxBuffer: MAX_PYTHON_OUTPUT,
  });
  return JSON.parse(result.stdout) as SourceDump;
}

async function tableCounts(client: PoolClient, tableNames: string[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const tableName of tableNames) {
    const result = await client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM " + quoteIdentifier(tableName),
    );
    counts[tableName] = Number(result.rows[0]?.count ?? "0");
  }
  return counts;
}

async function verifyImportedRows(
  client: PoolClient,
  sourceTables: SourceTable[],
  targetColumns: Map<string, PgColumn[]>,
): Promise<void> {
  for (const source of sourceTables) {
    const metadata = targetColumns.get(source.name);
    if (!metadata) throw new Error("Target table missing during verification: " + source.name);
    const columns = source.columns.map((name) => {
      const match = metadata.find((column) => column.column_name === name);
      if (!match) throw new Error("Target column missing during verification: " + source.name + "." + name);
      return match;
    });
    const sqlColumns = source.columns.map(quoteIdentifier).join(", ");
    const result = await client.query<Record<string, unknown>>(
      "SELECT " + sqlColumns + " FROM " + quoteIdentifier(source.name),
    );
    const targetRows = result.rows.map((row) => source.columns.map((name) => row[name]));
    const expected = canonicalSourceRows(source.rows, columns);
    const actual = canonicalRows(targetRows, columns);
    if (expected.length !== actual.length ||
        expected.some((row, index) => row !== actual[index])) {
      throw new Error("PostgreSQL value verification failed for table " + source.name + ".");
    }
  }
}

async function getImportOrder(client: PoolClient, tableSet: Set<string>): Promise<string[]> {
  const result = await client.query<{ table_name: string; foreign_table_name: string }>(
    "SELECT DISTINCT tc.table_name, ccu.table_name AS foreign_table_name " +
    "FROM information_schema.table_constraints tc " +
    "JOIN information_schema.key_column_usage kcu " +
    "ON tc.constraint_name = kcu.constraint_name AND tc.constraint_schema = kcu.constraint_schema " +
    "JOIN information_schema.constraint_column_usage ccu " +
    "ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.constraint_schema " +
    "WHERE tc.constraint_type = 'FOREIGN KEY' " +
    "AND tc.constraint_schema = current_schema() AND ccu.constraint_schema = current_schema()",
  );

  const dependencies = new Map<string, Set<string>>();
  for (const table of tableSet) dependencies.set(table, new Set());
  for (const row of result.rows) {
    if (tableSet.has(row.table_name) && tableSet.has(row.foreign_table_name) &&
        row.table_name !== row.foreign_table_name) {
      dependencies.get(row.table_name)!.add(row.foreign_table_name);
    }
  }

  const triggerDependencies: Array<[string, string]> = [
    ["mls_deliveries", "conversation_members"],
    ["mls_delivery_receipts", "conversation_members"],
    ["mls_device_delivery_receipts", "conversation_members"],
    ["mls_device_revocation_coordinators", "conversation_members"],
    ["mls_device_revocation_coordinators", "account_devices"],
    ["conversation_groups", "conversation_members"],
    ["conversation_group_pending_invites", "conversation_members"],
    ["conversation_group_devices", "conversation_group_pending_invites"],
    ["conversation_group_devices", "mls_device_delivery_receipts"],
    ["mls_group_member_removal_coordinators", "conversation_group_devices"],
    ["mls_group_member_removal_coordinators", "conversation_members"],
    ["conversation_group_invite_links", "conversation_group_devices"],
    ["conversation_group_join_requests", "conversation_members"],
  ];
  for (const [child, parent] of triggerDependencies) {
    if (dependencies.has(child) && dependencies.has(parent)) {
      dependencies.get(child)!.add(parent);
    }
  }

  const order: string[] = [];
  const ready = [...dependencies.entries()]
    .filter(([, parents]) => parents.size === 0)
    .map(([name]) => name)
    .sort();
  while (ready.length > 0) {
    const current = ready.shift()!;
    order.push(current);
    for (const [child, parents] of dependencies) {
      if (parents.delete(current) && parents.size === 0 &&
          !order.includes(child) && !ready.includes(child)) {
        ready.push(child);
        ready.sort();
      }
    }
  }
  if (order.length !== tableSet.size) {
    const cyclic = [...dependencies.entries()]
      .filter(([, parents]) => parents.size > 0)
      .map(([name]) => name);
    throw new Error("Foreign-key dependency cycle prevents safe ordered import: " + cyclic.join(", "));
  }
  return order;
}

async function main(): Promise<void> {
  if (process.env.ALLOW_LEGACY_ACCOUNT_IMPORT !== "1") {
    throw new Error(
      "Legacy account import is disabled. A clean SKY installation was selected; " +
      "do not import the archived Cloudflare accounts."
    );
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required.");
  const dumpPath = process.env.D1_EXPORT_FILE ?? DEFAULT_DUMP;
  const expectedSha = process.env.D1_IMPORT_EXPECTED_SHA256 ?? "";
  const dryRun = process.env.D1_IMPORT_DRY_RUN === "1";
  if (!/^[a-f0-9]{64}$/i.test(expectedSha)) {
    throw new Error("D1_IMPORT_EXPECTED_SHA256 must pin the verified source dump.");
  }

  const dump = await readFile(dumpPath);
  const actualSha = createHash("sha256").update(dump).digest("hex");
  if (actualSha !== expectedSha.toLowerCase()) {
    throw new Error("D1 export SHA-256 does not match the approved migration checkpoint.");
  }

  const parsed = await parseDump(dumpPath);
  const sourceTables = parsed.tables;
  const sourceByName = new Map(sourceTables.map((table) => [table.name, table]));
  if (!sourceByName.has("accounts") || !sourceByName.has("system_state")) {
    throw new Error("D1 dump is missing the required accounts or system_state table.");
  }
  if (sourceByName.get("accounts")!.rows.length !== 3) {
    throw new Error("D1 account count does not match the verified source inventory (expected 3).");
  }
  for (const table of sourceTables) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table.name) ||
        table.rows.some((row) => row.length !== table.columns.length)) {
      throw new Error("Malformed D1 table data in export.");
    }
  }

  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
    application_name: "sky-messenger-d1-import",
  });
  const client = await pool.connect();
  let transaction = false;

  try {
    await client.query("BEGIN");
    transaction = true;
    await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_ID]);
    const markerExistsResult = await client.query<{ exists: boolean }>(
      "SELECT to_regclass(current_schema() || '.sky_data_imports') IS NOT NULL AS exists",
    );
    const markerExists = markerExistsResult.rows[0]?.exists === true;
    if (!dryRun && !markerExists) {
      await client.query(
        "CREATE TABLE sky_data_imports (" +
        "import_key TEXT PRIMARY KEY, source_sha256 TEXT NOT NULL, imported_at BIGINT NOT NULL, " +
        "total_rows BIGINT NOT NULL, table_counts_json TEXT NOT NULL)",
      );
    }

    const columnsResult = await client.query<PgColumn>(
      "SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default, is_identity " +
      "FROM information_schema.columns WHERE table_schema = current_schema() " +
      "ORDER BY table_name, ordinal_position",
    );
    const targetColumns = new Map<string, PgColumn[]>();
    for (const column of columnsResult.rows) {
      const items = targetColumns.get(column.table_name) ?? [];
      items.push(column);
      targetColumns.set(column.table_name, items);
    }

    for (const table of sourceTables) {
      const target = targetColumns.get(table.name);
      if (!target) throw new Error("D1 table has no PostgreSQL target: " + table.name);
      for (const sourceColumn of table.columns) {
        if (!target.some((column) => column.column_name === sourceColumn)) {
          throw new Error("D1 column has no PostgreSQL target: " + table.name + "." + sourceColumn);
        }
      }
      for (const targetColumn of target) {
        if (!table.columns.includes(targetColumn.column_name) &&
            targetColumn.is_nullable === "NO" &&
            targetColumn.column_default === null &&
            targetColumn.is_identity !== "YES") {
          throw new Error("Required PostgreSQL column is absent from D1 export: " +
            table.name + "." + targetColumn.column_name);
        }
      }
    }

    const prior = markerExists
      ? await client.query<{ source_sha256: string }>(
          "SELECT source_sha256 FROM sky_data_imports WHERE import_key = $1",
          [IMPORT_KEY],
        )
      : { rows: [] as Array<{ source_sha256: string }> };

    if (prior.rows.length > 0) {
      if (prior.rows[0]!.source_sha256 !== actualSha) {
        throw new Error("A different D1 dump was already imported; refusing to overwrite the database.");
      }
      await verifyImportedRows(client, sourceTables, targetColumns);
      console.log("[d1-import] The pinned D1 dump was already imported and all source rows still match.");
      if (dryRun) {
        await client.query("ROLLBACK");
      } else {
        await client.query("COMMIT");
      }
      transaction = false;
      return;
    }

    const targetTableNames = [...targetColumns.keys()].filter((name) =>
      name !== "sky_schema_migrations" &&
      name !== "sky_postgres_schema_migrations" &&
      name !== "sky_data_imports",
    );
    const existingCounts = await tableCounts(client, targetTableNames);
    for (const [name, count] of Object.entries(existingCounts)) {
      if (name === "system_state") {
        if (count !== 1) throw new Error("Expected the single migration-seeded system_state row.");
        const seed = await client.query<{ id: string; owner_claimed: string }>(
          "SELECT id::text, owner_claimed::text FROM system_state",
        );
        if (seed.rows[0]?.id !== "1" || seed.rows[0]?.owner_claimed !== "0") {
          throw new Error("system_state is not in its untouched migration-seeded state.");
        }
      } else if (count !== 0) {
        throw new Error("Target table is not empty (" + name + "=" + count + "); refusing to overwrite existing data.");
      }
    }

    const importTables = sourceTables.filter((table) =>
      table.name !== "system_state" && table.rows.length > 0,
    );
    const importOrder = await getImportOrder(client, new Set(importTables.map((table) => table.name)));
    const sourceCounts: Record<string, number> = {};
    let totalRows = 0;
    for (const table of sourceTables) {
      sourceCounts[table.name] = table.rows.length;
      totalRows += table.rows.length;
      const metadata = targetColumns.get(table.name)!;
      const selectedColumns = table.columns.map((name) =>
        metadata.find((column) => column.column_name === name)!,
      );
      for (const row of table.rows) {
        row.forEach((cell, index) => {
          convertForPostgres(cell, selectedColumns[index]!);
        });
      }
    }

    if (dryRun) {
      const summary = Object.entries(sourceCounts)
        .map(([name, count]) => name + "=" + count)
        .join(", ");
      console.log("[d1-import] dry-run passed; tables=" + sourceTables.length +
        ", rows=" + totalRows + ", import_order=" + importOrder.join(" -> "));
      console.log("[d1-import] source_counts: " + summary);
      console.log("[d1-import] database unchanged; transaction rolled back.");
      await client.query("ROLLBACK");
      transaction = false;
      return;
    }

    for (const tableName of importOrder) {
      const sourceTable = sourceByName.get(tableName)!;
      const metadata = targetColumns.get(tableName)!;
      const selectedColumns = sourceTable.columns.map((name) =>
        metadata.find((column) => column.column_name === name)!,
      );
      const columnSql = sourceTable.columns.map(quoteIdentifier).join(", ");
      const maxRowsPerBatch = Math.max(1, Math.floor(60_000 / sourceTable.columns.length));

      for (let offset = 0; offset < sourceTable.rows.length; offset += maxRowsPerBatch) {
        const batch = sourceTable.rows.slice(offset, offset + maxRowsPerBatch);
        const parameters: unknown[] = [];
        const tuples = batch.map((row) => {
          const slots = row.map((cell, index) => {
            parameters.push(convertForPostgres(cell, selectedColumns[index]!));
            return "$" + parameters.length;
          });
          return "(" + slots.join(", ") + ")";
        });
        if (tuples.length > 0) {
          await client.query(
            "INSERT INTO " + quoteIdentifier(tableName) + " (" + columnSql + ") VALUES " + tuples.join(", "),
            parameters,
          );
        }
      }
      console.log("[d1-import] inserted " + tableName + ": " + sourceTable.rows.length + " rows");
    }

    await verifyImportedRows(client, sourceTables, targetColumns);
    await client.query(
      "INSERT INTO sky_data_imports (import_key, source_sha256, imported_at, total_rows, table_counts_json) " +
      "VALUES ($1, $2, $3, $4, $5)",
      [IMPORT_KEY, actualSha, Date.now(), totalRows, JSON.stringify(sourceCounts)],
    );
    await client.query("COMMIT");
    transaction = false;
    console.log("[d1-import] complete; tables=" + sourceTables.length +
      ", rows=" + totalRows + ", source_sha256=" + actualSha);
  } finally {
    if (transaction) {
      try { await client.query("ROLLBACK"); } catch { /* connection may already be broken */ }
    }
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown import error";
  console.error("[d1-import] failed:", message);
  process.exitCode = 1;
});
