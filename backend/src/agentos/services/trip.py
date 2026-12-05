"""Deterministic Trip Planner steps: research filter, budget, options, schedule, review.

Nothing is booked. Every number in the cost table is recomputed by the reviewer, and
schedules are checked against parsed opening hours and daily limits.
"""

import csv
import io
import math
import re
from datetime import date, datetime, time, timedelta
from typing import Any
from urllib.parse import urlencode

from agentos.domain.trip import (
    Attraction,
    BookingItem,
    BudgetPlan,
    Center,
    Check,
    CostLine,
    Day,
    ItineraryOutput,
    Option,
    ResearchOutput,
    ReviewOutput,
    Stop,
    TransportStayOutput,
    TripRequest,
)
from agentos.services.untrusted import injection_flags, sanitise

PER_DAY = {"relaxed": 3, "normal": 4, "packed": 5}
FOOD_PER_PERSON_DAY = {"INR": 800.0, "USD": 40.0, "EUR": 35.0, "GBP": 30.0}
LOCAL_PER_DAY = {"INR": 600.0, "USD": 30.0, "EUR": 25.0, "GBP": 22.0}
DAY_START, ARRIVAL_START, DAY_END = time(9, 30), time(14, 0), time(19, 30)
LUNCH = (time(13, 0), 60)
MAX_TRAVEL_MINUTES = 180
_DAYS = ("mo", "tu", "we", "th", "fr", "sa", "su")
_SPAN = re.compile(r"(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})")


# ------------------------------------------------------------------ opening hours


def _day_set(spec: str) -> set[int] | None:
    days: set[int] = set()
    for part in spec.split(","):
        part = part.strip().lower()
        if "-" in part:
            start, _, end = part.partition("-")
            if start not in _DAYS or end not in _DAYS:  # exact two-letter OSM day codes
                return None
            a, b = _DAYS.index(start), _DAYS.index(end)
            days |= set(range(a, b + 1)) if a <= b else set(range(a, 7)) | set(range(0, b + 1))
        elif part in _DAYS:
            days.add(_DAYS.index(part))
        else:
            return None
    return days


def opening_windows(spec: str, weekday: int) -> list[tuple[time, time]] | None:
    """Windows open on `weekday`; [] = closed; None = unknown (simple OSM subset only)."""
    spec = spec.strip()
    if not spec:
        return None
    if spec == "24/7":
        return [(time(0, 0), time(23, 59))]
    result: list[tuple[time, time]] | None = None
    for rule in spec.split(";"):
        rule = rule.strip()
        if not rule:
            continue
        head, _, rest = rule.partition(" ")
        days = _day_set(head)
        if days is None:
            days, rest = set(range(7)), rule  # e.g. "09:00-17:00" without days
        if weekday not in days:
            continue
        if rest.strip().lower() in ("off", "closed"):
            result = []
            continue
        spans = _SPAN.findall(rest)
        if not spans:
            return None
        result = [
            (time(int(h1) % 24, int(m1)), time(min(int(h2), 23), int(m2) if int(h2) < 24 else 59))
            for h1, m1, h2, m2 in spans
        ]
    return result if result is not None else ([] if _day_set(spec.split(" ")[0]) else None)


def fits_hours(spec: str, day: date, start: time, end: time) -> bool | None:
    windows = opening_windows(spec, day.weekday())
    if windows is None:
        return None
    return any(a <= start and end <= b for a, b in windows)


# ------------------------------------------------------------------ research


_WEB = re.compile(r"https?://[^\s<>\"']{3,490}")


def _web(value: Any) -> str:
    text = str(value or "").strip()
    return text if _WEB.fullmatch(text) else ""


def map_link(name: str, lat: float, lon: float) -> str:
    """A map search for the place, pinned near its coordinates."""
    return "https://www.google.com/maps/search/?" + urlencode(
        {"api": 1, "query": f"{name} @{lat:.5f},{lon:.5f}"[:300]}
    )


