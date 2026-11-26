"""Agent activity: validated display data, derived from real calls, streamed live."""

import asyncio
import json
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from agentos.api.app import create_app
from agentos.api.stream import mission_stream
from agentos.domain.activity import Activity, ToolActivitySpec, register_site_domains
from agentos.domain.agents import AgentDefinition, ExecutionContext, Permission
from agentos.domain.autonomy import AutonomyTier, IntegrationMode
from agentos.domain.governance import PermissionDenied, UserRole
from agentos.domain.missions import MissionEvent, MissionStatus, StateConflict, TaskStatus
from agentos.domain.tools import ToolCallEvent, ToolDefinition
from agentos.services.tools import ToolRegistry

OBJ = {
    "type": "object",
    "properties": {"q": {"type": "string", "maxLength": 300}, "items": {"type": "array"}},
    "additionalProperties": False,
}
CTX = ExecutionContext(workspace_id="local", mission_id="m", task_id="t")


@pytest.fixture(autouse=True)
def sites() -> Iterator[None]:
    register_site_domains({"blinkit": "blinkit.com"})
    yield
    register_site_domains({})


def activity(**overrides: Any) -> Activity:
    return Activity.model_validate(
        {"agent_id": "food_cart", "verb": "search", "icon": "search"} | overrides
    )


# ---------------------------------------------------------------- model


def test_unknown_verb_icon_or_site_is_rejected() -> None:
    for bad in ({"verb": "buy"}, {"icon": "skull"}, {"site": "evilshop"}):
        with pytest.raises(ValidationError):
            activity(**bad)


def test_subject_is_sanitised_and_capped() -> None:
    sneaky = "onions‮1 kg\n\x00\tfresh   " + "x" * 300
    subject = activity(subject=sneaky).subject
    assert subject is not None and len(subject) == 120 and subject.endswith("…")
    assert subject.startswith("onions1 kg fresh x")
    assert all(ch.isprintable() for ch in subject)
    assert activity(subject="\x00\n  ").subject is None


def test_handoff_url_must_stay_on_its_site() -> None:
    ok = activity(verb="handoff", site="blinkit", url="https://blinkit.com/s/?q=onions")
    assert ok.url == "https://blinkit.com/s/?q=onions"
    assert activity(site="blinkit", url="https://www.blinkit.com/s/?q=x").url
    for url in (
        "http://blinkit.com/s/?q=x",  # not https
        "https://blinkit.com.evil.example/s/?q=x",  # look-alike host
        "https://user:pw@blinkit.com/",  # credentials
        "https://evil.example/?next=blinkit.com",
    ):
        with pytest.raises(ValidationError):
            activity(site="blinkit", url=url)
    with pytest.raises(ValidationError):
        activity(url="https://blinkit.com/")  # a URL needs its site


# ---------------------------------------------------------------- registry


class Lister:
    async def execute(self, inputs: dict[str, Any], context: ExecutionContext) -> dict[str, Any]:
        return {"q": inputs["q"], "items": [1, 2, 3]}


def agent(agent_id: str = "food_cart") -> AgentDefinition:
    return AgentDefinition(
        id=agent_id,
        name="Cart",
        description="d",
        role="r",
        instructions="i",
        tools=("lister",),
        permissions=(Permission.READ,),
        input_schema=OBJ,
        output_schema=OBJ,
    )


def registry(
    events: list[ToolCallEvent], spec: ToolActivitySpec | None, audit: Any = None
) -> ToolRegistry:
    tools = ToolRegistry(
        events.append, mode_of=lambda tool_id: IntegrationMode.OFFLINE, activity_audit=audit
    )
    tools.register(
        ToolDefinition(
            id="lister",
            description="d",
            permissions=(Permission.READ,),
            tier=AutonomyTier.AUTO,
            input_schema=OBJ,
            output_schema=OBJ,
            activity=spec,
        ),
        Lister(),
    )
    return tools


def test_tool_activity_comes_from_the_real_call() -> None:
    events: list[ToolCallEvent] = []
    spec = ToolActivitySpec(
        verb="search", icon="search", subject_inputs=("q",), count_output="items"
    )
    asyncio.run(
        registry(events, spec).execute("lister", agent(), UserRole.OPERATOR, {"q": "onions"}, CTX)
    )
    started, completed = events
    assert started.activity is not None and completed.activity is not None
    assert (started.activity.subject, started.activity.count) == ("onions", None)
    assert (completed.activity.subject, completed.activity.count) == ("onions", 3)
    assert completed.activity.agent_id == "food_cart"
    assert completed.activity.mode == IntegrationMode.OFFLINE


