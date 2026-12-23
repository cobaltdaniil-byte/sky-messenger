#!/usr/bin/env python3
"""Private, CPU-only document OCR for MAJESTIC GOVERNMENT.

Engine: RapidOCR 3.10.1 + PP-OCRv5 Slavic and English recognition routes + ONNX Runtime.
The detector, orientation classifier and recognizer run locally on this VDS.
No document bytes or extracted text are sent to any external service.
"""
from __future__ import annotations

import os

# Keep all numeric runtimes within the single CPU core available on the VDS.
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")
os.environ.setdefault("NUMEXPR_NUM_THREADS", "1")
os.environ.setdefault("ORT_LOG_SEVERITY_LEVEL", "3")

import re
import shutil
import subprocess
import threading
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

ENGINE_NAME = "RapidOCR 3.10.1 / PP-OCRv5 eslav+en / ONNX Runtime CPU"
MAX_DOCUMENT_BYTES = 20 * 1024 * 1024
MAX_PDF_PAGES = 12
MAX_EMBEDDED_IMAGES = 8
MAX_IMAGE_SIDE = 2600
LONG_DOCUMENT_TARGET_WIDTH = 2000
LONG_DOCUMENT_PARTS = 12
LONG_DOCUMENT_ASPECT_RATIO = 2.5
MIN_TRUSTED_IMAGE_WIDTH = 600
PDF_RENDER_SCALE = 2.45

ENGINE_LOCK = threading.Lock()
DOCUMENT_LOCK = threading.Lock()
_ENGINE = None
_EN_ENGINE = None


def _get_engines():
    """Create one RapidOCR service with a shared detector/angle model and two lightweight recognizers."""
    global _ENGINE, _EN_ENGINE
    if _ENGINE is not None and _EN_ENGINE is not None:
        return _ENGINE, _EN_ENGINE

    with ENGINE_LOCK:
        if _ENGINE is None or _EN_ENGINE is None:
            import cv2
            from rapidocr import RapidOCR

            cv2.setNumThreads(1)
            base_config = Path(
                os.environ.get(
                    "MAJESTIC_RAPIDOCR_CONFIG",
                    str(Path(__file__).with_name("rapidocr-config.yaml")),
                )
            )
            english_config = Path(
                os.environ.get(
                    "MAJESTIC_RAPIDOCR_EN_CONFIG",
                    str(Path(__file__).with_name("rapidocr-config-en.yaml")),
                )
            )
            if not base_config.is_file() or not english_config.is_file():
                raise RuntimeError("Не найдены конфиги русского и английского RapidOCR.")

            slavic = RapidOCR(config_path=str(base_config))
            english = RapidOCR(config_path=str(english_config))

            # Both pipelines use precisely the same detector and orientation classifier.
            # Only the small recognition model and its character dictionary differ.
            slavic._load_det_model()
            slavic._load_cls_model()
            english.text_det = slavic.text_det
            english.text_cls = slavic.text_cls
            english._det_model_lock = slavic._det_model_lock
            english._cls_model_lock = slavic._cls_model_lock
            _ENGINE = slavic
            _EN_ENGINE = english

    return _ENGINE, _EN_ENGINE


def _script_profile(value: str) -> tuple[int, int]:
    letters = [char for char in str(value or "") if char.isalpha()]
    cyrillic = sum(1 for char in letters if "\u0400" <= char <= "\u052f")
    latin = sum(1 for char in letters if "a" <= char.casefold() <= "z")
    return cyrillic, latin


def _select_recognition(eslav_text: str, eslav_score: float, english_text: str, english_score: float) -> str:
    """Select the higher-confidence language route, using script as a tie-breaker."""
    eslav_text = str(eslav_text or "").strip()
    english_text = str(english_text or "").strip()
    if not eslav_text:
        return english_text
    if not english_text:
        return eslav_text

    eslav_cyrillic, eslav_latin = _script_profile(eslav_text)
    english_cyrillic, english_latin = _script_profile(english_text)

    # A clear script match wins; score comparisons handle Latin names embedded in Russian lines.
    if eslav_cyrillic >= 2 and eslav_cyrillic > eslav_latin:
        if english_cyrillic == 0 and english_score > eslav_score + 0.25:
            return english_text
        return eslav_text
    if english_latin >= 3 and english_latin > english_cyrillic:
        if eslav_cyrillic == 0 and eslav_score > english_score + 0.12:
            return eslav_text
        return english_text

    return english_text if english_score > eslav_score else eslav_text


