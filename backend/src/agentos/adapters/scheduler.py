"""Study Scheduler executor: deterministic code, no model, no tools, no network.

Works identically in offline, free and live modes, so it is fully usable with zero keys.
"""

import asyncio
from typing import Any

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


class SchedulerExecutor:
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
        # CP-SAT is CPU-bound (bounded to 10 s); keep the event loop responsive.
        output = await asyncio.to_thread(build_timetable, subjects, settings, material, priorities)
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
