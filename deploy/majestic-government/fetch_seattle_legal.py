#!/usr/bin/env python3
"""Mirror all 35 in-game Seattle legal documents to a deployment archive.

The original HTML is preserved byte-for-byte; extracted text is a separate
search-friendly representation and does not replace the source HTML.
"""
from __future__ import annotations

import argparse
import hashlib
import html.parser
import json
import re
import tarfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BASE_URL = "https://docossum.com/legal/seattle/document/{document_id}"
USER_AGENT = (
    "MAJESTIC-GOVERNMENT-LEGAL-ARCHIVER/1.0 "
    "(educational in-game legal reference; source docossum.com/legal/seattle)"
)
DOCUMENTS = [
    (2044078, "01-constitution", "Конституция"),
    (2044079, "02-criminal-code", "Уголовный кодекс"),
    (2044080, "03-administrative-code", "Административный кодекс"),
    (2044081, "04-procedural-code", "Процессуальный кодекс"),
    (2044082, "05-judicial-code", "Судебный кодекс"),
    (2044083, "06-ethics-code", "Этический кодекс"),
    (2044084, "07-road-code", "Дорожный кодекс"),
    (2044085, "08-labor-code", "Трудовой кодекс"),
    (2044086, "09-territories-and-special-objects", "Закон о статусе территорий и особых объектах"),
    (2044087, "10-public-servants-immunity", "Закон об обеспечении неприкосновенности государственных служащих"),
    (2044088, "11-justice-and-prosecutor", "Закон о Министерстве юстиции и прокуратуре"),
    (2044089, "12-advocacy", "Закон об адвокатской деятельности и адвокатуре"),
    (2044090, "13-regional-law-enforcement", "Закон о деятельности региональных правоохранительных органах"),
    (2044091, "14-federal-investigation-bureau", "Закон о Федеральном расследовательском бюро"),
    (2044092, "15-national-guard", "Закон о Национальной гвардии"),
    (2044093, "16-secret-service-usss", "Закон о деятельности Секретной службы Соединенных Штатов Америки"),
    (2044094, "17-detective-activity", "Закон о детективной деятельности"),
    (2044095, "18-debtors-register", "Закон о реестре должников"),
    (2044096, "19-hunting-and-fishing", "Закон об охоте и рыбалке"),
    (2044097, "20-business-activity", "Закон о предпринимательской деятельности"),
    (2044098, "21-emergency-and-martial-law", "Закон о чрезвычайном и военном положении"),
    (2044099, "22-senate", "Закон о Сенате"),
    (2044100, "23-mass-media", "Закон о средствах массовой информации"),
    (2044101, "24-weapons-and-special-means", "Закон о регулировании оборота оружия, боеприпасов и спецсредств"),
    (2044102, "25-emergency-medical-service", "Закон о деятельности Экстренной медицинской службы"),
    (2044103, "26-government", "Закон о Правительстве"),
    (2044104, "27-state-documents", "Закон о государственных документах"),
    (2044105, "28-court-precedents-and-interpretations", "Судебные прецеденты и толкования"),
    (2044106, "29-fib-internal-charter", "Внутренний устав Federal Investigation Bureau"),
    (2044107, "30-ems-internal-charter", "EMS — внутренний устав"),
    (2044108, "31-weazel-news-charter", "Устав Weazel News"),
    (2044109, "32-sang-internal-charter", "San-Andreas National Guard — внутренний устав"),
    (2044110, "33-government-charter", "Устав Правительства"),
    (2044111, "34-lscsd-internal-charter", "Внутренний устав LSCSD"),
    (2044112, "35-lspd-charter", "Устав Los Santos Police Department"),
]

SKIP_TAGS = {"script", "style", "noscript", "svg", "template"}
BLOCK_TAGS = {
    "address", "article", "aside", "blockquote", "br", "dd", "div", "dl", "dt",
    "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3",
    "h4", "h5", "h6", "header", "hr", "li", "main", "ol", "p", "section",
    "table", "tbody", "td", "th", "tr", "ul",
}


class VisibleTextExtractor(html.parser.HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.skip_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in SKIP_TAGS:
            self.skip_depth += 1
            return
        if not self.skip_depth and tag in BLOCK_TAGS:
            self.parts.append("\n")

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if not self.skip_depth and tag in BLOCK_TAGS:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in SKIP_TAGS and self.skip_depth:
            self.skip_depth -= 1
            return
        if not self.skip_depth and tag in BLOCK_TAGS:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not self.skip_depth:
            self.parts.append(data)

    def text(self) -> str:
        value = "".join(self.parts).replace("\r\n", "\n").replace("\r", "\n")
        value = value.replace("\u00a0", " ")
        lines = [re.sub(r"[\t\f\v ]+", " ", line).strip() for line in value.split("\n")]
        value = "\n".join(lines)
        value = re.sub(r"\n{3,}", "\n\n", value)
        return value.strip() + "\n"


class TitleExtractor(html.parser.HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.in_title = False
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() == "title":
            self.in_title = True

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "title":
            self.in_title = False

    def handle_data(self, data: str) -> None:
        if self.in_title:
            self.parts.append(data)

    def title(self) -> str:
        return re.sub(r"\s+", " ", "".join(self.parts)).strip()


def extract_visible_text(source_html: str) -> str:
    parser = VisibleTextExtractor()
    parser.feed(source_html)
    parser.close()
    return parser.text()


def extract_html_title(source_html: str) -> str:
    parser = TitleExtractor()
    parser.feed(source_html)
    parser.close()
    return parser.title()


def fetch_document(document_id: int) -> tuple[bytes, str]:
    url = BASE_URL.format(document_id=document_id)
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.5",
        },
    )
    last_error: Exception | None = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=35) as response:
                final_url = response.geturl()
                if response.status != 200:
                    raise RuntimeError(f"HTTP {response.status} for document {document_id}")
                if not final_url.startswith("https://docossum.com/"):
                    raise RuntimeError(f"Unexpected redirect for document {document_id}: {final_url}")
                raw = response.read()
                if not raw:
                    raise RuntimeError(f"Empty response for document {document_id}")
                return raw, final_url
        except (urllib.error.URLError, TimeoutError, RuntimeError) as error:
            last_error = error
            if attempt < 2:
                time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"Failed to fetch {document_id}: {last_error}") from last_error