def _select_recognition_candidate(
    eslav_text: str,
    eslav_score: float,
    english_text: str,
    english_score: float,
) -> tuple[str, float]:
    """Return the chosen language result together with its own confidence."""
    selected = _select_recognition(eslav_text, eslav_score, english_text, english_score)
    if not selected:
        return "", 0.0
    if selected == eslav_text and selected == english_text:
        return selected, max(eslav_score, english_score)
    if selected == eslav_text:
        return selected, eslav_score
    return selected, english_score


def _should_retry_ocr(text: str, confidence: float, line_count: int, image_shape) -> bool:
    """Detect likely weak OCR results before spending CPU on alternate image views."""
    cleaned = str(text or "").strip()
    if not cleaned or line_count <= 0:
        return True

    visible = sum(1 for char in cleaned if not char.isspace())
    useful = sum(1 for char in cleaned if char.isalnum())
    if useful == 0 or useful / max(1, visible) < 0.58:
        return True
    if confidence < 0.83:
        return True

    try:
        page_height = int(image_shape[0])
    except (TypeError, ValueError, IndexError):
        page_height = 0
    # A full-page court scan should normally contain more than a few detected lines.
    return page_height >= 1200 and line_count < 8


def _ocr_quality_score(text: str, confidences: list[float], line_count: int) -> float:
    """Rank image passes by OCR confidence, useful text volume, and line coverage."""
    if not text or not confidences:
        return 0.0
    mean_confidence = sum(confidences) / len(confidences)
    useful_chars = sum(1 for char in text if char.isalnum())
    text_coverage = min(1.0, useful_chars / 500.0)
    line_coverage = min(1.0, line_count / 25.0)
    return 0.90 * mean_confidence + 0.07 * text_coverage + 0.03 * line_coverage


def _run_ocr_pass(image, slavic, english) -> dict[str, Any]:
    """Run one detector/classifier pass and both language recognizers."""
    with ENGINE_LOCK:
        original = slavic.load_img(image)
        processed, op_record = slavic.preprocess_img(original)
        cropped_images, detections = slavic.detect_and_crop(processed, op_record)
        if not cropped_images or detections.boxes is None:
            return {"text": "", "confidence": 0.0, "lineCount": 0, "quality": 0.0}
        oriented_images, _ = slavic.cls_and_rotate(cropped_images)
        slavic_result = slavic.recognize_txt(oriented_images)
        english_result = english.recognize_txt(oriented_images)

    slavic_texts = list(getattr(slavic_result, "txts", ()) or ())
    slavic_scores = list(getattr(slavic_result, "scores", ()) or ())
    english_texts = list(getattr(english_result, "txts", ()) or ())
    english_scores = list(getattr(english_result, "scores", ()) or ())
    boxes = list(detections.boxes)

    recognized = []
    confidences: list[float] = []
    for index, box in enumerate(boxes):
        eslav_text = str(slavic_texts[index] or "") if index < len(slavic_texts) else ""
        en_text = str(english_texts[index] or "") if index < len(english_texts) else ""
        try:
            eslav_score = float(slavic_scores[index]) if index < len(slavic_scores) else 0.0
        except (TypeError, ValueError):
            eslav_score = 0.0
        try:
            en_score = float(english_scores[index]) if index < len(english_scores) else 0.0
        except (TypeError, ValueError):
            en_score = 0.0

        selected, selected_score = _select_recognition_candidate(
            eslav_text, eslav_score, en_text, en_score
        )
        if selected:
            try:
                top = sum(float(point[1]) for point in box) / len(box)
                left = min(float(point[0]) for point in box)
            except (TypeError, ValueError, IndexError, ZeroDivisionError):
                top, left = index, 0
            recognized.append((top, left, index, selected))
            confidences.append(max(0.0, min(1.0, selected_score)))

    recognized.sort(key=lambda item: (item[0], item[1], item[2]))
    text = "\n".join(item[3] for item in recognized).strip()
    confidence = sum(confidences) / len(confidences) if confidences else 0.0
    line_count = len(recognized)
    return {
        "text": text,
        "confidence": confidence,
        "lineCount": line_count,
        "quality": _ocr_quality_score(text, confidences, line_count),
    }


