"""Home Manager planning on the shared engine (role `home`, contract v1).

devices, tasks, maintenance (independent) -> energy + proposals + verification (review,
unless unattended). Deterministic and capability-driven like the other contracts.
"""

from typing import Any, cast

from agentos.domain.agents import AgentDefinition, AgentResult, Permission
from agentos.domain.home import (
    BOUND,
    DIRECT,
    HOME_CONTRACT,
    OUTPUTS,
    SOURCES,
    STEPS,
    Device,
    EnergyOutput,
    HomeKind,
    HomeRequest,
    input_schema,
    output_schema,
)
from agentos.domain.missions import (
    InputBinding,
    Mission,
    MissionCreate,
    PlanningEvidence,
    StateConflict,
    Task,
    TaskSpec,
)
from agentos.services.contracts import register_contract, resolved_inputs
from agentos.services.execution import ExecutorRegistry
from agentos.services.home import home_evidence, verify
from agentos.services.registry import AgentRegistry

KINDS = cast(tuple[HomeKind, ...], tuple(kind for _, kind in STEPS))
PLANNER_CAPABILITY = "home_plan"
CONTRACTS: dict[str, tuple[set[str], set[Permission]]] = {
    "home_devices": ({"ha_states"}, {Permission.READ}),
    "home_tasks": (set(), {Permission.READ}),
    "home_maintenance": (set(), {Permission.READ}),
    "home_energy": ({"ha_call_service"}, {Permission.READ, Permission.EXECUTE}),
}
OBJECTIVES = {
    "devices": "Read allowlisted device states; never locks, alarms, cameras or sirens.",
    "tasks": "Turn recurring chores into dated reminders.",
    "maintenance": "Schedule appliance maintenance from typical intervals.",
    "energy": "Estimate energy use and propose allowlisted device actions; change nothing.",
}
TITLES = {
    "devices": "Read devices",
    "tasks": "Plan chores",
    "maintenance": "Schedule maintenance",
    "energy": "Energy and device proposals",
}


def home_kind(agent: AgentDefinition) -> HomeKind:
    kind = agent.capability
    if kind not in KINDS:
        raise StateConflict("Unsupported Home Manager capability")
    kind = cast(HomeKind, kind)
    tools, permissions = CONTRACTS[kind]
    if (
        agent.role != "home"
        or set(agent.tools) != tools
        or set(agent.permissions) != permissions
        or agent.input_schema != input_schema(kind)
        or agent.output_schema != output_schema(kind)
    ):
        raise StateConflict("Unsupported Home Manager schema, tools or permissions")
    return kind


def home_agents(registry: AgentRegistry) -> dict[HomeKind, AgentDefinition]:
    found: dict[HomeKind, list[AgentDefinition]] = {kind: [] for kind in KINDS}
    try:
        candidates = registry.role_agents("home")
    except KeyError:
        raise StateConflict("The home role is not installed") from None
    for agent in candidates:
        try:
            found[home_kind(agent)].append(agent)
        except StateConflict:
            continue
    if any(len(agents) != 1 for agents in found.values()):
        raise StateConflict("Home Manager needs exactly one agent per capability")
    return {kind: agents[0] for kind, agents in found.items()}


def home_planner(registry: AgentRegistry) -> AgentDefinition:
    planners = [a for a in registry.role_agents("home") if a.capability == PLANNER_CAPABILITY]
    if len(planners) != 1 or planners[0].tools or planners[0].permissions:
        raise StateConflict("Home Manager needs one tool-free planner registration")
    return planners[0]


def compile_home(
    request: HomeRequest, registry: AgentRegistry, executors: ExecutorRegistry
) -> MissionCreate:
    agents = home_agents(registry)
    data = request.model_dump(mode="json")
    tasks = []
    for task_id, kind in STEPS:
        bindings = {
            key: InputBinding(task_id=SOURCES[key][0], output_key=key) for key in BOUND[kind]
        }
        inputs = {"goal": request.goal} | {key: data[key] for key in DIRECT[kind]}
        tasks.append(
            TaskSpec(
                id=task_id,
                title=TITLES[task_id],
                agent_id=agents[cast(HomeKind, kind)].id,
                dependencies=tuple(sorted({b.task_id for b in bindings.values()})),
                inputs=inputs,
                input_bindings=bindings,
                review_required=task_id == "energy" and not request.unattended,
            )
        )
    mission = MissionCreate(
        goal=request.goal,
        role_id="home",
        tasks=tuple(tasks),
        planning=PlanningEvidence(
            contract_version=1,
            contract=HOME_CONTRACT,
            planner_id=home_planner(registry).id,
            rationale=(
                "Unattended home routine: proposals go to the action inbox."
                if request.unattended
                else "Deterministic home plan with reviewed device proposals."
            ),
            constraints=(
                "Only allowlisted entities; locks, alarms, cameras and sirens are excluded.",
                "No device changes during the mission; each action needs its own approval.",
                "Device actions are dry runs unless AGENTOS_HOME_DRY_RUN=0.",
            ),
            objectives={task.id: OBJECTIVES[task.id] for task in tasks},
        ),
    )
    for task in mission.tasks:
        executors.resolve(registry.agent(task.agent_id))
    return mission


def request_from_mission(mission: Mission | MissionCreate) -> HomeRequest:
    merged: dict[str, Any] = {}
    for task in mission.tasks:
        merged |= task.inputs
    return HomeRequest.model_validate(merged)


def _spec(task: TaskSpec) -> dict[str, Any]:
    return task.model_dump(mode="json", include=set(TaskSpec.model_fields))


class HomeContract:
    id = HOME_CONTRACT

    def validate(
        self,
        mission: Mission | MissionCreate,
        registry: AgentRegistry,
        executors: ExecutorRegistry,
    ) -> None:
        try:
            expected = compile_home(request_from_mission(mission), registry, executors)
        except (ValueError, KeyError):
            raise StateConflict("Home plan has invalid persisted inputs") from None
        if (
            mission.role_id != "home"
            or mission.workspace_id != "local"
            or mission.goal != expected.goal
            or mission.planning != expected.planning
            or [_spec(t) for t in mission.tasks] != [_spec(t) for t in expected.tasks]
        ):
            raise StateConflict("Home plan differs from its deterministic contract")

    def check_result(
        self, mission: Mission, task: Task, result: AgentResult, registry: AgentRegistry
    ) -> None:
        kind = home_kind(registry.agent(task.agent_id))
        OUTPUTS[kind].model_validate(result.outputs)
        expected: dict[str, str] = {}
        if kind == "home_energy":
            inputs = resolved_inputs(mission, task)
            output = EnergyOutput.model_validate(result.outputs)
            devices = tuple(Device.model_validate(d) for d in inputs["devices"])
            if output.verification != verify(
                devices, tuple(inputs["allowed_entities"]), output
            ) or not all(c.passed for c in output.verification[:3]):
                raise StateConflict("Home proposals failed their safety checks")
            expected = home_evidence(inputs, result.outputs)
        if result.artifact_refs or {a.name: a.content for a in result.artifacts} != expected:
            raise StateConflict("Home tasks must stage their exact evidence bundle")

    def review_evidence(
        self, mission: Mission, task: Task, outputs: dict[str, Any]
    ) -> dict[str, str]:
        return home_evidence(resolved_inputs(mission, task), outputs)


register_contract(HomeContract())
