"""Shopping Assistant endpoints and the price-watch standing launcher. Never purchases."""

from typing import Any

from fastapi import APIRouter
from pydantic import Field

from agentos.adapters.workspace import WorkspaceStore
from agentos.domain.autonomy import (
    Budget,
    IntervalTrigger,
    StandingMission,
    StandingMissionCreate,
)
from agentos.domain.base import Definition
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.missions import Mission, MissionStatus, StateConflict
from agentos.domain.shopping import RecommendOutput, ShoppingRequest
from agentos.services.execution import ExecutorRegistry
from agentos.services.missions import MissionService
from agentos.services.orchestration import Orchestrator
from agentos.services.registry import AgentRegistry
from agentos.services.runtime import RuntimeRepository
from agentos.services.shopping_planning import compile_shopping
from agentos.services.standing import StandingMissionService
from agentos.services.tools import Notifier


class WatchRequest(Definition):
    name: str = Field(min_length=1, max_length=120)
    request: ShoppingRequest
    target_price: float = Field(gt=0, le=10_000_000)
    every_minutes: int = Field(default=360, ge=60, le=10_080, strict=True)


def watch_key(standing_id: str) -> str:
    return "watch_" + standing_id.replace("-", "")[:32]


class ShoppingLauncher:
    """Each firing re-runs the stored search as a review-free watch mission."""

    def __init__(
        self,
        *,
        missions: MissionService,
        repository: RuntimeRepository,
        orchestrator: Orchestrator,
        memory: WorkspaceStore,
        registry: AgentRegistry,
        executors: ExecutorRegistry,
        notifier: Notifier,
    ) -> None:
        self.missions = missions
        self.repository = repository
        self.orchestrator = orchestrator
        self.memory = memory
        self.registry = registry
        self.executors = executors
        self.notifier = notifier

    async def create(self, standing: StandingMission, event: dict[str, Any] | None) -> str:
        key = watch_key(standing.id)
        stored = next((p for p in self.memory.preferences("shopping") if p.key == key), None)
        if stored is None:
            raise StateConflict("This price watch has no stored search; recreate it")
        request = ShoppingRequest.model_validate(stored.value)
        return self.missions.create(compile_shopping(request, self.registry, self.executors)).id

    async def run(self, mission_id: str) -> MissionStatus:
        mission = self.repository.get(mission_id)
        finished = await self.orchestrator.run(mission_id, mission.version, UserRole.OPERATOR)
        recommend = next((t for t in finished.tasks if t.id == "recommend"), None)
        if recommend is not None and recommend.outputs:
            output = RecommendOutput.model_validate(recommend.outputs)
            if output.alert_triggered and output.best_price is not None:
                self.notifier.notify(
                    "Price alert",
                    f"'{finished.goal[:120]}' is now {output.best_price:,.0f}. "
                    "Open the mission to see the shortlist; nothing was bought.",
                    level="action_required",
                    mission_id=mission_id,
                )
        return finished.status


def shopping_router(
    *,
    role: UserRole,
    missions: MissionService,
    registry: AgentRegistry,
    executors: ExecutorRegistry,
    memory: WorkspaceStore,
    standing: StandingMissionService,
) -> APIRouter:
    router = APIRouter()

    @router.post("/workflows/shopping", status_code=201)
    def create_shopping(request: ShoppingRequest) -> Mission:
        require_operator(role)
        return missions.create(compile_shopping(request, registry, executors))

    @router.post("/workflows/shopping/watch", status_code=201)
    def create_watch(request: WatchRequest) -> StandingMission:
        """Price-alert rule: an AgentOS-internal write (notifies, never buys)."""
        require_operator(role)
        watched = request.request.model_copy(update={"watch_below": request.target_price})
        compile_shopping(watched, registry, executors)  # validate before storing
        created = standing.create(
            StandingMissionCreate(
                name=request.name,
                role_id="shopping",
                goal=watched.goal,
                trigger=IntervalTrigger(every_minutes=request.every_minutes),
                budget=Budget(max_tool_calls=10, max_runtime_seconds=120),
            ),
            role,
        )
        memory.set_preference("shopping", watch_key(created.id), watched.model_dump(mode="json"))
        return created

    @router.delete("/workflows/shopping/watch/{standing_id}")
    def delete_watch(standing_id: str) -> dict[str, int]:
        require_operator(role)
        standing.delete(standing_id, role)
        return {"deleted": memory.delete_preference("shopping", watch_key(standing_id))}

    return router