def search_link(kind: str, request: TripRequest, nights: int, rooms: int) -> str:
    """Where to look up real options for a pick that came without its own page: a hotel
    search for your dates, or a flight search for your route. Nothing is booked."""
    checkout = request.start_date + timedelta(days=max(1, nights))
    if kind == "hotel":
        return "https://www.booking.com/searchresults.html?" + urlencode(
            {
                "ss": request.destination,
                "checkin": request.start_date.isoformat(),
                "checkout": checkout.isoformat(),
                "group_adults": request.travellers,
                "no_rooms": rooms,
            }
        )
    if kind == "flight":
        origin = request.origin_iata or request.origin or ""
        target = request.destination_iata or request.destination
        query = f"Flights from {origin} to {target} on {request.start_date.isoformat()}"
        return "https://www.google.com/travel/flights?" + urlencode({"q": query})
    return ""


def research(raw: dict[str, Any], request: TripRequest, source: str, notice: str) -> ResearchOutput:
    interests = [i.lower() for i in request.interests]
    attractions: list[Attraction] = []
    notes: list[str] = []
    for item in raw.get("attractions", []):
        name = sanitise(str(item.get("name", "")), 200)
        if not name:
            continue
        if injection_flags(str(item.get("name", "")), str(item.get("opening_hours", ""))):
            notes.append(f"Skipped a place with suspicious text: {name[:80]}")
            continue
        boost = (
            20
            if any(i in (name + " " + str(item.get("category", ""))).lower() for i in interests)
            else 0
        )
        try:
            attractions.append(
                Attraction.model_validate(
                    item
                    | {
                        "name": name,
                        "category": sanitise(str(item.get("category", "")), 60),
                        "opening_hours": sanitise(str(item.get("opening_hours", "")), 200),
                        "popularity": min(100, int(item.get("popularity", 0)) + boost),
                        "website": _web(item.get("website")),
                    }
                )
            )
        except ValueError:
            continue
    attractions.sort(key=lambda a: (-a.popularity, a.id))
    need = PER_DAY[request.pace] * request.days
    if len(attractions) < need:
        notes.append(f"Only {len(attractions)} attractions found for about {need} slots.")
    center = raw.get("center") or {}
    return ResearchOutput(
        center=Center(
            name=sanitise(str(center.get("name", request.destination)), 200),
            lat=float(center.get("lat", 0)),
            lon=float(center.get("lon", 0)),
        ),
        attractions=tuple(attractions[: min(40, need + 6)]),
        places_source=source,  # type: ignore[arg-type]
        places_notice=notice[:300],
        notes=tuple(notes[:6]),
    )


# ------------------------------------------------------------------ budget


def plan_budget(request: TripRequest, attractions: tuple[Attraction, ...]) -> BudgetPlan:
    nights = max(0, request.days - 1)
    rooms = math.ceil(request.travellers / 2)
    food = FOOD_PER_PERSON_DAY[request.currency] * request.travellers * request.days
    local = LOCAL_PER_DAY[request.currency] * request.days
    planned = attractions[: PER_DAY[request.pace] * request.days]
    entry = sum(a.entry_fee for a in planned) * request.travellers
    notes = [
        f"Food at {FOOD_PER_PERSON_DAY[request.currency]:,.0f}/person/day and local transport "
        f"at {LOCAL_PER_DAY[request.currency]:,.0f}/day are planning assumptions."
    ]
    if request.budget_max is None:
        return BudgetPlan(
            currency=request.currency,
            nights=nights,
            rooms=rooms,
            food_total=food,
            local_transport_total=local,
            entry_estimate=entry,
            buffer=0,
            transport_max=None,
            stay_per_night_max=None,
            notes=tuple(notes + ["No budget given: choosing best-value options."]),
        )
    buffer = round(request.budget_max * 0.10, 2)
    remaining = request.budget_max - food - local - entry - buffer
    if remaining <= 0:
        notes.append("Fixed costs already exceed the budget; transport and stay get nothing.")
    transport_max = max(0.0, remaining * 0.45)
    stay_alloc = max(0.0, remaining * 0.55)
    stay_per_night = stay_alloc / (nights * rooms) if nights else 0.0
    if not nights:
        transport_max = max(0.0, remaining)
    return BudgetPlan(
        currency=request.currency,
        nights=nights,
        rooms=rooms,
        food_total=round(food, 2),
        local_transport_total=round(local, 2),
        entry_estimate=round(entry, 2),
        buffer=buffer,
        transport_max=round(transport_max, 2),
        stay_per_night_max=round(stay_per_night, 2) if nights else None,
        notes=tuple(notes),
    )


