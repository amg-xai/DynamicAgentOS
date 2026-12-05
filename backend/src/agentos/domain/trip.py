"""Trip Planner contracts (role `trip`).

Planning only: nothing is ever booked or paid. Transport and stays are search results
or labelled estimates, each marked "needs your confirmation". Place names, opening
hours and listings are untrusted data. Budget maths, ordering and scheduling are code.
"""

from datetime import date, time
from typing import Annotated, Any, Literal, Self

from pydantic import Field, model_validator

from agentos.domain.base import Definition, Identifier
from agentos.domain.schema_tools import self_contained

TRIP_CONTRACT = "trip_v1"
Short = Annotated[str, Field(min_length=1, max_length=200)]
Note = Annotated[str, Field(min_length=1, max_length=400)]
Keyword = Annotated[str, Field(min_length=1, max_length=40)]
PlaceId = Annotated[str, Field(pattern=r"^[a-z0-9_-]{1,64}$")]
Iata = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
Currency = Literal["INR", "USD", "EUR", "GBP"]
Source = Literal["live", "cache", "fixture", "estimate"]


class TripRequest(Definition):
    goal: str = Field(min_length=1, max_length=2000)
    destination: Short
    origin: str | None = Field(default=None, min_length=1, max_length=200)
    origin_iata: Iata | None = None
    destination_iata: Iata | None = None
    start_date: date
    days: int = Field(ge=1, le=14)
    travellers: int = Field(default=1, ge=1, le=8)
    budget_max: float | None = Field(default=None, gt=0, le=10_000_000)
    currency: Currency = "INR"
    interests: tuple[Keyword, ...] = Field(default=(), max_length=10)
    pace: Literal["relaxed", "normal", "packed"] = "normal"

    @model_validator(mode="after")
    def iata_pair(self) -> Self:
        if (self.origin_iata is None) != (self.destination_iata is None):
            raise ValueError("Give both origin_iata and destination_iata, or neither")
        return self


class Attraction(Definition):
    id: PlaceId
    name: Short
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    category: str = Field(max_length=60)
    opening_hours: str = Field(default="", max_length=200)
    entry_fee: float = Field(default=0, ge=0, le=100_000)
    visit_minutes: int = Field(default=90, ge=15, le=480)
    popularity: int = Field(default=0, ge=0, le=100)
    website: str = Field(default="", max_length=500)  # the place's own site, if listed


class Center(Definition):
    name: Short
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


class ResearchOutput(Definition):
    center: Center
    attractions: tuple[Attraction, ...] = Field(max_length=40)
    places_source: Source
    places_notice: str = Field(max_length=300)
    notes: tuple[Note, ...] = Field(max_length=6)


class BudgetPlan(Definition):
    currency: Currency
    nights: int = Field(ge=0, le=13)
    rooms: int = Field(ge=1, le=4)
    food_total: float = Field(ge=0)
    local_transport_total: float = Field(ge=0)
    entry_estimate: float = Field(ge=0)
    buffer: float = Field(ge=0)
    transport_max: float | None
    stay_per_night_max: float | None
    notes: tuple[Note, ...] = Field(max_length=6)


class BudgetOutput(Definition):
    budget: BudgetPlan


class Option(Definition):
    kind: Literal["flight", "train", "bus", "hotel"]
    name: Short
    unit_price: float = Field(gt=0)
    total: float = Field(gt=0)
    detail: str = Field(max_length=300)
    url: str = Field(max_length=2000)
    source: Source
    within_allowance: bool


class TransportStayOutput(Definition):
    transport: Option | None
    transport_alternatives: tuple[Option, ...] = Field(max_length=4)
    stay: Option | None
    stay_alternatives: tuple[Option, ...] = Field(max_length=4)
    notes: tuple[Note, ...] = Field(max_length=6)


class Stop(Definition):
    attraction_id: PlaceId
    name: Short
    arrive: time
    depart: time
    travel_minutes: int = Field(ge=0, le=600)
    visit_minutes: int = Field(ge=15, le=480)
    entry_fee: float = Field(ge=0)
    opening_hours: str = Field(max_length=200)
    website: str = Field(default="", max_length=500)
    map_url: str = Field(default="", max_length=500)


class Day(Definition):
    date: date
    stops: tuple[Stop, ...] = Field(max_length=8)
    travel_minutes: int = Field(ge=0)
    notes: tuple[Note, ...] = Field(max_length=6)


