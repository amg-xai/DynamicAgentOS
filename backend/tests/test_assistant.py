"""FAQ assistant: chunking, hybrid retrieval, grounded answers, the API, admin and budget."""

import asyncio
import hashlib
import json
import shutil
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from agentos.adapters.live_limits import LiveRequestLedger, LiveRequestPolicy
from agentos.api.app import create_app
from agentos.assistant.engine import answer, classify, search_query
from agentos.assistant.index import HybridIndex, tokens
from agentos.assistant.knowledge import FaqEntry, faq_chunks, markdown_chunks, project_chunks

ROOT = Path(__file__).resolve().parents[2]


class WordEmbedder:
    """Deterministic stand-in for the embedding model: hashed bag of words."""

    name = "test-words"

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        out = []
        for text in texts:
            vector = [0.0] * 64
            for word in tokens(
                text.replace("Represent this sentence for searching relevant passages:", "")
            ):
                vector[int(hashlib.sha256(word.encode()).hexdigest(), 16) % 64] += 1.0
            out.append(vector)
        return out


def project_index(embedder: Any = None) -> HybridIndex:
    return HybridIndex(project_chunks(ROOT), embedder, None)


def ask(index: HybridIndex, question: str, history: list[dict[str, str]] | None = None, **kw: Any):  # type: ignore[no-untyped-def]
    return asyncio.run(answer(question, history or [], index, **kw))


# ---------------------------------------------------------------- knowledge


def test_markdown_is_split_by_heading_and_keeps_its_source() -> None:
    chunks = markdown_chunks(
        "docs/x.md",
        "# Title\n\nIntro words "
        + "word " * 20
        + "\n\n## Setup\n\nRun `agentos serve` "
        + "now " * 20,
    )
    assert [c.heading for c in chunks] == ["Title", "Setup"]
    assert all(c.source == "docs/x.md" and c.title == "Title" for c in chunks)


def test_project_knowledge_covers_docs_faq_and_roles() -> None:
    chunks = project_chunks(ROOT)
    kinds = {c.kind for c in chunks}
    assert {"doc", "faq", "role"} <= kinds
    hold = next(c for c in chunks if c.source == "faq:hold")
    assert hold.link == "#/help/hold" and "1.5 seconds" in hold.text
    assert not any("docs/reviews" in c.source for c in chunks)  # proposals are not knowledge


# ---------------------------------------------------------------- answering


@pytest.mark.parametrize(
    "question",
    [
        "What does this application do?",
        "Explain the purpose of this platform.",
        "What can I do here?",
    ],
)
def test_the_same_question_asked_different_ways(question: str) -> None:
    result = ask(project_index(), question)
    assert result.mode == "faq" and result.sources[0].id and "multi-agent" in result.text


def test_answers_cite_their_sources_and_refuse_off_topic() -> None:
    index = project_index(WordEmbedder())
    hold = ask(index, "Why does nothing happen when I click Approve?")
    assert hold.mode == "faq" and hold.sources[0].link == "#/help/hold"
    off = ask(index, "Who won the football world cup in 1986?")
    assert off.mode == "unknown" and not off.sources


def test_follow_ups_carry_the_previous_question() -> None:
    history = [{"role": "user", "content": "How do I reset the allowance?"}]
    assert search_query("and for the assistant?", history).startswith(
        "How do I reset the allowance?"
    )
    assert search_query("What is the capital of France", history) == "What is the capital of France"
    assert search_query("What can I do here?", []) == "What can I do in AgentOS?"


def test_intents_offer_actions_but_run_nothing() -> None:
    def route(goal: str) -> tuple[str, str] | None:
        return ("trip", "Trip Planner") if "trip" in goal else None

    assert classify("hello", route)[0] == "greeting"
    intent, action = classify("open approvals", route)
    assert intent == "navigate" and action and action.screen == "approvals"
    intent, action = classify("Plan a weekend trip to Goa", route)
    assert (
        intent == "start"
        and action
        and (action.role, action.goal) == ("trip", "Plan a weekend trip to Goa")
    )
    assert classify("I want to talk to a human", route)[0] == "handoff"
    assert classify("How do I plan a trip?", route)[0] == "question"  # a question, not a task


