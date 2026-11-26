"""Permission checks, autonomy tiers and audit around every registered tool.

- auto / auto_notify tools run through `execute` after permission and schema checks.
- approval-tier tools can never run through `execute`. They are `stage`d as an exact,
  digest-bound action; only `dispatch_approved` runs them, and only after the action
  ledger atomically claims a matching APPROVED record. Each approval executes once.
"""

import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Protocol
from uuid import uuid4

from jsonschema import Draft202012Validator
from pydantic import ValidationError

from agentos.domain.activity import Activity
from agentos.domain.agents import AgentDefinition, ExecutionContext, Permission
from agentos.domain.autonomy import (
    ActionApproval,
    AutonomyTier,
    IntegrationMode,
    action_payload,
)
from agentos.domain.governance import (
    PermissionDenied,
    UserRole,
    payload_digest,
    require_operator,
)
from agentos.domain.tools import ToolCallEvent, ToolDefinition, ToolExecutor
from agentos.services.budgets import BudgetGuard

ALLOWED = {
    UserRole.VIEWER: frozenset({Permission.READ}),
    UserRole.OPERATOR: frozenset({Permission.READ, Permission.WRITE, Permission.EXECUTE}),
    UserRole.ADMIN: frozenset(Permission),
}


class ActionLedger(Protocol):
    def stage(self, action: ActionApproval) -> ActionApproval: ...
    def claim_for_execution(self, action_id: str, payload_digest: str) -> ActionApproval: ...
    def finish(
        self, action_id: str, *, result: dict[str, Any] | None, error: str | None
    ) -> ActionApproval: ...


class Notifier(Protocol):
    def notify(
        self,
        title: str,
        body: str,
        *,
        level: str = "info",
        mission_id: str | None = None,
        action_id: str | None = None,
    ) -> object: ...


