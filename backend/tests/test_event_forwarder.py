"""Opt-in forwarding of mission progress to your own webhook (e.g. n8n): metadata only, signed."""

import asyncio
import hashlib
import hmac
import json
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest

from agentos.domain.missions import Mission, MissionEvent, Task, TaskStatus
from agentos.services.event_forwarder import forward_forever, payload, webhook_url

T0 = datetime(2026, 11, 27, 10, 0, tzinfo=UTC)
MISSION = Mission(
    id="m1",
    goal="Triage my inbox",
    role_id="mail",
    workspace_id="local",
    tasks=(
        Task(
            id="draft",
            title="Draft replies",
            agent_id="mail_draft",
            dependencies=(),
            status=TaskStatus.WAITING_APPROVAL,
            outputs={"drafts": [{"body": "PRIVATE TEXT"}]},
        ),
    ),  # fmt: skip
    version=3,
    created_at=T0,
    updated_at=T0,
)


def ev(seq: int, action: str, **details: Any) -> MissionEvent:
    return MissionEvent(sequence=seq, mission_id="m1", timestamp=T0, actor="agent", action=action,
                        task_id="draft", details=details)  # fmt: skip


def test_only_progress_is_forwarded_and_never_content() -> None:
    message = payload(
        ev(7, "task_state_changed", to="WAITING_APPROVAL"), MISSION, "http://127.0.0.1:8000"
    )
    assert message is not None and message["event"] == "task.waiting_for_you"
    assert message["task"] == "Draft replies" and message["role"] == "mail"
    assert message["link"].endswith("#/missions/m1")
    assert "PRIVATE TEXT" not in json.dumps(message)
    assert payload(ev(8, "tool_started", tool_id="gmail_read"), MISSION, "x") is None
    assert payload(ev(9, "task_state_changed", to="PENDING"), MISSION, "x") is None


@pytest.mark.parametrize(
    ("url", "ok"),
    [
        ("https://n8n.example.com/webhook/abc", True),
        ("http://localhost:5678/webhook/abc", True),
        ("http://n8n.example.com/webhook/abc", False),  # plain http off this computer
        ("https://user:pw@n8n.example.com/webhook", False),
        ("", False),
    ],
)
def test_webhook_url_must_be_https_or_local(
    monkeypatch: pytest.MonkeyPatch, url: str, ok: bool
) -> None:
    monkeypatch.setenv("AGENTOS_EVENTS_WEBHOOK_URL", url)
    assert (webhook_url() is not None) is ok


def test_forwarding_signs_retries_and_moves_on() -> None:
    received: list[httpx.Request] = []
    attempts = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        attempts["n"] += 1
        if attempts["n"] == 1:
            return httpx.Response(503)  # first try fails, the retry succeeds
        received.append(request)
        return httpx.Response(200)

    events = [
        ev(1, "task_state_changed", to="RUNNING"),
        ev(2, "tool_started"),
        ev(3, "approval_requested"),
    ]
    served = {"done": False}

    async def load_since(after: int, limit: int) -> list[MissionEvent]:
        if served["done"]:
            return []
        served["done"] = True
        return [e for e in events if e.sequence > after]

    async def load_mission(mission_id: str) -> Mission | None:
        return MISSION

    async def no_sleep(_: float) -> None:
        return None

    asyncio.run(
        forward_forever(
            url="https://hooks.test/agentos",
            load_since=load_since,
            load_mission=load_mission,
            start_after=0,
            app_url="http://127.0.0.1:8000",
            secret="s3cret",
            transport=httpx.MockTransport(handler),
            sleep=no_sleep,
            clock=lambda: 1_700_000_000.0,
            stop_after_idle_polls=1,
        )
    )
    assert [json.loads(r.content)["event"] for r in received] == [
        "task.started",
        "approval.requested",
    ]
    request = received[0]
    expected = hmac.new(b"s3cret", b"1700000000." + request.content, hashlib.sha256).hexdigest()
    assert request.headers["x-agentos-signature"] == f"sha256={expected}"
    assert request.headers["x-agentos-timestamp"] == "1700000000"
