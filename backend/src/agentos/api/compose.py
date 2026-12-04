"""New emails from a typed goal: write the email, then stop for your approval.

Nothing is sent here. The email is staged as a `gmail_send` action with the exact To, Subject
and Body you will see; it is sent only after you hold to approve it in Approvals.
"""

import logging
import re
import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from agentos.adapters.autonomy_store import SQLiteAutonomyStore
from agentos.domain.agents import ExecutionContext, StructuredGenerator
from agentos.domain.autonomy import ActionStatus
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.missions import (
    Mission,
    MissionValidationError,
    NewEvent,
    StateConflict,
    Task,
    TaskStatus,
)
from agentos.services.compose import (
    EMAIL,
    WRITER,
    EmailDraft,
    EmailRequest,
    read_request,
    template_draft,
)
from agentos.services.registry import AgentRegistry
from agentos.services.runtime import RuntimeRepository
from agentos.services.tools import ToolRegistry

TOOL = "gmail_send"
log = logging.getLogger(__name__)
_PLACEHOLDER = re.compile(r"\[[^\]\n]{1,40}\]")


class ComposeRequest(BaseModel):
    goal: str = Field(min_length=1, max_length=2000)


class EmailEdit(BaseModel):
    """Your changes to a waiting email. The digest is of the version you were looking at."""

    payload_digest: str = Field(min_length=1, max_length=200)
    to: str = Field(min_length=3, max_length=254)
    subject: str = Field(min_length=1, max_length=300)
    body: str = Field(min_length=1, max_length=3000)


async def write_email(req: EmailRequest, generator: StructuredGenerator | None) -> EmailDraft:
    """The model's email when it can write one cleanly; otherwise the template's."""
    if generator is not None:
        try:
            data = await generator.generate(
                WRITER,
                {"to": req.to, "recipient_name": req.recipient_name, "request": req.request},
            )
            subject = " ".join(str(data["subject"]).split())[:120]
            body = str(data["body"]).strip()[:3000]
            if subject and body and not _PLACEHOLDER.search(subject + body):
                return EmailDraft(to=req.to, subject=subject, body=body, written_by="model")
        except Exception as exc:  # no allowance, no model, bad output: write it plainly
            log.warning("Email writer fell back to the template: %s", type(exc).__name__)
    return template_draft(req)


def compose_router(
    *,
    role: UserRole,
    registry: AgentRegistry,
    tools: ToolRegistry,
    repository: RuntimeRepository,
    generator: StructuredGenerator | None,
    actions: SQLiteAutonomyStore,
) -> APIRouter:
    router = APIRouter()

    @router.post("/mail/compose", status_code=201)
    async def compose(body: ComposeRequest) -> dict[str, Any]:
        require_operator(role)
        req = read_request(body.goal)
        sender = next((a for a in registry.agents() if TOOL in a.tools), None)
        if sender is None:
            raise StateConflict("No agent may send email (install the Mail role)")
        role_id = next((r.id for r in registry.roles() if sender.id in r.agents), None)
        if role_id is None:
            raise StateConflict("The email agent belongs to no installed role")
        draft = await write_email(req, generator)
        inputs = {
            "to": draft.to,
            "subject": draft.subject,
            "body": draft.body,
            "thread_id": "",
            "in_reply_to": "",
        }
        # A one-step record, so the email has a goal, a history and an audit trail like
        # every mission. Writing it is all it did; sending waits for your approval.
        stamp = datetime.now(UTC)
        mission = repository.create(
            Mission(
                id=str(uuid.uuid4()),
                goal=body.goal,
                role_id=role_id,
                workspace_id="local",
                tasks=(
                    Task(
                        id="compose",
                        title="Write the email",
                        agent_id=sender.id,
                        status=TaskStatus.COMPLETED,
                        outputs={**inputs, "written_by": draft.written_by},
                    ),
                ),
                version=1,
                created_at=stamp,
                updated_at=stamp,
            ),
            [
                NewEvent(timestamp=stamp, actor="local", action="mission_created"),
                NewEvent(
                    timestamp=stamp,
                    actor="local",
                    action="task_completed",
                    task_id="compose",
                    details={"kind": "new_email", "written_by": draft.written_by},
                ),
            ],
        )
        how = "" if draft.written_by == "model" else " (written without the AI model)"
        action = tools.stage(
            TOOL,
            sender,
            role,
            inputs,
            ExecutionContext(workspace_id="local", mission_id=mission.id, task_id="compose"),
            f"Send '{draft.subject}' to {draft.to}{how}"[:500],
            post_review=True,
        )
        return {**action.model_dump(mode="json"), "written_by": draft.written_by}

    @router.post("/mail/emails/{action_id}/edit", status_code=201)
    def edit(action_id: str, body: EmailEdit) -> dict[str, Any]:
        """Replace a waiting email with your edited version; it still waits for approval.

        The edited email is staged as a new action with its own digest, so what you approve
        is exactly what you saw after editing. The old one is denied, so it can never be sent.
        """
        require_operator(role)
        old = actions.action(action_id)
        if old.tool_id != TOOL or old.status != ActionStatus.PENDING:
            raise StateConflict("Only an email that is still waiting for approval can be edited")
        if old.payload_digest != body.payload_digest:
            raise StateConflict("This email changed since you opened it; refresh and edit again")
        to = body.to.strip()
        if not EMAIL.fullmatch(to):
            raise MissionValidationError(f"'{to}' is not an email address")
        inputs = {
            **old.inputs,
            "to": to,
            "subject": " ".join(body.subject.split()),
            "body": body.body.strip(),
        }
        if inputs == old.inputs:
            return old.model_dump(mode="json")
        sender = next((a for a in registry.agents() if a.id == old.agent_id), None)
        if sender is None:
            raise StateConflict("The email agent is no longer installed")
        edited = tools.stage(
            TOOL,
            sender,
            role,
            inputs,
            ExecutionContext(workspace_id="local", mission_id=old.mission_id, task_id=old.task_id),
            f"Send '{inputs['subject']}' to {to} (edited by you)"[:500],
            post_review=True,
        )
        actions.decide(action_id, old.payload_digest, False, actor="local")
        return edited.model_dump(mode="json")

    return router
