"""Email & Task Manager end to end through the API, offline with the fixture inbox."""

import sqlite3
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from agentos.api.app import create_app
from agentos.domain.missions import Mission


def client(root: Path) -> TestClient:
    return TestClient(create_app(demo_root=root), raise_server_exceptions=False)


def triage(api: TestClient, **body: Any) -> dict[str, Any]:
    mission = api.post("/workflows/mail", json={"goal": "Triage my inbox"} | body).json()
    assert [t["id"] for t in mission["tasks"]] == [
        "summarize",
        "priority",
        "tasks",
        "followup",
        "draft",
    ]
    mission = api.post(
        f"/missions/{mission['id']}/run", json={"expected_version": mission["version"]}
    ).json()
    assert mission["status"] == "WAITING_APPROVAL", mission
    return mission  # type: ignore[no-any-return]


def approve(api: TestClient, mission: dict[str, Any]) -> dict[str, Any]:
    (approval,) = api.get(f"/missions/{mission['id']}/approvals").json()
    return api.post(  # type: ignore[no-any-return]
        f"/approvals/{approval['id']}/decision",
        json={
            "expected_version": mission["version"],
            "decision": "approve",
            "payload_digest": approval["payload_digest"],
        },
    ).json()


def content(api: TestClient, mission_id: str, name: str) -> str:
    artifacts = api.get(f"/missions/{mission_id}/artifacts").json()
    ref = next(a["id"] for a in artifacts if a["name"] == name)
    return api.get(f"/artifacts/{ref}/content").text


def stage(api: TestClient, mission_id: str, kind: str, email_id: str) -> Any:
    return api.post(
        f"/workflows/mail/{mission_id}/stage", json={"kind": kind, "email_id": email_id}
    )


def test_routing_and_tools(demo_root: Path) -> None:
    api = client(demo_root)
    assert api.post("/route", json={"goal": "Triage my inbox"}).json()["role_id"] == "mail"
    tiers = {t["id"]: t["tier"] for t in api.get("/autonomy/tools").json()}
    assert tiers["gmail_read"] == "auto"
    assert {tiers[k] for k in ("gmail_send", "gmail_archive", "calendar_create_event")} == {
        "approval"
    }


def test_triage_digest_is_honest_and_reviewed(demo_root: Path) -> None:
    api = client(demo_root)
    mission = triage(api)
    names = {a["name"] for a in api.get(f"/missions/{mission['id']}/artifacts").json()}
    assert names == {"digest.md", "proposed-actions.json", "verification.json"}
    digest = content(api, mission["id"], "digest.md")
    assert "scripted offline sample inbox, not your real email" in digest
    assert "Flagged as possible prompt injection" in digest and "Action required" in digest
    assert "Nothing was sent, archived or scheduled" in digest
    # The mission itself never staged or ran an external action.
    assert api.get(f"/actions?mission_id={mission['id']}").json() == []
    assert approve(api, mission)["status"] == "COMPLETED"


def test_staging_requires_approved_digest_and_uses_metadata(demo_root: Path) -> None:
    api = client(demo_root)
    mission = triage(api)
    assert stage(api, mission["id"], "send_draft", "m001").status_code == 409
    approve(api, mission)
    staged = stage(api, mission["id"], "send_draft", "m001")
    assert staged.status_code == 201
    action = staged.json()
    assert action["tool_id"] == "gmail_send" and action["status"] == "PENDING"
    assert action["inputs"]["to"] == "rao@university.example"  # from metadata, not a model
    assert action["inputs"]["in_reply_to"] == "<a3@university.example>"
    assert stage(api, mission["id"], "send_draft", "m001").status_code == 409  # duplicate
    assert stage(api, mission["id"], "send_draft", "m005").status_code == 409  # flagged
    assert stage(api, mission["id"], "archive", "m001").status_code == 409  # not suggested
    assert stage(api, mission["id"], "archive", "m004").status_code == 201
    event = stage(api, mission["id"], "calendar_event", "m003").json()
    assert event["tool_id"] == "calendar_create_event"
    assert event["inputs"]["start"].startswith("2026-11-28T16:00")
    body = {"decision": "approve", "payload_digest": action["payload_digest"], "confirm": True}
    done = api.post(f"/actions/{action['id']}/decision", json=body).json()
    assert done["status"] == "EXECUTED"
    assert done["result"]["sent"] is False  # offline fixture: nothing was sent
    assert done["result"]["provenance"]["source"] == "fixture"


def test_viewer_cannot_create_or_stage(demo_root: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    api = client(demo_root)
    mission = triage(api)
    approve(api, mission)
    monkeypatch.setenv("AGENTOS_USER_ROLE", "viewer")
    viewer = client(demo_root)
    assert viewer.post("/workflows/mail", json={}).status_code == 403
    assert stage(viewer, mission["id"], "send_draft", "m001").status_code == 403


def test_vip_preference_and_tampering(demo_root: Path) -> None:
    api = client(demo_root)
    api.put("/preferences/mail/vip_senders", json={"value": ["mom@family.example"]})
    mission = api.post("/workflows/mail", json={}).json()
    priority = next(t for t in mission["tasks"] if t["id"] == "priority")
    assert priority["inputs"]["vip_senders"] == ["mom@family.example"]
    stored = Mission.model_validate({k: v for k, v in mission.items() if k != "status"})
    tasks = list(stored.tasks)
    # Structural tampering: skip the human review of the digest.
    tasks[-1] = tasks[-1].model_copy(update={"review_required": False})
    db = demo_root / ".agentos" / "demo" / "agentos.sqlite3"
    with sqlite3.connect(db) as connection:
        connection.execute(
            "UPDATE missions SET payload = ? WHERE id = ?",
            (
                stored.model_copy(update={"tasks": tuple(tasks)}).model_dump_json(
                    exclude={"status"}
                ),
                stored.id,
            ),
        )
    run = api.post(f"/missions/{stored.id}/run", json={"expected_version": stored.version})
    assert run.status_code == 409


def test_standing_mail_launcher_is_registered(demo_root: Path) -> None:
    api = client(demo_root)
    listed = api.get("/standing-missions").json()
    assert "mail" in listed["supported_roles"]
    created = api.post(
        "/standing-missions",
        json={
            "name": "Morning triage",
            "role_id": "mail",
            "goal": "Daily 8am email triage",
            "trigger": {"kind": "daily", "at": "08:00"},
        },
    )
    assert created.status_code == 201
