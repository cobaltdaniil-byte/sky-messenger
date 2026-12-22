#!/usr/bin/env python3
import json
import sqlite3
from pathlib import Path

print("TASK_830_DIAGNOSTIC_VERSION=2")\ndb_path = Path("/var/lib/majestic-government/app.sqlite3")
if not db_path.is_file():
    raise SystemExit("MAJESTIC_DB_NOT_FOUND")
db = sqlite3.connect("file:" + str(db_path) + "?mode=ro", uri=True)
db.row_factory = sqlite3.Row

rows = db.execute("""
    SELECT t.id, t.title, t.document_name, t.created_at
    FROM staff_tasks t
    WHERE t.id = 830
       OR CAST(t.id AS TEXT) = '830'
       OR t.title LIKE '%830%'
       OR t.document_name LIKE '%830%'
    ORDER BY t.id DESC
""").fetchall()

if not rows:
    rows = db.execute("""
        SELECT t.id, t.title, t.document_name, t.created_at
        FROM staff_tasks t
        ORDER BY t.id DESC
        LIMIT 20
    """).fetchall()
    print("TASK_830_MATCH=none; showing latest task metadata for ID mapping")

for task in rows:
    task_id = task["id"]
    print("TASK", json.dumps({
        "id": task_id,
        "title": task["title"],
        "document_name": task["document_name"],
        "created_at": task["created_at"]
    }, ensure_ascii=False))
    docs = db.execute("""
        SELECT document_name FROM staff_task_documents
        WHERE task_id = ? ORDER BY id
    """, (task_id,)).fetchall()
    print("ATTACHMENTS", json.dumps([row["document_name"] for row in docs], ensure_ascii=False))
    analysis_row = db.execute("""
        SELECT analysis_json, created_at FROM staff_task_notice_analyses
        WHERE task_id = ?
    """, (task_id,)).fetchone()
    if not analysis_row:
        print("ANALYSIS=missing")
        continue
    try:
        analysis = json.loads(analysis_row["analysis_json"])
    except Exception as exc:
        print("ANALYSIS=invalid_json", type(exc).__name__)
        continue
    parsed = analysis.get("parsed") or {}
    print("SAVED_PARSE", json.dumps({
        "court": parsed.get("court"),
        "documentsRead": analysis.get("documentsRead"),
        "documentsTotal": analysis.get("documentsTotal"),
        "sourceDocumentsCount": len(analysis.get("sourceDocuments") or [])
    }, ensure_ascii=False))
    sources = analysis.get("sourceDocuments") or []
    if not sources:
        print("OCR_ARCHIVE=missing")
        continue
    for index, source in enumerate(sources[:5], 1):
        content = str(source.get("text") or "")
        lines = [line.strip() for line in content.replace("\\r", "\\n").split("\\n") if line.strip()]
        print("OCR_HEADER", json.dumps({
            "index": index,
            "name": source.get("name"),
            "line_count": len(lines),
            "first_lines": lines[:6]
        }, ensure_ascii=False))
db.close()