def _build_retry_variants(image) -> list:
    """Build two inexpensive local image views for faint, shadowed, or low-contrast scans."""
    import cv2

    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    contrast = clahe.apply(gray)
    softened = cv2.GaussianBlur(contrast, (0, 0), 1.1)
    sharpened = cv2.addWeighted(contrast, 1.35, softened, -0.35, 0)
    variants = [cv2.cvtColor(sharpened, cv2.COLOR_GRAY2BGR)]
    # OpenCV requires an odd adaptive-threshold block size greater than 1
    # and no larger than the image dimensions.
    shortest_side = min(contrast.shape[:2])
    block_size = min(35, shortest_side if shortest_side % 2 else shortest_side - 1)
    if block_size >= 3:
        adaptive = cv2.adaptiveThreshold(
            contrast,
            255,
            cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
            cv2.THRESH_BINARY,
            block_size,
            11,
        )
        variants.append(cv2.cvtColor(adaptive, cv2.COLOR_GRAY2BGR))
    return variants


def _ocr_array(image) -> str:
    """OCR one bounded image crop; long pages are split before reaching this function."""
    if image is None or getattr(image, "size", 0) == 0:
        return ""
    import cv2

    height, width = image.shape[:2]
    longest = max(height, width)
    if longest > MAX_IMAGE_SIDE:
        scale = MAX_IMAGE_SIDE / float(longest)
        image = cv2.resize(
            image,
            (max(1, round(width * scale)), max(1, round(height * scale))),
            interpolation=cv2.INTER_AREA,
        )
    elif longest < 800:
        scale = min(2.0, 1700.0 / float(longest))
        image = cv2.resize(
            image,
            (max(1, round(width * scale)), max(1, round(height * scale))),
            interpolation=cv2.INTER_CUBIC,
        )
    elif longest < 1400:
        scale = min(1.4, 1800.0 / float(longest))
        if scale > 1.05:
            image = cv2.resize(
                image,
                (max(1, round(width * scale)), max(1, round(height * scale))),
                interpolation=cv2.INTER_CUBIC,
            )

    slavic, english = _get_engines()
    best = _run_ocr_pass(image, slavic, english)

    if _should_retry_ocr(best["text"], best["confidence"], best["lineCount"], image.shape):
        # Retry only weak tiles: normal tiles keep the fast single-pass route.
        for variant in _build_retry_variants(image):
            candidate = _run_ocr_pass(variant, slavic, english)
            if candidate["quality"] > best["quality"]:
                best = candidate

        # The orientation classifier handles 0/180 degrees. Sideways phone photos
        # need explicit 90/270 degree attempts, but only when the tile remains weak.
        if image.shape[1] > image.shape[0] * 1.15 and _should_retry_ocr(
            best["text"], best["confidence"], best["lineCount"], image.shape
        ):
            for rotation in (cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_90_COUNTERCLOCKWISE):
                rotated = cv2.rotate(image, rotation)
                candidate = _run_ocr_pass(rotated, slavic, english)
                if candidate["quality"] > best["quality"]:
                    best = candidate

    return str(best["text"] or "").strip()


def _is_long_document_image(width: int, height: int) -> bool:
    """Recognize tall document photos that need a tiled OCR pass."""
    width = max(1, int(width))
    height = max(1, int(height))
    return height >= 1200 and height / float(width) >= LONG_DOCUMENT_ASPECT_RATIO


def _long_document_target_size(width: int, height: int) -> tuple[int, int]:
    """Scale portrait document images to at least 2000 px wide without downscaling."""
    width = max(1, int(width))
    height = max(1, int(height))
    target_width = max(LONG_DOCUMENT_TARGET_WIDTH, width)
    target_height = max(1, round(height * target_width / float(width)))
    return target_width, target_height


def _resize_long_document_image(image):
    """Upscale the complete source proportionally before calculating 12 OCR regions."""
    from PIL import Image

    target_size = _long_document_target_size(*image.size)
    source = image.convert("RGB")
    if source.size == target_size:
        return source
    resampling = getattr(Image, "Resampling", Image)
    return source.resize(target_size, resample=resampling.LANCZOS)


