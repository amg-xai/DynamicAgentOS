"""Cross-role exam prep: one mission reusing Student, Calendar, reminders and Gmail."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi.testclient import TestClient

from agentos.adapters.autonomy_store import SQLiteAutonomyStore
from agentos.adapters.sqlite import SQLiteMissionRepository
from agentos.api.app import create_app
from agentos.domain.autonomy import ScheduledReminder
from agentos.domain.exam_prep import Contact, ExamPrepRequest
from agentos.domain.governance import UserRole
from agentos.services import exam_prep
from agentos.services.budgets import BudgetGuard
from agentos.services.standing import StandingMissionService

START = date.today() + timedelta(days=2)
PARTNER = "asha@friends.example"
TEACHER = "rao@university.example"


def body() -> dict[str, Any]:
    return {
        "goal": "Exam in 20 days: plan everything",
        "settings": {"start_date": START.isoformat()},
        "subjects": [
            {
                "id": "maths",
                "name": "Maths",
                "exam_date": (START + timedelta(days=20)).isoformat(),
                "difficulty": 4,
                "material": "- Calculus\n- Algebra",
            },
            {
                "id": "physics",
                "name": "Physics",
                "exam_date": (START + timedelta(days=15)).isoformat(),
                "difficulty": 3,
            },
        ],
        "contacts": [
            {"name": "Asha K", "email": PARTNER, "purpose": "study_partner"},
            {"name": "Prof. Rao", "email": TEACHER, "purpose": "teacher", "subject_id": "maths"},
        ],
    }


def plan() -> tuple[ExamPrepRequest, dict[str, Any]]:
    request = ExamPrepRequest.model_validate(body())
    schedule = exam_prep.schedule(request.subjects, request.settings)
    calendar = exam_prep.calendar(request.subjects, schedule.timetable)
    reminders = exam_prep.reminders(
        request.subjects, request.settings, schedule.timetable, request.reminder_time
    )
    emails = exam_prep.followups(request.subjects, request.contacts, schedule.timetable)
    inputs = {
        "timetable": schedule.timetable.model_dump(mode="json"),
        "verification": schedule.verification.model_dump(mode="json"),
        "events": [e.model_dump(mode="json") for e in calendar.events],
        "truncated": calendar.truncated,
        "reminders": [r.model_dump(mode="json") for r in reminders.reminders],
        "emails": [e.model_dump(mode="json") for e in emails.emails],
    }
    return request, inputs


def test_pieces_are_consistent_and_verified() -> None:
    request, inputs = plan()
    review = exam_prep.review(request, inputs)
    assert all(c.passed for c in review.checks), review.summary
    assert len(inputs["events"]) == min(60, len(inputs["timetable"]["sessions"]))
    titles = [r["title"] for r in inputs["reminders"]]
    assert "Physics exam tomorrow" in titles and "Maths exam one week" in titles
    assert {e["to"] for e in inputs["emails"]} == {PARTNER, TEACHER}
    teacher = next(e for e in inputs["emails"] if e["to"] == TEACHER)
    assert "Maths exam" in teacher["body"] and teacher["body"].startswith("Hi Prof.")


def test_review_catches_a_stranger_recipient_and_drift() -> None:
    request, inputs = plan()
    forged = dict(inputs)
    forged["emails"] = inputs["emails"] + [inputs["emails"][0] | {"to": "attacker@evil.example"}]
    checks = {c.name: c.passed for c in exam_prep.review(request, forged).checks}
    assert not checks["emails_to_your_contacts_only"]
    drifted = dict(inputs)
    drifted["events"] = inputs["events"][1:]
    assert not {c.name: c.passed for c in exam_prep.review(request, drifted).checks}[
        "calendar_matches_timetable"
    ]


def test_contacts_are_validated() -> None:
    try:
        Contact(name="X", email="not-an-email", purpose="teacher")
    except ValueError:
        return
    raise AssertionError("invalid email accepted")


def test_due_reminders_are_delivered_once(tmp_path: Path) -> None:
    repository = SQLiteMissionRepository(tmp_path / "db.sqlite3")
    store = SQLiteAutonomyStore(repository.path)
    now = datetime.now(UTC)
    store.add_reminders(
        [
            ScheduledReminder(id=str(uuid4()), due_at=now - timedelta(minutes=1), title="Due"),
            ScheduledReminder(id=str(uuid4()), due_at=now + timedelta(days=1), title="Later"),
        ]
    )
    service = StandingMissionService(store, BudgetGuard(), known_roles=lambda: set())
    asyncio.run(service.tick())
    asyncio.run(service.tick())
    assert [n.title for n in store.notifications()] == ["Due"]
    assert [r.title for r in store.reminders(pending_only=True)] == ["Later"]


def client(root: Path) -> TestClient:
    return TestClient(create_app(demo_root=root), raise_server_exceptions=False)


def test_exam_prep_journey(demo_root: Path) -> None:
    api = client(demo_root)
    assert api.post("/route", json={"goal": "Exam in 20 days"}).json()["role_id"] == "assistant"
    mission = api.post("/workflows/exam-prep", json=body()).json()
    assert [t["id"] for t in mission["tasks"]] == [
        "schedule",
        "calendar",
        "reminders",
        "followups",
        "review",
    ]
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    assert mission["status"] == "WAITING_APPROVAL", mission
    names = {a["name"] for a in api.get(f"/missions/{mission['id']}/artifacts").json()}
    assert names == {"exam-plan.md", "timetable.ics", "verification.json"}
    apply_url = f"/workflows/exam-prep/{mission['id']}/apply"
    assert api.post(apply_url, json={}).status_code == 409  # not approved yet
    assert api.get("/reminders").json() == []  # nothing scheduled by the mission itself
    (approval,) = api.get(f"/missions/{mission['id']}/approvals").json()
    api.post(
        f"/approvals/{approval['id']}/decision",
        json={
            "expected_version": mission["version"],
            "decision": "approve",
            "payload_digest": approval["payload_digest"],
        },
    )
    assert api.post(apply_url, json={"emails": ["nobody@x.example"]}).status_code == 409
    # A rejected apply changes nothing: no reminders, no staged actions.
    assert api.get(f"/reminders?mission_id={mission['id']}").json() == []
    assert api.get(f"/actions?mission_id={mission['id']}").json() == []
    applied = api.post(apply_url, json={"emails": [PARTNER]}).json()
    assert applied["reminders_scheduled"] > 0
    assert [a["tool_id"] for a in applied["actions"]] == ["calendar_create_events", "gmail_send"]
    calendar, email = applied["actions"]
    assert len(calendar["inputs"]["events"]) > 0 and email["inputs"]["to"] == PARTNER
    assert api.post(apply_url, json={"calendar": False}).status_code == 409  # reminders twice
    for action in (calendar, email):
        decided = api.post(
            f"/actions/{action['id']}/decision",
            json={
                "decision": "approve",
                "payload_digest": action["payload_digest"],
                "confirm": True,
            },
        ).json()
        assert decided["status"] == "EXECUTED"
        assert decided["result"]["provenance"]["source"] == "fixture"  # offline: simulated
    assert decided["result"]["sent"] is False
    pending = api.get(f"/reminders?mission_id={mission['id']}&pending_only=true").json()
    assert len(pending) == applied["reminders_scheduled"]
    events = [e["action"] for e in api.get(f"/missions/{mission['id']}/events").json()]
    assert "reminders_scheduled" in events


def test_viewer_cannot_create_or_apply(demo_root: Path, monkeypatch: Any) -> None:
    monkeypatch.setenv("AGENTOS_USER_ROLE", UserRole.VIEWER.value)
    api = client(demo_root)
    assert api.post("/workflows/exam-prep", json=body()).status_code == 403
    assert api.post("/workflows/exam-prep/x/apply", json={}).status_code == 403
