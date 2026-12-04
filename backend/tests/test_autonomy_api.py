"""HTTP surface: routing, action inbox, preferences, webhooks and integration health."""

import hashlib
import hmac
import json
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from agentos.api.app import create_app
from agentos.domain.autonomy import ActionApproval, StandingMission, action_payload
from agentos.domain.governance import UserRole, payload_digest
from agentos.domain.missions import MissionStatus


def client(root: Path) -> TestClient:
    return TestClient(create_app(demo_root=root), raise_server_exceptions=False)


def test_route_goal(demo_root: Path) -> None:
    api = client(demo_root)
    decision = api.post("/route", json={"goal": "Make a quiz from my chapter notes"}).json()
    assert decision["role_id"] == "student"
    assert api.post("/route", json={"goal": "Fix the failing test"}).json()["role_id"] == (
        "developer"
    )
    rejected = api.post("/route", json={"goal": "Tell me a joke"})
    assert rejected.status_code == 422 and "Unsupported goal" in rejected.json()["detail"]
    groceries = api.post("/route", json={"goal": "Order milk, eggs and bread"}).json()
    assert groceries["role_id"] == "food" and groceries["intent"] == "Buying groceries"


def test_tools_expose_tiers(demo_root: Path) -> None:
    tools = {t["id"]: t for t in client(demo_root).get("/autonomy/tools").json()}
    assert tools["web_research"]["tier"] == "auto"
    assert tools["notify"]["tier"] == "auto_notify"
    assert tools["notify_external"]["tier"] == "approval"


def test_integration_health_is_offline_in_demo(demo_root: Path) -> None:
    health = client(demo_root).get("/integrations/health").json()
    assert health and all(item["status"] == "offline" for item in health)


def test_preferences_roundtrip(demo_root: Path) -> None:
    api = client(demo_root)
    stored = api.put("/preferences/student/daily_hours", json={"value": 3}).json()
    assert stored["value"] == 3
    assert [p["key"] for p in api.get("/preferences?role_id=student").json()] == ["daily_hours"]
    assert api.put("/preferences/nobody/x", json={"value": 1}).status_code == 404
    deleted = api.request("DELETE", "/preferences/student/daily_hours", json={})
    assert deleted.json() == {"deleted": 1}
    assert api.get("/preferences").json() == []


def stage_action(api: TestClient) -> ActionApproval:
    """Create a demo mission and stage an action on it directly through the ledger."""
    from agentos.adapters.demo import DEMO_GOAL

    mission = api.post("/workflows/developer", json={"goal": DEMO_GOAL}).json()
    task_id = mission["tasks"][0]["id"]
    inputs = {"title": "Hi", "body": "Reminder"}
    evidence = action_payload(
        tool_id="notify_external",
        agent_id="mailer",
        mission_id=mission["id"],
        task_id=task_id,
        inputs=inputs,
    )
    from datetime import UTC, datetime

    action = ActionApproval(
        id="a1",
        mission_id=mission["id"],
        task_id=task_id,
        agent_id="mailer",
        tool_id="notify_external",
        summary="Send reminder",
        inputs=inputs,
        payload_digest=payload_digest(evidence),
        provider_mode="offline",
        created_at=datetime.now(UTC),
    )
    store = api.app.state.autonomy_store  # type: ignore[attr-defined]
    return store.stage(action)  # type: ignore[no-any-return]


def test_action_inbox_approve_executes_once_with_confirmation(demo_root: Path) -> None:
    api = client(demo_root)
    action = stage_action(api)
    pending = api.get("/actions?status=PENDING").json()
    assert [a["id"] for a in pending] == [action.id]
    body = {"decision": "approve", "payload_digest": action.payload_digest}
    assert api.post(f"/actions/{action.id}/decision", json=body).status_code == 422
    done = api.post(f"/actions/{action.id}/decision", json=body | {"confirm": True}).json()
    assert done["status"] == "EXECUTED"
    assert done["result"]["channel"] == "simulated"  # offline: nothing actually sent
    again = api.post(f"/actions/{action.id}/decision", json=body | {"confirm": True})
    assert again.status_code == 409


def test_viewer_cannot_decide_actions(demo_root: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    api = client(demo_root)
    action = stage_action(api)
    monkeypatch.setenv("AGENTOS_USER_ROLE", UserRole.VIEWER.value)
    viewer = client(demo_root)
    body = {"decision": "approve", "payload_digest": action.payload_digest, "confirm": True}
    assert viewer.post(f"/actions/{action.id}/decision", json=body).status_code == 403


class InstantLauncher:
    async def create(self, item: StandingMission, event: dict[str, Any] | None) -> str:
        return "m"

    async def run(self, mission_id: str) -> MissionStatus:
        return MissionStatus.COMPLETED


def signed(secret: str, body: bytes, timestamp: int | None = None) -> dict[str, str]:
    ts = str(timestamp or int(time.time()))
    digest = hmac.new(secret.encode(), ts.encode() + b"." + body, hashlib.sha256).hexdigest()
    return {
        "Content-Type": "application/json",
        "X-AgentOS-Timestamp": ts,
        "X-AgentOS-Signature": f"sha256={digest}",
    }


def test_signed_webhook_triggers_standing_mission(
    demo_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = client(demo_root)
    # The app registers the Study Scheduler launcher for Student itself.
    created = api.post(
        "/standing-missions",
        json={
            "name": "Exam watch",
            "role_id": "student",
            "goal": "Plan revision",
            "trigger": {"kind": "event", "event": "exam_soon"},
        },
    ).json()
    url = f"/hooks/standing/{created['id']}"
    body = json.dumps({"event": "exam_soon", "data": {"days": 20}}).encode()
    assert api.post(url, content=body, headers=signed("s3cret", body)).status_code == 404
    monkeypatch.setenv("AGENTOS_WEBHOOK_SECRET", "s3cret")
    assert api.post(url, content=body, headers=signed("wrong", body)).status_code == 401
    stale = signed("s3cret", body, int(time.time()) - 3600)
    assert api.post(url, content=body, headers=stale).status_code == 401
    assert api.post(url, content=body, headers=signed("s3cret", body)).status_code == 202
    listed = api.get("/standing-missions").json()
    assert listed["items"][0]["standing"]["run_count"] == 1
    killed = api.post("/standing-missions/kill-all", json={}).json()
    assert killed["killed"] == [created["id"]]
