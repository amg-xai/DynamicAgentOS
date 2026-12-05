"""Trip Planner: hours parsing, budget maths, routing, scheduling and verification."""

import asyncio
import json
from datetime import date, time
from typing import Any

import httpx
import pytest

from agentos.domain.agents import ExecutionContext
from agentos.domain.autonomy import IntegrationMode
from agentos.domain.trip import TripRequest
from agentos.integrations.base import IntegrationGateway, fixture_response
from agentos.integrations.catalog import INTEGRATION_TOOLS, RouteMatrixTool, haversine_matrix
from agentos.integrations.http import IntegrationHttpClient
from agentos.integrations.travel import PlacesProvider, RoutingProvider
from agentos.services import trip as t

CTX = ExecutionContext(workspace_id="local", mission_id="m", task_id="t")


@pytest.mark.parametrize(
    ("spec", "weekday", "expected"),
    [
        ("24/7", 3, [(time(0, 0), time(23, 59))]),
        ("Mo-Su 09:00-17:00", 6, [(time(9, 0), time(17, 0))]),
        ("Mo-Sa 10:30-21:00; Su off", 6, []),
        ("Mo-Fr 09:00-17:00", 5, []),
        ("Tu-Su 10:00-17:00; Mo off", 0, []),
        (
            "Mo-Su 08:00-12:00,15:00-20:00",
            2,
            [(time(8, 0), time(12, 0)), (time(15, 0), time(20, 0))],
        ),
        ("sunrise-sunset", 1, None),
        ("", 1, None),
    ],
)
def test_opening_hours(spec: str, weekday: int, expected: Any) -> None:
    assert t.opening_windows(spec, weekday) == expected


def plan(
    days: int = 4, pace: str = "normal", budget: float | None = 15_000, origin: bool = True
) -> Any:
    request = TripRequest(
        goal="Jaipur trip",
        destination="Jaipur",
        origin="Delhi" if origin else None,
        start_date=date(2026, 12, 10),
        days=days,
        budget_max=budget,
        pace=pace,  # type: ignore[arg-type]
        interests=("fort",),
    )
    research = t.research(
        fixture_response("places", "search", {"destination": "Jaipur"}), request, "fixture", ""
    )
    budget_plan = t.plan_budget(request, research.attractions)
    ground = fixture_response("travel", "ground", {})["options"]
    hotels = fixture_response("travel", "hotels", {})["options"]
    options = t.transport_and_stay(request, budget_plan, [(ground, "estimate")], hotels, "fixture")
    points = [{"lat": research.center.lat, "lon": research.center.lon}] + [
        {"lat": a.lat, "lon": a.lon} for a in research.attractions[:24]
    ]
    itinerary = t.itinerary(
        request,
        research.attractions[: len(points) - 1],
        haversine_matrix(points),
        options.transport is not None,
    )
    inputs = {
        "budget": budget_plan.model_dump(mode="json"),
        "transport": options.transport.model_dump(mode="json") if options.transport else None,
        "stay": options.stay.model_dump(mode="json") if options.stay else None,
        "itinerary_days": [d.model_dump(mode="json") for d in itinerary.days],
    }
    return request, research, budget_plan, options, itinerary, inputs, t.review(request, inputs)


def test_research_ranks_interests_first() -> None:
    _, research, *_ = plan()
    assert research.attractions[0].id == "amber-fort"  # popular and matches "fort"
    assert research.places_source == "fixture"


def test_budget_split_adds_up() -> None:
    request, _, budget, options, _, _, review = plan()
    assert budget.nights == 3 and budget.rooms == 1 and budget.buffer == 1500
    fixed = budget.food_total + budget.local_transport_total + budget.entry_estimate + budget.buffer
    assert budget.transport_max + budget.stay_per_night_max * 3 == pytest.approx(
        15_000 - fixed, abs=0.05
    )  # allowances are rounded to 2 decimals
    assert options.transport.within_allowance and options.stay.within_allowance
    assert options.stay.name == "Sample Budget Inn"  # the only stay within allowance
    assert review.total == pytest.approx(sum(line.amount for line in review.costs))
    assert review.within_budget is True


@pytest.mark.parametrize(
    ("days", "pace", "origin"),
    [(4, "normal", True), (2, "packed", True), (1, "relaxed", False), (3, "relaxed", False)],
)
def test_itinerary_is_feasible(days: int, pace: str, origin: bool) -> None:
    request, _, _, _, itinerary, _, review = plan(days, pace, origin=origin)
    assert [d.date for d in itinerary.days] == [date(2026, 12, 10 + i) for i in range(days)]
    seen: list[str] = []
    for day in itinerary.days:
        assert day.stops, f"{day.date} has no stops"
        assert day.travel_minutes <= t.MAX_TRAVEL_MINUTES
        previous_end = time(0, 0)
        for stop in day.stops:
            assert previous_end <= stop.arrive < stop.depart <= t.DAY_END
            assert t.fits_hours(stop.opening_hours, day.date, stop.arrive, stop.depart) is not False
            previous_end = stop.depart
            seen.append(stop.attraction_id)
    assert len(seen) == len(set(seen))
    assert all(check.passed for check in review.verification), review.verdict