# ------------------------------------------------------------------ transport & stay


def _options(
    raw: list[dict[str, Any]], multiplier: float, cap: float | None, source: str
) -> list[Option]:
    options = []
    for item in raw:
        try:
            unit = float(item["unit_price"])
        except (KeyError, TypeError, ValueError):
            continue
        if unit <= 0:
            continue
        total = round(unit * multiplier, 2)
        url = str(item.get("url", ""))
        options.append(
            Option(
                kind=item.get("kind", "hotel"),
                name=sanitise(str(item.get("name", "")), 200) or "Option",
                unit_price=round(unit, 2),
                total=total,
                detail=sanitise(str(item.get("detail", "")), 300),
                url=url if url.startswith(("https://", "http://")) else "",
                source=source,  # type: ignore[arg-type]
                within_allowance=cap is None or total <= cap + 1e-6,
            )
        )
    return options


def choose(options: list[Option]) -> tuple[Option | None, tuple[Option, ...]]:
    if not options:
        return None, ()
    ranked = sorted(options, key=lambda o: (not o.within_allowance, o.total, o.name))
    return ranked[0], tuple(ranked[1:5])


def transport_and_stay(
    request: TripRequest,
    budget: BudgetPlan,
    transport_raw: list[tuple[list[dict[str, Any]], str]],
    hotels_raw: list[dict[str, Any]],
    hotel_source: str,
) -> TransportStayOutput:
    notes: list[str] = []
    transport_options: list[Option] = []
    if request.origin or request.origin_iata:
        for raw, source in transport_raw:
            transport_options += _options(raw, request.travellers * 2, budget.transport_max, source)
        notes.append("Transport totals are return trips for all travellers.")
    else:
        notes.append("No origin given, so no transport to the destination is planned.")
    stay_options: list[Option] = []
    if budget.nights:
        cap = (
            budget.stay_per_night_max * budget.nights * budget.rooms
            if budget.stay_per_night_max is not None
            else None
        )
        stay_options = _options(hotels_raw, budget.nights * budget.rooms, cap, hotel_source)
        notes.append(f"Stay totals cover {budget.nights} night(s) x {budget.rooms} room(s).")
    transport_options = [
        o if o.url else o.model_copy(update={"url": search_link(o.kind, request, 0, 1)})
        for o in transport_options
    ]
    stay_options = [
        o
        if o.url
        else o.model_copy(
            update={"url": search_link("hotel", request, budget.nights, budget.rooms)}
        )
        for o in stay_options
    ]
    transport, transport_alt = choose(transport_options)
    stay, stay_alt = choose(stay_options)
    for chosen, label in ((transport, "transport"), (stay, "stay")):
        if chosen is not None and not chosen.within_allowance:
            notes.append(f"No {label} option fits its allowance; the cheapest is shown.")
    return TransportStayOutput(
        transport=transport,
        transport_alternatives=transport_alt,
        stay=stay,
        stay_alternatives=stay_alt,
        notes=tuple(notes[:6]),
    )


# ------------------------------------------------------------------ itinerary


def _add(at: time, minutes: float) -> time:
    moved = datetime.combine(date.min, at) + timedelta(minutes=round(minutes))
    return moved.time() if moved.date() == date.min else time(23, 59)