def _find_line_aware_cut_positions(image, parts: int = LONG_DOCUMENT_PARTS) -> list[int]:
    """Find horizontal cut positions at the lowest-ink gaps near 12 equal-height targets."""
    import numpy as np
    from PIL import Image

    if parts < 2:
        return []
    width, height = image.size
    if height < parts * 24:
        # Keep each OCR region tall enough for line detection on very short images.
        return [round(index * height / parts) for index in range(1, parts)]

    analysis_width = min(600, width)
    analysis_height = max(1, round(height * analysis_width / float(width)))
    resampling = getattr(Image, "Resampling", Image)
    preview = image.convert("L").resize(
        (analysis_width, analysis_height),
        resample=resampling.BILINEAR,
    )
    pixels = np.asarray(preview, dtype=np.uint8)
    left = max(0, round(analysis_width * 0.02))
    right = min(analysis_width, max(left + 1, round(analysis_width * 0.98)))
    ink_rows = np.count_nonzero(pixels[:, left:right] < 235, axis=1).astype(np.float32)
    projection = ink_rows / max(1.0, float(right - left))
    smoothing = np.ones(5, dtype=np.float32) / 5.0
    activity = np.convolve(projection, smoothing, mode="same")

    scale_y = height / float(analysis_height)
    nominal_height = height / float(parts)
    minimum_height = max(24, int(nominal_height * 0.68))
    search_radius = max(8, int(nominal_height * 0.22))
    cuts: list[int] = []
    previous = 0

    for index in range(1, parts):
        target = round(index * nominal_height)
        lower = max(previous + minimum_height, target - search_radius)
        upper = min(height - (parts - index) * minimum_height, target + search_radius)
        if upper <= lower:
            chosen = target
        else:
            low_preview = max(1, int(lower / scale_y))
            high_preview = min(analysis_height - 2, int(upper / scale_y))
            if high_preview <= low_preview:
                chosen = target
            else:
                candidates = np.arange(low_preview, high_preview + 1, dtype=np.int32)
                distances = np.abs(candidates.astype(np.float32) * scale_y - target)
                distance_penalty = (distances / max(1.0, float(search_radius))) * 0.008
                scores = activity[candidates] + distance_penalty
                chosen_preview = int(candidates[int(np.argmin(scores))])
                chosen = round(chosen_preview * scale_y)

        chosen = max(previous + minimum_height, min(chosen, height - (parts - index) * minimum_height))
        cuts.append(chosen)
        previous = chosen

    return cuts


def _ocr_long_document_image(image) -> dict[str, Any]:
    """Upscale a long scan to >=2000 px wide and OCR it as exactly 12 line-aware crops."""
    import cv2
    import numpy as np

    original_width, original_height = image.size
    scaled = _resize_long_document_image(image)
    cuts = _find_line_aware_cut_positions(scaled, LONG_DOCUMENT_PARTS)
    boundaries = [0, *cuts, scaled.height]
    recognized_parts: list[str] = []

    for index in range(LONG_DOCUMENT_PARTS):
        top = boundaries[index]
        bottom = boundaries[index + 1]
        crop = scaled.crop((0, top, scaled.width, bottom))
        rgb = np.asarray(crop, dtype=np.uint8)
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        recognized = _ocr_array(bgr)
        if recognized:
            recognized_parts.append(recognized)
        del bgr, rgb, crop

    warnings = []
    requires_manual_review = original_width < MIN_TRUSTED_IMAGE_WIDTH
    if requires_manual_review:
        warnings.append(
            "Исходное изображение имеет ширину всего "
            + str(original_width)
            + " px. Оно увеличено до "
            + str(scaled.width)
            + " px и прочитано в 12 частях, но увеличение не восстанавливает утраченные детали. "
              "Автоматические реквизиты отключены — требуется оригинал лучшего качества и ручная проверка."
        )

    return {
        "text": "\n\n".join(recognized_parts).strip(),
        "parts": LONG_DOCUMENT_PARTS,
        "warnings": warnings,
        "requiresManualReview": requires_manual_review,
        "originalWidth": original_width,
        "originalHeight": original_height,
        "processedWidth": scaled.width,
        "processedHeight": scaled.height,
    }


