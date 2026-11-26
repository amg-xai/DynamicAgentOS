"""Cross-role exam-prep executor: deterministic, no tools used during the mission."""

import asyncio
from datetime import time
from typing import Any

from agentos.domain.agents import AgentDefinition, AgentResult, ExecutionContext
from agentos.domain.artifacts import ArtifactDraft
from agentos.domain.exam_prep import Contact
from agentos.domain.scheduler import SchedulerSettings, Subject, Timetable
from agentos.services import exam_prep
from agentos.services.exam_prep_planning import reviewer_request, xr_kind


class ExamPrepExecutor:
    async def execute(
        self, agent: AgentDefinition, inputs: dict[str, Any], context: ExecutionContext
    ) -> AgentResult:
        kind = xr_kind(agent)
        subjects = tuple(Subject.model_validate(s) for s in inputs["subjects"])
        if kind == "xr_schedule":
            settings = SchedulerSettings.model_validate(inputs["settings"])
            output = await asyncio.to_thread(exam_prep.schedule, subjects, settings)
            return AgentResult(outputs=output.model_dump(mode="json"))
        if kind == "xr_review":
            request = reviewer_request(inputs)
            outputs = exam_prep.review(request, inputs).model_dump(mode="json")
            return AgentResult(
                outputs=outputs,
                artifacts=tuple(
                    ArtifactDraft(
                        name=name,
                        media_type="text/markdown" if name.endswith(".md") else "text/plain",
                        content=content,
                    )
                    for name, content in exam_prep.exam_evidence(request, inputs, outputs).items()
                ),
            )
        timetable = Timetable.model_validate(inputs["timetable"])
        if kind == "xr_calendar":
            return AgentResult(
                outputs=exam_prep.calendar(subjects, timetable).model_dump(mode="json")
            )
        if kind == "xr_reminders":
            settings = SchedulerSettings.model_validate(inputs["settings"])
            planned = exam_prep.reminders(
                subjects, settings, timetable, time.fromisoformat(inputs["reminder_time"])
            )
            return AgentResult(outputs=planned.model_dump(mode="json"))
        contacts = tuple(Contact.model_validate(c) for c in inputs["contacts"])
        return AgentResult(
            outputs=exam_prep.followups(subjects, contacts, timetable).model_dump(mode="json")
        )
