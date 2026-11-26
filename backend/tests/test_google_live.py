"""Opt-in live Google check (read-only). Skipped unless explicitly enabled.

Run with AGENTOS_LIVE_GOOGLE_TEST=1 and GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET /
GOOGLE_REFRESH_TOKEN in the environment. It lists at most one message and changes
nothing in your mailbox.
"""

import asyncio
import os

import pytest

from agentos.domain.autonomy import IntegrationMode
from agentos.integrations.catalog import Integrations

pytestmark = pytest.mark.skipif(
    os.environ.get("AGENTOS_LIVE_GOOGLE_TEST") != "1",
    reason="Live Google test is opt-in (AGENTOS_LIVE_GOOGLE_TEST=1)",
)


def test_gmail_read_live() -> None:
    gateway = Integrations(mode=IntegrationMode.LIVE).gateways["gmail"]
    result = asyncio.run(
        gateway.call("list", {"query": "in:inbox newer_than:7d", "max_results": 1})
    )
    assert result.source == "live", result.notice
    assert "@" in result.data["me"]