def test_model_answers_must_cite_retrieved_passages() -> None:
    index = project_index()

    async def cites(question: str, history: Any, context: list[dict[str, str]]) -> dict[str, Any]:
        return {"found": True, "answer": "Grounded answer.", "sources": [context[0]["id"]]}

    async def invents(question: str, history: Any, context: Any) -> dict[str, Any]:
        return {"found": True, "answer": "Made up.", "sources": ["not-a-passage"]}

    async def fails(question: str, history: Any, context: Any) -> dict[str, Any]:
        raise RuntimeError("Provider rate limit reached")

    question = "How does the Trip Planner schedule a day?"
    good = ask(index, question, writer=cites)
    assert good.mode == "model" and good.text == "Grounded answer." and good.sources
    bad = ask(index, question, writer=invents)
    assert bad.mode == "extractive" and "cited no retrieved source" in bad.note
    down = ask(index, question, writer=fails)
    assert down.mode == "extractive" and "rate limit" in down.note


def test_operator_faqs_become_knowledge() -> None:
    chunks = project_chunks(ROOT) + faq_chunks(
        [FaqEntry("f1", "Campus", "Who runs this build?", "The BRB 90 team.")]
    )
    result = ask(HybridIndex(chunks, None, None), "Who runs this build?")
    assert result.text == "The BRB 90 team."
    assert result.sources[0].label == "FAQ · Campus · Who runs this build?"


# ---------------------------------------------------------------- budget


def test_the_assistant_budget_is_separate(tmp_path: Path) -> None:
    expires = datetime.now(UTC) + timedelta(days=1)

    def policy(**budgets: int) -> LiveRequestPolicy:
        return LiveRequestPolicy(
            session_id="s1",
            endpoint="https://api.groq.com/openai/v1",
            model="m",
            expires_at=expires,
            max_requests=26,
            max_output_tokens=1024,
            max_request_bytes=10_000,
            provider_spend_control_confirmed=True,
            spend_control_reference="free plan",
            **budgets,
        )

    roles = policy(developer_requests=9, creator_requests=8, student_requests=9)
    help_only = policy(help_requests=2)
    LiveRequestLedger.initialize(tmp_path / "help.sqlite", help_only)
    ledger = LiveRequestLedger(tmp_path / "help.sqlite", help_only)
    ledger.validate(help=True)
    with pytest.raises(ValueError):
        ledger.reserve("developer")  # the assistant's policy never pays for a role
    ledger.reserve("help")
    ledger.reserve("help")
    assert ledger.used("help") == 2
    with pytest.raises(ValueError):
        ledger.validate(help=True)  # used up
    # A role policy without a help share fingerprints exactly as before the field existed,
    # so ledgers created earlier stay valid.
    before = hashlib.sha256(
        roles.model_dump_json(
            exclude={"memory_requests", "help_requests", "mail_requests"}
        ).encode()
    ).hexdigest()
    assert roles.fingerprint() == before


# ---------------------------------------------------------------- API


def with_docs(root: Path) -> Path:
    """The demo copy plus the documentation the assistant answers from."""
    shutil.copytree(ROOT / "docs", root / "docs", ignore=shutil.ignore_patterns("reviews"))
    shutil.copy(ROOT / "README.md", root / "README.md")
    return root


