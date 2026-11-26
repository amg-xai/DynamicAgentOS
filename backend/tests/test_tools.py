import asyncio
from typing import Any

import pytest
from jsonschema import ValidationError

from agentos.domain.agents import AgentDefinition, ExecutionContext, Permission
from agentos.domain.autonomy import AutonomyTier
from agentos.domain.governance import PermissionDenied, UserRole
from agentos.domain.tools import ToolCallEvent, ToolDefinition
from agentos.services.tools import ToolRegistry

OBJ = {
    "type": "object",
    "properties": {"q": {"type": "string", "maxLength": 10}},
    "additionalProperties": False,
}
CTX = ExecutionContext(workspace_id="local", mission_id="m", task_id="t")


class Echo:
    async def execute(self, inputs: dict[str, Any], context: ExecutionContext) -> dict[str, Any]:
        return {"q": inputs.get("q", "")}


def agent(tools: tuple[str, ...], perms: tuple[Permission, ...]) -> AgentDefinition:
    return AgentDefinition(
        id="a",
        name="A",
        description="d",
        role="r",
        instructions="i",
        tools=tools,
        permissions=perms,
        input_schema=OBJ,
        output_schema=OBJ,
    )


def registry(
    events: list[ToolCallEvent],
    permissions: tuple[Permission, ...] = (Permission.READ,),
    high_impact: bool = False,
) -> ToolRegistry:
    tools = ToolRegistry(events.append)
    tools.register(
        ToolDefinition(
            id="echo",
            description="d",
            permissions=permissions,
            high_impact=high_impact,
            tier=AutonomyTier.APPROVAL if high_impact else AutonomyTier.AUTO,
            input_schema=OBJ,
            output_schema=OBJ,
        ),
        Echo(),
    )
    return tools


def test_permitted_call_is_audited() -> None:
    events: list[ToolCallEvent] = []
    reader = agent(("echo",), (Permission.READ,))
    out = asyncio.run(registry(events).execute("echo", reader, UserRole.VIEWER, {"q": "hi"}, CTX))
    assert out == {"q": "hi"}
    assert [e.outcome for e in events] == ["started", "completed"]


def test_agent_without_tool_is_denied_and_audited() -> None:
    events: list[ToolCallEvent] = []
    toolless = agent((), (Permission.READ,))
    with pytest.raises(PermissionDenied):
        asyncio.run(registry(events).execute("echo", toolless, UserRole.ADMIN, {}, CTX))
    assert [e.outcome for e in events] == ["denied"]


def test_viewer_cannot_use_write_tool() -> None:
    events: list[ToolCallEvent] = []
    writer = agent(("echo",), (Permission.WRITE,))
    tools = registry(events, permissions=(Permission.WRITE,))
    with pytest.raises(PermissionDenied):
        asyncio.run(tools.execute("echo", writer, UserRole.VIEWER, {}, CTX))


def test_high_impact_dispatch_refused_without_approval() -> None:
    events: list[ToolCallEvent] = []
    runner = agent(("echo",), (Permission.EXECUTE,))
    tools = registry(events, permissions=(Permission.EXECUTE,), high_impact=True)
    with pytest.raises(PermissionDenied):
        asyncio.run(tools.execute("echo", runner, UserRole.ADMIN, {}, CTX))


def test_input_schema_enforced() -> None:
    events: list[ToolCallEvent] = []
    reader = agent(("echo",), (Permission.READ,))
    with pytest.raises(ValidationError):
        asyncio.run(
            registry(events).execute("echo", reader, UserRole.OPERATOR, {"q": "x" * 11}, CTX)
        )
    assert [e.outcome for e in events] == ["failed"]
