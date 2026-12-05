"""Trip Planner end to end through the API, offline with the Jaipur sample."""

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from agentos.api.app import create_app

REQUEST: dict[str, Any] = {
    "goal": "4-day Jaipur trip under ₹15,000",
    "destination": "Jaipur",
    "origin": "Delhi",
    "start_date": "2026-12-10",
    "days": 4,
    "budget_max": 15000,
    "interests": ["fort"],
}


def client(root: Path) -> TestClient:
    return TestClient(create_app(demo_root=root), raise_server_exceptions=False)


def content(api: TestClient, mission_id: str, name: str) -> str:
    artifacts = api.get(f"/missions/{mission_id}/artifacts").json()
    ref = next(a["id"] for a in artifacts if a["name"] == name)
    return api.get(f"/artifacts/{ref}/content").text


def test_trip_journey_offline(demo_root: Path) -> None:
    api = client(demo_root)
    assert api.post("/route", json={"goal": REQUEST["goal"]}).json()["role_id"] == "trip"
    mission = api.post("/workflows/trip", json=REQUEST).json()
    assert [t["id"] for t in mission["tasks"]] == [
        "research",
        "budget",
        "transport_stay",
        "itinerary",
        "review",
    ]
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    assert mission["status"] == "WAITING_APPROVAL", mission
    review = next(t for t in mission["tasks"] if t["id"] == "review")["outputs"]
    assert review["within_budget"] is True
    assert all(check["passed"] for check in review["verification"])
    itinerary = content(api, mission["id"], "itinerary.md")
    assert "approximate offline sample" in itinerary and "straight-line estimates" in itinerary
    assert "Amber Fort" in itinerary and "| **total** |" in itinerary
    checklist = content(api, mission["id"], "booking-checklist.md")
    assert "AgentOS never books or pays" in checklist
    assert "Needs your confirmation" in checklist
    # Each booking links to where to check it; AgentOS still books nothing itself.
    assert "https://www.redbus.in/" in checklist
    assert "https://www.booking.com/searchresults.html?ss=Jaipur&checkin=" in checklist
    assert "[map](https://www.google.com/maps/search/?api=1&query=" in itinerary
    assert content(api, mission["id"], "costs.csv").startswith("item,label,amount")
    (approval,) = api.get(f"/missions/{mission['id']}/approvals").json()
    done = api.post(
        f"/approvals/{approval['id']}/decision",
        json={
            "expected_version": mission["version"],
            "decision": "approve",
            "payload_digest": approval["payload_digest"],
        },
    ).json()
    assert done["status"] == "COMPLETED"
    # Approval completes the plan; it books nothing.
    assert api.get(f"/actions?mission_id={mission['id']}").json() == []


def test_over_budget_trip_is_flagged_not_hidden(demo_root: Path) -> None:
    api = client(demo_root)
    mission = api.post("/workflows/trip", json=REQUEST | {"budget_max": 4000}).json()
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    review = next(t for t in mission["tasks"] if t["id"] == "review")["outputs"]
    assert review["within_budget"] is False
    assert review["verdict"].startswith("Needs changes")


def test_viewer_cannot_plan(demo_root: Path, monkeypatch: Any) -> None:
    monkeypatch.setenv("AGENTOS_USER_ROLE", "viewer")
    assert client(demo_root).post("/workflows/trip", json=REQUEST).status_code == 403
