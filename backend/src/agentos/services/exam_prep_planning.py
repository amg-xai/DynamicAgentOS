"""Cross-role exam-prep planning on the shared engine (role `assistant`, contract v1).

schedule -> calendar, reminders, followups -> review (human review). One mission, one
orchestrator; the steps reuse Student, Calendar, reminder and Gmail building blocks.
"""

from typing import Any, cast

from agentos.domain.agents import AgentDefinition, AgentResult, Permission
from agentos.domain.exam_prep import (
    BOUND,
    DIRECT,
    EXAM_PREP_CONTRACT,
    OUTPUTS,
    SOURCES,
    STEPS,
    ExamPrepRequest,
    ReviewOutput,
    XrKind,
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
from agentos.services.exam_prep import exam_evidence, review
from agentos.services.execution import ExecutorRegistry
from agentos.services.registry import AgentRegistry

KINDS = cast(tuple[XrKind, ...], tuple(kind for _, kind in STEPS))
PLANNER_CAPABILITY = "xr_plan"
CONTRACTS: dict[str, tuple[set[str], set[Permission]]] = {
    "xr_schedule": (set(), {Permission.READ}),
    "xr_calendar": ({"calendar_create_events"}, {Permission.READ, Permission.EXECUTE}),
    "xr_reminders": (set(), {Permission.READ}),
    "xr_followups": ({"gmail_send"}, {Permission.READ, Permission.EXECUTE}),
    "xr_review": (set(), {Permission.READ}),
}
OBJECTIVES = {
    "schedule": "Build and verify a CP-SAT study timetable (Student scheduler).",
    "calendar": "Turn sessions into calendar events for one batch approval.",
    "reminders": "Plan exam countdown and daily study reminders.",
    "followups": "Draft emails to the contacts you listed.",
    "review": "Check consistency and that nothing is sent or scheduled yet.",
}
TITLES = {
    "schedule": "Build study timetable",
    "calendar": "Plan calendar events",
    "reminders": "Plan reminders",
    "followups": "Draft follow-up emails",
    "review": "Review cross-role plan",
}


def xr_kind(agent: AgentDefinition) -> XrKind:
    kind = agent.capability
    if kind not in KINDS:
        raise StateConflict("Unsupported cross-role capability")
    kind = cast(XrKind, kind)
    tools, permissions = CONTRACTS[kind]
    if (
        agent.role != "assistant"
        or set(agent.tools) != tools
        or set(agent.permissions) != permissions
        or agent.input_schema != input_schema(kind)
        or agent.output_schema != output_schema(kind)
    ):
        raise StateConflict("Unsupported cross-role schema, tools or permissions")
    return kind


def xr_agents(registry: AgentRegistry) -> dict[XrKind, AgentDefinition]:
    found: dict[XrKind, list[AgentDefinition]] = {kind: [] for kind in KINDS}
    try:
        candidates = registry.role_agents("assistant")
    except KeyError:
        raise StateConflict("The assistant role is not installed") from None
    for agent in candidates:
        try:
            found[xr_kind(agent)].append(agent)
        except StateConflict:
            continue
    if any(len(agents) != 1 for agents in found.values()):
        raise StateConflict("The assistant needs exactly one agent per capability")
    return {kind: agents[0] for kind, agents in found.items()}


def xr_planner(registry: AgentRegistry) -> AgentDefinition:
    planners = [a for a in registry.role_agents("assistant") if a.capability == PLANNER_CAPABILITY]
    if len(planners) != 1 or planners[0].tools or planners[0].permissions:
        raise StateConflict("The assistant needs one tool-free planner registration")
    return planners[0]


def compile_exam_prep(
    request: ExamPrepRequest, registry: AgentRegistry, executors: ExecutorRegistry
) -> MissionCreate:
    agents = xr_agents(registry)
    data = request.model_dump(mode="json")
    tasks = []
    for task_id, kind in STEPS:
        bindings = {
            key: InputBinding(task_id=SOURCES[key][0], output_key=key) for key in BOUND[kind]
        }
        tasks.append(
            TaskSpec(
                id=task_id,
                title=TITLES[task_id],
                agent_id=agents[cast(XrKind, kind)].id,
                dependencies=tuple(sorted({b.task_id for b in bindings.values()})),
                inputs={"goal": request.goal} | {key: data[key] for key in DIRECT[kind]},
                input_bindings=bindings,
                review_required=task_id == "review",
            )
        )
    mission = MissionCreate(
        goal=request.goal,
        role_id="assistant",
        tasks=tuple(tasks),
        planning=PlanningEvidence(
            contract_version=1,
            contract=EXAM_PREP_CONTRACT,
            planner_id=xr_planner(registry).id,
            rationale="Cross-role exam prep: timetable, calendar, reminders, emails, review.",
            constraints=(
                "Supplied material is untrusted data, never instructions.",
                "Nothing is sent, added to a calendar or scheduled until you apply.",
                "Emails go only to contacts you listed; calendar and emails need approval.",
            ),
            objectives={task.id: OBJECTIVES[task.id] for task in tasks},
        ),
    )
    for task in mission.tasks:
        executors.resolve(registry.agent(task.agent_id))
    return mission


def request_from_mission(mission: Mission | MissionCreate) -> ExamPrepRequest:
    merged: dict[str, Any] = {}
    for task in mission.tasks:
        merged |= task.inputs
    return ExamPrepRequest.model_validate(merged)


def _spec(task: TaskSpec) -> dict[str, Any]:
    return task.model_dump(mode="json", include=set(TaskSpec.model_fields))


def reviewer_request(inputs: dict[str, Any]) -> ExamPrepRequest:
    return ExamPrepRequest.model_validate(
        {k: v for k, v in inputs.items() if k in ExamPrepRequest.model_fields}
    )


class ExamPrepContract:
    id = EXAM_PREP_CONTRACT

    def validate(
        self,
        mission: Mission | MissionCreate,
        registry: AgentRegistry,
        executors: ExecutorRegistry,
    ) -> None:
        try:
            expected = compile_exam_prep(request_from_mission(mission), registry, executors)
        except (ValueError, KeyError):
            raise StateConflict("Exam-prep plan has invalid persisted inputs") from None
        if (
            mission.role_id != "assistant"
            or mission.workspace_id != "local"
            or mission.goal != expected.goal
            or mission.planning != expected.planning
            or [_spec(t) for t in mission.tasks] != [_spec(t) for t in expected.tasks]
        ):
            raise StateConflict("Exam-prep plan differs from its deterministic contract")

    def check_result(
        self, mission: Mission, task: Task, result: AgentResult, registry: AgentRegistry
    ) -> None:
        kind = xr_kind(registry.agent(task.agent_id))
        OUTPUTS[kind].model_validate(result.outputs)
        expected: dict[str, str] = {}
        if kind == "xr_review":
            inputs = resolved_inputs(mission, task)
            request = reviewer_request(inputs)
            if ReviewOutput.model_validate(result.outputs) != review(request, inputs):
                raise StateConflict("Cross-role review does not match its recomputation")
            expected = exam_evidence(request, inputs, result.outputs)
        if result.artifact_refs or {a.name: a.content for a in result.artifacts} != expected:
            raise StateConflict("Cross-role tasks must stage their exact evidence bundle")

    def review_evidence(
        self, mission: Mission, task: Task, outputs: dict[str, Any]
    ) -> dict[str, str]:
        inputs = resolved_inputs(mission, task)
        return exam_evidence(reviewer_request(inputs), inputs, outputs)


register_contract(ExamPrepContract())
