/**
 * SQL compatibility between the existing D1/SQLite data layer and PostgreSQL.
 *
 * The converter is intentionally strict: unsupported SQLite syntax throws,
 * rather than silently dropping a database constraint during migration.
 */
export function bindQuestionPlaceholders(sql: string): string {
  let output = "";
  let parameter = 0;
  let state: "normal" | "single" | "double" | "line-comment" | "block-comment" = "normal";

  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i] ?? "";
    const next = sql[i + 1] ?? "";

    if (state === "single") {
      output += char;
      if (char === "'" && next === "'") {
        output += next;
        i += 1;
      } else if (char === "'") {
        state = "normal";
      }
      continue;
    }
    if (state === "double") {
      output += char;
      if (char === '"' && next === '"') {
        output += next;
        i += 1;
      } else if (char === '"') {
        state = "normal";
      }
      continue;
    }
    if (state === "line-comment") {
      output += char;
      if (char === "\n") state = "normal";
      continue;
    }
    if (state === "block-comment") {
      output += char;
      if (char === "*" && next === "/") {
        output += next;
        i += 1;
        state = "normal";
      }
      continue;
    }

    if (char === "'") {
      state = "single";
      output += char;
    } else if (char === '"') {
      state = "double";
      output += char;
    } else if (char === "-" && next === "-") {
      state = "line-comment";
      output += char + next;
      i += 1;
    } else if (char === "/" && next === "*") {
      state = "block-comment";
      output += char + next;
      i += 1;
    } else if (char === "?") {
      parameter += 1;
      output += "$" + parameter;
    } else {
      output += char;
    }
  }

  return output;
}

function translateSqliteExpressions(sql: string): string {
  let translated = sql
    .replace(/\bstrftime\s*\(\s*'%s'\s*,\s*'now'\s*\)/gi, "EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)")
    // Match SQLite's typeof(BLOB) check before replacing the BLOB type token;
    // otherwise the literal 'blob' inside the expression would be rewritten too.
    .replace(/\btypeof\s*\(\s*([A-Za-z_][\w.]*)\s*\)\s*=\s*'blob'/gi, "$1 IS NOT NULL")
    .replace(/\bBLOB\b/gi, "BYTEA")
    .replace(/\bINTEGER\b/gi, "BIGINT")
    .replace(/\b(NEW|OLD)\.([A-Za-z_][\w]*)\s+IS\s+NOT\s+(NEW|OLD)\.([A-Za-z_][\w]*)/gi, "$1.$2 IS DISTINCT FROM $3.$4")
    .replace(/\b(NEW|OLD)\.([A-Za-z_][\w]*)\s+IS\s+(NEW|OLD)\.([A-Za-z_][\w]*)/gi, "$1.$2 IS NOT DISTINCT FROM $3.$4");

  translated = translated.replace(
    /([A-Za-z_][\w.]*)\s+(NOT\s+)?GLOB\s+'([^']*)'/gi,
    (_match, field: string, negated: string | undefined, pattern: string) => {
      const match = pattern.match(/^\*\(\[\^([A-Za-z0-9_\-]+)\]\)\*$/)
        ?? pattern.match(/^\*\[\^([A-Za-z0-9_\-]+)\]\*$/);
      if (!match) {
        throw new Error("Unsupported SQLite GLOB pattern in PostgreSQL migration: " + pattern);
      }
      return field + (negated ? " !~ " : " ~ ") + "'[^" + match[1] + "]'";
    },
  );

  return translated;
}

function stripSqlComments(sql: string): string {
  let output = "";
  let state: "normal" | "single" | "double" | "line-comment" | "block-comment" = "normal";

  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i] ?? "";
    const next = sql[i + 1] ?? "";
    if (state === "single") {
      output += char;
      if (char === "'" && next === "'") {
        output += next;
        i += 1;
      } else if (char === "'") state = "normal";
      continue;
    }
    if (state === "double") {
      output += char;
      if (char === '"' && next === '"') {
        output += next;
        i += 1;
      } else if (char === '"') state = "normal";
      continue;
    }
    if (state === "line-comment") {
      if (char === "\n") {
        output += "\n";
        state = "normal";
      }
      continue;
    }
    if (state === "block-comment") {
      if (char === "*" && next === "/") {
        i += 1;
        state = "normal";
      }
      continue;
    }
    if (char === "'") {
      state = "single";
      output += char;
    } else if (char === '"') {
      state = "double";
      output += char;
    } else if (char === "-" && next === "-") {
      state = "line-comment";
      i += 1;
    } else if (char === "/" && next === "*") {
      state = "block-comment";
      i += 1;
    } else output += char;
  }
  return output;
}

