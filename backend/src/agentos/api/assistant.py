"""FAQ assistant endpoints: ask (streamed), status, feedback, handoff, and operator admin.

Anyone using Mission Control may ask (viewers too: answers only read documentation). FAQ
editing, documents, rebuilds, conversations and analytics need the operator role.
"""

import json
import re
import time
from collections import defaultdict, deque
from collections.abc import AsyncIterator, Callable
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import Field

from agentos.assistant.avatar import avatar_info, avatar_path
from agentos.assistant.engine import answer
from agentos.assistant.model import assistant_settings, budget, make_writer
from agentos.assistant.service import AssistantService
from agentos.assistant.speech import SpeechUnavailable, configured, synthesize
from agentos.domain.base import Definition
from agentos.domain.governance import UserRole, require_operator

RATE = 20  # questions per minute per client
MAX_DOCUMENT = 5 * 1024 * 1024
TEXT_TYPES = (".md", ".markdown", ".txt")


class AskRequest(Definition):
    message: str = Field(min_length=1, max_length=1000)
    conversation_id: str | None = Field(default=None, max_length=64)


class FeedbackRequest(Definition):
    message_id: str = Field(min_length=1, max_length=64)
    helpful: bool


class SpeakRequest(Definition):
    text: str = Field(min_length=1, max_length=4000)


class HandoffRequest(Definition):
    conversation_id: str = Field(min_length=1, max_length=64)


class FaqRequest(Definition):
    category: str = Field(default="General", max_length=60)
    question: str = Field(min_length=5, max_length=300)
    answer: str = Field(min_length=5, max_length=4000)


class DocumentRequest(Definition):
    name: str = Field(min_length=1, max_length=120)
    content: str = Field(min_length=1, max_length=MAX_DOCUMENT)


class RateLimiter:
    def __init__(self, per_minute: int) -> None:
        self.per_minute = per_minute
        self.calls: dict[str, deque[float]] = defaultdict(deque)

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        window = self.calls[key]
        while window and now - window[0] > 60:
            window.popleft()
        if len(window) >= self.per_minute:
            return False
        window.append(now)
        return True


