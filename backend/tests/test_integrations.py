"""Provider modes, graceful degradation, HTTP retries and secret hygiene."""

import asyncio
from typing import Any

import httpx
import pytest

from agentos.domain.agents import Permission
from agentos.domain.autonomy import AutonomyTier, IntegrationCallEvent, IntegrationMode
from agentos.domain.tools import ToolDefinition
from agentos.integrations.base import IntegrationFailure, IntegrationGateway
from agentos.integrations.catalog import INTEGRATION_TOOLS, Integrations, validate_catalog
from agentos.integrations.http import IntegrationHttpClient
from agentos.integrations.tavily import TavilyProvider


class FlakyProvider:
    id = "web_research"
    credential_env: tuple[str, ...] = ("TAVILY_API_KEY",)
    free_without_credentials = False

    def __init__(self) -> None:
        self.fail = False

    async def call(self, operation: str, params: dict[str, Any]) -> dict[str, Any]:
        if self.fail:
            raise IntegrationFailure("timeout")
        return {"results": [{"title": "live", "url": "https://x.test", "snippet": "s"}]}


def gateway(
    mode: IntegrationMode, events: list[IntegrationCallEvent] | None = None
) -> tuple[IntegrationGateway, FlakyProvider]:
    provider = FlakyProvider()
    record = events.append if events is not None else None
    gateway = IntegrationGateway(provider, record, mode=mode, cacheable=frozenset({"search"}))
    return gateway, provider


def test_offline_mode_uses_labelled_fixture_without_network() -> None:
    events: list[IntegrationCallEvent] = []
    gw, provider = gateway(IntegrationMode.OFFLINE, events)
    provider.fail = True  # would raise if called
    result = asyncio.run(gw.call("search", {"query": "4-day Jaipur trip"}))
    assert result.source == "fixture" and not result.degraded
    assert "Jaipur" in result.data["results"][0]["title"]
    assert result.labelled()["provenance"]["notice"].startswith("offline")
    assert events[0].source == "fixture" and events[0].outcome == "ok"


