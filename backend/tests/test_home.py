"""Home Manager: reminders, maintenance, energy, proposals and device-action safety."""

import asyncio
from datetime import date
from typing import Any

import httpx
import pytest

from agentos.domain.agents import ExecutionContext
from agentos.domain.autonomy import IntegrationMode
from agentos.domain.home import Appliance, Chore, Device, Proposal
from agentos.integrations.base import IntegrationFailure, IntegrationGateway, fixture_response
from agentos.integrations.home_assistant import (
    HomeAssistantProvider,
    HomeServiceTool,
    HomeStatesTool,
)
from agentos.integrations.http import IntegrationHttpClient
from agentos.services import home

TODAY = date(2026, 11, 26)
CTX = ExecutionContext(workspace_id="local", mission_id="m", task_id="energy")
ALL = (
    "light.living_room",
    "light.bedroom",
    "light.kitchen",
    "switch.geyser",
    "switch.tv_plug",
    "fan.bedroom",
    "climate.bedroom_ac",
    "media_player.living_room_tv",
    "lock.front_door",
)


def sample_devices() -> tuple[Device, ...]:
    gateway = IntegrationGateway(
        HomeAssistantProvider(IntegrationHttpClient()), mode=IntegrationMode.OFFLINE
    )
    raw = asyncio.run(HomeStatesTool(gateway).execute({"entity_ids": list(ALL)}, CTX))
    return tuple(Device.model_validate(d) for d in raw["devices"])


def test_reminders_and_maintenance() -> None:
    reminders = home.reminders(
        (
            Chore(name="Water plants", every_days=3, last_done=date(2026, 11, 20)),
            Chore(name="Clean fridge", every_days=30),
        ),
        TODAY,
    ).reminders
    assert [(r.title, str(r.due), r.overdue) for r in reminders] == [
        ("Water plants", "2026-11-23", True),
        ("Clean fridge", "2026-11-26", False),
    ]
    items = home.maintenance(
        (Appliance(name="Bedroom AC", kind="air_conditioner", last_service=date(2026, 10, 1)),),
        TODAY,
    ).items
    assert [(i.task, str(i.due), i.overdue) for i in items] == [
        ("Clean filters", "2026-10-31", True),
        ("Professional service", "2027-03-30", False),
    ]


def test_locks_are_never_read() -> None:
    devices = sample_devices()
    assert "lock.front_door" not in {d.entity_id for d in devices}
    assert len(devices) == len(ALL) - 1


def test_bedtime_proposals_respect_state_allowlist_and_domains() -> None:
    devices = sample_devices()
    allowed = tuple(e for e in ALL if e != "light.living_room")  # living room not allowlisted
    output = home.energy(devices, allowed, "bedtime", 8.0, "INR")
    proposed = {p.entity_id for p in output.proposals}
    assert proposed == {"light.bedroom", "media_player.living_room_tv", "switch.geyser"}
    assert all(p.service == "turn_off" for p in output.proposals)
    assert all(check.passed for check in output.verification)
    assert any("Geyser" in f and "2,000 W" in f for f in output.findings)
    assert any("BEE recommends 24" in f for f in output.findings)
    assert output.estimated_daily_kwh == pytest.approx(2 * 4 + 0.09 * 4 + 0.06 * 8 + 1.4 * 8)


def test_leaving_home_turns_off_everything_on() -> None:
    output = home.energy(sample_devices(), ALL, "leaving_home", 8.0, "INR")
    assert {p.entity_id for p in output.proposals} == {
        "light.living_room",
        "light.bedroom",
        "switch.geyser",
        "switch.tv_plug",
        "fan.bedroom",
        "climate.bedroom_ac",
        "media_player.living_room_tv",
    }


def test_verification_rejects_unsafe_proposals() -> None:
    devices = sample_devices()
    output = home.energy(devices, ALL, "none", 8.0, "INR")
    bad = output.model_copy(
        update={
            "proposals": (
                Proposal(
                    entity_id="lock.front_door", domain="lock", service="turn_off", reason="x"
                ),
                Proposal(entity_id="light.kitchen", domain="light", service="turn_off", reason="x"),
            )
        }
    )
    checks = {c.name: c.passed for c in home.verify(devices, ALL[:3], bad)}
    assert not checks["proposals_allowlisted"]
    assert not checks["no_sensitive_domains"]
    assert not checks["proposals_match_state"]


def service_tool(
    allowed: set[str], mode: IntegrationMode = IntegrationMode.OFFLINE, transport: Any = None
) -> HomeServiceTool:
    provider = HomeAssistantProvider(IntegrationHttpClient(transport=transport))
    return HomeServiceTool(IntegrationGateway(provider, mode=mode), lambda: allowed)


def test_service_tool_is_allowlisted_and_dry_run_by_default() -> None:
    call = {"domain": "light", "service": "turn_off", "entity_id": "light.bedroom"}
    out = asyncio.run(service_tool({"light.bedroom"}).execute(call, CTX))
    assert out == {
        "called": False,
        "dry_run": True,
        "message": "Dry run: would call light.turn_off on light.bedroom",
    }
    with pytest.raises(IntegrationFailure):
        asyncio.run(service_tool(set()).execute(call, CTX))
    with pytest.raises(IntegrationFailure):
        asyncio.run(
            service_tool({"lock.front_door"}).execute(
                {"domain": "lock", "service": "turn_off", "entity_id": "lock.front_door"}, CTX
            )
        )
    with pytest.raises(IntegrationFailure):  # domain must match the entity
        asyncio.run(
            service_tool({"lock.front_door"}).execute(
                {"domain": "light", "service": "turn_off", "entity_id": "lock.front_door"}, CTX
            )
        )


def test_live_call_only_when_dry_run_is_off(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        assert request.headers["authorization"] == "Bearer t0ken"
        return httpx.Response(200, json=[])

    monkeypatch.setenv("AGENTOS_HA_URL", "http://homeassistant.local:8123")
    monkeypatch.setenv("HA_TOKEN", "t0ken")
    call = {"domain": "light", "service": "turn_off", "entity_id": "light.bedroom"}
    tool = service_tool({"light.bedroom"}, IntegrationMode.LIVE, httpx.MockTransport(handler))
    assert asyncio.run(tool.execute(call, CTX))["dry_run"] is True and not seen
    monkeypatch.setenv("AGENTOS_HOME_DRY_RUN", "0")
    out = asyncio.run(tool.execute(call, CTX))
    assert out["called"] is True and out["dry_run"] is False
    assert seen[0].url.path == "/api/services/light/turn_off"


def test_fixture_is_labelled_simulated() -> None:
    assert fixture_response("home_assistant", "call", {}) == {"called": False}
