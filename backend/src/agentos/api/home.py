"""Home Manager endpoints, proposal staging and the standing-routine launcher.

The allowlist is the `home.allowed_entities` preference (visible and deletable). Staged
device actions still need their own digest-bound approval and run as dry runs by default.
"""

from collections.abc import Callable
from datetime import date
from typing import Any

from fastapi import APIRouter
from pydantic import Field

from agentos.adapters.workspace import WorkspaceStore
from agentos.domain.agents import ExecutionContext
from agentos.domain.autonomy import ActionApproval, ActionStatus, StandingMission
from agentos.domain.base import Definition
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.home import (
    HOME_CONTRACT,
    Appliance,
    Chore,
    EnergyOutput,
    EntityId,
    HomeRequest,
    Proposal,
)
from agentos.domain.missions import Mission, MissionStatus, StateConflict
from agentos.services.execution import ExecutorRegistry
from agentos.services.home_goal import appliances_from_goal, chores_from_goal
from agentos.services.home_planning import compile_home
from agentos.services.missions import MissionService
from agentos.services.orchestration import Orchestrator
from agentos.services.registry import AgentRegistry
from agentos.services.runtime import RuntimeRepository
from agentos.services.tools import Notifier, ToolRegistry

ALLOWLIST_KEY = "allowed_entities"


class HomeWorkflowRequest(Definition):
    goal: str = Field(default="Plan my home tasks", min_length=1, max_length=2000)
    allowed_entities: tuple[EntityId, ...] | None = Field(default=None, max_length=50)
    chores: tuple[Chore, ...] | None = Field(default=None, max_length=30)
    appliances: tuple[Appliance, ...] | None = Field(default=None, max_length=20)
    routine: str = Field(default="none", pattern=r"^(none|bedtime|leaving_home)$")
    tariff_per_kwh: float = Field(default=8.0, gt=0, le=1000)


class StageProposal(Definition):
    entity_id: EntityId


def preference(memory: WorkspaceStore, key: str) -> Any:
    return next((p.value for p in memory.preferences("home") if p.key == key), None)


def allowlist(memory: WorkspaceStore) -> set[str]:
    value = preference(memory, ALLOWLIST_KEY)
    return {str(v) for v in value} if isinstance(value, list) else set()


def build_request(
    body: HomeWorkflowRequest, memory: WorkspaceStore, today: date, unattended: bool = False
) -> HomeRequest:
    request = HomeRequest.model_validate(
        {
            "goal": body.goal,
            "today": today,
            "allowed_entities": body.allowed_entities
            if body.allowed_entities is not None
            else sorted(allowlist(memory)),
            "chores": body.chores
            if body.chores is not None
            else preference(memory, "chores") or [],
            "appliances": body.appliances
            if body.appliances is not None
            else preference(memory, "appliances") or [],
            "routine": body.routine,
            "tariff_per_kwh": body.tariff_per_kwh,
            "unattended": unattended,
        }
    )
    # What the goal itself asks for ("my tap is leaking", "plan this week's chores").
    chores = chores_from_goal(request.goal, today, request.chores)
    appliances = appliances_from_goal(request.goal, request.appliances)
    if not chores and not appliances:
        return request
    return request.model_copy(
        update={
            "chores": request.chores + tuple(chores),
            "appliances": request.appliances + tuple(appliances),
        }
    )


def stage_proposal(
    tools: ToolRegistry,
    registry: AgentRegistry,
    role: UserRole,
    mission: Mission,
    proposal: Proposal,
    allowed: set[str],
) -> ActionApproval:
    if proposal.entity_id not in allowed:
        raise StateConflict("That entity is not on your Home allowlist any more")
    task = next(t for t in mission.tasks if t.id == "energy")
    return tools.stage(
        "ha_call_service",
        registry.agent(task.agent_id),
        role,
        {"domain": proposal.domain, "service": proposal.service, "entity_id": proposal.entity_id},
        ExecutionContext(workspace_id="local", mission_id=mission.id, task_id="energy"),
        f"{proposal.domain}.{proposal.service} {proposal.entity_id}: {proposal.reason}"[:500],
        post_review=True,
    )