def _event(kind: str, data: dict[str, Any]) -> str:
    return f"event: {kind}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def assistant_router(
    *,
    role: UserRole,
    service: AssistantService,
    demo: bool,
    route: Callable[[str], tuple[str, str] | None],
    notify: Callable[[str, str], object],
) -> APIRouter:
    router = APIRouter()
    limiter = RateLimiter(RATE)
    voice_limiter = RateLimiter(12)

    def voice_state() -> dict[str, str]:
        if demo:
            return {
                "provider": "browser",
                "reason": "Offline demo: the browser's own voice (nothing leaves this computer).",
            }
        if configured():
            return {"provider": "elevenlabs", "reason": ""}
        return {
            "provider": "browser",
            "reason": "No ELEVENLABS_API_KEY in .env: the browser's own voice.",
        }

    settings = None if demo else assistant_settings(service.root)

    def model_state() -> dict[str, Any]:
        if demo:
            return {
                "ready": False,
                "reason": "Offline demo: answers come straight from the documentation, "
                "no AI model.",
                "left": 0,
                "total": 0,
            }
        return budget(settings)

    @router.get("/assistant/status")
    def status() -> dict[str, Any]:
        service.index()  # starts the build on first use
        return {
            "mode": "demo" if demo else "live",
            "model": model_state(),
            "index": service.status(),
            "can_admin": role != UserRole.VIEWER,
            "voice": voice_state(),
            "avatar": avatar_info(avatar_path(service.root)),
        }

    @router.get("/assistant/suggestions")
    def suggestions() -> list[str]:
        index = service.index()
        top = [q["question"] for q in service.store.analytics(30)["top_questions"][:3]]
        faqs = [c.heading for c in index.chunks if c.kind == "faq"]
        picks = [
            "What is AgentOS, and what are the 9 roles for?",
            "Why does nothing happen when I click Approve?",
            "Why are my study sessions not on my calendar?",
        ]
        return list(dict.fromkeys([p for p in picks if p in faqs] + faqs[:2] + top))[:5]

    @router.post("/assistant/ask")
    async def ask(body: AskRequest, request: Request) -> StreamingResponse:
        client = request.client.host if request.client else "local"
        if not limiter.allow(f"{client}:{body.conversation_id or ''}") or not limiter.allow(
            client + ":all"
        ):
            raise HTTPException(429, "Too many questions in a minute; wait a moment and ask again.")
        message = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", " ", body.message).strip()
        if not message:
            raise HTTPException(422, "Ask a question")
        conversation = service.store.conversation(body.conversation_id, message)
        history = [
            {"role": m["role"], "content": m["text"]}
            for m in service.store.messages(conversation)[-6:]
        ]
        service.store.add_message(conversation, "user", message)
        state = model_state()
        writer = make_writer(settings) if settings is not None and state["ready"] else None

        async def stream() -> AsyncIterator[str]:
            started = time.monotonic()
            yield _event("status", {"state": "thinking", "conversation_id": conversation})
            try:
                result = await answer(
                    message,
                    history,
                    service.index(),
                    router=route,
                    writer=writer,
                    writer_unavailable=state["reason"],
                )
            except Exception as exc:  # never leave the client hanging
                yield _event(
                    "error", {"message": f"The assistant failed: {str(exc)[:200]}. Try again."}
                )
                return
            latency = int((time.monotonic() - started) * 1000)
            payload = result.as_dict()
            yield _event("status", {"state": "answering", "mode": result.mode})
            # The full answer is ready; it is sent in short pieces so the reply reads as it arrives.
            words = result.text.split(" ")
            for i in range(0, len(words), 6):
                yield _event(
                    "token",
                    {"text": " ".join(words[i : i + 6]) + (" " if i + 6 < len(words) else "")},
                )
            message_id = service.store.add_message(
                conversation,
                "assistant",
                result.text,
                mode=result.mode,
                intent=result.intent,
                sources=payload["sources"],
                latency_ms=latency,
            )
            if result.mode == "unknown":
                service.store.add_unanswered(message, conversation)
            yield _event(
                "done",
                payload
                | {
                    "conversation_id": conversation,
                    "message_id": message_id,
                    "latency_ms": latency,
                },
            )

        return StreamingResponse(
            stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"}
        )

    @router.get("/assistant/avatar-model")
    def avatar_model() -> FileResponse:
        """The custom avatar model (.glb), if one is configured; 404 otherwise."""
        path = avatar_path(service.root)
        if path is None:
            raise HTTPException(404, "No custom avatar model")
        return FileResponse(
            path, media_type="model/gltf-binary", headers={"Cache-Control": "private, max-age=3600"}
        )

    @router.post("/assistant/speak")
    async def speak(body: SpeakRequest, request: Request) -> Response:
        """The answer read aloud by ElevenLabs (audio/mpeg). 409: use the browser voice."""
        state = voice_state()
        if state["provider"] != "elevenlabs":
            raise HTTPException(409, state["reason"])
        client = request.client.host if request.client else "local"
        if not voice_limiter.allow(client):
            raise HTTPException(429, "Too many spoken answers in a minute.")
        try:
            audio = await synthesize(body.text)
        except SpeechUnavailable as exc:
            raise HTTPException(502, str(exc)) from None
        return Response(audio, media_type="audio/mpeg", headers={"Cache-Control": "no-store"})

    @router.post("/assistant/feedback")
    def feedback(body: FeedbackRequest) -> dict[str, bool]:
        if not service.store.feedback(body.message_id, body.helpful):
            raise HTTPException(404, "No such answer")
        return {"ok": True}

    @router.post("/assistant/handoff")
    def handoff(body: HandoffRequest) -> dict[str, bool]:
        messages = service.store.messages(body.conversation_id)
        if not messages:
            raise HTTPException(404, "No such conversation")
        transcript = "\n".join(
            f"{'You' if m['role'] == 'user' else 'Assistant'}: {m['text'][:300]}"
            for m in messages[-8:]
        )
        notify("Help request from the FAQ assistant", transcript)
        return {"ok": True}

    # ---------------------------------------------------------------- operator admin

    @router.get("/assistant/faqs")
    def list_faqs() -> list[dict[str, str]]:
        return [f.__dict__ for f in service.store.faqs()]

    @router.post("/assistant/faqs", status_code=201)
    async def add_faq(body: FaqRequest) -> dict[str, Any]:
        require_operator(role)
        saved = service.store.save_faq(None, body.category, body.question, body.answer)
        await service.rebuild()
        return saved.__dict__

    @router.put("/assistant/faqs/{faq_id}")
    async def edit_faq(faq_id: str, body: FaqRequest) -> dict[str, Any]:
        require_operator(role)
        try:
            saved = service.store.save_faq(faq_id, body.category, body.question, body.answer)
        except KeyError:
            raise HTTPException(404, "No such FAQ") from None
        await service.rebuild()
        return saved.__dict__

    @router.delete("/assistant/faqs/{faq_id}", status_code=204)
    async def delete_faq(faq_id: str) -> None:
        require_operator(role)
        if not service.store.delete_faq(faq_id):
            raise HTTPException(404, "No such FAQ")
        await service.rebuild()

    @router.get("/assistant/documents")
    def list_documents() -> list[dict[str, Any]]:
        require_operator(role)
        return service.store.documents()

    @router.post("/assistant/documents", status_code=201)
    async def add_document(body: DocumentRequest) -> dict[str, Any]:
        require_operator(role)
        name = re.sub(r"[^\w .()-]", "_", body.name).strip() or "document.md"
        if not name.lower().endswith(TEXT_TYPES):
            raise HTTPException(415, "Upload Markdown (.md) or text (.txt) documents")
        if len(body.content.encode()) > MAX_DOCUMENT or "\x00" in body.content:
            raise HTTPException(413, "Documents must be text and at most 5 MB")
        saved = service.store.add_document(name, body.content)
        await service.rebuild()
        return saved

    @router.delete("/assistant/documents/{doc_id}", status_code=204)
    async def delete_document(doc_id: str) -> None:
        require_operator(role)
        if not service.store.delete_document(doc_id):
            raise HTTPException(404, "No such document")
        await service.rebuild()

    @router.post("/assistant/index/rebuild")
    async def rebuild() -> dict[str, Any]:
        require_operator(role)
        return await service.rebuild()

    @router.get("/assistant/conversations")
    def conversations() -> list[dict[str, Any]]:
        require_operator(role)
        return service.store.conversations()

    @router.get("/assistant/conversations/{conversation_id}")
    def conversation(conversation_id: str) -> list[dict[str, Any]]:
        require_operator(role)
        return service.store.messages(conversation_id)

    @router.get("/assistant/unanswered")
    def unanswered() -> list[dict[str, Any]]:
        require_operator(role)
        return service.store.unanswered()

    @router.post("/assistant/unanswered/{item_id}/resolve")
    def resolve(item_id: str) -> dict[str, bool]:
        require_operator(role)
        if not service.store.resolve(item_id):
            raise HTTPException(404, "No such question")
        return {"ok": True}

    @router.get("/assistant/analytics")
    def analytics(days: int = 14) -> dict[str, Any]:
        require_operator(role)
        return service.store.analytics(max(1, min(days, 90)))

    return router