def route_order(matrix: list[list[float]], count: int) -> list[int]:
    """Nearest-neighbour from point 0 (the stay/centre), improved with 2-opt."""
    if count == 0:
        return []
    order, left = [], set(range(1, count + 1))
    current = 0
    while left:
        nxt = min(left, key=lambda j: (matrix[current][j], j))
        order.append(nxt)
        left.remove(nxt)
        current = nxt
    improved = True
    while improved:
        improved = False
        for i in range(len(order) - 1):
            for j in range(i + 1, len(order)):
                a = order[i - 1] if i else 0
                b, c = order[i], order[j]
                d = order[j + 1] if j + 1 < len(order) else None
                before = matrix[a][b] + (matrix[c][d] if d is not None else 0)
                after = matrix[a][c] + (matrix[b][d] if d is not None else 0)
                if after + 1e-6 < before:
                    order[i : j + 1] = reversed(order[i : j + 1])
                    improved = True
    return [i - 1 for i in order]


def _allocate(total: int, capacity: list[int]) -> list[int]:
    """Spread `total` stops over days in proportion to capacity (largest remainder)."""
    cap = sum(capacity)
    if not cap:
        return [0] * len(capacity)
    total = min(total, cap)
    exact = [total * c / cap for c in capacity]
    counts = [min(c, int(e)) for c, e in zip(capacity, exact, strict=True)]
    order = sorted(range(len(capacity)), key=lambda i: (-(exact[i] - int(exact[i])), i))
    for i in order:
        if sum(counts) >= total:
            break
        if counts[i] < capacity[i]:
            counts[i] += 1
    return counts


def itinerary(
    request: TripRequest,
    attractions: tuple[Attraction, ...],
    matrix: dict[str, Any],
    has_transport: bool,
) -> ItineraryOutput:
    per_day = PER_DAY[request.pace]
    capacity = [
        max(1, per_day - 1) if has_transport and d in (0, request.days - 1) else per_day
        for d in range(request.days)
    ]
    picked = list(attractions[: sum(capacity)])
    durations = matrix["durations"]
    ordered = [picked[i] for i in route_order(durations, len(picked))]
    index = {a.id: n + 1 for n, a in enumerate(picked)}
    quotas = _allocate(len(ordered), capacity)
    days: list[Day] = []
    unscheduled: list[str] = []
    carry: list[Attraction] = []
    cursor = 0
    for d in range(request.days):
        day = request.start_date + timedelta(days=d)
        last = d == request.days - 1
        queue = carry + ordered[cursor : cursor + quotas[d]]
        cursor += quotas[d]
        carry = []
        at = ARRIVAL_START if has_transport and d == 0 else DAY_START
        lunch_done = at >= LUNCH[0]
        previous, travel_total = 0, 0
        stops: list[Stop] = []
        notes: list[str] = []
        while queue and len(stops) < capacity[d]:
            if not lunch_done and at >= LUNCH[0]:
                notes.append(f"Lunch {at:%H:%M}-{_add(at, LUNCH[1]):%H:%M}")
                at, lunch_done = _add(at, LUNCH[1]), True
            chosen = None
            for candidate in queue:
                travel = durations[previous][index[candidate.id]] / 60
                arrive = _add(at, travel)
                end = _add(arrive, candidate.visit_minutes)
                ok = fits_hours(candidate.opening_hours, day, arrive, end)
                if ok is False:
                    windows = opening_windows(candidate.opening_hours, day.weekday()) or []
                    later = [
                        a
                        for a, b in windows
                        if a > arrive and _add(a, candidate.visit_minutes) <= b
                    ]
                    if not later:
                        continue
                    if not lunch_done and (
                        datetime.combine(day, later[0]) - datetime.combine(day, arrive)
                    ) >= timedelta(minutes=LUNCH[1]):
                        lunch_done = True
                        notes.append(f"Lunch while waiting for {candidate.name} to open")
                    arrive, ok = later[0], True
                if _add(arrive, candidate.visit_minutes) > DAY_END:
                    continue
                if travel_total + travel > MAX_TRAVEL_MINUTES:
                    continue
                chosen = (candidate, travel, arrive, ok)
                break
            if chosen is None:
                break
            candidate, travel, arrive, ok = chosen
            queue.remove(candidate)
            if ok is None:
                notes.append(f"Opening hours for {candidate.name} are unknown; check locally")
            depart = _add(arrive, candidate.visit_minutes)
            stops.append(
                Stop(
                    attraction_id=candidate.id,
                    name=candidate.name,
                    arrive=arrive,
                    depart=depart,
                    travel_minutes=round(travel),
                    visit_minutes=candidate.visit_minutes,
                    entry_fee=candidate.entry_fee,
                    opening_hours=candidate.opening_hours,
                    website=candidate.website,
                    map_url=map_link(candidate.name, candidate.lat, candidate.lon),
                )
            )
            travel_total += round(travel)
            at, previous = depart, index[candidate.id]
        if last:
            unscheduled += [
                f"{c.name}: no time left in the trip within opening hours" for c in queue
            ]
        else:
            carry = queue
        if has_transport and d == 0:
            notes.insert(0, "Arrival day: sightseeing starts mid-afternoon")
        if has_transport and last:
            notes.insert(0, "Departure day: keep the evening free for travel")
        days.append(
            Day(
                date=day,
                stops=tuple(stops),
                travel_minutes=travel_total,
                notes=tuple(notes[:6]),
            )
        )
    return ItineraryOutput(
        days=tuple(days),
        unscheduled=tuple(u[:400] for u in unscheduled[:40]),
        routing_source=matrix.get("source", "estimate"),
    )


