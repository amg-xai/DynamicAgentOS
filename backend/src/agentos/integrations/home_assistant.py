"""Home Assistant REST provider plus the allowlisted, dry-run-by-default device tools.

Configuration (environment only): AGENTOS_HA_URL (for example http://homeassistant.local:8123)
and HA_TOKEN (a long-lived access token you create in your Home Assistant profile).
Device calls are approval-gated, allowlist-checked at execution time, limited to
turn_on/turn_off on safe domains, and simulated unless AGENTOS_HOME_DRY_RUN=0.
"""

import os
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

from agentos.domain.agents import ExecutionContext
from agentos.domain.autonomy import IntegrationMode
from agentos.domain.home import ACTION_DOMAINS, BLOCKED_DOMAINS
from agentos.integrations.base import IntegrationFailure, IntegrationGateway, secret
from agentos.integrations.http import IntegrationHttpClient


def ha_url() -> str | None:
    url = (os.environ.get("AGENTOS_HA_URL") or "").strip().rstrip("/")
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.path not in ("", "/"):
        return None
    return url


def dry_run() -> bool:
    return os.environ.get("AGENTOS_HOME_DRY_RUN", "1").strip() != "0"


class HomeAssistantProvider:
    id: str = "home_assistant"
    credential_env: tuple[str, ...] = ("AGENTOS_HA_URL", "HA_TOKEN")
    free_without_credentials: bool = False

    def __init__(self, http: IntegrationHttpClient) -> None:
        self.http = http

    async def call(self, operation: str, params: dict[str, Any]) -> dict[str, Any]:
        url, token = ha_url(), secret("HA_TOKEN")
        if url is None or token is None:
            raise IntegrationFailure("missing_credentials")
        headers = {"Authorization": f"Bearer {token}"}
        if operation == "states":
            states = []
            for entity_id in params["entity_ids"]:
                try:
                    states.append(
                        await self.http.request_json(
                            "GET", f"{url}/api/states/{entity_id}", headers=headers
                        )
                    )
                except IntegrationFailure as exc:
                    if exc.category != "http_error":  # 404 = unknown entity: skip it
                        raise
            return {"states": states}
        if operation == "call":
            await self.http.request_json(
                "POST",
                f"{url}/api/services/{params['domain']}/{params['service']}",
                json_body={"entity_id": params["entity_id"]},
                headers=headers,
            )
            return {"called": True}
        raise IntegrationFailure("unsupported_operation")


def _device(raw: dict[str, Any]) -> dict[str, Any] | None:
    entity_id = str(raw.get("entity_id", ""))
    domain = entity_id.split(".", 1)[0]
    if "." not in entity_id or domain in BLOCKED_DOMAINS:
        return None
    attributes = raw.get("attributes") or {}

    def number(key: str) -> float | None:
        value = attributes.get(key)
        return float(value) if isinstance(value, int | float) else None

    brightness = number("brightness")
    return {
        "entity_id": entity_id,
        "name": str(attributes.get("friendly_name") or entity_id)[:120],
        "domain": domain,
        "state": str(raw.get("state", "unknown"))[:40],
        "power_w": number("current_power_w") or number("power"),
        "brightness": int(brightness) if brightness is not None else None,
        "temperature": number("temperature"),
    }


@dataclass
class HomeStatesTool:
    gateway: IntegrationGateway

    async def execute(self, inputs: dict[str, Any], context: ExecutionContext) -> dict[str, Any]:
        wanted = [e for e in inputs["entity_ids"] if e.split(".", 1)[0] not in BLOCKED_DOMAINS]
        result = await self.gateway.call(
            "states", {"entity_ids": wanted}, mission_id=context.mission_id
        )
        devices = [
            device
            for raw in result.data.get("states", [])
            if (device := _device(raw)) is not None and device["entity_id"] in wanted
        ]
        return {"devices": devices, "provenance": result.labelled()["provenance"]}


@dataclass
class HomeServiceTool:
    gateway: IntegrationGateway
    allowlist: Callable[[], set[str]]

    async def execute(self, inputs: dict[str, Any], context: ExecutionContext) -> dict[str, Any]:
        domain, entity_id = inputs["domain"], inputs["entity_id"]
        # Defence in depth: re-check at execution time, after approval.
        if (
            domain not in ACTION_DOMAINS
            or domain in BLOCKED_DOMAINS
            or entity_id.split(".", 1)[0] != domain
            or entity_id not in self.allowlist()
        ):
            raise IntegrationFailure("not_allowed", "Entity is not allowlisted for actions")
        if dry_run() or self.gateway.mode == IntegrationMode.OFFLINE:
            return {
                "called": False,
                "dry_run": True,
                "message": f"Dry run: would call {domain}.{inputs['service']} on {entity_id}",
            }
        result = await self.gateway.call("call", dict(inputs), mission_id=context.mission_id)
        return {
            "called": bool(result.data.get("called")) and result.source == "live",
            "dry_run": False,
            "message": "Called Home Assistant"
            if result.source == "live"
            else f"Not called: {result.notice}",
        }