def test_tools_without_a_spec_or_with_empty_subject_still_run() -> None:
    events: list[ToolCallEvent] = []
    asyncio.run(
        registry(events, None).execute("lister", agent(), UserRole.OPERATOR, {"q": "a"}, CTX)
    )
    assert [e.activity for e in events] == [None, None]
    events.clear()
    spec = ToolActivitySpec(verb="search", icon="search", subject_inputs=("q",))
    asyncio.run(
        registry(events, spec).execute("lister", agent(), UserRole.OPERATOR, {"q": "\x00"}, CTX)
    )
    assert events[1].activity is not None and events[1].activity.subject is None


def test_an_agent_may_only_report_its_own_activity() -> None:
    seen: list[tuple[ExecutionContext, Activity]] = []
    tools = registry([], None, audit=lambda context, act: seen.append((context, act)))
    tools.record_activity(agent(), CTX, activity(subject="comparing 6 options", verb="compare"))
    assert seen and seen[0][1].verb == "compare"
    with pytest.raises(PermissionDenied):
        tools.record_activity(agent("someone_else"), CTX, activity())


# ---------------------------------------------------------------- repository + API

TRIP = {
    "goal": "4-day Jaipur trip",
    "destination": "Jaipur",
    "start_date": "2026-12-10",
    "days": 4,
    "interests": ["fort"],
}


def client(root: Path) -> TestClient:
    return TestClient(create_app(demo_root=root), raise_server_exceptions=False)


def sse_events(body: str) -> list[tuple[str, dict[str, Any]]]:
    out = []
    for block in body.split("\n\n"):
        fields = dict(
            line.split(": ", 1)
            for line in block.splitlines()
            if ": " in line and not line.startswith(":")
        )
        if "event" in fields:
            out.append((fields["event"], json.loads(fields["data"])))
    return out


def test_trip_run_records_activity_and_streams_it(demo_root: Path) -> None:
    api = client(demo_root)
    mission = api.post("/workflows/trip", json=TRIP).json()
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    assert mission["status"] == "WAITING_APPROVAL"
    events = api.get(f"/missions/{mission['id']}/events?limit=1000").json()
    places = [e for e in events if e["details"].get("tool_id") == "places_search"]
    assert [e["action"] for e in places] == ["tool_started", "tool_completed"]
    started, completed = (e["details"]["activity"] for e in places)
    assert started == {
        "agent_id": "trip_research",
        "verb": "search",
        "icon": "map-pin",
        "subject": "Jaipur",
        "mode": "offline",
    }
    assert completed["count"] > 0

    # The stream replays the same log, then ends because the mission is at rest.
    body = api.get(f"/missions/{mission['id']}/stream").text
    streamed = sse_events(body)
    assert [e for kind, e in streamed if kind == "mission_event"] == events
    assert streamed[-1] == ("end", {"status": "WAITING_APPROVAL", "last": events[-1]["sequence"]})

    # Resuming with Last-Event-ID sends only what came after.
    resumed = api.get(
        f"/missions/{mission['id']}/stream",
        headers={"Last-Event-ID": str(events[-3]["sequence"])},
    ).text
    assert [e["sequence"] for k, e in sse_events(resumed) if k == "mission_event"] == [
        e["sequence"] for e in events[-2:]
    ]
    assert api.get("/missions/nope/stream").status_code == 404


