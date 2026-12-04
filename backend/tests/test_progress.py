"""Progress and ETA: estimates from the event log, critical path, approval waits apart."""

from datetime import UTC, datetime, time, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from agentos.api.app import create_app
from agentos.domain.autonomy import DailyTrigger, EventTrigger, IntervalTrigger, StandingMission
from agentos.domain.missions import Mission, MissionEvent, Task, TaskStatus
from agentos.services.progress import (
    DEFAULT_LOCAL_SECONDS,
    DEFAULT_TOOL_SECONDS,
    History,
    mission_progress,
    run_spans,
)

T0 = datetime(2026, 11, 27, 10, 0, tzinfo=UTC)
CAPS = {"a_agent": "cap_a", "b_agent": "cap_b", "c_agent": "cap_c", "d_agent": "cap_d"}


def ev(seq: int, seconds: float, action: str, task: str | None, **details: Any) -> MissionEvent:
    return MissionEvent(
        sequence=seq,
        mission_id="m",
        timestamp=T0 + timedelta(seconds=seconds),
        actor="local",
        action=action,
        task_id=task,
        details=details,
    )


def mission(statuses: dict[str, TaskStatus], review: str | None = None) -> Mission:
    chain = ["a", "b", "c", "d"]
    tasks = [
        Task(
            id=t,
            title=f"Task {t}",
            agent_id=f"{t}_agent",
            dependencies=(chain[i - 1],) if i else (),
            review_required=t == review,
            status=statuses.get(t, TaskStatus.PENDING),
        )
        for i, t in enumerate(chain)
    ]
    return Mission(
        id="m",
        goal="g",
        role_id="r",
        workspace_id="local",
        tasks=tuple(tasks),
        version=3,
        created_at=T0,
        updated_at=T0,
    )


def history(samples: dict[str, list[float]]) -> History:
    h = History()
    for cap, values in samples.items():
        for v in values:
            h.add(cap, "local", v)
    return h


def progress(m: Mission, events: list[MissionEvent], h: History, now_s: float) -> Any:
    return mission_progress(
        m, events, h, CAPS.get, lambda agent: ("local", False), now=T0 + timedelta(seconds=now_s)
    )


# ---------------------------------------------------------------- history and estimates


def test_durations_and_modes_come_from_the_log() -> None:
    events = [
        ev(1, 0, "task_state_changed", "a", to="RUNNING"),
        ev(2, 1, "tool_started", "a", provider_mode="offline"),
        ev(3, 2, "tool_started", "a", provider_mode="live"),
        ev(4, 9, "task_state_changed", "a", to="COMPLETED"),
        ev(5, 9, "task_state_changed", "b", to="RUNNING"),
        ev(6, 12, "task_state_changed", "b", to="WAITING_APPROVAL"),
    ]
    spans = run_spans(events)
    assert spans["a"][2] == "live" and (spans["a"][1] - spans["a"][0]).total_seconds() == 9  # type: ignore[operator]
    assert (spans["b"][1] - spans["b"][0]).total_seconds() == 3  # type: ignore[operator]  # machine work only


def test_estimates_use_medians_quartiles_and_honest_defaults() -> None:
    h = history({"cap_a": [10, 12, 14, 30]})
    median, low, high, n = h.estimate("cap_a", "local", has_tools=False)
    assert (median, n) == (13, 4) and low <= median <= high
    assert h.estimate("cap_a", "live", True)[3] == 4  # falls back to the capability in any mode
    assert h.estimate("unknown", "local", True)[:1] == (DEFAULT_TOOL_SECONDS,)
    assert h.estimate("unknown", "local", False)[:1] == (DEFAULT_LOCAL_SECONDS,)
    few = history({"cap_b": [10]}).estimate("cap_b", "local", False)
    assert few[1:3] == (5, 20)  # one sample: a wide range


# ---------------------------------------------------------------- critical path


