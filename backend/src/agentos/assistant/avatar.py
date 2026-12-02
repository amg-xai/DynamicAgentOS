"""A custom 3D avatar model for the assistant (your own .glb), with its credits.

Used when AGENTOS_ASSISTANT_AVATAR names a .glb file, or when `.agentos/avatars/` holds one
(the newest is used). Otherwise the built-in trickster avatar is shown. The model's own
metadata (title, author, licence, source) is read so the app can credit it, as licences such
as CC BY require. You are responsible for having the right to use the model you add.
"""

import json
import os
import struct
from pathlib import Path
from typing import Any

MAX_BYTES = 150 * 1024 * 1024


def avatar_path(root: Path) -> Path | None:
    configured = os.environ.get("AGENTOS_ASSISTANT_AVATAR", "").strip()
    if configured:
        path = Path(configured)
        path = path if path.is_absolute() else root / path
        candidates = [path]
    else:
        folder = root / ".agentos" / "avatars"
        candidates = (
            sorted(folder.glob("*.glb"), key=lambda p: p.stat().st_mtime, reverse=True)
            if folder.is_dir()
            else []
        )
    for path in candidates:
        if (
            path.suffix.lower() == ".glb"
            and path.is_file()
            and not path.is_symlink()
            and 0 < path.stat().st_size <= MAX_BYTES
        ):
            return path.resolve()
    return None


def avatar_info(path: Path | None) -> dict[str, Any] | None:
    """Title, author, licence and source from the model's glTF metadata (never its contents)."""
    if path is None:
        return None
    try:
        with path.open("rb") as f:
            magic, version, _ = struct.unpack("<4sII", f.read(12))
            length, kind = struct.unpack("<II", f.read(8))
            if magic != b"glTF" or version != 2 or kind != 0x4E4F534A or length > 32 * 1024 * 1024:
                return None
            asset = json.loads(f.read(length)).get("asset", {})
    except (OSError, ValueError, struct.error):
        return None
    extras = asset.get("extras") if isinstance(asset.get("extras"), dict) else {}

    def text(key: str) -> str:
        return str(extras.get(key) or "")[:300]

    return {
        "file": path.name,
        "size": path.stat().st_size,
        "title": text("title") or path.stem,
        "author": text("author"),
        "license": text("license") or str(asset.get("copyright") or "")[:300],
        "source": text("source"),
    }
