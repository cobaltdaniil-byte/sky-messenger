from __future__ import annotations

import io
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP_DIR = ROOT / "deploy" / "majestic-government"
sys.path.insert(0, str(APP_DIR))
import api


class GeminiDocumentIntakeTests(unittest.TestCase):
    def test_text_file_is_extracted_without_any_ocr_runtime(self):
        value = api._document_text_from_bytes(
            "СУДЕБНОЕ ОПРЕДЕЛЕНИЕ\nCOURT ORDER AC-42-01".encode("utf-8"),
            ".txt",
        )
        self.assertIn("СУДЕБНОЕ ОПРЕДЕЛЕНИЕ", value)
        self.assertIn("AC-42-01", value)

    def test_docx_text_layer_is_extracted_without_image_inference(self):
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:body><w:p><w:r><w:t>ОПРЕДЕЛЕНИЕ</w:t></w:r></w:p>'
            '<w:p><w:r><w:t>COURT ORDER AC-42-01</w:t></w:r></w:p></w:body></w:document>'
        ).encode("utf-8")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "court.docx"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("word/document.xml", xml)
            value = api._document_text_from_bytes(path.read_bytes(), ".docx")
        self.assertIn("ОПРЕДЕЛЕНИЕ", value)
        self.assertIn("AC-42-01", value)

    def test_pdf_is_packed_as_one_inline_gemini_part(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "order.pdf"
            path.write_bytes(b"%PDF-1.4 test fixture")
            parts = api._gemini_document_parts(path, "order.pdf", "application/pdf")
        self.assertEqual(len(parts), 2)
        self.assertIn("ИСХОДНЫЙ ФАЙЛ: order.pdf", parts[0]["text"])
        self.assertEqual(parts[1]["inlineData"]["mimeType"], "application/pdf")
        self.assertEqual(parts[1]["inlineData"]["data"], "JVBERi0xLjQgdGVzdCBmaXh0dXJl")

    def test_request_persists_hash_and_single_text_response_per_source(self):
        source = (APP_DIR / "api.py").read_text(encoding="utf-8")
        self.assertIn('":generateContent"', source)
        self.assertIn('"sourceDocuments": source_documents', source)
        self.assertIn('"sourceFilesHash": source_files_hash', source)
        self.assertIn("self.save_task_notice_analysis(task_id, user_id, raw_analysis)", source)
        self.assertIn("GEMINI_DOCUMENT_ANALYSIS_LOCK", source)
        self.assertIn('"responseJsonSchema"', source)
        self.assertIn('"propertyOrdering": ["name", "text"]', source)
        self.assertIn("request_data = self.read_json()", source)
        cache_guard_start = source.index(
            '        if (\\n            cached_row\\n            and cached_analysis.get("sourceProvider") == "gemini"'
        )
        cache_guard_end = source.index("        if not limited(", cache_guard_start)
        cache_guard = source[cache_guard_start:cache_guard_end]
        self.assertIn('cached_analysis.get("sourceFilesHash") == source_files_hash', cache_guard)
        self.assertNotIn('cached_analysis.get("sourceDocuments")', cache_guard)

    def test_no_local_rapidocr_or_onnx_runtime_dependency_remains(self):
        source = (APP_DIR / "api.py").read_text(encoding="utf-8").lower()
        self.assertNotIn("from rapidocr import", source)
        self.assertNotIn("onnxruntime", source)
        self.assertNotIn("opencv-python", source)
        self.assertNotIn("local_ocr_runtime_ready", source)


if __name__ == "__main__":
    unittest.main()
