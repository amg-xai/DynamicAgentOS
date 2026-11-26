"""No tool can perform an EXECUTE action without a matching, approved, unconsumed record."""

import asyncio
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from agentos.adapters.autonomy_store import SQLiteAutonomyStore
from agentos.adapters.sqlite import SQLiteMissionRepository
from agentos.domain.agents import AgentDefinition, ExecutionContext, Permission
from agentos.domain.autonomy import ActionDecision, ActionStatus
from agentos.domain.governance import PermissionDenied, UserRole
from agentos.domain.missions import Mission, StateConflict, Task
from agentos.domain.tools import ToolCallEvent
from agentos.integrations.catalog import NOTIFY_EXTERNAL
from agentos.services.budgets import BudgetGuard
from agentos.services.tools import ToolRegistry

OBJ = {"type": "object"}


class CountingSender:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def execute(self, inputs: dict[str, Any], context: ExecutionContext) -> dict[str, Any]:
        self.calls.append(inputs)
        provenance = {"mode": "offline", "source": "fixture", "degraded": False, "notice": None}
        return {"delivered": False, "channel": "simulated", "provenance": provenance}


def sender_agent(permissions: tuple[Permission, ...] = (Permission.EXECUTE,)) -> AgentDefinition:
    return AgentDefinition(
        id="mailer",
        name="Mailer",
        description="d",
        role="r",
        instructions="i",
        tools=("notify_external",),
        permissions=permissions,
        input_schema=OBJ,
        output_schema=OBJ,
    )


@pytest.fixture
def world(tmp_path: Path) -> dict[str, Any]:
    repository = SQLiteMissionRepository(tmp_path / "agentos.sqlite3")
    now = datetime.now(UTC)
    repository.create(
        Mission(
            id="m1",
            goal="g",
            role_id="r",
            workspace_id="local",
            tasks=(Task(id="t1", title="T", agent_id="mailer"),),
            version=1,
            created_at=now,
            updated_at=now,
        ),
        [],
    )
    store = SQLiteAutonomyStore(repository.path)
    events: list[ToolCallEvent] = []
    sender = CountingSender()
    tools = ToolRegistry(
        events.append, ledger=store, action_audit=store.record_action_event, notifier=store
    )
    tools.register(NOTIFY_EXTERNAL, sender)
    return {
        "repository": repository,
        "store": store,
        "tools": tools,
        "events": events,
        "sender": sender,
    }


CTX = ExecutionContext(workspace_id="local", mission_id="m1", task_id="t1")
MESSAGE = {"title": "Hi", "body": "Exam in 20 days"}


def stage(world: dict[str, Any]) -> Any:
    return world["tools"].stage(
        "notify_external", sender_agent(), UserRole.OPERATOR, MESSAGE, CTX, "Send a reminder"
    )


def test_execute_path_refuses_approval_tier(world: dict[str, Any]) -> None:
    with pytest.raises(PermissionDenied):
        asyncio.run(
            world["tools"].execute("notify_external", sender_agent(), UserRole.ADMIN, MESSAGE, CTX)
        )
    assert world["sender"].calls == []


def test_stage_records_pending_evidence_and_notifies(world: dict[str, Any]) -> None:
    action = stage(world)
    assert action.status == ActionStatus.PENDING and action.digest_matches()
    assert world["events"][-1].outcome == "staged"
    (note,) = world["store"].notifications()
    assert note.level == "action_required" and note.action_id == action.id
    assert any(e.action == "action_staged" for e in world["repository"].events("m1"))
    assert world["sender"].calls == []


def test_unapproved_action_cannot_dispatch(world: dict[str, Any]) -> None:
    action = stage(world)
    with pytest.raises(StateConflict):
        asyncio.run(
            world["tools"].dispatch_approved(action.id, action.payload_digest, UserRole.ADMIN)
        )
    assert world["sender"].calls == []