def build_archive(output_path: Path) -> dict[str, Any]:
    snapshot_time = datetime.now(timezone.utc).isoformat(timespec="seconds")
    work_dir = output_path.parent / "seattle-legal-archive"
    if work_dir.exists():
        import shutil
        shutil.rmtree(work_dir)
    raw_dir = work_dir / "raw"
    text_dir = work_dir / "text"
    raw_dir.mkdir(parents=True)
    text_dir.mkdir(parents=True)

    entries: list[dict[str, Any]] = []
    corpus: list[dict[str, Any]] = []
    for index, (document_id, slug, display_name) in enumerate(DOCUMENTS, start=1):
        raw, final_url = fetch_document(document_id)
        source_html = raw.decode("utf-8-sig", errors="strict")
        text = extract_visible_text(source_html)
        html_title = extract_html_title(source_html)
        if len(text.strip()) < 50:
            raise RuntimeError(f"Document {document_id} produced suspiciously short text ({len(text)} chars).")

        raw_sha = hashlib.sha256(raw).hexdigest()
        text_bytes = text.encode("utf-8")
        text_sha = hashlib.sha256(text_bytes).hexdigest()
        raw_path = raw_dir / f"{document_id}.html"
        text_path = text_dir / f"{slug}.txt"
        raw_path.write_bytes(raw)
        text_path.write_bytes(text_bytes)

        entry = {
            "position": index,
            "document_id": document_id,
            "slug": slug,
            "title": display_name,
            "page_title": html_title,
            "source_url": final_url,
            "fetched_at_utc": snapshot_time,
            "raw_file": f"raw/{document_id}.html",
            "text_file": f"text/{slug}.txt",
            "raw_bytes": len(raw),
            "text_characters": len(text),
            "text_lines": len(text.splitlines()),
            "raw_sha256": raw_sha,
            "text_sha256": text_sha,
        }
        entries.append(entry)
        corpus.append({
            "document_id": document_id,
            "slug": slug,
            "title": display_name,
            "page_title": html_title,
            "source_url": final_url,
            "fetched_at_utc": snapshot_time,
            "content": text,
        })
        print(f"[{index:02d}/{len(DOCUMENTS)}] {document_id}: {display_name} ({len(text)} chars)")
        time.sleep(0.25)

    if len(entries) != 35 or len({item["document_id"] for item in entries}) != 35:
        raise RuntimeError(f"Expected 35 unique documents, got {len(entries)}.")

    manifest = {
        "collection": "Seattle in-game legal documents",
        "game_context": "GTA 5 role-play server Armadaistic / Seattle legal portal",
        "source_index": "https://docossum.com/legal/seattle",
        "snapshot_fetched_at_utc": snapshot_time,
        "document_count": len(entries),
        "preservation": {
            "raw_html": "Exact downloaded HTML bytes; canonical source snapshot.",
            "plain_text": "Visible text extracted from HTML for full-text search and AI ingestion.",
            "normalization": "The plain-text rendering normalizes whitespace only; consult raw HTML for exact source markup.",
        },
        "documents": entries,
    }
    (work_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    (work_dir / "corpus.json").write_text(
        json.dumps(corpus, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    (work_dir / "README.md").write_text(
        "# Seattle in-game legal documents\n\n"
        "Snapshot of the 35 documents linked from https://docossum.com/legal/seattle.\n\n"
        "- raw/: original downloaded HTML files (canonical preserved source).\n"
        "- text/: readable plain-text extraction, one file per document.\n"
        "- corpus.json: all extracted documents with metadata, ready for AI indexing.\n"
        "- manifest.json: inventory, source URLs, capture timestamps and SHA-256 checksums.\n\n"
        "VDS destination: /opt/majestic-government/knowledge/seattle/.\n"
        "This is an in-game GTA 5 role-play legal reference, not real-world law.\n",
        encoding="utf-8",
    )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(output_path, "w:gz") as archive:
        archive.add(work_dir, arcname="seattle")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path, help="Output .tar.gz path")
    args = parser.parse_args()
    manifest = build_archive(args.output.resolve())
    print(
        f"SEATTLE_LEGAL_ARCHIVE_OK documents={manifest['document_count']} "
        f"output={args.output} bytes={args.output.stat().st_size}"
    )


if __name__ == "__main__":
    main()
