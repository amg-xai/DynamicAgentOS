"""Home Manager contracts (role `home`).

Reads only allowlisted Home Assistant entities. Device actions are proposals; each one is
staged, approved and executed once, and by default only simulated (dry run). Sensitive
domains (locks, alarms, cameras, sirens) are never proposed or callable.
"""

from datetime import date
from typing import Annotated, Any, Literal

from pydantic import Field

from agentos.domain.base import Definition, Identifier
from agentos.domain.schema_tools import self_contained

HOME_CONTRACT = "home_v1"
EntityId = Annotated[str, Field(pattern=r"^[a-z_]{1,40}\.[a-z0-9_]{1,80}$")]
Short = Annotated[str, Field(min_length=1, max_length=120)]
Note = Annotated[str, Field(min_length=1, max_length=400)]
ACTION_DOMAINS = frozenset({"light", "switch", "fan", "media_player", "climate"})
BLOCKED_DOMAINS = frozenset({"lock", "alarm_control_panel", "camera", "siren", "cover"})
ApplianceKind = Literal[
    "air_conditioner",
    "water_purifier",
    "geyser",
    "refrigerator",
    "chimney",
    "washing_machine",
    "smoke_detector",
    "car",
    "other",
]


class Chore(Definition):
    name: Short
    every_days: int = Field(ge=1, le=365)
    last_done: date | None = None
    once: bool = False  # a one-off job (a repair), not a recurring chore


class Appliance(Definition):
    name: Short
    kind: ApplianceKind
    last_service: date | None = None


class HomeRequest(Definition):
    goal: str = Field(min_length=1, max_length=2000)
    today: date
    allowed_entities: tuple[EntityId, ...] = Field(default=(), max_length=50)
    chores: tuple[Chore, ...] = Field(default=(), max_length=30)
    appliances: tuple[Appliance, ...] = Field(default=(), max_length=20)
    routine: Literal["none", "bedtime", "leaving_home"] = "none"
    tariff_per_kwh: float = Field(default=8.0, gt=0, le=1000)
    currency: Literal["INR", "USD", "EUR", "GBP"] = "INR"
    # Standing runs: no digest review; proposals are staged straight to the action inbox.
    unattended: bool = Field(default=False, strict=True)


class Device(Definition):
    entity_id: EntityId
    name: Short
    domain: Identifier
    state: str = Field(max_length=40)
    power_w: float | None = Field(default=None, ge=0, le=100_000)
    brightness: int | None = Field(default=None, ge=0, le=255)
    temperature: float | None = Field(default=None, ge=-50, le=100)


class DevicesOutput(Definition):
    devices: tuple[Device, ...] = Field(max_length=50)
    missing: tuple[EntityId, ...] = Field(max_length=50)
    source: Literal["live", "cache", "fixture"]
    source_notice: str = Field(max_length=300)


class Reminder(Definition):
    title: Short
    due: date
    overdue: bool
    every_days: int = Field(ge=1, le=365)
    once: bool = False


class TasksOutput(Definition):
    reminders: tuple[Reminder, ...] = Field(max_length=30)


class MaintenanceItem(Definition):
    appliance: Short
    task: Short
    due: date
    overdue: bool
    interval_days: int = Field(ge=1, le=3650)
    basis: Note


class MaintenanceOutput(Definition):
    items: tuple[MaintenanceItem, ...] = Field(max_length=60)


class Proposal(Definition):
    entity_id: EntityId
    domain: Identifier
    service: Literal["turn_on", "turn_off"]
    reason: Note


class Check(Definition):
    name: Identifier
    passed: bool
    detail: str = Field(max_length=400)


class EnergyOutput(Definition):
    findings: tuple[Note, ...] = Field(max_length=20)
    estimated_daily_kwh: float = Field(ge=0)
    estimated_daily_cost: float = Field(ge=0)
    proposals: tuple[Proposal, ...] = Field(max_length=30)
    verification: tuple[Check, ...] = Field(max_length=10)


HomeKind = Literal["home_devices", "home_tasks", "home_maintenance", "home_energy"]
OUTPUTS: dict[str, type[Definition]] = {
    "home_devices": DevicesOutput,
    "home_tasks": TasksOutput,
    "home_maintenance": MaintenanceOutput,
    "home_energy": EnergyOutput,
}
STEPS: tuple[tuple[str, str], ...] = (
    ("devices", "home_devices"),
    ("tasks", "home_tasks"),
    ("maintenance", "home_maintenance"),
    ("energy", "home_energy"),
)
DIRECT: dict[str, tuple[str, ...]] = {
    "home_devices": ("allowed_entities",),
    "home_tasks": ("today", "chores"),
    "home_maintenance": ("today", "appliances"),
    "home_energy": (
        "today",
        "allowed_entities",
        "routine",
        "tariff_per_kwh",
        "currency",
        "unattended",
    ),
}
BOUND: dict[str, tuple[str, ...]] = {
    "home_devices": (),
    "home_tasks": (),
    "home_maintenance": (),
    "home_energy": ("devices", "missing", "source", "source_notice", "reminders", "items"),
}
SOURCES: dict[str, tuple[str, type[Definition]]] = {
    "devices": ("devices", DevicesOutput),
    "missing": ("devices", DevicesOutput),
    "source": ("devices", DevicesOutput),
    "source_notice": ("devices", DevicesOutput),
    "reminders": ("tasks", TasksOutput),
    "items": ("maintenance", MaintenanceOutput),
}


def input_schema(kind: HomeKind) -> dict[str, Any]:
    request = self_contained(HomeRequest)["properties"]
    properties: dict[str, Any] = {"goal": request["goal"]}
    for key in DIRECT[kind]:
        properties[key] = request[key]
    for key in BOUND[kind]:
        _, model = SOURCES[key]
        properties[key] = self_contained(model)["properties"][key]
    return {
        "type": "object",
        "properties": properties,
        "required": sorted(properties),
        "additionalProperties": False,
    }


def output_schema(kind: HomeKind) -> dict[str, Any]:
    return self_contained(OUTPUTS[kind])