class ItineraryOutput(Definition):
    days: tuple[Day, ...] = Field(min_length=1, max_length=14)
    unscheduled: tuple[Note, ...] = Field(max_length=40)
    routing_source: Literal["osrm", "estimate"]


class CostLine(Definition):
    item: Identifier
    label: Short
    amount: float = Field(ge=0)


class Check(Definition):
    name: Identifier
    passed: bool
    detail: str = Field(max_length=400)


class BookingItem(Definition):
    what: Short
    how: Note
    url: str = Field(max_length=2000)


class ReviewOutput(Definition):
    costs: tuple[CostLine, ...] = Field(max_length=10)
    total: float = Field(ge=0)
    within_budget: bool | None
    checklist: tuple[BookingItem, ...] = Field(max_length=20)
    verification: tuple[Check, ...] = Field(max_length=12)
    verdict: Note


TripKind = Literal[
    "trip_research", "trip_budget", "trip_transport_stay", "trip_itinerary", "trip_reviewer"
]
OUTPUTS: dict[str, type[Definition]] = {
    "trip_research": ResearchOutput,
    "trip_budget": BudgetOutput,
    "trip_transport_stay": TransportStayOutput,
    "trip_itinerary": ItineraryOutput,
    "trip_reviewer": ReviewOutput,
}
STEPS: tuple[tuple[str, str], ...] = (
    ("research", "trip_research"),
    ("budget", "trip_budget"),
    ("transport_stay", "trip_transport_stay"),
    ("itinerary", "trip_itinerary"),
    ("review", "trip_reviewer"),
)
# Request fields each step receives directly.
DIRECT: dict[str, tuple[str, ...]] = {
    "trip_research": ("destination", "interests", "days", "pace"),
    "trip_budget": ("days", "travellers", "budget_max", "currency", "pace"),
    "trip_transport_stay": (
        "origin",
        "origin_iata",
        "destination",
        "destination_iata",
        "start_date",
        "days",
        "travellers",
        "currency",
    ),
    "trip_itinerary": ("start_date", "days", "travellers", "interests", "pace"),
    "trip_reviewer": (
        "destination",
        "budget_max",
        "currency",
        "travellers",
        "start_date",
        "days",
        "pace",
    ),
}
BOUND: dict[str, tuple[str, ...]] = {
    "trip_research": (),
    "trip_budget": ("attractions",),
    "trip_transport_stay": ("budget",),
    "trip_itinerary": ("center", "attractions", "transport", "stay"),
    "trip_reviewer": (
        "center",
        "places_source",
        "places_notice",
        "budget",
        "transport",
        "transport_alternatives",
        "stay",
        "stay_alternatives",
        "days",
        "unscheduled",
        "routing_source",
    ),
}
SOURCES: dict[str, tuple[str, type[Definition]]] = {
    "center": ("research", ResearchOutput),
    "attractions": ("research", ResearchOutput),
    "places_source": ("research", ResearchOutput),
    "places_notice": ("research", ResearchOutput),
    "budget": ("budget", BudgetOutput),
    "transport": ("transport_stay", TransportStayOutput),
    "transport_alternatives": ("transport_stay", TransportStayOutput),
    "stay": ("transport_stay", TransportStayOutput),
    "stay_alternatives": ("transport_stay", TransportStayOutput),
    "days": ("itinerary", ItineraryOutput),
    "unscheduled": ("itinerary", ItineraryOutput),
    "routing_source": ("itinerary", ItineraryOutput),
}


def input_schema(kind: TripKind) -> dict[str, Any]:
    request = self_contained(TripRequest)["properties"]
    properties: dict[str, Any] = {"goal": request["goal"]}
    for key in DIRECT[kind]:
        properties[key] = request[key]
    for key in BOUND[kind]:
        _, model = SOURCES[key]
        # The reviewer's bound "days" (the itinerary) replaces the request's day count.
        properties["itinerary_days" if key == "days" else key] = self_contained(model)[
            "properties"
        ][key]
    return {
        "type": "object",
        "properties": properties,
        "required": sorted(properties),
        "additionalProperties": False,
    }


def output_schema(kind: TripKind) -> dict[str, Any]:
    return self_contained(OUTPUTS[kind])