@pytest.fixture
def api(demo_root: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("AGENTOS_ASSISTANT_EMBEDDINGS", "0")
    return TestClient(create_app(demo_root=with_docs(demo_root)), raise_server_exceptions=False)


def stream(
    api: TestClient, message: str, conversation: str | None = None
) -> tuple[list[str], dict[str, Any], str]:
    response = api.post(
        "/assistant/ask", json={"message": message, "conversation_id": conversation}
    )
    assert response.status_code == 200 and response.headers["content-type"].startswith(
        "text/event-stream"
    )
    blocks = [b for b in response.text.split("\n\n") if b.strip()]
    kinds = [b.split("\n")[0].removeprefix("event: ") for b in blocks]
    data = [json.loads(b.split("data: ", 1)[1]) for b in blocks]
    text = "".join(d["text"] for k, d in zip(kinds, data, strict=True) if k == "token")
    return kinds, data[-1], text


def test_ask_streams_a_grounded_answer(api: TestClient) -> None:
    status = api.get("/assistant/status").json()
    assert (
        status["mode"] == "demo"
        and not status["model"]["ready"]
        and status["index"]["chunks"] > 100
    )
    kinds, done, text = stream(api, "Why does nothing happen when I click Approve?")
    assert kinds[0] == "status" and "token" in kinds and kinds[-1] == "done"
    assert (
        done["mode"] == "faq"
        and text == done["text"]
        and done["sources"][0]["link"] == "#/help/hold"
    )
    # The conversation is kept and continues.
    kinds, follow, _ = stream(api, "Who won the 1986 world cup?", done["conversation_id"])
    assert follow["conversation_id"] == done["conversation_id"] and follow["mode"] == "unknown"
    assert [u["question"] for u in api.get("/assistant/unanswered").json()] == [
        "Who won the 1986 world cup?"
    ]
    assert api.post(
        "/assistant/feedback", json={"message_id": done["message_id"], "helpful": True}
    ).json() == {"ok": True}
    stats = api.get("/assistant/analytics").json()
    assert (
        stats["questions"] == 2
        and stats["answer_modes"] == {"faq": 1, "unknown": 1}
        and stats["helpful_rate"] == 1.0
    )


def test_admin_edits_knowledge_and_validates_uploads(api: TestClient) -> None:
    created = api.post(
        "/assistant/faqs",
        json={
            "category": "Campus",
            "question": "Who runs this AgentOS build?",
            "answer": "The BRB 90 project team.",
        },
    )
    assert created.status_code == 201
    _, done, _ = stream(api, "Who runs this AgentOS build?")
    assert done["text"] == "The BRB 90 project team."
    assert (
        api.post("/assistant/documents", json={"name": "tool.exe", "content": "x"}).status_code
        == 415
    )
    doc = api.post(
        "/assistant/documents",
        json={
            "name": "campus.md",
            "content": "# Lab hours\n\nThe AgentOS lab is open from nine to five on weekdays "
            "for every student team.",
        },
    )
    assert doc.status_code == 201
    _, done, _ = stream(api, "When is the AgentOS lab open?")
    assert "nine to five" in done["text"]
    assert (
        api.request("DELETE", f"/assistant/faqs/{created.json()['id']}", json={}).status_code == 204
    )
    assert (
        api.request("DELETE", f"/assistant/documents/{doc.json()['id']}", json={}).status_code
        == 204
    )


def test_viewers_can_ask_but_not_administer(
    demo_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGENTOS_ASSISTANT_EMBEDDINGS", "0")
    monkeypatch.setenv("AGENTOS_USER_ROLE", "viewer")
    viewer = TestClient(create_app(demo_root=with_docs(demo_root)), raise_server_exceptions=False)
    assert viewer.get("/assistant/status").json()["can_admin"] is False
    assert stream(viewer, "What is AgentOS?")[1]["mode"] == "faq"
    assert (
        viewer.post(
            "/assistant/faqs", json={"question": "Q goes here?", "answer": "An answer."}
        ).status_code
        == 403
    )
    assert viewer.get("/assistant/analytics").status_code == 403


def test_questions_are_rate_limited_and_bounded(api: TestClient) -> None:
    assert api.post("/assistant/ask", json={"message": "x" * 1001}).status_code == 422
    codes = [api.post("/assistant/ask", json={"message": "hello"}).status_code for _ in range(21)]
    assert codes[:20] == [200] * 20 and codes[20] == 429


# ---------------------------------------------------------------- speech (ElevenLabs)


def test_speech_sends_clean_text_with_the_key_only_in_a_header(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx

    from agentos.assistant.speech import DEFAULT_VOICE, SpeechUnavailable, speakable, synthesize

    seen: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=b"ID3-audio")

    monkeypatch.setenv("ELEVENLABS_API_KEY", "sk-test")
    monkeypatch.delenv("ELEVENLABS_VOICE_ID", raising=False)
    audio = asyncio.run(
        synthesize(
            "Run `agentos serve` from **here**: https://x.example/a",
            transport=httpx.MockTransport(handle),
        )
    )
    assert audio == b"ID3-audio"
    sent = seen[0]
    assert sent.url.path.endswith(f"/text-to-speech/{DEFAULT_VOICE}")
    assert sent.headers["xi-api-key"] == "sk-test" and b"sk-test" not in sent.content
    assert json.loads(sent.content)["text"] == "Run agentos serve from here: the link"
    assert speakable("word " * 400).endswith("word") and len(speakable("word " * 400)) <= 1200

    def refuse(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401)

    with pytest.raises(SpeechUnavailable, match="rejected the API key"):
        asyncio.run(synthesize("hi", transport=httpx.MockTransport(refuse)))
    monkeypatch.delenv("ELEVENLABS_API_KEY")
    with pytest.raises(SpeechUnavailable, match="No ELEVENLABS_API_KEY"):
        asyncio.run(synthesize("hi"))


def test_demo_mode_never_sends_speech_out(api: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ELEVENLABS_API_KEY", "sk-test")
    assert api.get("/assistant/status").json()["voice"]["provider"] == "browser"
    response = api.post("/assistant/speak", json={"text": "Hello"})
    assert response.status_code == 409 and "browser" in response.json()["detail"]


def glb(path: Path, asset: dict[str, Any]) -> Path:
    import struct

    text = json.dumps({"asset": asset}).encode()
    text += b" " * (-len(text) % 4)
    path.write_bytes(
        struct.pack("<4sII", b"glTF", 2, 20 + len(text))
        + struct.pack("<II", len(text), 0x4E4F534A)
        + text
    )
    return path


def test_a_custom_avatar_is_served_with_its_credits(
    api: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from agentos.assistant.avatar import avatar_info, avatar_path

    assert api.get("/assistant/avatar-model").status_code in {200, 404}
    extras = {
        "title": "Suit",
        "author": "Jo Maker",
        "license": "CC-BY-4.0",
        "source": "https://example.com/suit",
    }
    model = glb(tmp_path / "suit.glb", {"version": "2.0", "extras": extras})
    monkeypatch.setenv("AGENTOS_ASSISTANT_AVATAR", str(model))
    assert avatar_path(tmp_path) == model.resolve()
    assert avatar_info(model) == {"file": "suit.glb", "size": model.stat().st_size, **extras}
    assert api.get("/assistant/status").json()["avatar"]["license"] == "CC-BY-4.0"
    response = api.get("/assistant/avatar-model")
    assert response.status_code == 200 and response.content == model.read_bytes()
    # Not a .glb, or not a glTF file: no avatar, and the built-in one is shown.
    other = tmp_path / "suit.txt"
    other.write_text("x")
    monkeypatch.setenv("AGENTOS_ASSISTANT_AVATAR", str(other))
    assert avatar_path(tmp_path) is None
    assert api.get("/assistant/avatar-model").status_code == 404
    assert api.get("/assistant/status").json()["avatar"] is None
    bare = avatar_info(glb(tmp_path / "bare.glb", {}))
    assert bare is not None and bare["title"] == "bare" and bare["license"] == ""
    (tmp_path / "junk.glb").write_bytes(b"not a model")
    assert avatar_info(tmp_path / "junk.glb") is None
