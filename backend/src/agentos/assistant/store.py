"""The assistant's own SQLite store: conversations, operator FAQs, documents, analytics."""

import json
import re
import sqlite3
from collections import Counter
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

from agentos.assistant.knowledge import Document, FaqEntry

SCHEMA = """
CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY, created_at TEXT, updated_at TEXT, title TEXT
);
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY, conversation_id TEXT, role TEXT, text TEXT, mode TEXT, intent TEXT,
    sources TEXT, latency_ms INTEGER, created_at TEXT, helpful INTEGER
);
CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS faqs (
    id TEXT PRIMARY KEY, category TEXT, question TEXT, answer TEXT, created_at TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY, name TEXT, size INTEGER, content TEXT, created_at TEXT
);
CREATE TABLE IF NOT EXISTS unanswered (
    id TEXT PRIMARY KEY, question TEXT, conversation_id TEXT, created_at TEXT,
    resolved INTEGER DEFAULT 0
);
"""


def _now() -> str:
    return datetime.now(UTC).isoformat()


def normalise(question: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", question.lower())).strip()


class AssistantStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self._connect()) as conn, conn:
            conn.executescript(SCHEMA)

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=10)
        conn.row_factory = sqlite3.Row
        return conn

    # ---------------------------------------------------------------- conversations

    def conversation(self, conversation_id: str | None, first_message: str) -> str:
        with closing(self._connect()) as conn, conn:
            if (
                conversation_id
                and conn.execute(
                    "SELECT 1 FROM conversations WHERE id = ?", (conversation_id,)
                ).fetchone()
            ):
                conn.execute(
                    "UPDATE conversations SET updated_at = ? WHERE id = ?",
                    (_now(), conversation_id),
                )
                return conversation_id
            new = str(uuid4())
            conn.execute(
                "INSERT INTO conversations VALUES (?, ?, ?, ?)",
                (new, _now(), _now(), first_message[:120]),
            )
            return new

    def add_message(
        self,
        conversation_id: str,
        role: str,
        text: str,
        *,
        mode: str = "",
        intent: str = "",
        sources: list[dict[str, Any]] | None = None,
        latency_ms: int = 0,
    ) -> str:
        message_id = str(uuid4())
        with closing(self._connect()) as conn, conn:
            conn.execute(
                "INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
                (
                    message_id,
                    conversation_id,
                    role,
                    text[:8000],
                    mode,
                    intent,
                    json.dumps(sources or []),
                    latency_ms,
                    _now(),
                ),
            )
        return message_id

    def feedback(self, message_id: str, helpful: bool) -> bool:
        with closing(self._connect()) as conn, conn:
            done = conn.execute(
                "UPDATE messages SET helpful = ? WHERE id = ? AND role = 'assistant'",
                (int(helpful), message_id),
            )
            return done.rowcount == 1

    def conversations(self, limit: int = 100) -> list[dict[str, Any]]:
        with closing(self._connect()) as conn:
            rows = conn.execute(
                "SELECT c.*, COUNT(m.id) AS messages FROM conversations c "
                "LEFT JOIN messages m ON m.conversation_id = c.id "
                "GROUP BY c.id ORDER BY c.updated_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    def messages(self, conversation_id: str) -> list[dict[str, Any]]:
        with closing(self._connect()) as conn:
            rows = conn.execute(
                "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at",
                (conversation_id,),
            ).fetchall()
        return [dict(r) | {"sources": json.loads(r["sources"] or "[]")} for r in rows]

    # ---------------------------------------------------------------- unanswered

    def add_unanswered(self, question: str, conversation_id: str) -> None:
        with closing(self._connect()) as conn, conn:
            conn.execute(
                "INSERT INTO unanswered VALUES (?, ?, ?, ?, 0)",
                (str(uuid4()), question[:1000], conversation_id, _now()),
            )

    def unanswered(self, include_resolved: bool = False) -> list[dict[str, Any]]:
        with closing(self._connect()) as conn:
            where = "" if include_resolved else "WHERE resolved = 0"
            rows = conn.execute(
                f"SELECT * FROM unanswered {where} ORDER BY created_at DESC LIMIT 200"
            ).fetchall()
        return [dict(r) for r in rows]

    def resolve(self, unanswered_id: str) -> bool:
        with closing(self._connect()) as conn, conn:
            return (
                conn.execute(
                    "UPDATE unanswered SET resolved = 1 WHERE id = ?", (unanswered_id,)
                ).rowcount
                == 1
            )

    # ---------------------------------------------------------------- operator FAQs

    def faqs(self) -> list[FaqEntry]:
        with closing(self._connect()) as conn:
            rows = conn.execute("SELECT * FROM faqs ORDER BY category, question").fetchall()
        return [FaqEntry(r["id"], r["category"], r["question"], r["answer"]) for r in rows]

    def save_faq(self, faq_id: str | None, category: str, question: str, answer: str) -> FaqEntry:
        with closing(self._connect()) as conn, conn:
            if faq_id:
                done = conn.execute(
                    "UPDATE faqs SET category = ?, question = ?, answer = ?, updated_at = ? "
                    "WHERE id = ?",
                    (category, question, answer, _now(), faq_id),
                )
                if done.rowcount != 1:
                    raise KeyError(faq_id)
            else:
                faq_id = str(uuid4())
                conn.execute(
                    "INSERT INTO faqs VALUES (?, ?, ?, ?, ?, ?)",
                    (faq_id, category, question, answer, _now(), _now()),
                )
        return FaqEntry(faq_id, category, question, answer)

    def delete_faq(self, faq_id: str) -> bool:
        with closing(self._connect()) as conn, conn:
            return conn.execute("DELETE FROM faqs WHERE id = ?", (faq_id,)).rowcount == 1

    # ---------------------------------------------------------------- documents

    def documents(self, with_content: bool = False) -> list[dict[str, Any]]:
        columns = "*" if with_content else "id, name, size, created_at"
        with closing(self._connect()) as conn:
            rows = conn.execute(
                f"SELECT {columns} FROM documents ORDER BY created_at DESC"
            ).fetchall()
        return [dict(r) for r in rows]

    def document_list(self) -> list[Document]:
        return [
            Document(d["id"], d["name"], d["content"]) for d in self.documents(with_content=True)
        ]

    def add_document(self, name: str, content: str) -> dict[str, Any]:
        doc_id = str(uuid4())
        with closing(self._connect()) as conn, conn:
            conn.execute(
                "INSERT INTO documents VALUES (?, ?, ?, ?, ?)",
                (doc_id, name, len(content.encode()), content, _now()),
            )
        return {"id": doc_id, "name": name, "size": len(content.encode())}

    def delete_document(self, doc_id: str) -> bool:
        with closing(self._connect()) as conn, conn:
            return conn.execute("DELETE FROM documents WHERE id = ?", (doc_id,)).rowcount == 1

    # ---------------------------------------------------------------- analytics

    def analytics(self, days: int = 14) -> dict[str, Any]:
        since = (datetime.now(UTC) - timedelta(days=days)).isoformat()
        with closing(self._connect()) as conn:
            asked = conn.execute(
                "SELECT text, created_at FROM messages WHERE role = 'user' AND created_at >= ?",
                (since,),
            ).fetchall()
            answers = conn.execute(
                "SELECT mode, latency_ms, helpful FROM messages "
                "WHERE role = 'assistant' AND created_at >= ?",
                (since,),
            ).fetchall()
            open_unanswered = conn.execute(
                "SELECT COUNT(*) FROM unanswered WHERE resolved = 0"
            ).fetchone()[0]
            conversations = conn.execute(
                "SELECT COUNT(*) FROM conversations WHERE updated_at >= ?", (since,)
            ).fetchone()[0]
        per_day = Counter(r["created_at"][:10] for r in asked)
        top = Counter(normalise(r["text"]) for r in asked)
        modes = Counter(r["mode"] for r in answers)
        latencies = [r["latency_ms"] for r in answers if r["latency_ms"]]
        rated = [r["helpful"] for r in answers if r["helpful"] is not None]
        return {
            "days": days,
            "questions": len(asked),
            "conversations": conversations,
            "per_day": [{"day": d, "questions": per_day[d]} for d in sorted(per_day)],
            "top_questions": [{"question": q, "count": n} for q, n in top.most_common(10)],
            "answer_modes": dict(modes),
            "model_calls": modes.get("model", 0),
            "unanswered_open": open_unanswered,
            "median_latency_ms": sorted(latencies)[len(latencies) // 2] if latencies else 0,
            "helpful_rate": round(sum(rated) / len(rated), 2) if rated else None,
        }
