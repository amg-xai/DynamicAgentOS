"""Generic tool contracts; integrations live outside the domain."""

from datetime import datetime
from typing import Any, Literal, Protocol, Self

from pydantic import Field, field_validator, model_validator

from agentos.domain.activity import Activity, ToolActivitySpec
from agentos.domain.agents import ExecutionContext, Permission, validate_schema
from agentos.domain.autonomy import AutonomyTier, IntegrationMode
from agentos.domain.base import Definition, Identifier, Text
from agentos.domain.governance import UserRole


class ToolDefinition(Definition):
    id: Identifier
    description: Text
    permissions: tuple[Permission, ...] = Field(min_length=1)
    high_impact: bool = False
    tier: AutonomyTier = AutonomyTier.AUTO
    input_schema: dict[str, Any]
    output_schema: dict[str, Any]
    # Display only: how calls appear in the live activity feed.
    activity: ToolActivitySpec | None = None

    _schemas = field_validator("input_schema", "output_schema")(validate_schema)

    @model_validator(mode="after")
    def tier_matches_impact(self) -> Self:
        # high_impact is the legacy flag; both spellings must agree so nothing slips through.
        if self.high_impact != (self.tier == AutonomyTier.APPROVAL):
            raise ValueError("high_impact tools must use the approval tier, and vice versa")
        if Permission.DESTRUCTIVE in self.permissions and self.tier != AutonomyTier.APPROVAL:
            raise ValueError("Destructive tools require the approval tier")
        return self

    @property
    def requires_approval(self) -> bool:
        return self.tier == AutonomyTier.APPROVAL


class ToolExecutor(Protocol):
    async def execute(
        self, inputs: dict[str, Any], context: ExecutionContext
    ) -> dict[str, Any]: ...


class ToolCallEvent(Definition):
    timestamp: datetime
    context: ExecutionContext
    tool_id: Identifier
    role: UserRole
    outcome: Literal["started", "completed", "denied", "failed", "staged"]
    tier: AutonomyTier | None = None
    provider_mode: IntegrationMode | None = None
    latency_ms: int | None = Field(default=None, ge=0)
    error_category: str | None = Field(default=None, max_length=80)
    activity: Activity | None = None
