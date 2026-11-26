"""MCP server: thin over the real API, two role gates, digest-bound confirmed decisions."""

import asyncio
import re
from pathlib import Path
from typing import Any

import httpx
import pytest
from test_autonomy_api import stage_action

from agentos.adapters.demo import DEMO_GOAL
from agentos.api.app import create_app
from agentos.domain.governance import PermissionDenied, UserRole
from agentos.mcp_server import AgentOSError, AgentOSTools, build_server, redact


def tools(root: Path, role: UserRole = UserRole.OPERATOR) -> tuple[AgentOSTools, Any]:
    app = create_app(demo_root=root)
    transport = httpx.ASGITransport(app=app)
    return AgentOSTools("http://127.0.0.1:8000", role=role, transport=transport), app


ABSOLUTE = re.compile(r"(?:\b[A-Za-z]:[\\/]|/(?:home|Users)/)")


def strings(value: Any) -> list[str]:
    if isinstance(value, dict):
        return [s for item in value.values() for s in strings(item)]
    if isinstance(value, list):
        return [s for item in value for s in strings(item)]
    return [value] if isinstance(value, str) else []


def run(coro: Any) -> Any:
    return asyncio.run(coro)


def test_exposes_exactly_the_documented_tools() -> None:
    server = build_server(AgentOSTools("http://127.0.0.1:1", role=UserRole.VIEWER))
    names = {tool.name for tool in run(server.list_tools())}
    assert names == {
        "create_mission",
        "list_missions",
        "get_mission_status",
        "run_mission",
        "list_pending_approvals",
        "get_approval_evidence",
        "approve_action",
        "reject_action",
    }


def test_default_role_is_read_only(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AGENTOS_MCP_ROLE", raising=False)
    assert AgentOSTools("http://127.0.0.1:1").role == UserRole.VIEWER


def test_viewer_can_read_but_not_write(demo_root: Path) -> None:
    impl, _ = tools(demo_root, UserRole.VIEWER)
    assert run(impl.list_missions()) == []
    assert run(impl.list_pending_approvals()) == []
    for call in (
        impl.create_mission(DEMO_GOAL, "developer"),
        impl.run_mission("m"),
        impl.approve_action("review:x", "0" * 64, confirm=True),
        impl.reject_action("action:x", "0" * 64, confirm=True),
    ):
        with pytest.raises(PermissionDenied):
            run(call)


def test_review_journey_is_digest_bound_and_audited_as_mcp(demo_root: Path) -> None:
    impl, _ = tools(demo_root)
    mission = run(impl.create_mission(DEMO_GOAL, "developer"))
    assert run(impl.run_mission(mission["id"]))["status"] == "WAITING_APPROVAL"
    (pending,) = run(impl.list_pending_approvals())
    assert pending["id"].startswith("review:")
    evidence = run(impl.get_approval_evidence(pending["id"]))
    assert {a["name"] for a in evidence["artifacts"]} >= {"tested.diff", "test-report.txt"}
    assert not any(ABSOLUTE.search(text) for text in strings(evidence))
    with pytest.raises(AgentOSError, match="confirm=true"):
        run(impl.approve_action(pending["id"], evidence["payload_digest"]))
    with pytest.raises(AgentOSError, match="409"):
        run(impl.approve_action(pending["id"], "a" * 64, confirm=True))
    done = run(impl.approve_action(pending["id"], evidence["payload_digest"], confirm=True))
    assert done["mission_status"] == "COMPLETED"
    events = run(impl._call("GET", f"/missions/{mission['id']}/events"))
    decision = next(e for e in events if e["action"] == "approval_decided")
    assert decision["actor"] == "mcp"


def test_server_role_still_applies(demo_root: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTOS_USER_ROLE", "viewer")
    impl, _ = tools(demo_root, UserRole.OPERATOR)
    with pytest.raises(AgentOSError, match="403"):
        run(impl.create_mission(DEMO_GOAL, "developer"))


def test_external_action_via_mcp(demo_root: Path) -> None:
    from fastapi.testclient import TestClient

    impl, app = tools(demo_root)
    action = stage_action(TestClient(app))
    pending = run(impl.list_pending_approvals())
    assert [p["id"] for p in pending] == [f"action:{action.id}"]
    evidence = run(impl.get_approval_evidence(f"action:{action.id}"))
    assert evidence["inputs"] == {"title": "Hi", "body": "Reminder"}
    rejected = run(
        impl.reject_action(f"action:{action.id}", evidence["payload_digest"], confirm=True)
    )
    assert rejected["status"] == "DENIED"
    with pytest.raises(AgentOSError, match="409"):
        run(impl.approve_action(f"action:{action.id}", evidence["payload_digest"], confirm=True))


def test_unreachable_server_is_a_clean_error() -> None:
    impl = AgentOSTools("http://127.0.0.1:9", role=UserRole.VIEWER)
    with pytest.raises(AgentOSError, match="not reachable"):
        run(impl.list_missions())
    result = run(build_server(impl).call_tool("list_missions", {}))
    assert "not reachable" in str(result)


def test_redaction() -> None:
    data = {
        "report": r"failed at C:\Users\me\repo\calc.py and /home/me/x.py",
        "api_key": "sk-live",
        "keywords": ["fine"],
        "max_tokens": 5,
    }
    clean = redact(data)
    assert "Users" not in clean["report"] and "/home/" not in clean["report"]
    assert clean["api_key"] == "<redacted>" and clean["keywords"] == ["fine"]