class ToolRegistry:
    def __init__(
        self,
        audit: Callable[[ToolCallEvent], None],
        *,
        ledger: ActionLedger | None = None,
        action_audit: Callable[[ToolCallEvent], None] | None = None,
        notifier: Notifier | None = None,
        budgets: BudgetGuard | None = None,
        mode_of: Callable[[str], IntegrationMode | None] | None = None,
        activity_audit: Callable[[ExecutionContext, Activity], None] | None = None,
    ) -> None:
        self._tools: dict[str, tuple[ToolDefinition, ToolExecutor]] = {}
        self._audit = audit
        self._ledger = ledger
        # Approved actions run after the mission's run claim is released, so their
        # audit goes to the mission log without requiring a claim.
        self._action_audit = action_audit or audit
        self._notifier = notifier
        self._budgets = budgets
        self._mode_of = mode_of or (lambda tool_id: None)
        self._activity_audit = activity_audit

    def register(self, definition: ToolDefinition, executor: ToolExecutor) -> None:
        if definition.id in self._tools:
            raise ValueError(f"Duplicate tool: {definition.id}")
        self._tools[definition.id] = (definition.model_copy(deep=True), executor)

    def ids(self) -> frozenset[str]:
        return frozenset(self._tools)

    def definition(self, tool_id: str) -> ToolDefinition:
        return self._tools[tool_id][0].model_copy(deep=True)

    def definitions(self) -> list[ToolDefinition]:
        return [self.definition(key) for key in sorted(self._tools)]

    # ------------------------------------------------------------------ helpers

    def _lookup(self, tool_id: str) -> tuple[ToolDefinition, ToolExecutor]:
        if tool_id not in self._tools:
            raise ValueError(f"Unknown tool: {tool_id}")
        return self._tools[tool_id]

    @staticmethod
    def _authorize(definition: ToolDefinition, agent: AgentDefinition, role: UserRole) -> None:
        needed = set(definition.permissions)
        if (
            definition.id not in agent.tools
            or not needed <= set(agent.permissions)
            or not needed <= ALLOWED[role]
        ):
            raise PermissionDenied("Tool is outside the user or agent's permitted capabilities")

    def _event(
        self,
        definition: ToolDefinition | None,
        tool_id: str,
        role: UserRole,
        context: ExecutionContext,
        outcome: str,
        *,
        started: float | None = None,
        error: Exception | None = None,
        activity: Activity | None = None,
    ) -> ToolCallEvent:
        return ToolCallEvent(
            timestamp=datetime.now(UTC),
            context=context,
            tool_id=tool_id,
            role=role,
            outcome=outcome,  # type: ignore[arg-type]
            tier=definition.tier if definition else None,
            provider_mode=self._mode_of(tool_id),
            latency_ms=None if started is None else int((time.monotonic() - started) * 1000),
            error_category=None if error is None else type(error).__name__[:80],
            activity=activity,
        )

    def _activity(
        self,
        definition: ToolDefinition,
        agent: AgentDefinition,
        inputs: dict[str, Any],
        outputs: dict[str, Any] | None = None,
    ) -> Activity | None:
        """Display line built from the real call. Never allowed to break the call itself."""
        spec = definition.activity
        if spec is None:
            return None
        try:
            return Activity(
                agent_id=agent.id,
                verb=spec.verb,
                icon=spec.icon,
                subject=spec.subject(inputs),
                count=spec.count(outputs),
                mode=self._mode_of(definition.id),
            )
        except (ValidationError, ValueError, TypeError):
            return None

    def record_activity(
        self, agent: AgentDefinition, context: ExecutionContext, activity: Activity
    ) -> None:
        """An agent reports a step between tool calls (e.g. "comparing 6 options").

        It may only speak for itself, and only while it owns a running task; the
        repository enforces the run claim exactly as it does for tool audits.
        """
        if activity.agent_id != agent.id:
            raise PermissionDenied("An agent can only report its own activity")
        if self._activity_audit is None:
            return
        self._activity_audit(context, activity)

    # ------------------------------------------------------------------ auto tiers

    async def execute(
        self,
        tool_id: str,
        agent: AgentDefinition,
        role: UserRole,
        inputs: dict[str, Any],
        context: ExecutionContext,
    ) -> dict[str, Any]:
        definition = self._tools[tool_id][0] if tool_id in self._tools else None
        started = time.monotonic()
        try:
            return await self._execute(tool_id, agent, role, inputs, context, started)
        except Exception as exc:
            self._audit(
                self._event(
                    definition,
                    tool_id,
                    role,
                    context,
                    "denied" if isinstance(exc, PermissionDenied) else "failed",
                    started=started,
                    error=exc,
                )
            )
            raise

    async def _execute(
        self,
        tool_id: str,
        agent: AgentDefinition,
        role: UserRole,
        inputs: dict[str, Any],
        context: ExecutionContext,
        started: float,
    ) -> dict[str, Any]:
        definition, executor = self._lookup(tool_id)
        self._authorize(definition, agent, role)
        if definition.requires_approval or Permission.DESTRUCTIVE in definition.permissions:
            raise PermissionDenied(
                "High-impact tool dispatch requires a dedicated action approval; "
                "stage it for human review instead"
            )
        Draft202012Validator(definition.input_schema).validate(inputs)
        if self._budgets is not None:
            self._budgets.charge_tool_call(context.mission_id)
        self._audit(
            self._event(
                definition,
                tool_id,
                role,
                context,
                "started",
                activity=self._activity(definition, agent, inputs),
            )
        )
        output = await executor.execute(inputs, context)
        Draft202012Validator(definition.output_schema).validate(output)
        self._audit(
            self._event(
                definition,
                tool_id,
                role,
                context,
                "completed",
                started=started,
                activity=self._activity(definition, agent, inputs, output),
            )
        )
        if (
            definition.tier == AutonomyTier.AUTO_NOTIFY
            and self._notifier is not None
            and output.get("notified") is not True
        ):
            self._notifier.notify(
                f"{agent.name} used {definition.id}",
                definition.description,
                mission_id=context.mission_id,
            )
        return output

    # ------------------------------------------------------------------ approval tier

    def stage(
        self,
        tool_id: str,
        agent: AgentDefinition,
        role: UserRole,
        inputs: dict[str, Any],
        context: ExecutionContext,
        summary: str,
        *,
        post_review: bool = False,
    ) -> ActionApproval:
        """Record the exact call for human review. Nothing external happens here.

        `post_review` stages from an already approved mission (no run claim), so its
        audit goes to the claim-free action log.
        """
        definition = self._tools[tool_id][0] if tool_id in self._tools else None
        audit = self._action_audit if post_review else self._audit
        try:
            definition, _ = self._lookup(tool_id)
            if not definition.requires_approval:
                raise ValueError("Only approval-tier tools are staged")
            if self._ledger is None:
                raise PermissionDenied("No action ledger is configured; external actions are off")
            self._authorize(definition, agent, role)
            Draft202012Validator(definition.input_schema).validate(inputs)
            if self._budgets is not None:
                self._budgets.charge_tool_call(context.mission_id)
            evidence = action_payload(
                tool_id=tool_id,
                agent_id=agent.id,
                mission_id=context.mission_id,
                task_id=context.task_id,
                inputs=inputs,
            )
            action = ActionApproval(
                id=str(uuid4()),
                mission_id=context.mission_id,
                task_id=context.task_id,
                agent_id=agent.id,
                tool_id=tool_id,
                summary=summary[:500] or definition.description[:500],
                inputs=inputs,
                payload_digest=payload_digest(evidence),
                provider_mode=self._mode_of(tool_id) or IntegrationMode.OFFLINE,
                created_at=datetime.now(UTC),
            )
            staged = self._ledger.stage(action)
        except Exception as exc:
            audit(
                self._event(
                    definition,
                    tool_id,
                    role,
                    context,
                    "denied" if isinstance(exc, PermissionDenied) else "failed",
                    error=exc,
                )
            )
            raise
        audit(self._event(definition, tool_id, role, context, "staged"))
        if self._notifier is not None:
            self._notifier.notify(
                "Approval needed",
                staged.summary,
                level="action_required",
                mission_id=staged.mission_id,
                action_id=staged.id,
            )
        return staged

    async def dispatch_approved(
        self, action_id: str, digest: str, role: UserRole
    ) -> ActionApproval:
        """Run one approved action exactly once. The ledger, not the caller, proves approval."""
        require_operator(role)
        if self._ledger is None:
            raise PermissionDenied("No action ledger is configured; external actions are off")
        action = self._ledger.claim_for_execution(action_id, digest)
        context = ExecutionContext(
            workspace_id="local", mission_id=action.mission_id, task_id=action.task_id
        )
        definition: ToolDefinition | None = None
        started = time.monotonic()
        try:
            if not action.digest_matches():
                raise PermissionDenied("Staged evidence no longer matches its approval digest")
            definition, executor = self._lookup(action.tool_id)
            if not definition.requires_approval or not set(definition.permissions) <= ALLOWED[role]:
                raise PermissionDenied("Approved action is outside the user's permissions")
            Draft202012Validator(definition.input_schema).validate(action.inputs)
            self._action_audit(self._event(definition, action.tool_id, role, context, "started"))
            output = await executor.execute(action.inputs, context)
            Draft202012Validator(definition.output_schema).validate(output)
        except Exception as exc:
            self._action_audit(
                self._event(
                    definition,
                    action.tool_id,
                    role,
                    context,
                    "denied" if isinstance(exc, PermissionDenied) else "failed",
                    started=started,
                    error=exc,
                )
            )
            return self._ledger.finish(action_id, result=None, error=type(exc).__name__)
        self._action_audit(
            self._event(definition, action.tool_id, role, context, "completed", started=started)
        )
        return self._ledger.finish(action_id, result=output, error=None)
