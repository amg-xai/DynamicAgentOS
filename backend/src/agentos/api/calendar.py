"""Single calendar events from a typed goal: read the event, then stop for your approval.

Nothing is written to Google Calendar here. The event is staged as a `calendar_create_event`
action; it is created only after you approve it in Approvals (hold to approve).
"""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from agentos.domain.agents import ExecutionContext
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.missions import Mission, NewEvent, StateConflict, Task, TaskStatus
from agentos.services.quick_event import parse_event
from agentos.services.registry import AgentRegistry
from agentos.services.routing import CALENDAR_ROLE_ID
from agentos.services.runtime import RuntimeRepository
from agentos.services.tools import ToolRegistry

TOOL = "calendar_create_event"
__all__ = ["CALENDAR_ROLE_ID", "calendar_router"]


class EventRequest(BaseModel):
    goal: str = Field(min_length=1, max_length=500)


def calendar_router(
    *,
    role: UserRole,
    registry: AgentRegistry,
    tools: ToolRegistry,
    repository: RuntimeRepository,
    now: Callable[[], datetime] = lambda: datetime.now().astimezone(),
) -> APIRouter:
    router = APIRouter()

    @router.post("/calendar/events/preview")
    def preview(body: EventRequest) -> dict[str, Any]:
        event = parse_event(body.goal, now())
        return {
            "summary": event.summary,
            "start": event.start.isoformat(),
            "end": event.end.isoformat(),
            "assumed": event.assumed,
            "description": event.describe(),
        }

    @router.post("/calendar/events", status_code=201)
    def stage(body: EventRequest) -> dict[str, Any]:
        require_operator(role)
        event = parse_event(body.goal, now())
        writer = next((a for a in registry.agents() if TOOL in a.tools), None)
        if writer is None:
            raise StateConflict("No agent may add calendar events (install the Mail role)")
        role_id = next((r.id for r in registry.roles() if writer.id in r.agents), None)
        if role_id is None:
            raise StateConflict("The calendar agent belongs to no installed role")
        inputs = {
            "summary": event.summary,
            "description": f"Added by AgentOS from: {body.goal}"[:1000],
            "start": event.start.isoformat(),
            "end": event.end.isoformat(),
        }
        # A one-step record, so the event has a goal, a history and an audit trail like
        # every mission. Reading the event is all it did; the write waits for approval.
        stamp = datetime.now(UTC)
        mission = repository.create(
            Mission(
                id=str(uuid.uuid4()),
                goal=body.goal,
                role_id=role_id,
                workspace_id="local",
                tasks=(
                    Task(
                        id="event",
                        title="Read the event from your goal",
                        agent_id=writer.id,
                        status=TaskStatus.COMPLETED,
                        outputs={**inputs, "assumed": event.assumed},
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
                    task_id="event",
                    details={"kind": "calendar_event"},
                ),
            ],
        )
        action = tools.stage(
            TOOL,
            writer,
            role,
            inputs,
            ExecutionContext(workspace_id="local", mission_id=mission.id, task_id="event"),
            event.describe()[:500],
            post_review=True,
        )
        return action.model_dump(mode="json")

    return router