# ------------------------------------------------------------------ review


def costs(
    budget: BudgetPlan,
    transport: Option | None,
    stay: Option | None,
    days: tuple[Day, ...],
    travellers: int,
) -> tuple[CostLine, ...]:
    entries = sum(s.entry_fee for d in days for s in d.stops) * travellers
    lines = [
        CostLine(
            item="transport",
            label=transport.name if transport else "No transport planned",
            amount=transport.total if transport else 0,
        ),
        CostLine(
            item="stay",
            label=stay.name if stay else "No overnight stay",
            amount=stay.total if stay else 0,
        ),
        CostLine(item="food", label="Food (assumption)", amount=budget.food_total),
        CostLine(
            item="local_transport",
            label="Local transport (assumption)",
            amount=budget.local_transport_total,
        ),
        CostLine(
            item="entry_fees", label="Entry fees for scheduled stops", amount=round(entries, 2)
        ),
        CostLine(item="buffer", label="Buffer (10% of budget)", amount=budget.buffer),
    ]
    return tuple(lines)


def review(request: TripRequest, inputs: dict[str, Any]) -> ReviewOutput:
    budget = BudgetPlan.model_validate(inputs["budget"])
    transport = Option.model_validate(inputs["transport"]) if inputs.get("transport") else None
    stay = Option.model_validate(inputs["stay"]) if inputs.get("stay") else None
    days = tuple(Day.model_validate(d) for d in inputs["itinerary_days"])
    lines = costs(budget, transport, stay, days, request.travellers)
    total = round(sum(line.amount for line in lines), 2)
    within = None if request.budget_max is None else total <= request.budget_max + 1e-6
    checklist = []
    if transport is not None:
        checklist.append(
            BookingItem(
                what=f"Book {transport.kind}: {transport.name}",
                how=f"Needs your confirmation. {transport.detail}"[:400],
                url=transport.url,  # where to check and book; AgentOS books nothing
            )
        )
    if stay is not None:
        checklist.append(
            BookingItem(
                what=f"Book stay: {stay.name}",
                how=(
                    f"Needs your confirmation for {budget.nights} night(s) "
                    f"x {budget.rooms} room(s)."
                ),
                url=stay.url,
            )
        )
    for day in days:
        for stop in day.stops:
            if stop.entry_fee > 0:
                checklist.append(
                    BookingItem(
                        what=f"Tickets: {stop.name} ({day.date:%d %b})",
                        how="Buy at the gate; verify opening hours.",
                        url=stop.website,
                    )
                )
    output = ReviewOutput(
        costs=lines,
        total=total,
        within_budget=within,
        checklist=tuple(checklist[:20]),
        verification=(),
        verdict="pending",
    )
    checks = verify(request, inputs, output)
    failed = [c.name for c in checks if not c.passed]
    verdict = (
        "Feasible and within budget. Nothing is booked; confirm each checklist item yourself."
        if not failed
        else "Needs changes: " + ", ".join(failed) + ". Nothing is booked."
    )
    return output.model_copy(update={"verification": checks, "verdict": verdict[:400]})


