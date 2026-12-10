#!/usr/bin/env python3
"""Read a Cloudflare D1 SQL export into a JSON stream for the guarded importer.

The export contents are processed in memory and are never written to logs.
"""
import base64
import json
import pathlib
import sqlite3
import sys


def encode(value):
    if value is None:
        return None
    if isinstance(value, bytes):
        return {"__sky_sqlite_blob_base64__": base64.b64encode(value).decode("ascii")}
    if isinstance(value, int):
        return {"__sky_sqlite_int__": str(value)}
    if isinstance(value, float):
        return value
    if isinstance(value, str):
        return value
    raise TypeError("Unsupported SQLite value type: " + type(value).__name__)


def main():
    if len(sys.argv) != 2:
        raise SystemExit("usage: read-d1-export.py <export.sql>")

    dump_path = pathlib.Path(sys.argv[1])
    sql = dump_path.read_text(encoding="utf-8")
    db = sqlite3.connect(":memory:")
    try:
        db.execute("PRAGMA foreign_keys = OFF")
        db.executescript(sql)

        tables = []
        names = db.execute(
            "SELECT name FROM sqlite_master "
            "WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ).fetchall()

        for (name,) in names:
            if name == "d1_migrations":
                continue
            quoted = '"' + name.replace('"', '""') + '"'
            columns = [
                row[1]
                for row in db.execute("PRAGMA table_info(" + quoted + ")").fetchall()
            ]
            rows = []
            for row in db.execute("SELECT * FROM " + quoted):
                rows.append([encode(value) for value in row])
            tables.append({"name": name, "columns": columns, "rows": rows})

        print(json.dumps({"tables": tables}, separators=(",", ":"), ensure_ascii=False))
    finally:
        db.close()


if __name__ == "__main__":
    main()
