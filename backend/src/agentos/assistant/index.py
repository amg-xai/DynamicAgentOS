"""Hybrid retrieval: BM25 keyword ranking plus embedding similarity, fused by rank.

BM25 needs nothing installed and always works. Embeddings (fastembed, a small local model)
add paraphrase matching: "What can I do here?" finds "What is AgentOS for?". Vectors are
cached in SQLite by chunk content, so a rebuild only embeds what changed.
"""

import math
import re
import sqlite3
import threading
from collections import Counter
from collections.abc import Sequence
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from agentos.assistant.knowledge import Chunk

K1, B = 1.5, 0.75
RRF_K = 60

_STOP = set(
    "a an the and or but if of to in on at for from by with about as is are was were be been "
    "being do does did done have has had i me my we our you your it its this that these those "
    "there here what which who whom how why when where can could should would will shall may "
    "might must not no so than then too very just also into out up down over under again more "
    "most some such only own same s t don isn aren wasn weren doesn didn".split()
)
_TOKEN = re.compile(r"[a-z0-9][a-z0-9+#.-]*")


def tokens(text: str) -> list[str]:
    out = []
    for word in _TOKEN.findall(text.lower()):
        word = word.strip(".-")
        if len(word) > 1 and word not in _STOP:
            # Light stemming: plurals and -ing, so "approvals" matches "approval".
            for suffix in ("ies", "ing", "es", "s"):
                if word.endswith(suffix) and len(word) - len(suffix) >= 3:
                    word = word[: -len(suffix)] + ("y" if suffix == "ies" else "")
                    break
            out.append(word)
    return out


class Embedder(Protocol):
    name: str

    def embed(self, texts: Sequence[str]) -> list[list[float]]: ...


class FastEmbedder:
    """A small local embedding model (BAAI/bge-small-en-v1.5, 384 dimensions, about 65 MB)."""

    name = "BAAI/bge-small-en-v1.5"

    def __init__(self, cache_dir: Path) -> None:
        self.cache_dir = cache_dir
        self._model: Any = None  # fastembed.TextEmbedding, loaded on first use
        self._lock = threading.Lock()

    def _load(self) -> Any:
        with self._lock:
            if self._model is None:
                from fastembed import TextEmbedding

                self._model = TextEmbedding(self.name, cache_dir=str(self.cache_dir))
            return self._model

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        return [list(map(float, v)) for v in self._load().embed(list(texts), batch_size=32)]


def available_embedder(cache_dir: Path, enabled: bool = True) -> Embedder | None:
    if not enabled:
        return None
    try:
        import fastembed  # noqa: F401
    except ImportError:
        return None
    return FastEmbedder(cache_dir)


def _norm(vector: Sequence[float]) -> list[float]:
    length = math.sqrt(sum(x * x for x in vector)) or 1.0
    return [x / length for x in vector]


def _dot(a: Sequence[float], b: Sequence[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=False))


@dataclass(frozen=True)
class Hit:
    chunk: Chunk
    score: float  # fused rank score (for ordering only)
    similarity: float | None  # cosine to the query, when embeddings are on
    keyword: float  # BM25, normalised to the best hit (0..1)
    coverage: float  # share of the query's content words the chunk contains


class VectorCache:
    """Embeddings by (model, chunk text hash): survives restarts and incremental rebuilds."""

    def __init__(self, path: Path) -> None:
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path)) as conn, conn:
            conn.execute(
                "CREATE TABLE IF NOT EXISTS vectors (model TEXT, key TEXT, vector TEXT, "
                "PRIMARY KEY (model, key))"
            )

    def get(self, model: str, keys: list[str]) -> dict[str, list[float]]:
        found: dict[str, list[float]] = {}
        with closing(sqlite3.connect(self.path)) as conn:
            for i in range(0, len(keys), 500):
                part = keys[i : i + 500]
                marks = ",".join("?" for _ in part)
                for key, vector in conn.execute(
                    f"SELECT key, vector FROM vectors WHERE model = ? AND key IN ({marks})",
                    (model, *part),
                ):
                    found[key] = [float(x) for x in vector.split(",")]
        return found

    def put(self, model: str, items: dict[str, list[float]]) -> None:
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.executemany(
                "INSERT OR REPLACE INTO vectors VALUES (?, ?, ?)",
                [(model, k, ",".join(f"{x:.6f}" for x in v)) for k, v in items.items()],
            )


