import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("D1 import excludes only its PostgreSQL migration ledgers from the empty-target guard", async () => {
  const source = await readFile(new URL("../server/import-d1-export.ts", import.meta.url), "utf8");
  const start = source.indexOf("const targetTableNames =");
  const end = source.indexOf("const existingCounts", start);
  assert.notEqual(start, -1, "the D1 import must check target tables before writing");
  assert.notEqual(end, -1, "the import target guard must end before counting rows");
  const guard = source.slice(start, end);

  assert.match(guard, /name !== "sky_schema_migrations"/);
  assert.match(guard, /name !== "sky_postgres_schema_migrations"/);
  assert.match(guard, /name !== "sky_data_imports"/);
  assert.match(
    guard,
    /filter\(\(name\) =>[\s\S]*sky_postgres_schema_migrations[\s\S]*\)/,
    "only system migration/import ledgers may be excluded from the user-data protection guard",
  );
});