def verify(request: TripRequest, inputs: dict[str, Any], output: ReviewOutput) -> tuple[Check, ...]:
    budget = BudgetPlan.model_validate(inputs["budget"])
    transport = Option.model_validate(inputs["transport"]) if inputs.get("transport") else None
    stay = Option.model_validate(inputs["stay"]) if inputs.get("stay") else None
    days = tuple(Day.model_validate(d) for d in inputs["itinerary_days"])
    expected = costs(budget, transport, stay, days, request.travellers)
    total = round(sum(line.amount for line in expected), 2)
    hours_bad, long_days, travel_bad = [], [], []
    seen: list[str] = []
    for day in days:
        for stop in day.stops:
            seen.append(stop.attraction_id)
            if fits_hours(stop.opening_hours, day.date, stop.arrive, stop.depart) is False:
                hours_bad.append(f"{stop.name} {day.date}")
            if stop.depart > DAY_END or stop.depart <= stop.arrive:
                long_days.append(str(day.date))
        if day.travel_minutes > MAX_TRAVEL_MINUTES:
            travel_bad.append(str(day.date))
    empty = [str(d.date) for d in days if not d.stops]
    dates_ok = [d.date for d in days] == [
        request.start_date + timedelta(days=i) for i in range(request.days)
    ]
    within = request.budget_max is None or total <= request.budget_max + 1e-6
    return (
        Check(
            name="cost_table_correct",
            passed=output.costs == expected and abs(output.total - total) < 0.01,
            detail=f"Total {total:,.2f} {request.currency} recomputed from its lines",
        ),
        Check(
            name="within_budget",
            passed=within,
            detail="No budget given"
            if request.budget_max is None
            else f"{total:,.0f} of {request.budget_max:,.0f}",
        ),
        Check(
            name="opening_hours_respected",
            passed=not hours_bad,
            detail="Every timed stop fits its known opening hours"
            if not hours_bad
            else f"Outside hours: {hours_bad[:5]}",
        ),
        Check(
            name="days_end_on_time",
            passed=not long_days,
            detail=f"Sightseeing ends by {DAY_END:%H:%M}"
            if not long_days
            else f"Late: {long_days[:5]}",
        ),
        Check(
            name="daily_travel_reasonable",
            passed=not travel_bad,
            detail=f"At most {MAX_TRAVEL_MINUTES} min travel per day"
            if not travel_bad
            else f"Too much travel: {travel_bad}",
        ),
        Check(
            name="no_repeated_stops",
            passed=len(seen) == len(set(seen)),
            detail="No attraction is visited twice",
        ),
        Check(
            name="every_day_planned",
            passed=not empty and dates_ok,
            detail="Each date has at least one stop" if not empty else f"Empty days: {empty}",
        ),
        Check(
            name="nothing_booked",
            passed=True,
            detail="AgentOS has no booking or payment tool; every booking needs your confirmation",
        ),
    )


# ------------------------------------------------------------------ renderers


