import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import {
  bindQuestionPlaceholders,
  convertSqliteMigrationToPostgres,
  translateD1Query,
} from "../.test-build/server/postgres-sql.js";

test("D1 placeholders are translated without changing quoted question marks", () => {
  const sql = "SELECT '?' AS literal, name FROM users WHERE id = ? -- ? ignored\nAND key = ?";
  assert.equal(
    bindQuestionPlaceholders(sql),
    "SELECT '?' AS literal, name FROM users WHERE id = $1 -- ? ignored\nAND key = $2",
  );
});

test("D1 INSERT OR IGNORE becomes PostgreSQL ON CONFLICT DO NOTHING", () => {
  const sql = translateD1Query(
    "INSERT OR IGNORE INTO conversation_members (conversation_uuid, account_uuid) VALUES (?, ?)",
  );
  assert.equal(
    sql,
    "INSERT INTO conversation_members (conversation_uuid, account_uuid) VALUES ($1, $2) ON CONFLICT DO NOTHING",
  );
});

test("SQLite json_group_array roster expressions become PostgreSQL JSON text", () => {
  const sql = translateD1Query(`
    SELECT COALESCE((
      SELECT json_group_array(alias.alias_public_id)
      FROM account_public_id_aliases alias
      WHERE alias.account_uuid = ?
    ), '[]') AS identity_public_ids_json
  `);
  assert.match(sql, /COALESCE\(json_agg\(alias\.alias_public_id\)::text, '\[\]'\)/);
  assert.match(sql, /identity_public_ids_json/);
  assert.doesNotMatch(sql, /json_group_array/i);
  assert.match(sql, /alias\.account_uuid = \$1/);
});

test("sqlite_master table checks use PostgreSQL information_schema", () => {
  const sql = translateD1Query(
    "SELECT COUNT(*) AS installed FROM sqlite_master WHERE type = 'table' AND name IN ('conversation_groups', 'conversation_group_pending_invites')",
  );
  assert.match(sql, /FROM information_schema\.tables/);
  assert.match(sql, /table_schema = current_schema\(\)/);
  assert.match(sql, /table_type = 'BASE TABLE'/);
  assert.match(sql, /table_name IN/);
});

test("SQLite epoch timestamp expressions convert to PostgreSQL", () => {
  const sql = convertSqliteMigrationToPostgres(
    "INSERT INTO event_log (created_at) VALUES (CAST(strftime('%s', 'now') AS INTEGER) * 1000);",
  );
  assert.match(sql, /EXTRACT\(EPOCH FROM CURRENT_TIMESTAMP\)/);
  assert.doesNotMatch(sql, /strftime/i);
});

test("SQLite migration conversion preserves binary columns and trigger guards", () => {
  const sql = convertSqliteMigrationToPostgres(`
    CREATE TABLE demo (
      payload BLOB NOT NULL CHECK (typeof(payload) = 'blob' AND length(payload) > 0),
      checksum TEXT NOT NULL CHECK (checksum NOT GLOB '*[^A-Za-z0-9_-]*')
    );
    CREATE TRIGGER IF NOT EXISTS demo_guard
    BEFORE INSERT ON demo
    WHEN NOT EXISTS (SELECT 1 FROM demo WHERE checksum = NEW.checksum)
    BEGIN
      SELECT RAISE(ABORT, 'duplicate checksum');
    END;
  `);
  assert.match(sql, /payload BYTEA NOT NULL/);
  assert.match(sql, /checksum !~ '\[\^A-Za-z0-9_-\]'/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION demo_guard_pg_fn/);
  assert.match(sql, /IF \(NOT EXISTS/);
  assert.match(sql, /RAISE EXCEPTION USING MESSAGE = 'duplicate checksum'/);
  assert.doesNotMatch(sql, /CREATE TRIGGER IF NOT EXISTS/);
});


test("SQLite trigger drops are translated to PostgreSQL table-qualified drops", () => {
  const sql = convertSqliteMigrationToPostgres(`
    DROP TRIGGER IF EXISTS account_admin_roles_sync_admin_insert;
    DROP TRIGGER IF EXISTS account_admin_roles_sync_admin_update;
    DROP TRIGGER IF EXISTS account_admin_roles_sync_admin_delete;
  `);
  assert.match(sql, /DROP TRIGGER IF EXISTS account_admin_roles_sync_admin_insert ON account_admin_roles;/);
  assert.match(sql, /DROP TRIGGER IF EXISTS account_admin_roles_sync_admin_update ON account_admin_roles;/);
  assert.match(sql, /DROP TRIGGER IF EXISTS account_admin_roles_sync_admin_delete ON account_admin_roles;/);
});

test("SQLite trigger drops use table names from later trigger definitions", () => {
  const sql = convertSqliteMigrationToPostgres(`
    DROP TRIGGER IF EXISTS demo_guard;
    CREATE TRIGGER IF NOT EXISTS demo_guard
    BEFORE INSERT ON demo
    WHEN NOT EXISTS (SELECT 1 FROM demo WHERE checksum = NEW.checksum)
    BEGIN
      SELECT RAISE(ABORT, 'duplicate checksum');
    END;
  `);
  assert.match(sql, /DROP TRIGGER IF EXISTS demo_guard ON demo;/);
  assert.doesNotMatch(sql, /DROP TRIGGER IF EXISTS demo_guard\\s*;/);
});

test("all 32 checked-in D1 migrations convert without dropping unsupported SQL", async () => {
  const names = (await readdir(new URL("../migrations/", import.meta.url)))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  assert.equal(names.length, 32);
  for (const name of names) {
    const source = await readFile(new URL("../migrations/" + name, import.meta.url), "utf8");
    const converted = convertSqliteMigrationToPostgres(source);
    assert.ok(converted.length > 0, name + " should not be empty");
    assert.doesNotMatch(converted, /\bGLOB\b|\bAUTOINCREMENT\b|typeof\s*\(/i, name);
    assert.doesNotMatch(converted, /SELECT\s+RAISE\s*\(/i, name);
    assert.doesNotMatch(converted, /CREATE\s+TRIGGER\s+IF\s+NOT\s+EXISTS/i, name);
    assert.doesNotMatch(
      converted,
      /DROP\s+TRIGGER\s+IF\s+EXISTS\s+[A-Za-z_][\w]*\s*;/i,
      name + " should qualify every PostgreSQL trigger drop with its table",
    );
  }
});
