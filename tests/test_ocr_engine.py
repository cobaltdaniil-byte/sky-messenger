from __future__ import annotations

import importlib.util
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
OCR_DIR = ROOT / "deploy" / "majestic-government"
sys.path.insert(0, str(OCR_DIR))
import ocr_engine


class RapidOcrDocumentTests(unittest.TestCase):
    def test_txt_preserves_cyrillic_and_english_without_ocr(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "court-order.txt"
            expected = "СУДЕБНОЕ ПОСТАНОВЛЕНИЕ\nCOURT ORDER SC 813/01"
            path.write_text(expected, encoding="utf-8")
            result = ocr_engine.recognize_document(path)
        self.assertEqual(result["text"], expected)
        self.assertEqual(result["pagesProcessed"], 1)
        self.assertEqual(result["pagesOcr"], 0)

    def test_docx_text_layer_is_extracted_and_embedded_images_are_collected(self):
        document_xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:body><w:p><w:r><w:t>СУДЕБНОЕ ПОСТАНОВЛЕНИЕ</w:t></w:r></w:p>'
            '<w:p><w:r><w:t>COURT ORDER SC 813/01</w:t></w:r></w:p></w:body></w:document>'
        ).encode("utf-8")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "court-order.docx"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("word/document.xml", document_xml)
                archive.writestr("word/media/image1.png", b"test-image-bytes")
            text, images = ocr_engine._extract_office_xml(path, ".docx")
        self.assertIn("СУДЕБНОЕ ПОСТАНОВЛЕНИЕ", text)
        self.assertIn("COURT ORDER SC 813/01", text)
        self.assertEqual(images, [b"test-image-bytes"])

    def test_odt_paragraph_spacing_is_preserved(self):
        content_xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<office:document-content '
            'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
            'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">'
            '<office:body><office:text>'
            '<text:p>ОПРЕДЕЛЕНИЕ <text:s text:c="2"/> SC 813/01</text:p>'
            '<text:p>COURT ORDER</text:p>'
            '</office:text></office:body></office:document-content>'
        ).encode("utf-8")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "order.odt"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("content.xml", content_xml)
            text, images = ocr_engine._extract_office_xml(path, ".odt")
        self.assertIn("ОПРЕДЕЛЕНИЕ", text)
        self.assertIn("  ", text)
        self.assertIn("COURT ORDER", text)
        self.assertEqual(images, [])

    def test_rtf_parser_keeps_russian_and_english(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "order.rtf"
            path.write_text(
                r"{\rtf1\ansi\ansicpg1251 {\fonttbl\f0\fswiss Arial;}"
                r"\f0\fs28 \u1057?\u1059?\u1044?\u1045?\u1041?\u1053?\u1054?\u1045? "
                r"\u1055?\u1054?\u1057?\u1058?\u1040?\u1053?\u1054?\u1042?\u1051?\u1045?\u1053?\u1048?\u1045?"
                r"\par COURT ORDER SC 813/01}",
                encoding="ascii",
            )
            text = ocr_engine._read_rtf(path)
        self.assertIn("СУДЕБНОЕ", text)
        self.assertIn("COURT ORDER", text)

    def test_unsupported_format_and_oversized_file_fail_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            unsupported = Path(directory) / "archive.zip"
            unsupported.write_bytes(b"not-a-document")
            with self.assertRaises(ValueError):
                ocr_engine.recognize_document(unsupported)
            oversized = Path(directory) / "too-large.png"
            oversized.write_bytes(b"x" * (ocr_engine.MAX_DOCUMENT_BYTES + 1))
            with self.assertRaises(ValueError):
                ocr_engine.recognize_document(oversized)

    def test_whole_document_jobs_are_serialized(self):
        active = 0
        maximum_active = 0
        guard = threading.Lock()

        def fake_recognizer(path):
            nonlocal active, maximum_active
            with guard:
                active += 1
                maximum_active = max(maximum_active, active)
            try:
                time.sleep(0.01)
                return {"text": str(path), "pagesProcessed": 1, "pagesOcr": 0}
            finally:
                with guard:
                    active -= 1

        with patch.object(ocr_engine, "_recognize_document_unlocked", side_effect=fake_recognizer):
            threads = [
                threading.Thread(target=ocr_engine.recognize_document, args=(f"document-{index}.txt",))
                for index in range(5)
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
        self.assertEqual(maximum_active, 1)


class RapidOcrLanguageSelectionTests(unittest.TestCase):
    def test_cyrillic_lines_prefer_the_slavic_recognizer(self):
        selected = ocr_engine._select_recognition(
            "СУДЕБНОЕ ПОСТАНОВЛЕНИЕ", 0.91, "CYДEБНОЕ ПОСТАНОВЛЕНИЕ", 0.78
        )
        self.assertEqual(selected, "СУДЕБНОЕ ПОСТАНОВЛЕНИЕ")

    def test_english_lines_prefer_the_english_recognizer(self):
        selected = ocr_engine._select_recognition("C0URT OR0ER", 0.68, "COURT ORDER", 0.97)
        self.assertEqual(selected, "COURT ORDER")


class RapidOcrRetryPolicyTests(unittest.TestCase):
    def test_empty_ocr_result_requests_an_alternate_pass(self):
        self.assertTrue(ocr_engine._should_retry_ocr("", 0.0, 0, (1600, 1200, 3)))

    def test_low_confidence_result_requests_an_alternate_pass(self):
        text = "СУДЕБНОЕ ОПРЕДЕЛЕНИЕ ДЕЛО SC 11 22.02.2026"
        self.assertTrue(ocr_engine._should_retry_ocr(text, 0.72, 12, (1600, 1200, 3)))

    def test_sparse_full_page_result_requests_an_alternate_pass(self):
        text = "СУДЕБНОЕ ОПРЕДЕЛЕНИЕ"
        self.assertTrue(ocr_engine._should_retry_ocr(text, 0.96, 3, (1800, 1200, 3)))

    def test_confident_compact_document_does_not_request_an_alternate_pass(self):
        text = "СУДЕБНОЕ ОПРЕДЕЛЕНИЕ. Дело SC 11/2026. Дата 22.02.2026. Суд штата San Andreas."
        self.assertFalse(ocr_engine._should_retry_ocr(text, 0.94, 10, (900, 1200, 3)))


class LongDocumentImageSegmentationTests(unittest.TestCase):
    def test_long_portrait_image_targets_2000px_width_without_downscaling_large_sources(self):
        self.assertEqual(ocr_engine._long_document_target_size(148, 2048), (2000, 27676))
        self.assertEqual(ocr_engine._long_document_target_size(2400, 9600), (2400, 9600))

    def test_line_aware_cuts_choose_blank_bands_between_text_rows(self):
        import numpy as np
        from PIL import Image, ImageDraw

        image = Image.new("RGB", (2000, 2400), "white")
        draw = ImageDraw.Draw(image)
        for y in range(35, 2380, 100):
            draw.line((60, y, 1940, y + 3), fill="black", width=3)

        cuts = ocr_engine._find_line_aware_cut_positions(image, 12)
        self.assertEqual(len(cuts), 11)
        self.assertEqual(cuts, sorted(cuts))
        gray = np.asarray(image.convert("L"))
        for cut in cuts:
            band = gray[max(0, cut - 8):min(gray.shape[0], cut + 8), :]
            self.assertLess(int(np.count_nonzero(band < 235)), 900)

    def test_long_photo_runs_exactly_12_ordered_ocr_crops_and_flags_tiny_source(self):
        from PIL import Image

        source = Image.new("RGB", (148, 2048), "white")
        scaled = Image.new("RGB", (2000, 2400), "white")
        with patch.object(ocr_engine, "_resize_long_document_image", return_value=scaled):
            with patch.object(ocr_engine, "_ocr_array", side_effect=[f"FRAGMENT {i}" for i in range(1, 13)]) as ocr:
                result = ocr_engine._ocr_long_document_image(source)

        self.assertEqual(ocr.call_count, 12)
        self.assertTrue(all(call.args[0].shape[1] == 2000 for call in ocr.call_args_list))
        self.assertEqual(result["parts"], 12)
        self.assertEqual(result["text"].splitlines()[::2], [f"FRAGMENT {i}" for i in range(1, 13)])
        self.assertTrue(result["requiresManualReview"])
        self.assertTrue(any("148 px" in warning for warning in result["warnings"]))
        self.assertEqual(result["processedWidth"], 2000)


class RapidOcrDeploymentContractTests(unittest.TestCase):
    def test_slavic_and_english_model_routes_share_cpu_detection(self):
        config = (OCR_DIR / "rapidocr-config.yaml").read_text(encoding="utf-8")
        english_config = (OCR_DIR / "rapidocr-config-en.yaml").read_text(encoding="utf-8")
        engine = (OCR_DIR / "ocr_engine.py").read_text(encoding="utf-8")
        self.assertEqual(config.count("ocr_version: PP-OCRv5"), 3)
        self.assertEqual(english_config.count("ocr_version: PP-OCRv5"), 3)
        self.assertIn("lang_type: eslav", config)
        self.assertIn("lang_type: en", english_config)
        self.assertIn("EngineConfig:", config)
        self.assertIn("  openvino:", config)
        self.assertIn("inference_precision_hint: f32", config)
        self.assertIn("  openvino:", english_config)
        self.assertIn("inference_precision_hint: f32", english_config)
        self.assertIn("PP-OCRv5", english_config)
        self.assertIn("lang_type: en", english_config)
        self.assertIn("english.recognize_txt(oriented_images)", engine)
        self.assertIn("engine_type: onnxruntime", config)
        self.assertIn("intra_op_num_threads: 1", config)
        self.assertIn("max_side_len: 2600", config)
        self.assertIn("max_side_len: 2600", english_config)
        self.assertIn("limit_side_len: 2600", config)
        self.assertIn("limit_side_len: 2600", english_config)
        self.assertIn("cv2.createCLAHE", engine)
        self.assertIn("cv2.adaptiveThreshold", engine)
        self.assertIn("def _should_retry_ocr", engine)
        self.assertIn("LONG_DOCUMENT_TARGET_WIDTH = 2000", engine)
        self.assertIn("LONG_DOCUMENT_PARTS = 12", engine)
        self.assertIn("def _find_line_aware_cut_positions", engine)
        self.assertIn("MIN_TRUSTED_IMAGE_WIDTH = 600", engine)
        self.assertIn('"ocrWarnings"', api_source)
        self.assertIn('"requiresManualReview"', api_source)
        self.assertIn("inter_op_num_threads: 1", config)
        api_source = (OCR_DIR / "api.py").read_text(encoding="utf-8")
        self.assertIn("textline_ori_cls", api_source)
        self.assertIn("eslav_pp-ocrv5", api_source)
        self.assertIn("en_pp-ocrv5", api_source)
        self.assertIn("detect_and_crop", engine)
        self.assertIn("english.recognize_txt(oriented_images)", engine)
        self.assertIn("russianSmoke", engine)
        self.assertIn("englishSmoke", engine)

    def test_admin_task_uploads_include_image_and_office_formats(self):
        api = (OCR_DIR / "api.py").read_text(encoding="utf-8")
        admin = (OCR_DIR / "admin.html").read_text(encoding="utf-8")
        page = (OCR_DIR / "index.html").read_text(encoding="utf-8")
        for suffix in (".png", ".jpg", ".jpeg", ".tif", ".tiff", ".pdf", ".docx", ".odt", ".rtf"):
            self.assertIn('"' + suffix + '"', api)
            self.assertIn(suffix, admin)
            self.assertIn(suffix, page)

    def test_staff_and_manual_ocr_are_authenticated_and_local(self):
        api = (OCR_DIR / "api.py").read_text(encoding="utf-8")
        installer = (OCR_DIR / "install-nginx.sh").read_text(encoding="utf-8")
        self.assertIn('if path == "/api/ocr":', api)
        self.assertIn('task_document_ocr_match = re.fullmatch', api)
        self.assertIn("user = self.require_user()", api)
        self.assertIn("OCR_MODEL_ROOT", installer)
        self.assertIn('download_models --config', installer)
        self.assertIn("rapidocr-config-en.yaml", installer)
        self.assertIn("Russian-English OCR smoke test failed", installer)
        self.assertIn("rm -rf /var/www/majestic-government/ocr-models", installer)


if __name__ == "__main__":
    unittest.main()