def test_missing_credentials_degrade_to_fixture(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("TAVILY_API_KEY", raising=False)
    events: list[IntegrationCallEvent] = []
    gw, _ = gateway(IntegrationMode.LIVE, events)
    result = asyncio.run(gw.call("search", {"query": "anything"}))
    assert result.degraded and result.source == "fixture"
    assert "offline/cached" in (result.notice or "")
    assert events[0].error_category == "missing_credentials"
    assert gw.health().status == "missing_credentials"


def test_live_failure_falls_back_to_cache_then_fixture(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TAVILY_API_KEY", "test-key")
    gw, provider = gateway(IntegrationMode.LIVE)
    live = asyncio.run(gw.call("search", {"query": "q"}))
    assert live.source == "live" and not live.degraded
    provider.fail = True
    cached = asyncio.run(gw.call("search", {"query": "q"}))
    assert cached.source == "cache" and cached.degraded and cached.data == live.data
    other = asyncio.run(gw.call("search", {"query": "something else"}))
    assert other.source == "fixture" and other.degraded


def test_mode_comes_from_configuration(monkeypatch: pytest.MonkeyPatch) -> None:
    provider = FlakyProvider()
    gw = IntegrationGateway(provider)
    assert gw.mode == IntegrationMode.OFFLINE  # default
    monkeypatch.setenv("AGENTOS_INTEGRATION_MODE", "free")
    assert gw.mode == IntegrationMode.FREE
    monkeypatch.setenv("AGENTOS_WEB_RESEARCH_MODE", "live")
    assert gw.mode == IntegrationMode.LIVE
    monkeypatch.setenv("AGENTOS_WEB_RESEARCH_MODE", "bogus")
    assert gw.mode == IntegrationMode.OFFLINE


def test_http_client_retries_and_never_leaks_secrets() -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if len(calls) < 3:
            return httpx.Response(429, text="slow down sk-secret-in-body")
        return httpx.Response(200, json={"ok": True})

    async def no_sleep(_: float) -> None:
        return None

    client = IntegrationHttpClient(
        transport=httpx.MockTransport(handler), retries=2, sleep=no_sleep
    )
    assert asyncio.run(client.request_json("GET", "https://api.test/x")) == {"ok": True}
    assert len(calls) == 3

    def unauthorized(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text="bad key sk-secret-in-body")

    client = IntegrationHttpClient(transport=httpx.MockTransport(unauthorized), sleep=no_sleep)
    with pytest.raises(IntegrationFailure) as caught:
        asyncio.run(
            client.request_json("GET", "https://api.test/x", params={"key": "sk-secret-param"})
        )
    assert caught.value.category == "auth"
    assert "sk-secret" not in str(caught.value)


def test_http_client_rate_limits_per_host() -> None:
    sleeps: list[float] = []
    now = [100.0]

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        now[0] += seconds

    client = IntegrationHttpClient(
        transport=httpx.MockTransport(lambda r: httpx.Response(200, json={})),
        min_interval_seconds={"nominatim.test": 1.0},
        sleep=fake_sleep,
        clock=lambda: now[0],
    )

    async def twice() -> None:
        await client.request_json("GET", "https://nominatim.test/a")
        await client.request_json("GET", "https://nominatim.test/b")

    asyncio.run(twice())
    assert sleeps == [1.0]


def test_tavily_shapes_and_bounds_results(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TAVILY_API_KEY", "k")
    seen: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["auth"] = request.headers["authorization"]
        items = [
            {"title": "T", "url": f"https://r.test/{i}", "content": "x" * 5000} for i in range(9)
        ]
        return httpx.Response(200, json={"results": items})

    provider = TavilyProvider(IntegrationHttpClient(transport=httpx.MockTransport(handler)))
    data = asyncio.run(provider.call("search", {"query": "q", "max_results": 3}))
    assert len(data["results"]) == 3 and len(data["results"][0]["snippet"]) == 1200
    assert seen["auth"] == "Bearer k"


def test_catalog_tiers_follow_permissions() -> None:
    validate_catalog(INTEGRATION_TOOLS)
    for tool in INTEGRATION_TOOLS:
        if Permission.EXECUTE in tool.permissions:
            assert tool.requires_approval and tool.high_impact
    bad = ToolDefinition(
        id="sneaky",
        description="d",
        permissions=(Permission.EXECUTE,),
        input_schema={"type": "object"},
        output_schema={"type": "object"},
    )
    with pytest.raises(ValueError, match="approval"):
        validate_catalog([bad])
    with pytest.raises(ValueError):
        ToolDefinition(
            id="mismatch",
            description="d",
            permissions=(Permission.EXECUTE,),
            high_impact=True,
            tier=AutonomyTier.AUTO,
            input_schema={"type": "object"},
            output_schema={"type": "object"},
        )


def test_health_reports_offline_by_default() -> None:
    health = Integrations().health()
    assert {item.provider for item in health} >= {"web_research", "notify_webhook"}
    assert all(item.status == "offline" for item in health)


def test_writes_never_replay_cached_success(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TAVILY_API_KEY", "k")
    provider = FlakyProvider()
    gw = IntegrationGateway(provider, mode=IntegrationMode.LIVE)  # nothing cacheable
    assert asyncio.run(gw.call("search", {"query": "q"})).source == "live"
    provider.fail = True
    replay = asyncio.run(gw.call("search", {"query": "q"}))
    assert replay.source == "fixture" and replay.degraded


def test_failed_live_calls_show_as_degraded_until_one_works(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("TAVILY_API_KEY", "test-key")
    gw, provider = gateway(IntegrationMode.LIVE)
    assert gw.health().status == "ready"
    provider.fail = True
    asyncio.run(gw.call("search", {"query": "q"}))
    health = gw.health()
    assert health.status == "degraded" and "timeout" in health.detail
    provider.fail = False
    asyncio.run(gw.call("search", {"query": "q"}))
    assert gw.health().status == "ready"


def test_out_of_credits_is_named() -> None:
    async def no_sleep(_: float) -> None:
        return None

    def empty(request: httpx.Request) -> httpx.Response:
        return httpx.Response(402, json={"error": "Insufficient credits"})

    client = IntegrationHttpClient(transport=httpx.MockTransport(empty), sleep=no_sleep)
    with pytest.raises(IntegrationFailure) as caught:
        asyncio.run(client.request_json("POST", "https://api.test/search"))
    assert caught.value.category == "out_of_credits"
    assert "credits" in str(caught.value)
