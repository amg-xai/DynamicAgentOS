"""Cross-role exam-prep endpoints: create, and apply after the plan is approved.

Apply is an explicit user action. Reminders are internal (AgentOS inbox). The calendar
batch and each email are staged as external actions that still need their own approval.
"""

from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from fastapi import APIRouter
from pydantic import Field

from agentos.adapters.autonomy_store import SQLiteAutonomyStore
from agentos.domain.agents import ExecutionContext
from agentos.domain.autonomy import ActionApproval, ScheduledReminder
from agentos.domain.base import Definition
from agentos.domain.exam_prep import (
    EXAM_PREP_CONTRACT,
    Address,
    CalendarOutput,
    ExamPrepRequest,
    FollowupsOutput,
    RemindersOutput,
)
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.missions import Mission, MissionStatus, NewEvent, StateConflict
from agentos.services.exam_prep_planning import compile_exam_prep
from agentos.services.execution import ExecutorRegistry
from agentos.services.missions import MissionService
from agentos.services.registry import AgentRegistry
from agentos.services.runtime import RuntimeRepository
from agentos.services.tools import ToolRegistry


class ApplyRequest(Definition):
    reminders: bool = Field(default=True, strict=True)
    calendar: bool = Field(default=True, strict=True)
    emails: tuple[Address, ...] = Field(default=(), max_length=5)


class ApplyResult(Definition):
    reminders_scheduled: int
    actions: tuple[ActionApproval, ...]


def exam_prep_router(
    *,
    role: UserRole,
    missions: MissionService,
    registry: AgentRegistry,
    executors: ExecutorRegistry,
    repository: RuntimeRepository,
    store: SQLiteAutonomyStore,
    tools: ToolRegistry,
    now: Any = lambda: datetime.now(UTC),
) -> APIRouter:
    router = APIRouter()

    @router.post("/workflows/exam-prep", status_code=201)
    def create(request: ExamPrepRequest) -> Mission:
        require_operator(role)
        return missions.create(compile_exam_prep(request, registry, executors))

    @router.post("/workflows/exam-prep/{mission_id}/apply", status_code=201)
    def apply(mission_id: str, request: ApplyRequest) -> ApplyResult:
        require_operator(role)
        mission = repository.get(mission_id)
        if (
            mission.planning is None
            or mission.planning.contract != EXAM_PREP_CONTRACT
            or mission.status != MissionStatus.COMPLETED
        ):
            raise StateConflict("Approve the exam-prep plan before applying it")
        by_id = {t.id: t for t in mission.tasks}
        existing = store.actions(None, mission_id, 500)
        # 1. Validate and plan everything first, so a rejected request changes nothing.
        plans: list[tuple[str, str, dict[str, Any], str]] = []
        if request.calendar:
            events = CalendarOutput.model_validate(by_id["calendar"].outputs or {}).events
            if events:
                plans.append(
                    (
                        "calendar_create_events",
                        "calendar",
                        {
                            "events": [
                                {
                                    "summary": e.summary,
                                    "description": e.description,
                                    "start": e.start.isoformat(),
                                    "end": e.end.isoformat(),
                                }
                                for e in events
                            ]
                        },
                        f"Add {len(events)} study sessions to your calendar",
                    )
                )
        drafts = {
            e.to: e for e in FollowupsOutput.model_validate(by_id["followups"].outputs or {}).emails
        }
        for address in request.emails:
            draft = drafts.get(address)
            if draft is None:
                raise StateConflict(f"The approved plan has no email to {address}")
            plans.append(
                (
                    "gmail_send",
                    "followups",
                    {
                        "to": draft.to,
                        "subject": draft.subject,
                        "body": draft.body,
                        "thread_id": "",
                        "in_reply_to": "",
                    },
                    f"Email {draft.name} <{draft.to}>: {draft.subject}",
                )
            )
        for tool, _, inputs, _ in plans:
            if any(a.tool_id == tool and a.inputs == inputs for a in existing):
                raise StateConflict("That action is already staged or done")
        if request.reminders and store.reminders(mission_id):
            raise StateConflict("Reminders for this plan are already scheduled")
        # 2. Stage external actions (each still needs its own approval).
        staged = [
            tools.stage(
                tool,
                registry.agent(by_id[task_id].agent_id),
                role,
                inputs,
                ExecutionContext(workspace_id="local", mission_id=mission_id, task_id=task_id),
                summary,
                post_review=True,
            )
            for tool, task_id, inputs, summary in plans
        ]
        # 3. Schedule internal reminders last.
        scheduled = 0
        if request.reminders:
            planned = RemindersOutput.model_validate(by_id["reminders"].outputs or {})
            current = now()
            future = [
                ScheduledReminder(
                    id=str(uuid4()),
                    mission_id=mission_id,
                    due_at=r.due_at,
                    title=r.title,
                    body=r.body,
                )
                for r in planned.reminders
                if r.due_at > current
            ]
            store.add_reminders(future)
            scheduled = len(future)
            store.record_mission_event(
                mission_id,
                NewEvent(
                    timestamp=current,
                    actor="local",
                    action="reminders_scheduled",
                    task_id="reminders",
                    details={"count": scheduled},
                ),
            )
        return ApplyResult(reminders_scheduled=scheduled, actions=tuple(staged))

    @router.get("/reminders")
    def list_reminders(
        mission_id: str | None = None, pending_only: bool = False
    ) -> list[ScheduledReminder]:
        return store.reminders(mission_id, pending_only)

    @router.delete("/reminders/{reminder_id}", status_code=204)
    def delete_reminder(reminder_id: str) -> None:
        require_operator(role)
        store.delete_reminder(reminder_id)

    return router