class HybridIndex:
    def __init__(
        self, chunks: list[Chunk], embedder: Embedder | None, cache: VectorCache | None
    ) -> None:
        self.chunks = chunks
        self.embedder = embedder
        self._docs = [Counter(tokens(f"{c.heading} {c.heading} {c.text}")) for c in chunks]
        self._lengths = [sum(d.values()) for d in self._docs]
        self._avg = (sum(self._lengths) / len(self._lengths)) if chunks else 1.0
        df: Counter[str] = Counter()
        for doc in self._docs:
            df.update(doc.keys())
        n = len(chunks)
        self._idf = {t: math.log(1 + (n - f + 0.5) / (f + 0.5)) for t, f in df.items()}
        self.vectors: list[list[float]] = []
        self.question_vectors: dict[int, list[float]] = {}  # FAQ chunks: the question alone
        if embedder and chunks:
            self._embed(embedder, cache)

    def _embed(self, embedder: Embedder, cache: VectorCache | None) -> None:
        texts = [f"{c.label}\n{c.text}" for c in self.chunks]
        faq = [i for i, c in enumerate(self.chunks) if c.kind == "faq"]
        wanted = texts + [self.chunks[i].heading for i in faq]
        keys = [str(hash_text(t)) for t in wanted]
        cached = cache.get(embedder.name, keys) if cache else {}
        missing = [i for i, k in enumerate(keys) if k not in cached]
        if missing:
            fresh = embedder.embed([wanted[i] for i in missing])
            new = {keys[i]: _norm(v) for i, v in zip(missing, fresh, strict=True)}
            cached.update(new)
            if cache:
                cache.put(embedder.name, new)
        vectors = [cached[k] for k in keys]
        self.vectors = vectors[: len(texts)]
        self.question_vectors = dict(zip(faq, vectors[len(texts) :], strict=True))

    @property
    def semantic(self) -> bool:
        return bool(self.vectors)

    def _bm25(self, query: list[str]) -> list[float]:
        scores = []
        for doc, length in zip(self._docs, self._lengths, strict=True):
            score = 0.0
            for term in query:
                tf = doc.get(term, 0)
                if tf:
                    idf = self._idf.get(term, 0.0)
                    score += idf * tf * (K1 + 1) / (tf + K1 * (1 - B + B * length / self._avg))
            scores.append(score)
        return scores

    def embed_query(self, text: str) -> list[float] | None:
        if not (self.embedder and self.vectors):
            return None
        # bge models retrieve best with this instruction on the query side.
        return _norm(
            self.embedder.embed(
                [f"Represent this sentence for searching relevant passages: {text}"]
            )[0]
        )

    def search(self, query: str, k: int = 6, kinds: set[str] | None = None) -> list[Hit]:
        if not self.chunks:
            return []
        words = tokens(query)
        unique = set(words)
        bm25 = self._bm25(words)
        best_bm25 = max(bm25) or 1.0
        qv = self.embed_query(query)
        cosine = [_dot(qv, v) for v in self.vectors] if qv else None
        allowed = [i for i, c in enumerate(self.chunks) if not kinds or c.kind in kinds]
        by_bm25 = sorted(allowed, key=lambda i: -bm25[i])[:30]
        fused: dict[int, float] = {}
        for rank, i in enumerate(by_bm25):
            if bm25[i] > 0:
                fused[i] = fused.get(i, 0.0) + 1 / (RRF_K + rank)
        if cosine:
            for rank, i in enumerate(sorted(allowed, key=lambda i: -cosine[i])[:30]):
                fused[i] = fused.get(i, 0.0) + 1 / (RRF_K + rank)
        ranked = sorted(fused, key=lambda i: -fused[i])[:k]
        return [
            Hit(
                chunk=self.chunks[i],
                score=fused[i],
                similarity=cosine[i] if cosine else None,
                keyword=bm25[i] / best_bm25,
                coverage=len(unique & set(self._docs[i])) / len(unique) if unique else 0.0,
            )
            for i in ranked
        ]

    def faq_match(self, query: str) -> tuple[Chunk, float] | None:
        """The FAQ whose question means the same as the query, with its similarity."""
        faq = [i for i, c in enumerate(self.chunks) if c.kind == "faq"]
        if not faq:
            return None
        qv = self.embed_query(query) if self.question_vectors else None
        if qv:
            best = max(faq, key=lambda i: _dot(qv, self.question_vectors.get(i, [0.0])))
            return self.chunks[best], _dot(qv, self.question_vectors.get(best, [0.0]))
        # Without embeddings: overlap of content words with the question.
        words = set(tokens(query))
        if not words:
            return None

        def overlap(i: int) -> float:
            q = set(tokens(self.chunks[i].heading))
            return len(words & q) / len(words | q) if q else 0.0

        best = max(faq, key=overlap)
        return self.chunks[best], overlap(best)


def hash_text(text: str) -> int:
    import hashlib

    return int(hashlib.sha256(text.encode()).hexdigest()[:15], 16)