def test_eta_counts_remaining_work_on_the_critical_path() -> None:
    h = history({c: [10, 10, 10] for c in ("cap_a", "cap_b", "cap_c", "cap_d")})
    m = mission({"a": TaskStatus.COMPLETED, "b": TaskStatus.RUNNING})
    events = [
        ev(1, 0, "task_state_changed", "a", to="RUNNING"),
        ev(2, 10, "task_state_changed", "a", to="COMPLETED"),
        ev(3, 10, "task_state_changed", "b", to="RUNNING"),
    ]
    p = progress(m, events, h, now_s=14)  # b has run 4 s of ~10
    assert p.eta_seconds == 6 + 10 + 10
    rows = {t.id: t for t in p.tasks}
    assert rows["b"].elapsed_seconds == 4 and rows["c"].predicted_start_seconds == 6
    assert 25 <= p.percent <= 40 and p.confidence == "medium"
    assert p.waiting_for_you == () and p.after_approval_seconds == 0


def test_approval_waits_are_never_estimated() -> None:
    h = history({c: [10] * 8 for c in ("cap_a", "cap_b", "cap_c", "cap_d")})
    m = mission({"a": TaskStatus.COMPLETED, "b": TaskStatus.WAITING_APPROVAL}, review="b")
    p = progress(m, [], h, now_s=0)
    assert p.waiting_for_you == ("b",)
    assert p.eta_seconds == 0  # nothing can run until you decide
    assert p.after_approval_seconds == 20  # c then d, measured from your approval
    rows = {t.id: t for t in p.tasks}
    assert (
        rows["c"].after_approval
        and rows["d"].after_approval
        and rows["c"].predicted_start_seconds is None
    )
    assert p.confidence == "high"


def test_overdue_tasks_never_go_negative() -> None:
    h = history({c: [10, 10, 10] for c in ("cap_a", "cap_b", "cap_c", "cap_d")})
    m = mission({"a": TaskStatus.RUNNING})
    p = progress(m, [ev(1, 0, "task_state_changed", "a", to="RUNNING")], h, now_s=60)
    a = p.tasks[0]
    assert a.overdue and p.eta_seconds is not None and p.eta_seconds >= 30


# ---------------------------------------------------------------- standing missions: next run


def standing(trigger: Any, last: datetime | None = None, enabled: bool = True) -> StandingMission:
    return StandingMission(
        id="s", name="n", role_id="mail", goal="g", trigger=trigger, enabled=enabled,
        created_at=T0, updated_at=T0, last_run_at=last,
    )  # fmt: skip


def test_next_run_follows_the_scheduler_rules() -> None:
    from agentos.services.standing import is_due, next_run_at

    now = datetime.now(UTC).replace(microsecond=0)
    assert next_run_at(standing(IntervalTrigger(every_minutes=60)), now) == now
    assert next_run_at(
        standing(IntervalTrigger(every_minutes=60), last=now - timedelta(minutes=10)), now
    ) == now + timedelta(minutes=50)
    assert next_run_at(standing(IntervalTrigger(every_minutes=60), enabled=False), now) is None
    assert next_run_at(standing(EventTrigger(event="new_email")), now) is None
    local = now.astimezone()
    later = (local + timedelta(hours=2)).time().replace(second=0)
    daily = standing(DailyTrigger(at=later, weekdays=(local.weekday(),)))
    nxt = next_run_at(daily, now)
    assert (
        nxt is not None
        and not is_due(daily, now)
        and nxt.astimezone().time().replace(second=0) == later
    )
    # Already ran for today's slot -> next allowed weekday (a week later here).
    slot = local.replace(hour=later.hour, minute=later.minute, second=0)
    ran = standing(
        DailyTrigger(at=time(later.hour, later.minute), weekdays=(local.weekday(),)),
        last=(slot + timedelta(minutes=1)),
    )
    after = next_run_at(ran, now)
    assert after is not None and (after.astimezone().date() - local.date()).days == 7


# ---------------------------------------------------------------- API


