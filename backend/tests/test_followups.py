"""One approval, then the agent acts: approved Trip, Home and Mail results do their follow-ups."""

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from agentos.api.app import create_app

TRIP = {
    "goal": "3-day Jaipur trip under ₹15,000",
    "destination": "Jaipur",
    "start_date": "2026-12-12",
    "days": 3,
    "budget_max": 15000,
}
HOME = {
    "goal": "Plan this week's chores",
    "chores": [
        {"name": "Water plants", "every_days": 3, "last_done": "2026-11-20"},
        {"name": "Clean the bathroom", "every_days": 7},
    ],
    "appliances": [{"name": "Kitchen RO", "kind": "water_purifier"}],
}


def client(root: Path) -> TestClient:
    return TestClient(create_app(demo_root=root), raise_server_exceptions=False)


def run(api: TestClient, path: str, body: dict[str, Any]) -> dict[str, Any]:
    mission = api.post(path, json=body).json()
    mission = api.post(
        f"/missions/{mission['id']}/run", json={"expected_version": mission["version"]}
    ).json()
    assert mission["status"] == "WAITING_APPROVAL", mission
    return mission  # type: ignore[no-any-return]


def approve(api: TestClient, mission: dict[str, Any]) -> None:
    (approval,) = api.get(f"/missions/{mission['id']}/approvals").json()
    done = api.post(
        f"/approvals/{approval['id']}/decision",
        json={
            "expected_version": mission["version"],
            "decision": "approve",
            "payload_digest": approval["payload_digest"],
        },
    ).json()
    assert done["status"] == "COMPLETED", done


def test_an_approved_trip_goes_on_your_calendar(demo_root: Path) -> None:
    api = client(demo_root)
    mission = run(api, "/workflows/trip", TRIP)
    plan = api.get(f"/missions/{mission['id']}/followups").json()
    (follow,) = plan["followups"]
    assert follow["tool_id"] == "calendar_create_events" and follow["action"] is None
    events = follow["inputs"]["events"]
    assert "trip stops to your Google Calendar" in follow["summary"]
    assert events[0]["start"].startswith("2026-12-12T") and "day 1" in events[0]["summary"]
    # Before the result is approved, nothing can run.
    early = api.post(
        f"/missions/{mission['id']}/followups/run", json={"plan_digest": plan["plan_digest"]}
    )
    assert early.status_code == 409
    approve(api, mission)
    stale = api.post(f"/missions/{mission['id']}/followups/run", json={"plan_digest": "0" * 64})
    assert stale.status_code == 409
    done = api.post(
        f"/missions/{mission['id']}/followups/run", json={"plan_digest": plan["plan_digest"]}
    ).json()
    action = done["followups"][0]["action"]
    assert action["status"] == "EXECUTED" and action["decided_by"] == "result approval"
    # Running again does nothing twice.
    again = api.post(
        f"/missions/{mission['id']}/followups/run", json={"plan_digest": plan["plan_digest"]}
    ).json()
    assert again["followups"][0]["action"]["id"] == action["id"]
    assert len(api.get(f"/actions?mission_id={mission['id']}").json()) == 1


def test_an_approved_home_plan_puts_chores_and_service_on_your_calendar(demo_root: Path) -> None:
    api = client(demo_root)
    mission = run(api, "/workflows/home", HOME)
    plan = api.get(f"/missions/{mission['id']}/followups").json()
    (follow,) = plan["followups"]
    titles = [e["summary"] for e in follow["inputs"]["events"]]
    assert "Water plants" in titles and "Clean the bathroom" in titles
    assert any(t.startswith("Kitchen RO: ") for t in titles)
    approve(api, mission)
    done = api.post(
        f"/missions/{mission['id']}/followups/run", json={"plan_digest": plan["plan_digest"]}
    ).json()
    assert done["followups"][0]["action"]["status"] == "EXECUTED"


def test_an_approved_triage_sends_its_replies_and_adds_its_events(demo_root: Path) -> None:
    api = client(demo_root)
    mission = run(api, "/workflows/mail", {"goal": "Triage my inbox"})
    by_id = {t["id"]: t["outputs"] for t in mission["tasks"]}
    suspicious = {m["id"] for m in by_id["summarize"]["messages"] if m.get("suspicious")}
    plan = api.get(f"/missions/{mission['id']}/followups").json()
    tools = [f["tool_id"] for f in plan["followups"]]
    bulk = {
        p["email_id"]
        for p in by_id["priority"]["priorities"]
        if any("Bulk" in r for r in p["reasons"])
    }
    wanted = [
        d["email_id"] for d in by_id["draft"]["drafts"] if d["email_id"] not in suspicious | bulk
    ]
    assert wanted and tools.count("gmail_send") <= len(wanted)
    assert "calendar_create_event" in tools
    assert "gmail_archive" not in tools  # archiving is never done for you
    sends = [f for f in plan["followups"] if f["tool_id"] == "gmail_send"]
    assert sends and all(f["inputs"]["thread_id"] for f in sends)  # replies, in the thread
    assert not [f for f in sends if "reply" in f["inputs"]["to"].split("@")[0]]
    approve(api, mission)
    done = api.post(
        f"/missions/{mission['id']}/followups/run", json={"plan_digest": plan["plan_digest"]}
    ).json()
    assert {f["action"]["status"] for f in done["followups"]} == {"EXECUTED"}


def test_other_results_have_no_followups(demo_root: Path) -> None:
    api = client(demo_root)
    staged = api.post(
        "/mail/compose", json={"goal": "email riya@example.com asking to move our meeting"}
    ).json()
    plan = api.get(f"/missions/{staged['mission_id']}/followups").json()
    assert plan["followups"] == []