function splitMigrationStatements(sql: string): string[] {
  const clean = stripSqlComments(sql);
  const statements: string[] = [];
  let start = 0;
  let quote: "'" | '"' | null = null;
  let trigger = false;
  let triggerStarted = false;

  for (let i = 0; i < clean.length; i += 1) {
    const char = clean[i] ?? "";
    const next = clean[i + 1] ?? "";
    if (quote) {
      if (char === quote && next === quote) i += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }

    if (!trigger && /^\s*CREATE\s+TRIGGER\b/i.test(clean.slice(start, i + 1))) {
      trigger = true;
    }
    if (trigger) {
      const word = clean.slice(i).match(/^[A-Za-z_][A-Za-z_0-9]*/)?.[0]?.toUpperCase();
      if (word === "BEGIN") triggerStarted = true;
      if (word === "END" && triggerStarted) triggerStarted = false;
    }

    if (char === ";" && !triggerStarted) {
      const statement = clean.slice(start, i + 1).trim();
      if (statement) statements.push(statement);
      start = i + 1;
      trigger = false;
    }

    if (char === "-" && next === "-") {
      const end = clean.indexOf("\n", i + 2);
      if (end < 0) break;
      i = end - 1;
    }
  }
  const tail = clean.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

function convertTrigger(statement: string): string | null {
  const match = statement.match(
    /^CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w]*)\s+(BEFORE|AFTER)\s+(INSERT|DELETE|UPDATE(?:\s+OF\s+[A-Za-z_][\w]*(?:\s*,\s*[A-Za-z_][\w]*)*)?)\s+ON\s+([A-Za-z_][\w]*)\s*(?:WHEN\s+([\s\S]*?))?\s+BEGIN\s+([\s\S]*?)\s+END\s*;?$/i,
  );
  if (!match) {
    if (/^CREATE\s+TRIGGER\b/i.test(statement)) {
      throw new Error("Could not safely parse SQLite trigger: " + statement.slice(0, 100));
    }
    return null;
  }

  const [, name, timing, event, table, when, rawBody] = match;
  const body = translateSqliteExpressions(rawBody ?? "")
    .replace(
      /SELECT\s+RAISE\s*\(\s*(?:ABORT|FAIL)\s*,\s*'((?:''|[^'])*)'\s*\)\s*;?/gi,
      (_all, message: string) => "RAISE EXCEPTION USING MESSAGE = '" + message + "';",
    )
    .trim();

  if (/\bRAISE\s*\(/i.test(body)) {
    throw new Error("Unsupported SQLite RAISE mode in trigger " + name);
  }

  const condition = when ? translateSqliteExpressions(when.trim()) : "TRUE";
  const returnRow = event?.toUpperCase() === "DELETE" ? "OLD" : "NEW";
  const functionName = name + "_pg_fn";
  return [
    "CREATE OR REPLACE FUNCTION " + functionName + "() RETURNS trigger LANGUAGE plpgsql AS $$",
    "BEGIN",
    "  IF (" + condition + ") THEN",
    body.split("\n").map((line) => "    " + line).join("\n"),
    "  END IF;",
    "  RETURN " + returnRow + ";",
    "END;",
    "$$;",
    "DROP TRIGGER IF EXISTS " + name + " ON " + table + ";",
    "CREATE TRIGGER " + name + " " + timing + " " + event + " ON " + table,
    "FOR EACH ROW EXECUTE FUNCTION " + functionName + "();",
  ].join("\n");
}

