"""Email & Task Manager endpoints, post-approval staging and its standing launcher.

After you approve a digest, individual items can be staged as external actions. Their
inputs come only from the approved outputs and fetched metadata (recipient = original
sender, thread and Message-ID from Gmail), never from the request body, and each staged
action still needs its own digest-bound approval in the action inbox.
"""

from collections.abc import Callable
from datetime import timedelta
from typing import Any, Literal

from fastapi import APIRouter
from pydantic import Field

from agentos.adapters.workspace import WorkspaceStore
from agentos.domain.agents import ExecutionContext
from agentos.domain.autonomy import ActionApproval, ActionStatus, StandingMission
from agentos.domain.base import Definition
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.mail import (
    MAIL_CONTRACT,
    CalendarSuggestion,
    Draft,
    DraftOutput,
    EmailId,
    EmailMessage,
    MailRequest,
    SummaryOutput,
    TasksOutput,
)
from agentos.domain.missions import Mission, MissionStatus, StateConflict
from agentos.services.execution import ExecutorRegistry
from agentos.services.mail_planning import compile_mail
from agentos.services.missions import MissionService
from agentos.services.orchestration import Orchestrator
from agentos.services.registry import AgentRegistry
from agentos.services.runtime import RuntimeRepository
from agentos.services.tools import ToolRegistry

VIP_KEY = "vip_senders"


class MailWorkflowRequest(Definition):
    goal: str = Field(default="Triage my recent email", min_length=1, max_length=2000)
    query: str | None = Field(default=None, min_length=1, max_length=300)
    max_results: int | None = Field(default=None, ge=1, le=25)
    vip_senders: tuple[str, ...] | None = Field(default=None, max_length=50)


class StageRequest(Definition):
    kind: Literal["send_draft", "archive", "calendar_event"]
    email_id: EmailId


def vip_preference(memory: WorkspaceStore) -> tuple[str, ...]:
    for preference in memory.preferences("mail"):
        if preference.key == VIP_KEY and isinstance(preference.value, list):
            return tuple(str(item).lower() for item in preference.value[:50])
    return ()


def build_request(body: MailWorkflowRequest, memory: WorkspaceStore) -> MailRequest:
    data: dict[str, Any] = {"goal": body.goal}
    if body.query is not None:
        data["query"] = body.query
    if body.max_results is not None:
        data["max_results"] = body.max_results
    data["vip_senders"] = (
        body.vip_senders if body.vip_senders is not None else vip_preference(memory)
    )
    return MailRequest.model_validate(data)


def staged_inputs(
    mission: Mission, request: StageRequest, *, require_approved: bool = True
) -> tuple[str, str, dict[str, Any], str]:
    """(tool, task id, exact inputs, summary) from the approved mission only.

    `require_approved=False` only previews what approval would do; nothing is staged from it.
    """
    if (
        mission.planning is None
        or mission.planning.contract != MAIL_CONTRACT
        or (require_approved and mission.status != MissionStatus.COMPLETED)
    ):
        raise StateConflict("Approve the email digest before staging any action")
    by_id = {task.id: task for task in mission.tasks}
    summary = SummaryOutput.model_validate(by_id["summarize"].outputs or {})
    messages: dict[str, EmailMessage] = {m.id: m for m in summary.messages}
    message = messages.get(request.email_id)
    if message is None or message.suspicious:
        raise StateConflict("Only unflagged emails from the approved digest can be acted on")
    if request.kind == "send_draft":
        drafts: dict[str, Draft] = {
            d.email_id: d for d in DraftOutput.model_validate(by_id["draft"].outputs or {}).drafts
        }
        draft = drafts.get(request.email_id)
        if draft is None:
            raise StateConflict("The approved digest has no draft for that email")
        return (
            "gmail_send",
            "draft",
            {
                "to": message.sender,
                "subject": draft.subject,
                "body": draft.body,
                "thread_id": message.thread_id,
                "in_reply_to": message.rfc_message_id,
            },
            f"Send reply to {message.sender}: {draft.subject}",
        )
    if request.kind == "archive":
        archive = DraftOutput.model_validate(by_id["draft"].outputs or {}).archive_suggestions
        if request.email_id not in archive:
            raise StateConflict("That email was not suggested for archiving")
        return (
            "gmail_archive",
            "draft",
            {"message_id": message.id},
            f"Archive '{message.subject}' from {message.sender}",
        )
    events: dict[str, CalendarSuggestion] = {
        e.email_id: e
        for e in TasksOutput.model_validate(by_id["tasks"].outputs or {}).calendar_suggestions
    }
    event = events.get(request.email_id)
    if event is None:
        raise StateConflict("The approved digest has no calendar suggestion for that email")
    end = event.end if event.end > event.start else event.start + timedelta(hours=1)
    return (
        "calendar_create_event",
        "tasks",
        {
            "summary": event.summary,
            "description": f"From an email by {message.sender} (subject: {message.subject})"[:1000],
            "start": event.start.isoformat(),
            "end": end.isoformat(),
        },
        f"Add '{event.summary}' to your calendar on {event.start:%d %b %Y %H:%M}",
    )


class MailLauncher:
    """Standing missions for `mail` run a fresh triage (e.g. daily 8am)."""

    def __init__(
        self,
        *,
        missions: MissionService,
        repository: RuntimeRepository,
        orchestrator: Orchestrator,
        memory: WorkspaceStore,
        registry: AgentRegistry,
        executors: ExecutorRegistry,
    ) -> None:
        self.missions = missions
        self.repository = repository
        self.orchestrator = orchestrator
        self.memory = memory
        self.registry = registry
        self.executors = executors

    async def create(self, standing: StandingMission, event: dict[str, Any] | None) -> str:
        # Event data is untrusted and unused; the triage reads the mailbox itself.
        request = build_request(MailWorkflowRequest(goal=standing.goal), self.memory)
        return self.missions.create(compile_mail(request, self.registry, self.executors)).id

    async def run(self, mission_id: str) -> MissionStatus:
        mission = self.repository.get(mission_id)
        finished = await self.orchestrator.run(mission_id, mission.version, UserRole.OPERATOR)
        return finished.status


def mail_router(
    *,
    role: UserRole,
    missions: MissionService,
    registry: AgentRegistry,
    executors: ExecutorRegistry,
    repository: RuntimeRepository,
    memory: WorkspaceStore,
    tools: ToolRegistry,
    actions: Callable[[ActionStatus | None, str | None, int], list[ActionApproval]],
) -> APIRouter:
    router = APIRouter()

    @router.post("/workflows/mail", status_code=201)
    def create_mail(request: MailWorkflowRequest) -> Mission:
        require_operator(role)
        return missions.create(compile_mail(build_request(request, memory), registry, executors))

    @router.post("/workflows/mail/{mission_id}/stage", status_code=201)
    def stage(mission_id: str, request: StageRequest) -> ActionApproval:
        require_operator(role)
        mission = repository.get(mission_id)
        tool_id, task_id, inputs, summary = staged_inputs(mission, request)
        for existing in actions(None, mission_id, 500):
            if (
                existing.tool_id == tool_id
                and existing.inputs == inputs
                and existing.status not in (ActionStatus.DENIED, ActionStatus.FAILED)
            ):
                raise StateConflict("This action is already staged or done")
        task = next(t for t in mission.tasks if t.id == task_id)
        staged: ActionApproval = tools.stage(
            tool_id,
            registry.agent(task.agent_id),
            role,
            inputs,
            ExecutionContext(workspace_id="local", mission_id=mission_id, task_id=task_id),
            summary,
            post_review=True,
        )
        return staged

    return router
