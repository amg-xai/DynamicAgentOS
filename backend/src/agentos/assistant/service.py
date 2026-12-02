"""Owns the knowledge index: builds it, rebuilds it after admin changes, reports status.

The keyword index is ready at once; semantic vectors are added in the background (the first
build embeds about 260 chunks, roughly half a minute on a laptop CPU, then is cached).
"""

import asyncio
import threading
import time
from pathlib import Path
from typing import Any

from agentos.assistant.index import HybridIndex, VectorCache, available_embedder
from agentos.assistant.knowledge import Chunk, faq_chunks, project_chunks, upload_chunks
from agentos.assistant.store import AssistantStore


class AssistantService:
    def __init__(
        self, root: Path, data_dir: Path, store: AssistantStore, *, embeddings: bool = True
    ) -> None:
        self.root = root
        self.store = store
        self.embeddings = embeddings
        self._cache = VectorCache(data_dir / "assistant-vectors.sqlite3")
        self._embedder = available_embedder(root / ".agentos" / "fastembed", embeddings)
        self._lock = threading.Lock()
        self._index: HybridIndex | None = None
        self.generation = 0
        self.state = "empty"  # empty -> keyword -> semantic (or keyword if no embedder)
        self.error = ""
        self.built_at = 0.0

    def _chunks(self) -> list[Chunk]:
        return (
            project_chunks(self.root)
            + faq_chunks(self.store.faqs())
            + upload_chunks(self.store.document_list())
        )

    def _build(self, semantic: bool) -> None:
        chunks = self._chunks()
        index = HybridIndex(chunks, self._embedder if semantic else None, self._cache)
        with self._lock:
            self._index = index
            self.generation += 1
            self.state = "semantic" if index.semantic else "keyword"
            self.built_at = time.time()

    def index(self) -> HybridIndex:
        """The current index, building the keyword one now if there is none yet."""
        if self._index is None:
            self._build(semantic=False)
            self._start_semantic()
        assert self._index is not None
        return self._index

    def _start_semantic(self) -> None:
        if not self._embedder:
            return

        def run() -> None:
            try:
                self._build(semantic=True)
                self.error = ""
            except Exception as exc:  # model download or runtime failure: keep keyword search
                self.error = f"Semantic search unavailable: {str(exc)[:200]}"

        threading.Thread(target=run, name="assistant-index", daemon=True).start()

    async def rebuild(self) -> dict[str, Any]:
        await asyncio.to_thread(self._build, False)
        self._start_semantic()
        return self.status()

    def status(self) -> dict[str, Any]:
        index = self._index
        kinds: dict[str, int] = {}
        for chunk in index.chunks if index else []:
            kinds[chunk.kind] = kinds.get(chunk.kind, 0) + 1
        return {
            "state": self.state,
            "semantic": bool(index and index.semantic),
            "embedding_model": self._embedder.name if self._embedder else None,
            "chunks": len(index.chunks) if index else 0,
            "by_kind": kinds,
            "generation": self.generation,
            "error": self.error,
        }