def _recognize_pil_image(image) -> dict[str, Any]:
    """Choose tiled processing for long scans and preserve image quality metadata."""
    import cv2
    import numpy as np

    width, height = image.size
    if _is_long_document_image(width, height):
        return _ocr_long_document_image(image)

    rgb = np.asarray(image.convert("RGB"), dtype=np.uint8)
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    recognized = _ocr_array(bgr)
    requires_manual_review = width < MIN_TRUSTED_IMAGE_WIDTH
    warnings = []
    if requires_manual_review:
        warnings.append(
            "Исходное изображение имеет ширину всего "
            + str(width)
            + " px. Увеличение такого файла не восстановит мелкий текст; "
              "для автоматического извлечения реквизитов нужен оригинал лучшего качества."
        )
    return {
        "text": recognized,
        "parts": 1,
        "warnings": warnings,
        "requiresManualReview": requires_manual_review,
        "originalWidth": width,
        "originalHeight": height,
        "processedWidth": width,
        "processedHeight": height,
    }

def _decode_text(payload: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-16", "cp1251", "latin-1"):
        try:
            return payload.decode(encoding).strip()
        except UnicodeDecodeError:
            continue
    return payload.decode("utf-8", errors="replace").strip()


def _looks_like_valid_pdf_text(value: str) -> bool:
    text = str(value or "").strip()
    if len(text) < 50:
        return False
    if text.count("\ufffd") / max(1, len(text)) > 0.01:
        return False
    printable = sum(char.isprintable() or char in "\r\n\t" for char in text)
    meaningful = sum(char.isalpha() or char.isdigit() for char in text)
    return printable / max(1, len(text)) >= 0.94 and meaningful / max(1, len(text)) >= 0.28


def _image_from_bytes(payload: bytes):
    import cv2
    import numpy as np

    encoded = np.frombuffer(payload, dtype=np.uint8)
    image = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
    return image


def _read_pdf(path: Path) -> tuple[str, int, int]:
    import cv2
    import numpy as np
    import pypdfium2 as pdfium

    sections: list[str] = []
    pages_processed = 0
    pages_ocr = 0
    try:
        document = pdfium.PdfDocument(str(path))
    except Exception as exc:
        raise ValueError("PDF не удалось открыть. Возможно, он повреждён или защищён паролем.") from exc
    try:
        total_pages = len(document)
        if total_pages < 1:
            raise ValueError("PDF не содержит страниц.")
        page_count = min(total_pages, MAX_PDF_PAGES)
        for page_number in range(page_count):
            page = document[page_number]
            try:
                text_page = page.get_textpage()
                try:
                    native_text = str(text_page.get_text_bounded() or "").strip()
                finally:
                    text_page.close()

                if _looks_like_valid_pdf_text(native_text):
                    sections.append(native_text)
                else:
                    # Cap raster dimensions before rendering to protect the small VDS from huge page allocations.
                    page_width, page_height = page.get_size()
                    render_scale = min(
                        PDF_RENDER_SCALE,
                        MAX_IMAGE_SIDE / max(1.0, float(page_width), float(page_height)),
                    )
                    bitmap = page.render(scale=render_scale, rotation=0)
                    try:
                        rgb = np.asarray(bitmap.to_pil().convert("RGB"))
                        image = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
                    finally:
                        bitmap.close()
                    recognized = _ocr_array(image)
                    if recognized:
                        sections.append(recognized)
                        pages_ocr += 1
                    elif native_text:
                        # Keep a partial embedded text layer when the page scan is faint.
                        sections.append(native_text)
                pages_processed += 1
            finally:
                page.close()
    except Exception as exc:
        if isinstance(exc, ValueError):
            raise
        raise ValueError("Не удалось открыть или прочитать PDF: " + type(exc).__name__) from exc
    finally:
        document.close()

    text = "\n\n".join(section for section in sections if section.strip()).strip()
    if total_pages > MAX_PDF_PAGES:
        text += "\n\n[Обработаны первые " + str(MAX_PDF_PAGES) + " страниц из " + str(total_pages) + ".]"
    return text, pages_processed, pages_ocr


def _extract_office_xml(path: Path, extension: str) -> tuple[str, list[bytes]]:
    """Read DOCX/ODT text directly and collect embedded images for the same OCR."""
    text_parts: list[str] = []
    images: list[bytes] = []
    with zipfile.ZipFile(path, "r") as archive:
        archive_entries = archive.infolist()
        expanded_size = sum(item.file_size for item in archive_entries if not item.is_dir())
        if expanded_size > 80 * 1024 * 1024:
            raise ValueError("Распакованный офисный документ превышает безопасный лимит 80 МБ.")
        if extension == ".docx":
            xml_name = "word/document.xml"
            image_prefix = "word/media/"
            paragraph_tags = {"{http://schemas.openxmlformats.org/wordprocessingml/2006/main}p"}
            text_tag = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t"
        else:
            xml_name = "content.xml"
            image_prefix = "Pictures/"
            paragraph_tags = {
                "{urn:oasis:names:tc:opendocument:xmlns:text:1.0}p",
                "{urn:oasis:names:tc:opendocument:xmlns:text:1.0}h",
            }
            text_tag = "{urn:oasis:names:tc:opendocument:xmlns:text:1.0}span"

        try:
            root = ET.fromstring(archive.read(xml_name))
        except (KeyError, ET.ParseError) as exc:
            raise ValueError("Не удалось прочитать структуру офисного документа.") from exc

        for node in root.iter():
            if node.tag in paragraph_tags:
                words = []
                for item in node.iter():
                    if item.tag.endswith("}s"):
                        repeat = int(item.attrib.get("{urn:oasis:names:tc:opendocument:xmlns:text:1.0}c", "1") or "1")
                        words.append(" " * min(50, max(1, repeat)))
                    elif item.tag.endswith(("}tab", "}tab-stop")):
                        words.append("\\t")
                    elif item.tag.endswith(("}line-break", "}br")):
                        words.append("\\n")
                    elif item.text:
                        words.append(item.text)
                    if item.tail:
                        words.append(item.tail)
                line = "".join(words).strip()
                if line:
                    text_parts.append(line)

        for name in archive.namelist():
            if name.startswith(image_prefix) and not name.endswith("/"):
                if len(images) >= MAX_EMBEDDED_IMAGES:
                    break
                try:
                    data = archive.read(name)
                except (KeyError, RuntimeError):
                    continue
                if data and len(data) <= MAX_DOCUMENT_BYTES:
                    images.append(data)

    return "\n".join(text_parts).strip(), images


def _read_legacy_doc(path: Path) -> str:
    antiword = shutil.which("antiword")
    if not antiword:
        raise ValueError("Для старого формата DOC не установлен локальный конвертер antiword.")
    try:
        completed = subprocess.run(
            [antiword, "-t", str(path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=20,
            check=False,
            cwd="/tmp",
        )
    except subprocess.TimeoutExpired as exc:
        raise ValueError("Преобразование DOC заняло слишком много времени.") from exc
    if completed.returncode != 0 and not completed.stdout:
        raise ValueError("Не удалось извлечь текст из файла DOC.")
    return _decode_text(completed.stdout)


def _read_rtf(path: Path) -> str:
    """Extract RTF text locally with a dedicated parser."""
    raw = path.read_bytes()
    if b"\x00" in raw[:4096]:
        raise ValueError("RTF-файл имеет неподдерживаемую бинарную структуру.")
    source = _decode_text(raw)
    try:
        from striprtf.striprtf import rtf_to_text
        return str(rtf_to_text(source, encoding="cp1251", errors="ignore") or "").strip()
    except Exception as exc:
        raise ValueError("Не удалось извлечь текст из файла RTF.") from exc


def _recognize_document_unlocked(path_value: str | Path) -> dict[str, Any]:
    """Recognize one approved document stored locally on the MAJESTIC VDS."""
    path = Path(path_value)
    if not path.is_file():
        raise FileNotFoundError("Исходный файл документа не найден.")
    size = path.stat().st_size
    if size <= 0 or size > MAX_DOCUMENT_BYTES:
        raise ValueError("Размер документа должен быть от 1 байта до 20 МБ.")

    extension = path.suffix.lower()
    pages_processed = 0
    pages_ocr = 0
    ocr_parts = 0
    ocr_warnings: list[str] = []
    requires_manual_review = False

    if extension == ".txt":
        text = _decode_text(path.read_bytes())
        pages_processed = 1
    elif extension == ".pdf":
        text, pages_processed, pages_ocr = _read_pdf(path)
        ocr_parts = pages_ocr
    elif extension in {".docx", ".odt"}:
        text, embedded_images = _extract_office_xml(path, extension)
        from io import BytesIO
        from PIL import Image
        for image_bytes in embedded_images:
            with Image.open(BytesIO(image_bytes)) as embedded_image:
                image_result = _recognize_pil_image(embedded_image)
            recognized = image_result["text"]
            ocr_parts += int(image_result.get("parts") or 0)
            ocr_warnings.extend(image_result.get("warnings") or [])
            requires_manual_review = requires_manual_review or bool(image_result.get("requiresManualReview"))
            if recognized:
                text = (text + "\n" + recognized).strip()
                pages_ocr += 1
            pages_processed += 1
        if text.strip() and pages_processed == 0:
            pages_processed = 1
    elif extension == ".doc":
        text = _read_legacy_doc(path)
        pages_processed = 1
    elif extension == ".rtf":
        text = _read_rtf(path)
        pages_processed = 1
    elif extension in {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}:
        from PIL import Image

        recognized_pages = []
        with Image.open(path) as source:
            frame_count = min(int(getattr(source, "n_frames", 1) or 1), MAX_PDF_PAGES)
            for frame_index in range(frame_count):
                source.seek(frame_index)
                frame = source.copy()
                image_result = _recognize_pil_image(frame)
                recognized = str(image_result.get("text") or "").strip()
                ocr_parts += int(image_result.get("parts") or 0)
                ocr_warnings.extend(image_result.get("warnings") or [])
                requires_manual_review = requires_manual_review or bool(image_result.get("requiresManualReview"))
                if recognized:
                    recognized_pages.append(recognized)
                    pages_ocr += 1
                pages_processed += 1
        text = "\n\n".join(recognized_pages).strip()
    else:
        raise ValueError("Этот формат пока не поддерживается.")

    return {
        "text": str(text or "").strip(),
        "pagesProcessed": pages_processed,
        "pagesOcr": pages_ocr,
        "ocrParts": ocr_parts,
        "ocrWarnings": list(dict.fromkeys(ocr_warnings)),
        "requiresManualReview": requires_manual_review,
        "engine": ENGINE_NAME,
    }


def recognize_document(path_value: str | Path) -> dict[str, Any]:
    """Serialize whole-document jobs so page rendering cannot exhaust VDS memory."""
    with DOCUMENT_LOCK:
        return _recognize_document_unlocked(path_value)


def warmup_ocr() -> dict[str, Any]:
    """Load both recognition models and verify Russian and English text on CPU."""
    import cv2
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont

    font_path = os.environ.get(
        "MAJESTIC_OCR_TEST_FONT",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    )
    if not Path(font_path).is_file():
        raise RuntimeError("Не найден шрифт для двуязычного теста RapidOCR.")

    canvas = Image.new("RGB", (1700, 340), "white")
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.truetype(font_path, 74)
    draw.text((55, 35), "СУДЕБНОЕ ПОСТАНОВЛЕНИЕ", fill="black", font=font)
    draw.text((55, 190), "COURT ORDER SC 813/01", fill="black", font=font)
    rgb = np.asarray(canvas, dtype=np.uint8)
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    recognized = _ocr_array(bgr)
    normalized = re.sub(r"\s+", " ", recognized).casefold()
    from rapidocr import RapidOCR
    supported = RapidOCR.list_supported_langs("rec", "PP-OCRv5", "mobile")
    missing_routes = {"eslav", "en"} - set(supported)
    if missing_routes:
        raise RuntimeError("В RapidOCR отсутствуют языковые маршруты: " + ", ".join(sorted(missing_routes)))

    slavic, english = _get_engines()
    russian_ok = "судебное" in normalized and "постановление" in normalized
    english_ok = "court" in normalized and "order" in normalized
    all_models_loaded = (
        slavic.text_det is not None
        and slavic.text_cls is not None
        and slavic.text_rec is not None
        and english.text_rec is not None
    )
    return {
        "engine": ENGINE_NAME,
        "runtime": "onnxruntime-cpu",
        "supportedLanguages": sorted({"eslav", "en"}),
        "modelLoaded": all_models_loaded,
        "detectorLoaded": slavic.text_det is not None,
        "orientationClassifierLoaded": slavic.text_cls is not None,
        "slavicModelLoaded": slavic.text_rec is not None,
        "englishModelLoaded": english.text_rec is not None,
        "russianSmoke": russian_ok,
        "englishSmoke": english_ok,
        "recognizedText": recognized,
        "smokePassed": all_models_loaded and russian_ok and english_ok,
    }
