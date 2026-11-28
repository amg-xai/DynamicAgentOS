"""Server-Sent Events: a mission's event log, pushed as it is written.

Same origin only (the app's middleware rejects foreign origins) and read-only. Logged events
carry nothing that `GET /missions/{id}/events` does not already return. Optional
`live_text` events (no id, never persisted) show what a model is writing right now; they
are never a result.
"""

import asyncio
import json
import time
from collections.abc import AsyncIterator, Awaitable, Callable

from agentos.domain.missions import MissionEvent, MissionStatus
from agentos.services.live_text import State

# A mission at rest: nothing more will be written until someone acts on it.
SETTLED = frozenset(
    {
        MissionStatus.COMPLETED,
        MissionStatus.FAILED,
        MissionStatus.CANCELLED,
        MissionStatus.WAITING_APPROVAL,
        MissionStatus.BLOCKED,
    }
)
PAGE = 500


def sse(event: str, data: str, event_id: int | None = None) -> str:
    head = f"id: {event_id}\n" if event_id is not None else ""
    # `data` is single-line JSON, so it cannot inject extra SSE fields.
    return f"{head}event: {event}\ndata: {data}\n\n"


async def mission_stream(
    *,
    after: int,
    load_events: Callable[[int, int], Awaitable[list[MissionEvent]]],
    load_state: Callable[[], Awaitable[tuple[MissionStatus, bool]]],
    disconnected: Callable[[], Awaitable[bool]],
    load_live: Callable[[dict[str, tuple[int, State]]], list[dict[str, object]]] | None = None,
    poll_seconds: float = 0.25,
    idle_seconds: float = 120.0,
    max_seconds: float = 900.0,
    heartbeat_seconds: float = 15.0,
    clock: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> AsyncIterator[str]:
    """Yield events after `after`; end once the mission settles, goes idle or times out.

    `load_state` returns (status, run_claimed). A mission is settled when its status is
    at rest and no run holds its claim, after everything written so far was sent.
    """
    started = last_activity = last_beat = clock()
    cursor = after
    seen: dict[str, tuple[int, State]] = {}
    yield "retry: 2000\n\n"
    while True:
        if await disconnected():
            return
        for live in load_live(seen) if load_live else ():
            last_activity = clock()
            yield sse("live_text", json.dumps(live))
        while True:
            batch = await load_events(cursor, PAGE)
            for event in batch:
                cursor = event.sequence
                yield sse("mission_event", event.model_dump_json(), event.sequence)
            if batch:
                last_activity = clock()
            if len(batch) < PAGE:
                break
        status, claimed = await load_state()
        now = clock()
        if status in SETTLED and not claimed:
            # One last read closes the gap between the batch above and the status check.
            for event in await load_events(cursor, PAGE):
                cursor = event.sequence
                yield sse("mission_event", event.model_dump_json(), event.sequence)
            for live in load_live(seen) if load_live else ():
                yield sse("live_text", json.dumps(live))
            yield sse("end", json.dumps({"status": status.value, "last": cursor}))
            return
        if now - last_activity >= idle_seconds or now - started >= max_seconds:
            yield sse("timeout", json.dumps({"status": status.value, "last": cursor}))
            return
        if now - last_beat >= heartbeat_seconds:
            last_beat = now
            yield ": keepalive\n\n"
        await sleep(poll_seconds)
