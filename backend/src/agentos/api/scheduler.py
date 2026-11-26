"""Study Scheduler endpoints and its standing-mission launcher.

The scheduler is deterministic, so it is available in normal and offline demo mode
alike, with no model and no keys. Progress is stored as the `study_progress` Student
preference (visible and deletable like every preference).
"""

from collections.abc import Callable
from datetime import date
from typing import Any

from fastapi import APIRouter

from agentos.adapters.workspace import WorkspaceStore
from agentos.domain.autonomy import StandingMission
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.missions import Mission, MissionStatus, StateConflict
from agentos.domain.scheduler import (
    SCHEDULER_CONTRACT,
    ProgressRecord,
    ReplanRequest,
    SchedulerRequest,
)
from agentos.services.execution import ExecutorRegistry
from agentos.services.missions import MissionService
from agentos.services.orchestration import Orchestrator
from agentos.services.registry import AgentRegistry
from agentos.services.runtime import RuntimeRepository
from agentos.services.scheduler_planning import compile_schedule, request_from_mission

PROGRESS_KEY = "study_progress"


def latest_schedule(repository: RuntimeRepository) -> Mission | None:
    for mission in repository.list_missions(limit=200):
        if (
            mission.planning is not None
            and mission.planning.contract == SCHEDULER_CONTRACT
            and mission.status == MissionStatus.COMPLETED
        ):
            return mission
    return None


def stored_progress(memory: WorkspaceStore) -> tuple[ProgressRecord, ...]:
    for preference in memory.preferences("student"):
        if preference.key == PROGRESS_KEY and isinstance(preference.value, list):
            return tuple(ProgressRecord.model_validate(item) for item in preference.value)
    return ()


def replan_request(
    base: SchedulerRequest, progress: tuple[ProgressRecord, ...], today: date
) -> SchedulerRequest:
    """Re-plan from today, dropping finished exams and progress for them."""
    subjects = tuple(s for s in base.subjects if s.exam_date > today)
    if not subjects:
        raise StateConflict("Every exam in the latest timetable has already passed")
    ids = {s.id for s in subjects}
    kept = tuple(p for p in progress if p.subject_id in ids)
    settings = base.settings.model_copy(update={"start_date": today})
    data: dict[str, Any] = {"goal": base.goal, "subjects": subjects, "settings": settings}
    if kept:
        return ReplanRequest.model_validate(data | {"progress": kept})
    return SchedulerRequest.model_validate(data)


class SchedulerLauncher:
    """Standing missions for Student re-plan the latest approved timetable."""

    def __init__(
        self,
        *,
        missions: MissionService,
        repository: RuntimeRepository,
        orchestrator: Orchestrator,
        memory: WorkspaceStore,
        registry: AgentRegistry,
        executors: ExecutorRegistry,
        today: Callable[[], date] = date.today,
    ) -> None:
        self.missions = missions
        self.repository = repository
        self.orchestrator = orchestrator
        self.memory = memory
        self.registry = registry
        self.executors = executors
        self.today = today

    async def create(self, standing: StandingMission, event: dict[str, Any] | None) -> str:
        # Event data is untrusted and deliberately unused: the plan comes from stored state.
        base = latest_schedule(self.repository)
        if base is None:
            raise StateConflict("Approve a Study Scheduler timetable before standing re-plans")
        request = replan_request(
            request_from_mission(base), stored_progress(self.memory), self.today()
        )
        mission = self.missions.create(compile_schedule(request, self.registry, self.executors))
        return mission.id

    async def run(self, mission_id: str) -> MissionStatus:
        mission = self.repository.get(mission_id)
        finished = await self.orchestrator.run(mission_id, mission.version, UserRole.OPERATOR)
        return finished.status


def scheduler_router(
    *,
    role: UserRole,
    missions: MissionService,
    registry: AgentRegistry,
    executors: ExecutorRegistry,
    repository: RuntimeRepository,
    memory: WorkspaceStore,
    today: Callable[[], date] = date.today,
) -> APIRouter:
    router = APIRouter()

    @router.post("/workflows/scheduler", status_code=201)
    def create_schedule(request: SchedulerRequest) -> Mission:
        require_operator(role)
        return missions.create(compile_schedule(request, registry, executors))

    @router.post("/workflows/scheduler/replan", status_code=201)
    def replan(request: ReplanRequest) -> Mission:
        require_operator(role)
        return missions.create(compile_schedule(request, registry, executors))

    @router.post("/workflows/scheduler/replan-latest", status_code=201)
    def replan_latest() -> Mission:
        """Re-plan the latest approved timetable from today with stored progress."""
        require_operator(role)
        base = latest_schedule(repository)
        if base is None:
            raise StateConflict("No approved Study Scheduler timetable yet")
        request = replan_request(request_from_mission(base), stored_progress(memory), today())
        return missions.create(compile_schedule(request, registry, executors))

    return router