def test_short_trip_reports_what_did_not_fit() -> None:
    *_, itinerary, _, _ = plan(2, "packed")
    assert itinerary.unscheduled and all("no time left" in u for u in itinerary.unscheduled)


def test_review_catches_tampering_and_overspend() -> None:
    request, _, _, _, _, inputs, review = plan()
    forged = review.model_copy(update={"total": review.total - 5000})
    checks = {c.name: c.passed for c in t.verify(request, inputs, forged)}
    assert not checks["cost_table_correct"]
    tight = request.model_copy(update={"budget_max": 5000})
    assert not {c.name: c.passed for c in t.verify(tight, inputs, review)}["within_budget"]
    late = inputs | {
        "itinerary_days": [
            inputs["itinerary_days"][0]
            | {
                "stops": [
                    inputs["itinerary_days"][1]["stops"][0]
                    | {"arrive": "05:00:00", "depart": "06:00:00"}
                ]
            }
        ]
        + inputs["itinerary_days"][1:]
    }
    assert not {c.name: c.passed for c in t.verify(request, late, review)}[
        "opening_hours_respected"
    ]


def test_booking_checklist_needs_confirmation_and_no_booking_tool() -> None:
    *_, review = plan()
    assert review.checklist[0].what.startswith("Book bus") or review.checklist[0].what.startswith(
        "Book train"
    )
    assert all("confirmation" in item.how or "gate" in item.how for item in review.checklist)
    words = ("book", "reserve", "pay", "purchase")
    assert not [tool.id for tool in INTEGRATION_TOOLS if any(w in tool.id for w in words)]


def test_route_order_improves_on_input_order() -> None:
    points = [
        {"lat": 0.0, "lon": 0.0},
        {"lat": 0.0, "lon": 3.0},
        {"lat": 0.0, "lon": 1.0},
        {"lat": 0.0, "lon": 2.0},
    ]
    matrix = haversine_matrix(points)["durations"]
    assert t.route_order(matrix, 3) == [1, 2, 0]  # visits lon 1, 2, 3 in order


def test_route_matrix_falls_back_to_labelled_estimate() -> None:
    def failing(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503)

    async def no_sleep(_: float) -> None:
        return None

    gateway = IntegrationGateway(
        RoutingProvider(
            IntegrationHttpClient(transport=httpx.MockTransport(failing), sleep=no_sleep)
        ),
        mode=IntegrationMode.FREE,
    )
    out = asyncio.run(
        RouteMatrixTool(gateway).execute(
            {"points": [{"lat": 26.9, "lon": 75.8}, {"lat": 26.95, "lon": 75.85}]}, CTX
        )
    )
    assert out["source"] == "estimate" and out["durations"][0][1] > 0


def test_osm_providers_parse_and_respect_policy() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.host == "nominatim.openstreetmap.org":
            return httpx.Response(
                200, json=[{"lat": "26.9", "lon": "75.8", "display_name": "Jaipur"}]
            )
        if request.url.host == "overpass-api.de":
            return httpx.Response(
                200,
                json={
                    "elements": [
                        {
                            "type": "node",
                            "lat": 26.98,
                            "lon": 75.85,
                            "tags": {
                                "name": "Amber Fort",
                                "historic": "fort",
                                "opening_hours": "Mo-Su 08:00-17:30",
                                "wikipedia": "en:Amber Fort",
                                "charge": "INR 200",
                            },
                        },
                        {
                            "type": "way",
                            "center": {"lat": 26.92, "lon": 75.82},
                            "tags": {"name": "Hawa Mahal", "tourism": "attraction"},
                        },
                        {"type": "node", "lat": 1, "lon": 1, "tags": {}},
                    ]
                },
            )
        assert request.url.host == "router.project-osrm.org"
        return httpx.Response(
            200,
            json={"code": "Ok", "durations": [[0, 60], [60, 0]], "distances": [[0, 900], [900, 0]]},
        )

    http = IntegrationHttpClient(transport=httpx.MockTransport(handler))
    places = asyncio.run(
        PlacesProvider(http).call("search", {"destination": "Jaipur", "limit": 10})
    )
    assert [a["name"] for a in places["attractions"]] == ["Amber Fort", "Hawa Mahal"]
    assert (
        places["attractions"][0]["entry_fee"] == 200
        and places["attractions"][0]["popularity"] == 60
    )
    table = asyncio.run(
        RoutingProvider(http).call(
            "table", {"points": [{"lat": 1, "lon": 2}, {"lat": 3, "lon": 4}]}
        )
    )
    assert table["durations"][0][1] == 60
    assert all("AgentOS" in r.headers["user-agent"] for r in seen)
    overpass = next(r for r in seen if r.url.host == "overpass-api.de")
    assert b"around%3A12000" in overpass.content or b"around:12000" in overpass.content


