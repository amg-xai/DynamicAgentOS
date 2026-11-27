"""Forward mission progress to your own webhook (for example an n8n Webhook node).

Opt-in: runs only when AGENTOS_EVENTS_WEBHOOK_URL is set (https, or http on this computer).
Sends metadata only (mission, role, step, status, time and a link back), never task inputs,
outputs, emails or files. With AGENTOS_EVENTS_WEBHOOK_SECRET set, each request carries an
HMAC-SHA256 signature over "<timestamp>.<body>" so the receiver can check it came from you.
Best effort: a failing webhook is retried a few times, then skipped; missions never wait.
"""

import asyncio
import hashlib
import hmac
import json
import logging
import os
import time
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import urlsplit

import httpx

from agentos.domain.missions import Mission, MissionEvent

log = logging.getLogger("agentos.events")
STATUS_EVENTS = {
    "RUNNING": "task.started",
    "COMPLETED": "task.completed",
    "WAITING_APPROVAL": "task.waiting_for_you",
    "FAILED": "task.failed",
    "BLOCKED": "task.blocked",
}


def webhook_url() -> str | None:
    url = os.environ.get("AGENTOS_EVENTS_WEBHOOK_URL", "").strip()
    if not url:
        return None
    parts = urlsplit(url)
    local = parts.hostname in {"127.0.0.1", "localhost", "::1"}
    if (
        parts.username
        or parts.password
        or not (parts.scheme == "https" or (parts.scheme == "http" and local))
    ):
        log.warning(
            "AGENTOS_EVENTS_WEBHOOK_URL must be https (or http on this computer); not forwarding"
        )
        return None
    return url


def payload(event: MissionEvent, mission: Mission | None, app_url: str) -> dict[str, Any] | None:
    """The forwarded message for an event, or None for events that are not forwarded."""
    if event.action == "task_state_changed":
        kind = STATUS_EVENTS.get(str(event.details.get("to")))
    elif event.action == "approval_requested":
        kind = "approval.requested"
    else:
        kind = None
    if kind is None:
        return None
    task = next((t for t in mission.tasks if t.id == event.task_id), None) if mission else None
    return {
        "event": kind,
        "sequence": event.sequence,
        "at": event.timestamp.isoformat(),
        "mission_id": event.mission_id,
        "mission_status": mission.status.value if mission else None,
        "role": mission.role_id if mission else None,
        "goal": mission.goal[:160] if mission else None,
        "task_id": event.task_id,
        "task": task.title if task else None,
        "agent_id": task.agent_id if task else None,
        "link": f"{app_url}/app/control/#/missions/{event.mission_id}",
    }


def signed_headers(body: bytes, secret: str | None, now: float) -> dict[str, str]:
    headers = {"content-type": "application/json", "user-agent": "AgentOS-events"}
    if secret:
        stamp = str(int(now))
        mac = hmac.new(secret.encode(), stamp.encode() + b"." + body, hashlib.sha256)
        headers["x-agentos-timestamp"] = stamp
        headers["x-agentos-signature"] = "sha256=" + mac.hexdigest()
    return headers


async def forward_forever(
    *,
    url: str,
    load_since: Callable[[int, int], Awaitable[list[MissionEvent]]],
    load_mission: Callable[[str], Awaitable[Mission | None]],
    start_after: int,
    app_url: str,
    secret: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    poll_seconds: float = 2.0,
    retries: int = 3,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    clock: Callable[[], float] = time.time,
    stop_after_idle_polls: int | None = None,  # tests only
) -> None:
    cursor, idle = start_after, 0
    async with httpx.AsyncClient(
        transport=transport, timeout=10, follow_redirects=False, trust_env=False
    ) as client:
        while stop_after_idle_polls is None or idle < stop_after_idle_polls:
            try:
                batch = await load_since(cursor, 200)
            except Exception:  # noqa: BLE001 - never let forwarding stop on a read error
                log.exception("Could not read mission events to forward")
                batch = []
            idle = 0 if batch else idle + 1
            missions: dict[str, Mission | None] = {}
            for event in batch:
                cursor = event.sequence
                if event.mission_id not in missions:
                    missions[event.mission_id] = await load_mission(event.mission_id)
                message = payload(event, missions[event.mission_id], app_url)
                if message is None:
                    continue
                body = json.dumps(message, separators=(",", ":")).encode()
                for attempt in range(retries):
                    try:
                        response = await client.post(
                            url, content=body, headers=signed_headers(body, secret, clock())
                        )
                        if response.status_code < 500:
                            if response.status_code >= 400:
                                log.warning(
                                    "Events webhook refused %s (%s)",
                                    message["event"],
                                    response.status_code,
                                )
                            break
                    except httpx.HTTPError:
                        pass
                    await sleep(min(2**attempt, 8))
                else:
                    log.warning("Events webhook unreachable; skipped %s", message["event"])
            if not batch:
                await sleep(poll_seconds)
