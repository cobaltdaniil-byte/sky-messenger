import { Pool } from "pg";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required for Stories expiry cleanup.");
}

const pool = new Pool({
  connectionString,
  max: 1,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 5_000,
  application_name: "sky-stories-expiry-cleanup",
});

try {
  const result = await pool.query(
    "DELETE FROM stories WHERE expires_at <= $1",
    [Date.now()],
  );
  console.log("[stories-cleanup] expired stories removed: " + (result.rowCount ?? 0));
} catch (error) {
  console.error(
    "[stories-cleanup] failed:",
    error instanceof Error ? error.message : "unknown database error",
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
