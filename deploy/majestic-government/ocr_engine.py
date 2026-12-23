#!/usr/bin/env python3
"""Private, CPU-only document OCR for MAJESTIC GOVERNMENT.

Engine: RapidOCR 3.10.1 + PP-OCRv5 eslav recognition + ONNX Runtime.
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

ENGINE_NAME = "RapidOCR 3.10.1 / PP-OCRv5 eslav / ONNX Runtime CPU"
MAX_DOCUMENT_BYTES = 20 * 1024 * 1024
MAX_PDF_PAGES = 12
MAX_EMBEDDED_IMAGES = 8
MAX_IMAGE_SIDE = 2200
PDF_RENDER_SCALE = 2.45

ENGINE_LOCK = threading.Lock()
DOCUMENT_LOCK = threading.Lock()
_ENGINE = None


def _get_engine():
    """Create one shared mobile OCR engine and reuse it for all requests."""
    global _ENGINE
    if _ENGINE is not None:
        return _ENGINE

    with ENGINE_LOCK:
        if _ENGINE is None:
            import cv2
            from rapidocr import RapidOCR

            cv2.setNumThreads(1)
            config_path = Path(
                os.environ.get(
                    "MAJESTIC_RAPIDOCR_CONFIG",
                    str(Path(__file__).with_name("rapidocr-config.yaml")),
                )
            )
            if not config_path.is_file():
                raise RuntimeError("Не найден конфиг локального RapidOCR.")
            _ENGINE = RapidOCR(config_path=str(config_path))
    return _ENGINE


def _ocr_array(image) -> str:
    """Run one image through the shared ONNX session; never overlap inference."""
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
    elif longest < 1000:
        scale = min(2.0, 1700.0 / float(longest))
        if scale > 1.05:
            image = cv2.resize(
                image,
                (max(1, round(width * scale)), max(1, round(height * scale))),
                interpolation=cv2.INTER_CUBIC,
            )

    engine = _get_engine()
    with ENGINE_LOCK:
        result = engine(image, use_det=True, use_cls=True, use_rec=True)

    if result is None:
        return ""
    texts = list(getattr(result, "txts", ()) or ())
    boxes = getattr(result, "boxes", None)
    if boxes is not None and len(boxes) == len(texts):
        def order_key(item):
            index, text = item
            points = boxes[index]
            try:
                top = sum(float(point[1]) for point in points) / len(points)
                left = min(float(point[0]) for point in points)
            except (TypeError, ValueError, IndexError, ZeroDivisionError):
                top, left = index, 0
            return top, left, index

        texts = [text for _, text in sorted(enumerate(texts), key=order_key)]

    return "\n".join(
        text for text in (str(item or "").strip() for item in texts) if text
    ).strip()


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
                    # Render only pages that do not contain a reliable selectable text layer.
                    bitmap = page.render(scale=PDF_RENDER_SCALE, rotation=0)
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

    if extension == ".txt":
        text = _decode_text(path.read_bytes())
        pages_processed = 1
    elif extension == ".pdf":
        text, pages_processed, pages_ocr = _read_pdf(path)
    elif extension in {".docx", ".odt"}:
        text, embedded_images = _extract_office_xml(path, extension)
        for image_bytes in embedded_images:
            image = _image_from_bytes(image_bytes)
            recognized = _ocr_array(image)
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
        import cv2
        ok, frames = cv2.imreadmulti(str(path), flags=cv2.IMREAD_COLOR)
        if ok and frames:
            pages = frames[:MAX_PDF_PAGES]
        else:
            image = cv2.imread(str(path), cv2.IMREAD_COLOR)
            pages = [image] if image is not None else []
        parts = []
        for image in pages:
            recognized = _ocr_array(image)
            if recognized:
                parts.append(recognized)
                pages_ocr += 1
            pages_processed += 1
        text = "\n\n".join(parts).strip()
    else:
        raise ValueError("Этот формат пока не поддерживается.")

    return {
        "text": str(text or "").strip(),
        "pagesProcessed": pages_processed,
        "pagesOcr": pages_ocr,
        "engine": ENGINE_NAME,
    }


def recognize_document(path_value: str | Path) -> dict[str, Any]:
    """Serialize whole-document jobs so page rendering cannot exhaust VDS memory."""
    with DOCUMENT_LOCK:
        return _recognize_document_unlocked(path_value)


def warmup_ocr() -> dict[str, Any]:
    """Load both models and verify one English and one Russian phrase on CPU."""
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

    russian_ok = "судебное" in normalized and "постановление" in normalized
    english_ok = "court" in normalized and "order" in normalized
    return {
        "engine": ENGINE_NAME,
        "runtime": "onnxruntime-cpu",
        "modelLoaded": _ENGINE is not None,
        "russianSmoke": russian_ok,
        "englishSmoke": english_ok,
        "recognizedText": recognized,
        "smokePassed": russian_ok and english_ok,
    }