def test_denied_action_cannot_dispatch(world: dict[str, Any]) -> None:
    action = stage(world)
    world["store"].decide(action.id, action.payload_digest, approve=False, actor="local")
    with pytest.raises(StateConflict):
        asyncio.run(
            world["tools"].dispatch_approved(action.id, action.payload_digest, UserRole.ADMIN)
        )
    assert world["sender"].calls == []


def test_wrong_digest_cannot_approve(world: dict[str, Any]) -> None:
    action = stage(world)
    with pytest.raises(StateConflict):
        world["store"].decide(action.id, "f" * 64, approve=True, actor="local")


def test_approved_action_runs_exactly_once(world: dict[str, Any]) -> None:
    action = stage(world)
    world["store"].decide(action.id, action.payload_digest, approve=True, actor="local")
    done = asyncio.run(
        world["tools"].dispatch_approved(action.id, action.payload_digest, UserRole.OPERATOR)
    )
    assert done.status == ActionStatus.EXECUTED
    assert world["sender"].calls == [MESSAGE]
    with pytest.raises(StateConflict):
        asyncio.run(
            world["tools"].dispatch_approved(action.id, action.payload_digest, UserRole.OPERATOR)
        )
    assert len(world["sender"].calls) == 1
    actions = [e.action for e in world["repository"].events("m1")]
    assert {"action_decided", "tool_started", "tool_completed", "action_executed"} <= set(actions)


def test_tampered_evidence_is_refused(world: dict[str, Any]) -> None:
    action = stage(world)
    world["store"].decide(action.id, action.payload_digest, approve=True, actor="local")
    tampered = action.model_copy(
        update={"status": ActionStatus.APPROVED, "inputs": {"title": "Hi", "body": "Wire money"}}
    )
    with sqlite3.connect(world["repository"].path) as connection:
        connection.execute(
            "UPDATE action_approvals SET payload = ? WHERE id = ?",
            (tampered.model_dump_json(), action.id),
        )
    done = asyncio.run(
        world["tools"].dispatch_approved(action.id, action.payload_digest, UserRole.OPERATOR)
    )
    assert done.status == ActionStatus.FAILED
    assert world["sender"].calls == []


def test_viewer_cannot_stage_or_dispatch(world: dict[str, Any]) -> None:
    with pytest.raises(PermissionDenied):
        world["tools"].stage("notify_external", sender_agent(), UserRole.VIEWER, MESSAGE, CTX, "x")
    with pytest.raises(PermissionDenied):
        asyncio.run(world["tools"].dispatch_approved("any", "0" * 64, UserRole.VIEWER))


def test_agent_without_execute_permission_cannot_stage(world: dict[str, Any]) -> None:
    with pytest.raises(PermissionDenied):
        world["tools"].stage(
            "notify_external",
            sender_agent((Permission.READ,)),
            UserRole.ADMIN,
            MESSAGE,
            CTX,
            "x",
        )


def test_approval_requires_explicit_confirmation() -> None:
    with pytest.raises(ValidationError):
        ActionDecision(decision="approve", payload_digest="0" * 64)
    assert ActionDecision(decision="deny", payload_digest="0" * 64).decision == "deny"


def test_staging_counts_against_budget(world: dict[str, Any]) -> None:
    from agentos.domain.autonomy import Budget
    from agentos.services.budgets import BudgetExceeded

    budgets = BudgetGuard()
    budgets.open("m1", Budget(max_tool_calls=1))
    tools = ToolRegistry(lambda e: None, ledger=world["store"], budgets=budgets)
    tools.register(NOTIFY_EXTERNAL, world["sender"])
    tools.stage("notify_external", sender_agent(), UserRole.OPERATOR, MESSAGE, CTX, "one")
    with pytest.raises(BudgetExceeded):
        tools.stage("notify_external", sender_agent(), UserRole.OPERATOR, MESSAGE, CTX, "two")
    assert budgets.exceeded("m1")
