#!/usr/bin/env python3
"""Rebuild GLB files from the browser prototype's base64 asset archive.

Run from the repository root:
  python Unreal/AutoEmpire/Tools/prepare_glb_sources.py

Output is written to Unreal/AutoEmpire/Import/GLB/ and is intentionally
excluded from Git. The resulting GLB files can be imported in UE 5.8 using
the Interchange/glTF importer or converted to FBX with Blender.
"""
from __future__ import annotations

import argparse
import base64
import binascii
import re
import sys
from pathlib import Path

PART_RE = re.compile(r"^(?P<name>.+)\.part(?P<number>\d+)\.glb\.b64$")


def decode_file(path: Path) -> bytes:
    try:
        # The source files are base64 text; tolerate line wrapping only.
        return base64.b64decode("".join(path.read_text(encoding="ascii").split()), validate=True)
    except (UnicodeDecodeError, binascii.Error) as exc:
        raise ValueError(f"Invalid base64 asset: {path}") from exc


def write_glb(name: str, chunks: list[Path], output_dir: Path) -> Path:
    decoded = b"".join(decode_file(chunk) for chunk in chunks)
    if len(decoded) < 12 or decoded[:4] != b"glTF":
        raise ValueError(f"{name}: reconstructed file is not a valid GLB header")
    output_dir.mkdir(parents=True, exist_ok=True)
    destination = output_dir / f"{name}.glb"
    destination.write_bytes(decoded)
    return destination


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source",
        type=Path,
        default=Path("game-assets/auto-empire"),
        help="directory containing *.glb.b64 source files",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("Unreal/AutoEmpire/Import/GLB"),
        help="directory for reconstructed GLB files",
    )
    args = parser.parse_args()

    if not args.source.is_dir():
        print(f"Source directory not found: {args.source}", file=sys.stderr)
        return 2

    single_files: list[Path] = []
    multipart: dict[str, list[tuple[int, Path]]] = {}

    for path in sorted(args.source.glob("*.glb.b64")):
        match = PART_RE.match(path.name)
        if match:
            name = match.group("name")
            multipart.setdefault(name, []).append((int(match.group("number")), path))
        else:
            single_files.append(path)

    outputs: list[Path] = []
    for path in single_files:
        outputs.append(write_glb(path.name[:-len(".glb.b64")], [path], args.output))

    for name, numbered_parts in sorted(multipart.items()):
        numbered_parts.sort(key=lambda item: item[0])
        numbers = [number for number, _ in numbered_parts]
        expected = list(range(1, len(numbers) + 1))
        if numbers != expected:
            raise ValueError(f"{name}: missing or duplicate part numbers: {numbers}")
        outputs.append(write_glb(name, [path for _, path in numbered_parts], args.output))

    print(f"Prepared {len(outputs)} GLB files in {args.output}")
    for path in outputs:
        print(f"  {path.name}: {path.stat().st_size:,} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