/** Convert the SQLite D1 migration subset used by this project into PostgreSQL SQL. */
export function convertSqliteMigrationToPostgres(sql: string): string {
  const output: string[] = [];
  const statements = splitMigrationStatements(sql);
  const triggerTables = new Map<string, string>();

  // DROP TRIGGER in SQLite names only the trigger. PostgreSQL also requires
  // its owning table. Build the map from the complete migration first because
  // safe rebuilds intentionally drop a trigger before recreating it later.
  for (const statement of statements) {
    const triggerDefinition = statement.match(
      /^CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w]*)\s+(?:BEFORE|AFTER)\s+[\s\S]*?\s+ON\s+([A-Za-z_][\w]*)/i,
    );
    if (triggerDefinition?.[1] && triggerDefinition[2]) {
      triggerTables.set(triggerDefinition[1], triggerDefinition[2]);
    }
  }

  const legacyTriggerTables = new Map<string, string>([
    ["account_admin_roles_sync_admin_insert", "account_admin_roles"],
    ["account_admin_roles_sync_admin_update", "account_admin_roles"],
    ["account_admin_roles_sync_admin_delete", "account_admin_roles"],
  ]);

  for (const original of statements) {
    const statement = original.trim();
    if (!statement) continue;

    const trigger = convertTrigger(statement);
    if (trigger) {
      output.push(trigger);
      continue;
    }

    const sqliteTriggerDrop = statement.match(
      /^DROP\s+TRIGGER\s+IF\s+EXISTS\s+([A-Za-z_][\w]*)\s*;?$/i,
    );
    if (sqliteTriggerDrop?.[1]) {
      const triggerName = sqliteTriggerDrop[1];
      const table = triggerTables.get(triggerName) ?? legacyTriggerTables.get(triggerName);
      if (!table) {
        throw new Error("Cannot translate SQLite trigger drop without a known table: " + triggerName);
      }
      output.push("DROP TRIGGER IF EXISTS " + triggerName + " ON " + table + ";");
      continue;
    }

    let translated = translateSqliteExpressions(statement);
    translated = translated.replace(
      /^INSERT\s+OR\s+IGNORE\s+INTO\b/i,
      "INSERT INTO",
    );

    if (/^INSERT\s+INTO\b/i.test(translated) &&
        /^INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(statement) &&
        !/\bON\s+CONFLICT\b/i.test(translated)) {
      translated = translated.replace(/;\s*$/, "") + " ON CONFLICT DO NOTHING;";
    }

    translated = translated.replace(
      /\bBIGINT\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/gi,
      "BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY",
    );
    if (/\bAUTOINCREMENT\b/i.test(translated)) {
      throw new Error("Unsupported AUTOINCREMENT column definition in migration statement.");
    }

    output.push(translated);
  }
  return output.join("\n\n");
}

/** Translate existing D1 SQL at runtime without changing the source handlers. */
export function translateD1Query(sql: string): string {
  let translated = sql.trim();
  const ignoreInsert = /^INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(translated);
  translated = translated.replace(/^INSERT\s+OR\s+IGNORE\s+INTO\b/i, "INSERT INTO");

  if (/\bFROM\s+sqlite_master\b/i.test(translated)) {
    translated = translated
      .replace(/\bFROM\s+sqlite_master\b/i, "FROM information_schema.tables")
      .replace(/\btype\s*=\s*'table'/i, "table_type = 'BASE TABLE'")
      .replace(/\bname\b(?=\s*(?:=|IN\s*\())/gi, "table_name")
      .replace(/\bWHERE\s+table_type\s*=/i, "WHERE table_schema = current_schema() AND table_type =");
  }

  // SQLite's json_group_array() is used by the group-member roster to
  // serialize historical SKY ID aliases. PostgreSQL uses json_agg(); cast the
  // result to text so the existing D1 handler receives the same JSON string
  // and can keep parsing it with JSON.parse().
  translated = translated.replace(
    /\bjson_group_array\s*\(\s*([^()]*)\s*\)/gi,
    "COALESCE(json_agg($1)::text, '[]')",
  );

  if (ignoreInsert && !/\bON\s+CONFLICT\b/i.test(translated)) {
    translated = translated.replace(/;\s*$/, "") + " ON CONFLICT DO NOTHING";
  }

  return bindQuestionPlaceholders(translated);
}
