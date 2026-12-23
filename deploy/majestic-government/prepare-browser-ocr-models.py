#!/usr/bin/env python3
"""Build checksum-pinned PP-OCRv5 ONNX archives for browser-local inference.

Only public model weights are downloaded. MAJESTIC court documents are never sent
to a model provider or to this installer; recognition runs in the staff browser.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import pathlib
import re
import sys
import tarfile
import tempfile
import urllib.request

ASSETS = {
    "det": {
        "url": "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/det/ch_PP-OCRv5_det_mobile.onnx",
        "sha256": "4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae",
        "model_name": "PP-OCRv5_mobile_det",
        "max_bytes": 20_000_000,
    },
    "rec": {
        "url": "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/rec/eslav_PP-OCRv5_rec_mobile.onnx",
        "sha256": "08705d6721849b1347d26187f15a5e362c431963a2a62bfff4feac578c489aab",
        "model_name": "eslav_PP-OCRv5_mobile_rec",
        "max_bytes": 25_000_000,
    },
    "rec_config": {
        "url": "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/paddle/PP-OCRv5/rec/eslav_PP-OCRv5_rec_mobile/inference.yml",
        "sha256": "025039bac23eb4a308efcefa4d58eab3af440767815c6ba6938468bf6353ee5a",
        "max_bytes": 100_000,
    },
}

# The ONNX detector uses the official PP-OCRv5 mobile preprocessing/postprocessing
# parameters. JSON is valid YAML and keeps the model archive parser dependency-free.
DETECTOR_CONFIG = json.dumps({
    "Global": {"model_name": "PP-OCRv5_mobile_det"},
    "PreProcess": {"transform_ops": [
        {"DecodeImage": {"channel_first": False, "img_mode": "BGR"}},
        {"DetLabelEncode": None},
        {"DetResizeForTest": {"resize_long": 960}},
        {"NormalizeImage": {
            "mean": [0.485, 0.456, 0.406],
            "order": "hwc",
            "scale": "1./255.",
            "std": [0.229, 0.224, 0.225]
        }},
        {"ToCHWImage": None},
        {"KeepKeys": {"keep_keys": ["image", "shape", "polys", "ignore_tags"]}}
    ]},
    "PostProcess": {
        "name": "DBPostProcess",
        "thresh": 0.3,
        "box_thresh": 0.6,
        "max_candidates": 1000,
        "unclip_ratio": 1.5
    }
}, ensure_ascii=False, separators=(",", ":")) + "\n"

def validate_detector_config(config_text: str = DETECTOR_CONFIG) -> None:
    try:
        config = json.loads(config_text)
    except json.JSONDecodeError as exc:
        raise RuntimeError("The PP-OCRv5 detector inference.yml is not valid JSON/YAML.") from exc
    if config.get("Global", {}).get("model_name") != ASSETS["det"]["model_name"]:
        raise RuntimeError("The detector inference.yml model_name does not match the PaddleOCR SDK model name.")
    transforms = config.get("PreProcess", {}).get("transform_ops", [])
    transform_names = [next(iter(item), "") for item in transforms if isinstance(item, dict)]
    required_transforms = [
        "DecodeImage", "DetLabelEncode", "DetResizeForTest",
        "NormalizeImage", "ToCHWImage", "KeepKeys"
    ]
    if transform_names != required_transforms:
        raise RuntimeError("The PP-OCRv5 detector inference.yml is missing required preprocessing steps.")
    postprocess = config.get("PostProcess", {})
    if postprocess.get("name") != "DBPostProcess":
        raise RuntimeError("The PP-OCRv5 detector inference.yml must declare DBPostProcess.")
    if not all(key in postprocess for key in ("thresh", "box_thresh", "max_candidates", "unclip_ratio")):
        raise RuntimeError("The PP-OCRv5 detector inference.yml is missing DBPostProcess parameters.")


def extract_model_name(config_bytes: bytes) -> str:
    text = config_bytes.decode("utf-8")
    try:
        config = json.loads(text)
    except json.JSONDecodeError:
        match = re.search(r"(?m)^\s*model_name\s*:\s*['\"]?([^'\"\s#]+)", text)
        if not match:
            raise RuntimeError("The model inference.yml does not declare Global.model_name.")
        return match.group(1)
    model_name = config.get("Global", {}).get("model_name")
    if not isinstance(model_name, str) or not model_name.strip():
        raise RuntimeError("The model inference.yml does not declare Global.model_name.")
    return model_name.strip()


def validate_model_archive(path: pathlib.Path, expected_model_name: str) -> None:
    with tarfile.open(path, mode="r:") as archive:
        members = {os.path.basename(member.name): member for member in archive.getmembers() if member.isfile()}
        for required in ("inference.onnx", "inference.yml"):
            member = members.get(required)
            if member is None or member.size <= 0:
                raise RuntimeError(f"{path.name} is missing a non-empty {required}.")
        config_file = archive.extractfile(members["inference.yml"])
        if config_file is None:
            raise RuntimeError(f"{path.name} has an unreadable inference.yml.")
        actual_model_name = extract_model_name(config_file.read())
    if actual_model_name != expected_model_name:
        raise RuntimeError(
            f"{path.name} model_name mismatch: expected {expected_model_name}, received {actual_model_name}."
        )


def fetch_verified(asset: dict) -> bytes:
    request = urllib.request.Request(
        asset["url"],
        headers={"User-Agent": "MAJESTIC-GOVERNMENT-PaddleOCR-model-installer/1.0"}
    )
    with urllib.request.urlopen(request, timeout=180) as response:
        payload = response.read(asset["max_bytes"] + 1)
    if not payload or len(payload) > asset["max_bytes"]:
        raise RuntimeError("Unexpected download size for " + asset["url"])
    actual = hashlib.sha256(payload).hexdigest()
    if actual != asset["sha256"]:
        raise RuntimeError(
            "SHA-256 mismatch for " + asset["url"] +
            ": expected " + asset["sha256"] + ", received " + actual
        )
    return payload

def make_archive(path: pathlib.Path, model: bytes, config: bytes) -> None:
    with tarfile.open(path, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for name, payload in (("inference.onnx", model), ("inference.yml", config)):
            info = tarfile.TarInfo(name)
            info.size = len(payload)
            info.mode = 0o644
            info.mtime = 0
            archive.addfile(info, io.BytesIO(payload))

def main() -> int:
    validate_detector_config()
    if len(sys.argv) != 2:
        raise SystemExit("usage: prepare-browser-ocr-models.py OUTPUT_DIRECTORY")
    target = pathlib.Path(sys.argv[1]).resolve()
    target.mkdir(parents=True, exist_ok=True)
    det_model = fetch_verified(ASSETS["det"])
    rec_model = fetch_verified(ASSETS["rec"])
    rec_config = fetch_verified(ASSETS["rec_config"])
    det_config = DETECTOR_CONFIG.encode("utf-8")

    staging = pathlib.Path(tempfile.mkdtemp(prefix=".ppocrv5-", dir=str(target)))
    try:
        det_path = staging / "det.tar"
        rec_path = staging / "eslav-rec.tar"
        make_archive(det_path, det_model, det_config)
        make_archive(rec_path, rec_model, rec_config)
        validate_model_archive(det_path, ASSETS["det"]["model_name"])
        validate_model_archive(rec_path, ASSETS["rec"]["model_name"])
        manifest = {
            "schema": 1,
            "engine": "PaddleOCR.js 0.4.2 / PP-OCRv5",
            "models": {
                "detection": {
                    "name": ASSETS["det"]["model_name"],
                    "sha256": ASSETS["det"]["sha256"],
                    "configSha256": hashlib.sha256(det_config).hexdigest(),
                    "archive": "det.tar"
                },
                "recognition": {
                    "name": ASSETS["rec"]["model_name"],
                    "sha256": ASSETS["rec"]["sha256"],
                    "configSha256": ASSETS["rec_config"]["sha256"],
                    "archive": "eslav-rec.tar"
                }
            },
            "documentInference": "browser-local; source documents are not uploaded"
        }
        manifest_path = staging / "manifest.json"
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        for path in (det_path, rec_path, manifest_path):
            os.chmod(path, 0o644)
        # Download and verify everything before replacing any live model file.
        for name in ("det.tar", "eslav-rec.tar", "manifest.json"):
            os.replace(staging / name, target / name)
    finally:
        try:
            staging.rmdir()
        except OSError:
            pass
    print(
        "MAJESTIC_PADDLE_OCR_ASSETS_READY "
        "detector_bytes=" + str(len(det_model)) +
        " recognizer_bytes=" + str(len(rec_model)) +
        " detector_archive=" + str((target / "det.tar").stat().st_size) +
        " recognizer_archive=" + str((target / "eslav-rec.tar").stat().st_size)
    )
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
