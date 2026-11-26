"""Study Scheduler executor: deterministic code, no model, no tools, no network.

Works identically in offline, free and live modes, so it is fully usable with zero keys.
"""

import asyncio
from collections.abc import Callable
from typing import Any

from agentos.domain.activity import Activity
from agentos.domain.agents import AgentDefinition, AgentResult, ExecutionContext
from agentos.domain.artifacts import ArtifactDraft
from agentos.domain.scheduler import (
    MaterialOutput,
    PriorityOutput,
    ProgressRecord,
    SchedulerSettings,
    Subject,
    SubjectMaterial,
    SubjectPriority,
)
from agentos.services.scheduler import analyse_material, apply_progress, prioritise
from agentos.services.scheduler_planning import scheduler_kind, timetable_evidence
from agentos.services.timetable import build_timetable


def _subjects(inputs: dict[str, Any]) -> tuple[Subject, ...]:
    return tuple(Subject.model_validate(item) for item in inputs["subjects"])


# Reports an agent's own step to the activity log (ToolRegistry.record_activity).
Reporter = Callable[[AgentDefinition, ExecutionContext, Activity], None]


class SchedulerExecutor:
    def __init__(self, report: Reporter | None = None) -> None:
        self.report = report

    def _say(self, agent: AgentDefinition, context: ExecutionContext, **activity: Any) -> None:
        if self.report is not None:
            self.report(agent, context, Activity(agent_id=agent.id, **activity))

    async def execute(
        self, agent: AgentDefinition, inputs: dict[str, Any], context: ExecutionContext
    ) -> AgentResult:
        kind = scheduler_kind(agent)
        subjects = _subjects(inputs)
        settings = SchedulerSettings.model_validate(inputs["settings"])
        if kind == "study_progress":
            progress = tuple(ProgressRecord.model_validate(p) for p in inputs["progress"])
            return AgentResult(outputs=apply_progress(subjects, progress).model_dump(mode="json"))
        if kind == "study_material":
            return AgentResult(outputs=analyse_material(subjects).model_dump(mode="json"))
        material = MaterialOutput(
            material=tuple(SubjectMaterial.model_validate(m) for m in inputs["material"]),
            notes=(),
        )
        if kind == "study_priority":
            return AgentResult(
                outputs=prioritise(subjects, settings, material).model_dump(mode="json")
            )
        priorities = PriorityOutput(
            priorities=tuple(SubjectPriority.model_validate(p) for p in inputs["priorities"])
        )
        # The solver runs in-process (no tool call), so the step is reported as activity.
        self._say(
            agent,
            context,
            verb="schedule",
            icon="calendar",
            subject=f"Solving a timetable for {len(subjects)} subject(s) with CP-SAT",
            count=len(subjects),
        )
        # CP-SAT is CPU-bound (bounded to 10 s); keep the event loop responsive.
        output = await asyncio.to_thread(build_timetable, subjects, settings, material, priorities)
        self._say(
            agent,
            context,
            verb="schedule",
            icon="calendar",
            subject=f"Placed {len(output.timetable.sessions)} study session(s)",
            count=len(output.timetable.sessions),
        )
        outputs = output.model_dump(mode="json")
        evidence = timetable_evidence(inputs, outputs)
        return AgentResult(
            outputs=outputs,
            artifacts=tuple(
                ArtifactDraft(
                    name=name,
                    media_type="text/markdown" if name.endswith(".md") else "text/plain",
                    content=content,
                )
                for name, content in evidence.items()
            ),
        )