def test_agent_activity_needs_the_running_task_and_its_claim(demo_root: Path) -> None:
    api = client(demo_root)
    tools: ToolRegistry = api.app.state.tools  # type: ignore[attr-defined]
    repository = tools._activity_audit.__self__  # type: ignore[union-attr]
    mission_data = api.post("/workflows/trip", json=TRIP).json()
    mission = repository.get(mission_data["id"])
    research = mission.tasks[0]
    trip_agent = agent(research.agent_id)
    act = activity(agent_id=research.agent_id, subject="ranking attractions", verb="compare")
    no_claim = ExecutionContext(workspace_id="local", mission_id=mission.id, task_id=research.id)
    with pytest.raises(StateConflict):
        tools.record_activity(trip_agent, no_claim, act)

    claim = repository.acquire_claim(mission.id, mission.version, "test")
    held = ExecutionContext(
        workspace_id="local", mission_id=mission.id, task_id=research.id, run_token=claim.token
    )
    with pytest.raises(StateConflict):  # task is READY, not RUNNING
        tools.record_activity(trip_agent, held, act)
    current = repository.get(mission.id)
    running = current.model_copy(
        update={
            "version": current.version + 1,
            "tasks": tuple(
                t.model_copy(update={"status": TaskStatus.RUNNING}) if t.id == research.id else t
                for t in current.tasks
            ),
        }
    )
    repository.save(running, current.version, [], claim_token=claim.token)
    tools.record_activity(trip_agent, held, act)
    with pytest.raises(StateConflict):  # another agent's task
        other = act.model_copy(update={"agent_id": "trip_budget"})
        tools.record_activity(agent("trip_budget"), held, other)
    last = repository.events(mission.id, 0, 1000)[-1]
    assert last.action == "agent_activity" and last.task_id == research.id
    assert last.details["activity"]["subject"] == "ranking attractions"


# ---------------------------------------------------------------- stream generator


def event(sequence: int) -> MissionEvent:
    return MissionEvent(
        sequence=sequence,
        mission_id="m",
        timestamp=datetime.now(UTC),
        actor="local",
        action="tick",
    )


def collect(**kwargs: Any) -> list[str]:
    async def run() -> list[str]:
        return [chunk async for chunk in mission_stream(**kwargs)]

    return asyncio.run(run())


def test_stream_pushes_new_events_live_then_ends_when_settled() -> None:
    log = [event(1)]
    polls = 0

    async def load_events(after: int, limit: int) -> list[MissionEvent]:
        return [e for e in log if e.sequence > after][:limit]

    async def load_state() -> tuple[MissionStatus, bool]:
        nonlocal polls
        polls += 1
        if polls == 2:
            log.append(event(2))  # written while the client is connected
        if polls == 3:
            log.append(event(3))
            return MissionStatus.WAITING_APPROVAL, False  # run finished, claim released
        return MissionStatus.RUNNING, True

    async def no(_: float = 0) -> bool:
        return False

    chunks = collect(
        after=0, load_events=load_events, load_state=load_state, disconnected=no, sleep=no
    )
    ids = [c.split("\n", 1)[0] for c in chunks if c.startswith("id: ")]
    assert ids == ["id: 1", "id: 2", "id: 3"]
    assert chunks[-1].startswith("event: end") and '"last": 3' in chunks[-1]


def test_stream_times_out_when_idle_and_stops_on_disconnect() -> None:
    now = {"t": 0.0}

    async def nothing(after: int, limit: int) -> list[MissionEvent]:
        return []

    async def pending() -> tuple[MissionStatus, bool]:
        return MissionStatus.PENDING, False

    async def tick(seconds: float) -> None:
        now["t"] += 10

    async def no() -> bool:
        return False

    chunks = collect(
        after=5,
        load_events=nothing,
        load_state=pending,
        disconnected=no,
        sleep=tick,
        clock=lambda: now["t"],
        idle_seconds=30,
    )
    assert chunks[-1].startswith("event: timeout") and any(c == ": keepalive\n\n" for c in chunks)

    async def gone() -> bool:
        return True

    assert collect(
        after=0, load_events=nothing, load_state=pending, disconnected=gone, sleep=tick
    ) == ["retry: 2000\n\n"]


def test_scheduler_reports_its_in_process_solver_step(demo_root: Path) -> None:
    from datetime import date, timedelta

    start = date.today() + timedelta(days=1)
    api = client(demo_root)
    mission = api.post(
        "/workflows/scheduler",
        json={
            "goal": "Plan my exam revision",
            "settings": {"start_date": start.isoformat()},
            "subjects": [
                {
                    "id": "maths",
                    "name": "Maths",
                    "exam_date": (start + timedelta(days=14)).isoformat(),
                    "difficulty": 3,
                }
            ],
        },
    ).json()
    api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1})
    events = api.get(f"/missions/{mission['id']}/events?limit=1000").json()
    steps = [e["details"]["activity"] for e in events if e["action"] == "agent_activity"]
    assert [s["verb"] for s in steps] == ["schedule", "schedule"]
    assert steps[0]["agent_id"] == "study_timetable" and "CP-SAT" in steps[0]["subject"]
    assert steps[1]["subject"].startswith("Placed ") and steps[1]["count"] > 0