TRIP = {
    "goal": "4-day Jaipur trip",
    "destination": "Jaipur",
    "start_date": "2026-12-10",
    "days": 4,
    "interests": ["fort"],
}


def test_progress_api_on_real_offline_runs(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root), raise_server_exceptions=False)
    fresh = api.post("/workflows/trip", json=TRIP).json()
    planned = api.get(f"/missions/{fresh['id']}/progress").json()
    assert planned["status"] == "PENDING" and planned["percent"] == 0
    assert planned["confidence"] == "low" and "if started now" in planned["basis"]
    assert planned["eta_seconds"] > 0 and planned["eta_at"] is None  # not running: no clock time

    for _ in range(3):
        m = api.post("/workflows/trip", json=TRIP).json()
        api.post(f"/missions/{m['id']}/run", json={"expected_version": 1})
    done = api.get(f"/missions/{m['id']}/progress").json()
    assert done["status"] == "WAITING_APPROVAL" and done["waiting_for_you"] == ["review"]
    assert done["eta_seconds"] == 0 and 0 < done["percent"] < 100
    research = next(t for t in done["tasks"] if t["id"] == "research")
    assert research["started_at"] and research["finished_at"] and research["samples"] >= 3
    # Three earlier runs of every step: the same plan is now estimated with medium confidence.
    assert api.get(f"/missions/{fresh['id']}/progress").json()["confidence"] == "medium"
    assert api.get("/missions/nope/progress").status_code == 404


def test_standing_view_shows_next_run_and_budget_used(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root), raise_server_exceptions=False)
    created = api.post(
        "/standing-missions",
        json={
            "name": "Inbox",
            "role_id": "mail",
            "goal": "Triage my inbox",
            "trigger": {"kind": "interval", "every_minutes": 60},
        },
    ).json()
    item = api.get("/standing-missions").json()["items"][0]
    assert item["next_run_at"] is not None and item["last_run_tool_calls"] is None
    api.post(f"/standing-missions/{created['id']}/trigger", json={})
    for _ in range(50):
        item = api.get("/standing-missions").json()["items"][0]
        if item["standing"]["last_mission_id"] and not item["running"]:
            break
        import time as clock

        clock.sleep(0.05)
    assert (
        item["last_run_tool_calls"] is not None and item["last_run_tool_calls"] >= 1
    )  # gmail_read


@pytest.mark.parametrize("bad", ["nope"])
def test_progress_unknown_mission(demo_root: Path, bad: str) -> None:
    api = TestClient(create_app(demo_root=demo_root), raise_server_exceptions=False)
    assert api.get(f"/missions/{bad}/progress").status_code == 404


def test_app_pages_revalidate_so_rebuilds_are_seen(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root))
    page = api.get("/app/")
    assert page.status_code == 200 and page.headers["cache-control"] == "no-cache"
    assert "default-src 'self'" in page.headers["content-security-policy"]


def test_a_once_schedule_runs_one_time_at_its_moment() -> None:
    from agentos.domain.autonomy import OnceTrigger
    from agentos.services.standing import is_due, next_run_at

    now = datetime.now(UTC).replace(microsecond=0)
    soon = standing(OnceTrigger(at=now + timedelta(hours=1)))
    assert not is_due(soon, now) and next_run_at(soon, now) == now + timedelta(hours=1)
    due = standing(OnceTrigger(at=now - timedelta(minutes=5)))
    assert is_due(due, now) and next_run_at(due, now) == now
    ran = standing(OnceTrigger(at=now - timedelta(minutes=5)), last=now - timedelta(minutes=1))
    assert not is_due(ran, now) and next_run_at(ran, now) is None  # never twice
    missed = standing(OnceTrigger(at=now - timedelta(hours=7)))
    assert not is_due(missed, now) and next_run_at(missed, now) is None
    local = standing(OnceTrigger(at=(now + timedelta(hours=2)).astimezone().replace(tzinfo=None)))
    assert next_run_at(local, now) == now + timedelta(hours=2)  # no timezone: local time