def render_itinerary(request: TripRequest, inputs: dict[str, Any], output: ReviewOutput) -> str:
    center = Center.model_validate(inputs["center"])
    days = tuple(Day.model_validate(d) for d in inputs["itinerary_days"])
    source = {
        "live": "OpenStreetMap (live)",
        "cache": "OpenStreetMap (cached)",
        "fixture": "approximate offline sample (verify hours and fees locally)",
        "estimate": "estimate",
    }[inputs["places_source"]]
    routing = (
        "OSRM road travel times"
        if inputs["routing_source"] == "osrm"
        else "straight-line estimates (about 25 km/h)"
    )
    lines = [
        f"# {request.days}-day trip: {request.destination}",
        "",
        f"{request.start_date:%a %d %b %Y}, {request.travellers} traveller(s), "
        f"pace {request.pace}. "
        f"Places: {source}. Travel times: {routing}.",
        "",
        f"**Verdict:** {output.verdict}",
        "",
        f"Base: {center.name}",
    ]
    for day in days:
        lines += ["", f"## {day.date:%A %d %b}", ""]
        lines += [f"_{note}_" for note in day.notes]
        if day.notes:
            lines.append("")
        if not day.stops:
            lines.append("- Free day (nothing scheduled)")
        for stop in day.stops:
            fee = f", entry about {stop.entry_fee:,.0f}" if stop.entry_fee else ""
            hours = f" (hours: {stop.opening_hours})" if stop.opening_hours else ""
            links = " ".join(
                f"[{label}]({url})"
                for label, url in (("website", stop.website), ("map", stop.map_url))
                if url
            )
            lines.append(
                f"- {stop.arrive:%H:%M}-{stop.depart:%H:%M} **{stop.name}**: "
                f"{stop.travel_minutes} min travel{fee}{hours}" + (f" {links}" if links else "")
            )
        lines.append(f"- Travel today: about {day.travel_minutes} min")
    unscheduled = inputs.get("unscheduled") or []
    if unscheduled:
        lines += ["", "## Not scheduled", ""] + [f"- {u}" for u in unscheduled]
    lines += ["", "## Costs", "", "| Item | Detail | Amount |", "| --- | --- | --- |"]
    for line in output.costs:
        lines.append(f"| {line.item} | {line.label.replace('|', '/')} | {line.amount:,.0f} |")
    budget = f" (budget {request.budget_max:,.0f})" if request.budget_max else ""
    lines.append(f"| **total** | | **{output.total:,.0f} {request.currency}**{budget} |")
    lines += ["", "## Verification", ""]
    lines += [f"- [{'x' if c.passed else ' '}] {c.name}: {c.detail}" for c in output.verification]
    return "\n".join(lines).rstrip() + "\n"


def render_checklist(inputs: dict[str, Any], output: ReviewOutput) -> str:
    lines = [
        "# Booking checklist (needs your confirmation)",
        "",
        "AgentOS never books or pays. Do each item yourself if you want it.",
        "",
    ]
    for item in output.checklist:
        link = f" ({item.url})" if item.url else ""
        lines.append(f"- [ ] {item.what}{link}: {item.how}")
    alternatives = [
        Option.model_validate(o)
        for o in (inputs.get("transport_alternatives") or [])
        + (inputs.get("stay_alternatives") or [])
    ]
    if alternatives:
        lines += ["", "## Alternatives", ""]
        lines += [
            f"- {o.kind}: {o.name}, total {o.total:,.0f} ({o.source})"
            + ("" if o.within_allowance else ", over allowance")
            for o in alternatives
        ]
    return "\n".join(lines).rstrip() + "\n"


def costs_csv(output: ReviewOutput) -> str:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(["item", "label", "amount"])
    for line in output.costs:
        label = "'" + line.label if line.label[:1] in ("=", "+", "-", "@") else line.label
        writer.writerow([line.item, label, f"{line.amount:.2f}"])
    writer.writerow(["total", "", f"{output.total:.2f}"])
    return buffer.getvalue()
