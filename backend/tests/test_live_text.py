"""Live model text: streamed to the UI while generating, never used as a result."""

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from agentos.adapters.manifests import load_registry
from agentos.adapters.ollama import OllamaExecutor
from agentos.adapters.provider import ModelSettings, ProviderFailure
from agentos.api.stream import mission_stream
from agentos.domain.agents import ExecutionContext
from agentos.domain.missions import MissionStatus
from agentos.services import live_text
from agentos.services.live_text import HUB, LiveText

REGISTRY = load_registry(Path(__file__).resolve().parents[2] / "packages")


def test_deltas_send_only_new_text_and_state_changes() -> None:
    hub = LiveText()
    hub.open("m", "notes", "student_notes")
    seen: dict[str, tuple[int, str]] = {}
    hub.append("m", "notes", "Hello ")
    assert hub.deltas("m", seen) == [
        {"task_id": "notes", "agent_id": "student_notes", "offset": 0, "delta": "Hello ",
         "state": "streaming"}
    ]  # fmt: skip
    assert hub.deltas("m", seen) == []
    hub.append("m", "notes", "world")
    hub.close("m", "notes", ok=True)
    (change,) = hub.deltas("m", seen)
    assert change["offset"] == 6 and change["delta"] == "world" and change["state"] == "done"
    hub.append("m", "notes", "ignored after close")
    assert hub.deltas("m", seen) == []


def test_long_text_is_trimmed_from_the_front(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(live_text, "MAX_CHARS", 10)
    hub = LiveText()
    hub.open("m", "t", "a")
    hub.append("m", "t", "0123456789ABCDE")
    (change,) = hub.deltas("m", {})
    assert change["offset"] == 5 and change["delta"] == "56789ABCDE"


def ollama(lines: list[dict[str, Any]], seen: list[dict[str, Any]]) -> OllamaExecutor:
    def handle(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/api/status":
            return httpx.Response(200, json={"cloud": {"disabled": True}})
        if path == "/api/tags":
            model = {"name": "qwen3:8b", "size": 1, "digest": "a" * 64}
            return httpx.Response(200, json={"models": [model]})
        if path == "/api/show":
            return httpx.Response(
                200, json={"capabilities": ["completion"], "model_info": {"x": 1}}
            )
        seen.append(json.loads(request.content))
        return httpx.Response(200, content="\n".join(json.dumps(x) for x in lines).encode())

    settings = ModelSettings(provider="ollama", model="qwen3:8b", base_url="http://127.0.0.1:11434")
    return OllamaExecutor(settings, transport=httpx.MockTransport(handle))


def chunks(text: str, *, reason: str = "stop") -> list[dict[str, Any]]:
    parts = [text[i : i + 5] for i in range(0, len(text), 5)]
    body = [{"model": "qwen3:8b", "message": {"role": "assistant", "content": p}, "done": False}
            for p in parts]  # fmt: skip
    return [*body, {"model": "qwen3:8b", "message": {"role": "assistant", "content": ""},
                    "done": True, "done_reason": reason}]  # fmt: skip


def context(task: str) -> ExecutionContext:
    return ExecutionContext(workspace_id="local", mission_id="live-m", task_id=task)


def test_a_running_task_streams_and_still_returns_the_validated_result() -> None:
    notes = REGISTRY.agent("student_notes")
    seen: list[dict[str, Any]] = []
    text = json.dumps({"notes": "A stack is last in, first out."})
    result = asyncio.run(ollama(chunks(text), seen).execute(notes, {"goal": "g"}, context("n1")))
    assert result.outputs == {"notes": "A stack is last in, first out."}
    assert seen[0]["stream"] is True
    (stream,) = [s for s in HUB.snapshot("live-m") if s.task_id == "n1"]
    assert stream.text == text and stream.state == "done"


def test_a_cut_off_stream_is_rejected_and_never_used() -> None:
    notes = REGISTRY.agent("student_notes")
    text = json.dumps({"notes": "half"})[:-3]
    with pytest.raises(ProviderFailure):
        asyncio.run(
            ollama(chunks(text, reason="length"), []).execute(notes, {"goal": "g"}, context("n2"))
        )
    (stream,) = [s for s in HUB.snapshot("live-m") if s.task_id == "n2"]
    assert stream.state == "rejected" and stream.text == text


def test_planning_calls_do_not_stream() -> None:
    seen: list[dict[str, Any]] = []
    executor = ollama(chunks(json.dumps({"notes": "x"})), seen)
    body = executor.request_body(REGISTRY.agent("student_notes"), {"goal": "g"}, 256)
    assert body["stream"] is False


def test_the_mission_stream_carries_live_text_without_ids() -> None:
    hub = LiveText()
    hub.open("m", "t", "a")
    hub.append("m", "t", "partial")

    async def no_events(cursor: int, limit: int) -> list[Any]:
        return []

    async def settled() -> tuple[MissionStatus, bool]:
        return MissionStatus.WAITING_APPROVAL, False

    async def connected() -> bool:
        return False

    async def collect() -> list[str]:
        return [
            chunk
            async for chunk in mission_stream(
                after=0,
                load_events=no_events,
                load_state=settled,
                disconnected=connected,
                load_live=lambda seen: hub.deltas("m", seen),
            )
        ]

    out = asyncio.run(collect())
    live = [c for c in out if c.startswith("event: live_text")]
    assert len(live) == 1 and '"delta": "partial"' in live[0] and "id:" not in live[0]
    assert out[-1].startswith("event: end")
