from __future__ import annotations

import json
import pathlib
import runpy
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
BUILDER = runpy.run_path(str(ROOT / "deploy/majestic-government/prepare-browser-ocr-models.py"))


class BrowserOcrModelPackageTests(unittest.TestCase):
    def test_detector_config_has_complete_ppocrv5_preprocess_and_postprocess(self):
        config = json.loads(BUILDER["DETECTOR_CONFIG"])
        self.assertEqual(config["Global"]["model_name"], "PP-OCRv5_mobile_det")
        transforms = config["PreProcess"]["transform_ops"]
        self.assertEqual(
            [next(iter(item)) for item in transforms],
            ["DecodeImage", "DetLabelEncode", "DetResizeForTest", "NormalizeImage", "ToCHWImage", "KeepKeys"],
        )
        self.assertEqual(config["PostProcess"]["name"], "DBPostProcess")
        self.assertEqual(config["PostProcess"]["thresh"], 0.3)
        BUILDER["validate_detector_config"]()

    def test_incomplete_detector_config_is_rejected(self):
        config = json.loads(BUILDER["DETECTOR_CONFIG"])
        del config["PostProcess"]["name"]
        with self.assertRaisesRegex(RuntimeError, "DBPostProcess"):
            BUILDER["validate_detector_config"](json.dumps(config))

    def test_ustar_archives_require_model_name_to_match_sdk(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "det.tar"
            detector_config = BUILDER["DETECTOR_CONFIG"].encode("utf-8")
            BUILDER["make_archive"](path, b"fake-onnx-model", detector_config)
            BUILDER["validate_model_archive"](path, "PP-OCRv5_mobile_det")
            with self.assertRaisesRegex(RuntimeError, "model_name mismatch"):
                BUILDER["validate_model_archive"](path, "wrong-model-name")

    def test_yaml_model_name_is_read_from_official_recognizer_config(self):
        config = b"Global:\n  model_name: eslav_PP-OCRv5_mobile_rec\n"
        self.assertEqual(
            BUILDER["extract_model_name"](config),
            "eslav_PP-OCRv5_mobile_rec",
        )


if __name__ == "__main__":
    unittest.main()
