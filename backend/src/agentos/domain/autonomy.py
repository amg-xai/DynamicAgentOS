"""Autonomy tiers, staged external actions, standing missions and budgets.

Tiers are enforced by the tool registry, never by prompts:
- AUTO: read-only research, comparison, planning, drafting, monitoring.
- AUTO_NOTIFY: low-risk writes that stay inside AgentOS; the user is notified.
- APPROVAL: anything that leaves AgentOS or changes the real world. The exact call
  is staged, bound to a digest, executed once after approval, then audited.
"""

from datetime import datetime, time
from enum import StrEnum
from typing import Annotated, Any, Literal, Self

from pydantic import Field, model_validator

from agentos.domain.base import Definition, Identifier, Text
from agentos.domain.governance import payload_digest

Digest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class AutonomyTier(StrEnum):
    AUTO = "auto"
    AUTO_NOTIFY = "auto_notify"
    APPROVAL = "approval"


class IntegrationMode(StrEnum):
    OFFLINE = "offline"
    FREE = "free"
    LIVE = "live"


# ---------------------------------------------------------------- staged actions


class ActionStatus(StrEnum):
    PENDING = "PENDING"
    APPROVED = "APPROVED"
    DENIED = "DENIED"
    EXECUTING = "EXECUTING"
    EXECUTED = "EXECUTED"
    FAILED = "FAILED"


def action_payload(
    *, tool_id: str, agent_id: str, mission_id: str, task_id: str, inputs: dict[str, Any]
) -> dict[str, Any]:
    """The exact evidence a human approves. Any change produces a different digest."""
    return {
        "tool_id": tool_id,
        "agent_id": agent_id,
        "mission_id": mission_id,
        "task_id": task_id,
        "inputs": inputs,
    }


class ActionApproval(Definition):
    id: Text
    mission_id: Text
    task_id: Identifier
    agent_id: Identifier
    tool_id: Identifier
    summary: str = Field(min_length=1, max_length=500)
    inputs: dict[str, Any]
    payload_digest: Digest
    provider_mode: IntegrationMode
    status: ActionStatus = ActionStatus.PENDING
    created_at: datetime
    decided_at: datetime | None = None
    decided_by: str | None = None
    executed_at: datetime | None = None
    result: dict[str, Any] | None = None
    error: str | None = None

    def evidence(self) -> dict[str, Any]:
        return action_payload(
            tool_id=self.tool_id,
            agent_id=self.agent_id,
            mission_id=self.mission_id,
            task_id=self.task_id,
            inputs=self.inputs,
        )

    def digest_matches(self) -> bool:
        return payload_digest(self.evidence()) == self.payload_digest


class ActionDecision(Definition):
    decision: Literal["approve", "deny"]
    payload_digest: Digest
    confirm: bool = Field(default=False, strict=True)

    @model_validator(mode="after")
    def explicit_confirmation(self) -> Self:
        if self.decision == "approve" and not self.confirm:
            raise ValueError("Approving an external action requires confirm=true")
        return self


# ---------------------------------------------------------------- budgets


class Budget(Definition):
    max_tool_calls: int = Field(default=40, ge=1, le=500, strict=True)
    max_tokens: int = Field(default=50_000, ge=1_000, le=2_000_000, strict=True)
    max_runtime_seconds: int = Field(default=300, ge=10, le=3_600, strict=True)


class BudgetUsage(Definition):
    tool_calls: int = 0
    tokens: int = 0


# ---------------------------------------------------------------- standing missions

Weekday = Annotated[int, Field(ge=0, le=6)]  # Monday == 0


class IntervalTrigger(Definition):
    kind: Literal["interval"] = "interval"
    every_minutes: int = Field(ge=15, le=10_080, strict=True)


class DailyTrigger(Definition):
    """Wall-clock time in the machine's local timezone."""

    kind: Literal["daily"] = "daily"
    at: time
    weekdays: tuple[Weekday, ...] = Field(default=(0, 1, 2, 3, 4, 5, 6), min_length=1)


class OnceTrigger(Definition):
    """Run one time, at (or within 6 hours after) this moment; then it is done."""

    kind: Literal["once"] = "once"
    at: datetime


class EventTrigger(Definition):
    """Fired by the API or a signed webhook (for example from n8n)."""

    kind: Literal["event"] = "event"
    event: Identifier


Trigger = Annotated[
    IntervalTrigger | DailyTrigger | OnceTrigger | EventTrigger, Field(discriminator="kind")
]


class StandingMissionCreate(Definition):
    name: str = Field(min_length=1, max_length=120)
    role_id: Identifier
    goal: str = Field(min_length=1, max_length=2000)
    trigger: Trigger
    budget: Budget = Budget()
    enabled: bool = Field(default=True, strict=True)


class StandingRunOutcome(StrEnum):
    LAUNCHED = "launched"
    COMPLETED = "completed"
    FAILED = "failed"
    KILLED = "killed"
    BUDGET_EXCEEDED = "budget_exceeded"


class StandingMission(StandingMissionCreate):
    id: Text
    created_at: datetime
    updated_at: datetime
    last_run_at: datetime | None = None
    last_outcome: StandingRunOutcome | None = None
    last_mission_id: str | None = None
    last_error: str | None = Field(default=None, max_length=500)
    run_count: int = Field(default=0, ge=0)


class StandingMissionUpdate(Definition):
    enabled: bool | None = Field(default=None, strict=True)
    budget: Budget | None = None


# ---------------------------------------------------------------- notifications & prefs


class Notification(Definition):
    id: Text
    created_at: datetime
    title: str = Field(min_length=1, max_length=160)
    body: str = Field(max_length=2000)
    level: Literal["info", "action_required", "warning"] = "info"
    mission_id: str | None = None
    action_id: str | None = None
    read: bool = False


class ScheduledReminder(Definition):
    id: Text
    mission_id: str | None = None
    due_at: datetime
    title: str = Field(min_length=1, max_length=160)
    body: str = Field(default="", max_length=2000)
    delivered: bool = False


class PreferenceValue(Definition):
    value: Any


class RolePreference(Definition):
    role_id: Identifier
    key: Identifier
    value: Any
    updated_at: datetime


# ---------------------------------------------------------------- observability


class IntegrationCallEvent(Definition):
    timestamp: datetime
    provider: Identifier
    operation: Identifier
    mode: IntegrationMode
    source: Literal["live", "cache", "fixture"]
    outcome: Literal["ok", "degraded", "failed"]
    latency_ms: int = Field(ge=0)
    error_category: str | None = Field(default=None, max_length=80)
    mission_id: str | None = None
    tokens: int | None = Field(default=None, ge=0)
