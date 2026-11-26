"""HTTP surface for autonomy: action approvals, standing missions, routing, inbox,
preferences and integration health. Business rules live in services; this is wiring."""

import hashlib
import hmac
import json
import os
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import Field

from agentos.adapters.autonomy_store import SQLiteAutonomyStore
from agentos.adapters.workspace import WorkspaceStore
from agentos.domain.autonomy import (
    ActionApproval,
    ActionDecision,
    ActionStatus,
    IntegrationCallEvent,
    Notification,
    PreferenceValue,
    RolePreference,
    StandingMission,
    StandingMissionCreate,
    StandingMissionUpdate,
)
from agentos.domain.base import Definition, Identifier
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.missions import MissionEvent, MissionNotFound
from agentos.domain.tools import ToolDefinition
from agentos.integrations.base import ProviderHealth
from agentos.integrations.catalog import Integrations
from agentos.services.registry import AgentRegistry
from agentos.services.routing import RouteDecision, route_goal
from agentos.services.standing import StandingMissionService, next_run_at
from agentos.services.tools import ToolRegistry

WEBHOOK_SKEW_SECONDS = 300
KNOWN_CLIENTS = frozenset({"mcp"})


def client_actor(client: str | None) -> str:
    """Audit label for the local client that made a decision (UI by default)."""
    return client if client in KNOWN_CLIENTS else "local"


class RouteRequest(Definition):
    goal: str = Field(min_length=1, max_length=8000)


class TriggerRequest(Definition):
    event: Identifier | None = None
    data: dict[str, Any] | None = None


class StandingView(Definition):
    standing: StandingMission
    running: bool
    next_run_at: datetime | None = None
    # Tool calls the last run made (from its event log) against its budget.
    last_run_tool_calls: int | None = None


