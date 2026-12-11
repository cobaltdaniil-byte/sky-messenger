import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { convertSqliteMigrationToPostgres } from "./postgres-sql.js";

const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations/", import.meta.url));
const POSTGRES_MIGRATIONS_DIR = fileURLToPath(new URL("./postgres-migrations/", import.meta.url));
const MIGRATION_LOCK_ID = 732_841_902;

function checksum(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required.");

  const pool = new Pool({
    connectionString,
    max: 2,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
    application_name: "sky-messenger-migrations",
  });
  const client = await pool.connect();

  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS sky_schema_migrations (
        version TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at BIGINT NOT NULL
      )
    `);

    const filenames = (await readdir(MIGRATIONS_DIR))
      .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name))
      .sort();

    for (const filename of filenames) {
      const content = await readFile(new URL("../migrations/" + filename, import.meta.url), "utf8");
      const digest = checksum(content);
      const current = await client.query<{ checksum: string }>(
        "SELECT checksum FROM sky_schema_migrations WHERE version = $1",
        [filename],
      );

      if (current.rows.length > 0) {
        if (current.rows[0]?.checksum !== digest) {
          throw new Error("Applied migration was changed: " + filename);
        }
        continue;
      }

      const converted = convertSqliteMigrationToPostgres(content);
      await client.query("BEGIN");
      try {
        await client.query(converted);
        await client.query(
          "INSERT INTO sky_schema_migrations (version, checksum, applied_at) VALUES ($1, $2, $3)",
          [filename, digest, Date.now()],
        );
        await client.query("COMMIT");
        console.log("[postgres] applied " + filename);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error("PostgreSQL migration failed (" + filename + "): " +
          (error instanceof Error ? error.message : "unknown database error"));
      }
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS sky_postgres_schema_migrations (
        version TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at BIGINT NOT NULL
      )
    `);

    const postgresFilenames = (await readdir(POSTGRES_MIGRATIONS_DIR))
      .filter((name) => /^\\d{4}_[a-z0-9_]+\\.sql$/i.test(name))
      .sort();

    for (const filename of postgresFilenames) {
      const migrationContent = await readFile(
        new URL("./postgres-migrations/" + filename, import.meta.url), "utf8",
      );
      const digest = checksum(migrationContent);
      const currentMigration = await client.query<{ checksum: string }>(
        "SELECT checksum FROM sky_postgres_schema_migrations WHERE version = $1",
        [filename],
      );

      if (currentMigration.rows.length > 0) {
        if (currentMigration.rows[0]?.checksum !== digest) {
          throw new Error("Applied PostgreSQL migration was changed: " + filename);
        }
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(migrationContent);
        await client.query(
          "INSERT INTO sky_postgres_schema_migrations (version, checksum, applied_at) VALUES ($1, $2, $3)",
          [filename, digest, Date.now()],
        );
        await client.query("COMMIT");
        console.log("[postgres] applied PostgreSQL-only migration " + filename);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error("PostgreSQL-only migration failed (" + filename + "): " +
          (error instanceof Error ? error.message : "unknown database error"));
      }
    }

    const applied = await client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM sky_schema_migrations",
    );
    console.log("[postgres] schema ready; applied migrations: " + (applied.rows[0]?.count ?? "0"));
  } finally {
    try { await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID]); }
    catch { /* connection may already be broken */ }
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error("[postgres] migration failed:", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
});
