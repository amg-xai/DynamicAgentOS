"""Knowledge sources for the assistant and how they are split into retrievable chunks.

Sources: README.md, docs/*.md (not docs/reviews), role manifests, operator FAQs and uploaded
documents. Markdown is split by heading; long sections into overlapping windows. Every chunk
keeps where it came from (path, heading, in-app link) so answers can cite it.
"""

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

ChunkKind = Literal["faq", "doc", "role", "upload"]

MAX_WORDS = 320
OVERLAP = 60
MIN_WORDS = 12


@dataclass(frozen=True)
class Chunk:
    id: str
    kind: ChunkKind
    source: str  # "docs/food.md", "role:food", "faq:hold", "upload:<id>"
    title: str  # document or role title
    heading: str  # section heading (the question, for FAQs)
    text: str
    link: str  # where the app can show it: "#/help/hold", "#/roles/food", "docs/food.md"

    @property
    def label(self) -> str:
        return (
            f"{self.title} · {self.heading}"
            if self.heading and self.heading != self.title
            else self.title
        )


@dataclass(frozen=True)
class FaqEntry:
    id: str
    category: str
    question: str
    answer: str


@dataclass(frozen=True)
class Document:
    id: str
    name: str
    content: str


_HEADING = re.compile(r"^(#{1,4})\s+(.+?)\s*#*\s*$")
_ANCHOR = re.compile(r'^<a id="([a-z0-9-]+)"></a>\s*$')
_IMAGE = re.compile(r"!\[[^\]]*\]\([^)]*\)|<img[^>]*>")
_LINK = re.compile(r"\[([^\]]+)\]\([^)]*\)")
_TAG = re.compile(r"<[^>]+>")
_SPACE = re.compile(r"[ \t]+")


def _clean(text: str) -> str:
    """Readable plain text: images and HTML dropped, link text kept, whitespace tidied."""
    text = _IMAGE.sub("", text)
    text = _LINK.sub(r"\1", text)
    text = _TAG.sub("", text)
    lines = [_SPACE.sub(" ", line).strip() for line in text.splitlines()]
    out: list[str] = []
    for line in lines:
        if line or (out and out[-1]):
            out.append(line)
    return "\n".join(out).strip()


def _cid(*parts: str) -> str:
    return hashlib.sha256("\x1f".join(parts).encode()).hexdigest()[:20]


def _windows(text: str) -> list[str]:
    words = text.split()
    if len(words) <= MAX_WORDS:
        return [text]
    step = MAX_WORDS - OVERLAP
    return [" ".join(words[i : i + MAX_WORDS]) for i in range(0, len(words) - OVERLAP, step)]


def markdown_chunks(
    path: str, markdown: str, kind: ChunkKind = "doc", link: str = ""
) -> list[Chunk]:
    """Split one Markdown document by headings into chunks."""
    title = path
    sections: list[tuple[str, str, list[str]]] = []  # (heading, anchor, lines)
    heading, anchor = "", ""
    lines: list[str] = []
    pending_anchor = ""
    for raw in markdown.splitlines():
        if match := _ANCHOR.match(raw.strip()):
            pending_anchor = match[1]
            continue
        if match := _HEADING.match(raw):
            if lines or heading:
                sections.append((heading, anchor, lines))
            text = _clean(match[2])
            if len(match[1]) == 1 and title == path:
                title = text
            heading, anchor, lines = text, pending_anchor, []
            pending_anchor = ""
            continue
        lines.append(raw)
    sections.append((heading, anchor, lines))
    chunks: list[Chunk] = []
    for section_heading, section_anchor, section_lines in sections:
        body = _clean("\n".join(section_lines))
        if not body:
            continue
        is_faq = kind == "doc" and path.endswith("faq.md") and bool(section_anchor)
        if not is_faq and len(body.split()) < MIN_WORDS:
            continue
        for n, window in enumerate(_windows(body)):
            chunks.append(
                Chunk(
                    id=_cid(path, section_heading, str(n), window[:80]),
                    kind="faq" if is_faq else kind,
                    source=f"faq:{section_anchor}" if is_faq else path,
                    title="AgentOS FAQ" if is_faq else title,
                    heading=section_heading or title,
                    text=window,
                    link=f"#/help/{section_anchor}" if is_faq else link or path,
                )
            )
    return chunks


def role_chunks(root: Path) -> list[Chunk]:
    """Each role manifest: what the role is for, its examples, and its agents."""
    chunks = []
    for manifest in sorted((root / "packages").glob("*/role.json")):
        try:
            document = json.loads(manifest.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        role = document.get("role", document) if isinstance(document, dict) else {}
        role_id, name = str(role.get("id", manifest.parent.name)), str(role.get("name", ""))
        parts = [f"{name}: {role.get('description', '')}".strip()]
        if examples := role.get("examples"):
            parts.append("Example goals: " + "; ".join(str(e) for e in examples[:6]))
        if keywords := role.get("keywords"):
            parts.append("Handles goals about: " + ", ".join(str(k) for k in keywords[:20]))
        text = _clean("\n".join(parts))
        if len(text.split()) >= 5:
            chunks.append(
                Chunk(
                    id=_cid("role", role_id, text[:80]),
                    kind="role",
                    source=f"role:{role_id}",
                    title=name or role_id,
                    heading="Role",
                    text=text,
                    link=f"#/roles/{role_id}",
                )
            )
    return chunks


def faq_chunks(entries: list[FaqEntry]) -> list[Chunk]:
    """Operator-written FAQs (from the admin screen)."""
    return [
        Chunk(
            id=_cid("faq-admin", e.id, e.question),
            kind="faq",
            source=f"faq:{e.id}",
            title=f"FAQ · {e.category}" if e.category else "FAQ",
            heading=e.question,
            text=_clean(e.answer),
            link="#/help",
        )
        for e in entries
        if e.question.strip() and e.answer.strip()
    ]


def upload_chunks(documents: list[Document]) -> list[Chunk]:
    chunks: list[Chunk] = []
    for doc in documents:
        for chunk in markdown_chunks(doc.name, doc.content, kind="upload", link="#/help/admin"):
            chunks.append(
                Chunk(
                    id=_cid("upload", doc.id, chunk.id),
                    kind="upload",
                    source=f"upload:{doc.id}",
                    title=doc.name if chunk.title == doc.name else chunk.title,
                    heading=chunk.heading,
                    text=chunk.text,
                    link="#/help/admin",
                )
            )
    return chunks


def project_chunks(root: Path) -> list[Chunk]:
    """README, every docs page (proposals in docs/reviews excluded) and role manifests."""
    chunks: list[Chunk] = []
    paths = [root / "README.md", *sorted((root / "docs").glob("*.md"))]
    for path in paths:
        if not path.is_file():
            continue
        relative = path.relative_to(root).as_posix()
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        chunks += markdown_chunks(relative, text)
    return chunks + role_chunks(root)
