"""Single calendar events read from a typed goal, and staged for approval (never written)."""

from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agentos.api.app import create_app
from agentos.domain.missions import MissionValidationError
from agentos.services.quick_event import parse_event

IST = timezone(timedelta(hours=5, minutes=30))
NOW = datetime(2026, 12, 4, 9, 0, tzinfo=IST)  # a Friday


@pytest.mark.parametrize(
    ("goal", "summary", "start", "minutes"),
    [
        ("dentist friday 5pm", "Dentist", "2026-12-11 17:00", 60),
        ("call with Riya tomorrow 11:30 for 30 min", "Call with Riya", "2026-12-05 11:30", 30),
        ("put team lunch on my calendar on 24 dec at 1pm", "Team lunch", "2026-12-24 13:00", 60),
        ("haircut today at 5", "Haircut", "2026-12-04 17:00", 60),
        ("project review 10/1 at 4:15 pm for 2 hours", "Project review", "2027-01-10 16:15", 120),
        ("tomorrow is my holiday, map it on the calendar", "Tomorrow is my holiday", "", 60),
    ],
)
def test_it_reads_the_event_from_the_goal(
    goal: str, summary: str, start: str, minutes: int
) -> None:
    event = parse_event(goal, NOW)
    if start:
        assert event.summary == summary
        assert event.start.strftime("%Y-%m-%d %H:%M") == start
        assert event.start.utcoffset() == timedelta(hours=5, minutes=30)
    assert event.end - event.start == timedelta(minutes=minutes)


def test_a_missing_time_is_said_not_hidden() -> None:
    event = parse_event("tomorrow is my holiday, map it on the calendar", NOW)
    assert event.start.strftime("%Y-%m-%d %H:%M") == "2026-12-05 10:00"
    assert event.summary == "Is my holiday"
    assert "no time given" in event.describe()


def test_a_past_time_is_refused() -> None:
    with pytest.raises(MissionValidationError, match="already passed"):
        parse_event("standup today at 8am", NOW)


def test_the_event_waits_for_approval(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root))
    staged = api.post("/calendar/events", json={"goal": "dentist appointment friday 5pm"})
    assert staged.status_code == 201, staged.text
    action = staged.json()
    assert action["status"] == "PENDING" and action["tool_id"] == "calendar_create_event"
    mission = api.get(f"/missions/{action['mission_id']}").json()
    assert mission["status"] == "COMPLETED" and mission["role_id"] == "mail"
    assert action["inputs"]["summary"] == "Dentist appointment"
    assert action["id"] in {a["id"] for a in api.get("/actions?status=PENDING").json()}
    done = api.post(
        f"/actions/{action['id']}/decision",
        json={"decision": "approve", "payload_digest": action["payload_digest"], "confirm": True},
    )
    assert done.status_code == 200, done.text
    # Offline demo runs the scripted calendar: approved and executed, no real calendar changed.
    assert done.json()["status"] == "EXECUTED" and done.json()["result"]["created"] is False