def verify_webhook(
    secret: str | None, timestamp: str | None, signature: str | None, body: bytes
) -> None:
    """HMAC-SHA256 over "<timestamp>.<raw body>"; replays older than 5 minutes are refused."""
    if not secret:
        raise HTTPException(404, "Webhooks are disabled; set AGENTOS_WEBHOOK_SECRET to enable")
    if not timestamp or not signature or not signature.startswith("sha256="):
        raise HTTPException(401, "Missing webhook signature")
    try:
        sent = int(timestamp)
    except ValueError:
        raise HTTPException(401, "Invalid webhook timestamp") from None
    if abs(time.time() - sent) > WEBHOOK_SKEW_SECONDS:
        raise HTTPException(401, "Stale webhook timestamp")
    expected = hmac.new(
        secret.encode("utf-8"), timestamp.encode("ascii") + b"." + body, hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(expected, signature.removeprefix("sha256=")):
        raise HTTPException(401, "Invalid webhook signature")


def autonomy_router(
    *,
    role: UserRole,
    registry: AgentRegistry,
    tools: ToolRegistry,
    store: SQLiteAutonomyStore,
    memory: WorkspaceStore,
    standing: StandingMissionService,
    integrations: Integrations,
    events_of: Callable[[str], list[MissionEvent]] | None = None,
) -> APIRouter:
    router = APIRouter()

    # ------------------------------------------------------------ discovery & routing

    @router.get("/autonomy/tools")
    def list_tools() -> list[ToolDefinition]:
        return tools.definitions()

    @router.post("/route")
    def route(request: RouteRequest) -> RouteDecision:
        return route_goal(request.goal, registry.roles())

    # ------------------------------------------------------------ action approvals

    @router.get("/actions")
    def list_actions(
        status: ActionStatus | None = None, mission_id: str | None = None, limit: int = 100
    ) -> list[ActionApproval]:
        return store.actions(status, mission_id, limit)

    @router.get("/actions/{action_id}")
    def get_action(action_id: str) -> ActionApproval:
        return store.action(action_id)

    @router.post("/actions/{action_id}/decision")
    async def decide_action(
        action_id: str,
        request: ActionDecision,
        x_agentos_client: str | None = Header(default=None),
    ) -> ActionApproval:
        require_operator(role)
        decided = store.decide(
            action_id,
            request.payload_digest,
            request.decision == "approve",
            actor=client_actor(x_agentos_client),
        )
        if decided.status != ActionStatus.APPROVED:
            return decided
        return await tools.dispatch_approved(action_id, request.payload_digest, role)

    # ------------------------------------------------------------ standing missions

    def view(item: StandingMission) -> StandingView:
        calls = None
        if events_of is not None and item.last_mission_id:
            try:
                calls = sum(
                    1 for e in events_of(item.last_mission_id) if e.action == "tool_started"
                )
            except (KeyError, MissionNotFound):
                calls = None
        return StandingView(
            standing=item,
            running=item.id in standing.running(),
            next_run_at=next_run_at(item, datetime.now(UTC)),
            last_run_tool_calls=calls,
        )

    @router.get("/standing-missions")
    def list_standing() -> dict[str, object]:
        return {
            "items": [view(item) for item in standing.items()],
            "supported_roles": standing.supported_roles(),
        }

    @router.post("/standing-missions", status_code=201)
    def create_standing(request: StandingMissionCreate) -> StandingMission:
        return standing.create(request, role)

    @router.patch("/standing-missions/{standing_id}")
    def update_standing(standing_id: str, request: StandingMissionUpdate) -> StandingMission:
        return standing.update(standing_id, request, role)

    @router.delete("/standing-missions/{standing_id}", status_code=204)
    def delete_standing(standing_id: str) -> None:
        standing.delete(standing_id, role)

    @router.post("/standing-missions/kill-all")
    def kill_all() -> dict[str, list[str]]:
        return {"killed": standing.kill_all(role)}

    @router.post("/standing-missions/{standing_id}/kill")
    def kill(standing_id: str) -> StandingMission:
        return standing.kill(standing_id, role)

    @router.post("/standing-missions/{standing_id}/trigger")
    async def trigger(standing_id: str, request: TriggerRequest) -> StandingMission:
        return standing.trigger(standing_id, role, event=request.event, data=request.data)

    @router.post("/hooks/standing/{standing_id}", status_code=202)
    async def webhook(
        standing_id: str,
        request: Request,
        x_agentos_timestamp: str | None = Header(default=None),
        x_agentos_signature: str | None = Header(default=None),
    ) -> dict[str, str]:
        body = await request.body()
        if len(body) > 16_000:
            raise HTTPException(413, "Webhook body too large")
        verify_webhook(
            os.environ.get("AGENTOS_WEBHOOK_SECRET"), x_agentos_timestamp, x_agentos_signature, body
        )
        try:
            payload = json.loads(body or b"{}")
            parsed = TriggerRequest.model_validate(payload)
        except ValueError:
            raise HTTPException(422, "Webhook body must be {event, data}") from None
        # A valid signature acts with Operator authority for this one trigger only.
        standing.trigger(standing_id, UserRole.OPERATOR, event=parsed.event, data=parsed.data)
        return {"status": "accepted"}

    # ------------------------------------------------------------ inbox

    @router.get("/notifications")
    def notifications(unread_only: bool = False, limit: int = 50) -> list[Notification]:
        return store.notifications(unread_only, limit)

    @router.post("/notifications/{notification_id}/read", status_code=204)
    def mark_read(notification_id: str) -> None:
        store.mark_read(notification_id)

    # ------------------------------------------------------------ preferences (memory)

    @router.get("/preferences")
    def preferences(role_id: str | None = None) -> list[RolePreference]:
        return memory.preferences(role_id)

    @router.put("/preferences/{role_id}/{key}")
    def set_preference(
        role_id: Identifier, key: Identifier, request: PreferenceValue
    ) -> RolePreference:
        require_operator(role)
        if role_id not in {item.id for item in registry.roles()}:
            raise HTTPException(404, f"Unknown role {role_id}")
        return memory.set_preference(role_id, key, request.value)

    @router.delete("/preferences/{role_id}/{key}")
    def delete_preference(role_id: str, key: str) -> dict[str, int]:
        require_operator(role)
        return {"deleted": memory.delete_preference(role_id, key)}

    @router.delete("/preferences/{role_id}")
    def delete_role_preferences(role_id: str) -> dict[str, int]:
        require_operator(role)
        return {"deleted": memory.delete_preference(role_id)}

    # ------------------------------------------------------------ integrations

    @router.get("/integrations/health")
    def integration_health() -> list[ProviderHealth]:
        return integrations.health()

    @router.get("/integrations/events")
    def integration_events(limit: int = 100) -> list[IntegrationCallEvent]:
        return store.integration_events(limit)

    return router
