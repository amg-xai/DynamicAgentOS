"""A typed Home goal schedules something even when the Home form is left empty."""

from datetime import date
from pathlib import Path

from fastapi.testclient import TestClient

from agentos.api.app import create_app
from agentos.domain.home import Chore
from agentos.services.home_goal import appliances_from_goal, chores_from_goal

TODAY = date(2026, 12, 4)


def test_a_repair_becomes_a_one_off_job_and_chores_a_spread_week() -> None:
    chores = chores_from_goal("my kitchen tap is leaking and plan this week's chores", TODAY)
    repair, *week = chores
    assert repair.name == "Fix: kitchen tap is leaking" and repair.once
    assert len(week) == 7 and not any(c.once for c in week)
    # Each weekly chore is first due on its own day, not all on one morning.
    firsts = [c.last_done + __import__("datetime").timedelta(days=c.every_days) for c in week]  # type: ignore[operator]
    assert sorted(firsts) == [date(2026, 12, d) for d in range(4, 11)]


def test_named_chores_and_appliances_are_picked_out() -> None:
    names = [
        c.name for c in chores_from_goal("fix the ceiling fan, do laundry and water plants", TODAY)
    ]
    assert names == ["Fix: ceiling fan", "Laundry", "Water the plants"]
    kinds = [a.kind for a in appliances_from_goal("service the AC and clean the chimney filter")]
    assert kinds == ["air_conditioner", "chimney"]
    # A broken appliance is a repair, not routine servicing.
    assert appliances_from_goal("my geyser is not working") == []
    assert (
        chores_from_goal("my geyser is not working", TODAY)[0].name == "Fix: geyser is not working"
    )


def test_a_saved_chore_list_is_kept_not_replaced() -> None:
    saved = (Chore(name="Laundry", every_days=7),)
    extra = chores_from_goal("plan this week's chores and do laundry", TODAY, saved)
    assert extra == []  # laundry is already there; the saved list stands for "chores"


def test_the_typed_goal_reaches_the_calendar(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root), raise_server_exceptions=False)
    goal = "my kitchen tap is leaking and plan this week's chores"
    created = api.post("/workflows/home", json={"goal": goal})
    assert created.status_code == 201, created.text
    mission = created.json()
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    tasks = {t["id"]: t for t in mission["tasks"]}
    titles = [r["title"] for r in tasks["tasks"]["outputs"]["reminders"]]
    assert "Fix: kitchen tap is leaking" in titles
    plan = api.get(f"/missions/{mission['id']}/followups").json()["followups"]
    events = plan[0]["inputs"]["events"]
    fix = next(e for e in events if e["summary"] == "Fix: kitchen tap is leaking")
    assert fix["description"].startswith("One-off job")
    starts = [e["start"] for e in events if e["start"][:10] == fix["start"][:10]]
    assert len(starts) == len(set(starts))  # same-day tasks follow each other, never overlap


def test_a_scheduled_home_run_puts_its_calendar_events_in_the_inbox(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root), raise_server_exceptions=False)
    created = api.post(
        "/standing-missions",
        json={
            "name": "Weekly chores",
            "role_id": "home",
            "goal": "plan this week's chores",
            "trigger": {"kind": "interval", "every_minutes": 10080},
        },
    )
    assert created.status_code == 201, created.text
    ran = api.post(f"/standing-missions/{created.json()['id']}/trigger", json={})
    assert ran.status_code in (200, 202), ran.text
    pending = [
        a
        for a in api.get("/actions?status=PENDING").json()
        if a["tool_id"] == "calendar_create_events"
    ]
    assert len(pending) == 1  # waits for your approval; nothing was added on its own
    assert "home tasks" in pending[0]["summary"]
