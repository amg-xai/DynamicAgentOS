"""Live calendar batch: every event is created, and the result names whose calendar it is."""

import asyncio
from typing import Any

from agentos.integrations.google import CALENDAR, GoogleCalendarProvider


class Auth:
    async def headers(self) -> dict[str, str]:
        return {"Authorization": "Bearer test"}


class Http:
    def __init__(self) -> None:
        self.bodies: list[dict[str, Any]] = []

    async def request_json(self, method: str, url: str, **kwargs: Any) -> dict[str, Any]:
        assert (method, url) == ("POST", CALENDAR)
        self.bodies.append(kwargs["json_body"])
        n = len(self.bodies)
        return {"id": f"ev{n}", "organizer": {"email": "student@example.edu", "self": True}}


def test_batch_creates_each_event_and_names_the_calendar() -> None:
    http = Http()
    provider = GoogleCalendarProvider(http, Auth())  # type: ignore[arg-type]
    event = {
        "summary": "Study: Deep learning",
        "description": "AgentOS study plan. Topic: LSTM",
        "start": "2026-12-08T17:00:00+05:30",
        "end": "2026-12-08T17:50:00+05:30",
    }
    result = asyncio.run(provider.call("create_events", {"events": [event, event]}))
    assert result == {"created": 2, "event_ids": ["ev1", "ev2"], "calendar": "student@example.edu"}
    assert http.bodies[0]["start"] == {"dateTime": "2026-12-08T17:00:00+05:30"}