class HomeLauncher:
    """Standing home routines (e.g. nightly bedtime) stage proposals to the action inbox."""

    def __init__(
        self,
        *,
        missions: MissionService,
        repository: RuntimeRepository,
        orchestrator: Orchestrator,
        memory: WorkspaceStore,
        registry: AgentRegistry,
        executors: ExecutorRegistry,
        tools: ToolRegistry,
        notifier: Notifier,
        today: Any = date.today,
        stage_followups: Callable[[Mission], int] | None = None,
    ) -> None:
        self.missions = missions
        self.repository = repository
        self.orchestrator = orchestrator
        self.memory = memory
        self.registry = registry
        self.executors = executors
        self.tools = tools
        self.notifier = notifier
        self.today = today
        self.stage_followups = stage_followups  # chores and repairs, for the calendar

    async def create(self, standing: StandingMission, event: dict[str, Any] | None) -> str:
        goal = standing.goal.lower()
        routine = "bedtime" if "bed" in goal else "leaving_home" if "leav" in goal else "none"
        body = HomeWorkflowRequest(goal=standing.goal, routine=routine)
        request = build_request(body, self.memory, self.today(), unattended=True)
        return self.missions.create(compile_home(request, self.registry, self.executors)).id

    async def run(self, mission_id: str) -> MissionStatus:
        mission = self.repository.get(mission_id)
        finished = await self.orchestrator.run(mission_id, mission.version, UserRole.OPERATOR)
        energy = next((t for t in finished.tasks if t.id == "energy"), None)
        if finished.status == MissionStatus.COMPLETED and energy and energy.outputs:
            output = EnergyOutput.model_validate(energy.outputs)
            allowed = allowlist(self.memory)
            for proposal in output.proposals:
                stage_proposal(
                    self.tools, self.registry, UserRole.OPERATOR, finished, proposal, allowed
                )
            planned = self.stage_followups(finished) if self.stage_followups else 0
            if planned:
                self.notifier.notify(
                    "Home routine",
                    "Your chores and repairs are ready to add to your calendar: approve them "
                    "in the action inbox.",
                    mission_id=mission_id,
                )
            elif not output.proposals:
                self.notifier.notify("Home routine", "Nothing to change.", mission_id=mission_id)
        return finished.status


def home_router(
    *,
    role: UserRole,
    missions: MissionService,
    registry: AgentRegistry,
    executors: ExecutorRegistry,
    repository: RuntimeRepository,
    memory: WorkspaceStore,
    tools: ToolRegistry,
    actions: Any,
    today: Any = date.today,
) -> APIRouter:
    router = APIRouter()

    @router.post("/workflows/home", status_code=201)
    def create_home(request: HomeWorkflowRequest) -> Mission:
        require_operator(role)
        built = build_request(request, memory, today())
        return missions.create(compile_home(built, registry, executors))

    @router.post("/workflows/home/{mission_id}/stage", status_code=201)
    def stage(mission_id: str, request: StageProposal) -> ActionApproval:
        require_operator(role)
        mission = repository.get(mission_id)
        if (
            mission.planning is None
            or mission.planning.contract != HOME_CONTRACT
            or mission.status != MissionStatus.COMPLETED
        ):
            raise StateConflict("Approve the home plan before staging a device action")
        energy = next(t for t in mission.tasks if t.id == "energy")
        proposals = {
            p.entity_id: p for p in EnergyOutput.model_validate(energy.outputs or {}).proposals
        }
        proposal = proposals.get(request.entity_id)
        if proposal is None:
            raise StateConflict("The approved plan has no proposal for that entity")
        for existing in actions(None, mission_id, 500):
            if existing.inputs.get("entity_id") == request.entity_id and existing.status not in (
                ActionStatus.DENIED,
                ActionStatus.FAILED,
            ):
                raise StateConflict("This device action is already staged or done")
        return stage_proposal(tools, registry, role, mission, proposal, allowlist(memory))

    return router