def test_request_validation() -> None:
    with pytest.raises(ValueError):
        TripRequest(
            goal="g", destination="x", start_date=date(2026, 1, 1), days=3, origin_iata="DEL"
        )
    with pytest.raises(ValueError):
        TripRequest(goal="g", destination="x", start_date=date(2026, 1, 1), days=20)


def test_fixture_is_labelled_as_approximate() -> None:
    from agentos.integrations.base import FIXTURES

    data = json.loads((FIXTURES / "places.json").read_text(encoding="utf-8"))
    assert "verify locally" in data["label"]


def test_overpass_falls_back_to_mirrors() -> None:
    hosts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        hosts.append(request.url.host)
        if request.url.host == "nominatim.openstreetmap.org":
            return httpx.Response(200, json=[{"lat": "1", "lon": "2", "display_name": "X"}])
        if request.url.host == "overpass-api.de":
            return httpx.Response(504)
        return httpx.Response(
            200,
            json={
                "elements": [
                    {
                        "type": "node",
                        "lat": 1,
                        "lon": 2,
                        "tags": {"name": "Fort", "historic": "fort"},
                    }
                ]
            },
        )

    async def no_sleep(_: float) -> None:
        return None

    http = IntegrationHttpClient(transport=httpx.MockTransport(handler), sleep=no_sleep)
    places = asyncio.run(PlacesProvider(http).call("search", {"destination": "X", "limit": 5}))
    assert [a["name"] for a in places["attractions"]] == ["Fort"]
    assert "overpass.kumi.systems" in hosts


def test_slow_overpass_is_hedged_with_mirrors(monkeypatch: pytest.MonkeyPatch) -> None:
    import time

    from agentos.integrations import travel

    monkeypatch.setattr(travel, "HEDGE_SECONDS", 0.05)
    monkeypatch.setattr(travel, "_attractions_cache", {})

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "nominatim.openstreetmap.org":
            return httpx.Response(200, json=[{"lat": "3", "lon": "4", "display_name": "Y"}])
        if request.url.host == "overpass-api.de":
            await asyncio.sleep(5)  # overloaded main instance
        fort = {"type": "node", "lat": 3, "lon": 4, "tags": {"name": "Fort", "historic": "fort"}}
        return httpx.Response(200, json={"elements": [fort]})

    http = IntegrationHttpClient(transport=httpx.MockTransport(handler))
    provider = PlacesProvider(http)
    started = time.monotonic()
    places = asyncio.run(provider.call("search", {"destination": "Y", "limit": 5}))
    assert [a["name"] for a in places["attractions"]] == ["Fort"]
    assert time.monotonic() - started < 3  # a mirror answered; the slow main was not awaited
    started = time.monotonic()
    asyncio.run(provider.call("search", {"destination": "Y", "limit": 5}))
    assert time.monotonic() - started < 1  # the same city again: remembered


def test_overpass_timeout_remark_is_a_failure_not_an_empty_city(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from agentos.integrations import travel

    monkeypatch.setattr(travel, "HEDGE_SECONDS", 0.05)
    monkeypatch.setattr(travel, "_attractions_cache", {})

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "nominatim.openstreetmap.org":
            return httpx.Response(200, json=[{"lat": "5", "lon": "6", "display_name": "Z"}])
        if request.url.host == "overpass.kumi.systems":  # fast, but timed out server-side
            return httpx.Response(
                200, json={"remark": "runtime error: Query timed out", "elements": []}
            )
        await asyncio.sleep(0.2)
        fort = {"type": "node", "lat": 5, "lon": 6, "tags": {"name": "Fort", "historic": "fort"}}
        return httpx.Response(200, json={"elements": [fort]})

    async def no_sleep(_: float) -> None:
        return None

    http = IntegrationHttpClient(transport=httpx.MockTransport(handler), sleep=no_sleep)
    places = asyncio.run(PlacesProvider(http).call("search", {"destination": "Z", "limit": 5}))
    assert [a["name"] for a in places["attractions"]] == ["Fort"]


def test_a_listed_website_is_kept_only_if_it_is_a_plain_web_address() -> None:
    from agentos.integrations.travel import web_link

    assert web_link("https://hawamahal.example/visit") == "https://hawamahal.example/visit"
    assert web_link("https://a.example; https://b.example") == "https://a.example"
    assert web_link("javascript:alert(1)") == "" and web_link(None) == ""


def test_links_point_at_the_place_and_your_dates() -> None:
    from datetime import date

    from agentos.domain.trip import TripRequest
    from agentos.services.trip import map_link, search_link

    assert map_link("Hawa Mahal", 26.92, 75.83).startswith(
        "https://www.google.com/maps/search/?api=1&query=Hawa+Mahal+%4026.92000%2C75.83000"
    )
    request = TripRequest(
        goal="Jaipur weekend",
        destination="Jaipur",
        start_date=date(2026, 12, 19),
        days=3,
        travellers=2,
    )
    hotel = search_link("hotel", request, 2, 1)
    assert "ss=Jaipur&checkin=2026-12-19&checkout=2026-12-21&group_adults=2&no_rooms=1" in hotel
    assert search_link("bus", request, 2, 1) == ""
