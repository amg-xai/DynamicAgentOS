"""Trip Planner executor. Reads places, routes and fares through tools; never books."""

from datetime import timedelta
from typing import Any

from agentos.adapters.handoff import SiteChooser, no_preference, report_handoff
from agentos.domain.agents import AgentDefinition, AgentResult, ExecutionContext
from agentos.domain.artifacts import ArtifactDraft
from agentos.domain.governance import UserRole
from agentos.domain.trip import Attraction, BudgetPlan, Center, Option, TripRequest
from agentos.services import trip
from agentos.services.tools import ToolRegistry
from agentos.services.trip_planning import reviewer_request, trip_evidence, trip_kind


def _request(inputs: dict[str, Any], **defaults: Any) -> TripRequest:
    data = {k: v for k, v in inputs.items() if k in TripRequest.model_fields}
    return TripRequest.model_validate(defaults | data)


class TripExecutor:
    def __init__(
        self, tools: ToolRegistry, role: UserRole, choose_site: SiteChooser = no_preference
    ) -> None:
        self.tools = tools
        self.role = role
        self.choose_site = choose_site

    async def execute(
        self, agent: AgentDefinition, inputs: dict[str, Any], context: ExecutionContext
    ) -> AgentResult:
        kind = trip_kind(agent)
        # Fields a step does not receive are irrelevant to it; neutral defaults satisfy the model.
        base = {"destination": "-", "start_date": "2000-01-01", "days": 1}
        if kind == "trip_research":
            request = _request(inputs, **base)
            raw = await self.tools.execute(
                "places_search",
                agent,
                self.role,
                {"destination": request.destination, "limit": 40},
                context,
            )
            provenance = raw.get("provenance", {})
            output = trip.research(
                raw, request, provenance.get("source", "fixture"), provenance.get("notice") or ""
            )
            return AgentResult(outputs=output.model_dump(mode="json"))
        if kind == "trip_budget":
            request = _request(inputs, **base)
            attractions = tuple(Attraction.model_validate(a) for a in inputs["attractions"])
            return AgentResult(
                outputs={"budget": trip.plan_budget(request, attractions).model_dump(mode="json")}
            )
        if kind == "trip_transport_stay":
            request = _request(inputs)
            budget = BudgetPlan.model_validate(inputs["budget"])
            checkout = request.start_date + timedelta(days=max(1, budget.nights))
            common = {
                "origin_iata": request.origin_iata,
                "destination_iata": request.destination_iata,
                "date": request.start_date.isoformat(),
                "checkout": checkout.isoformat(),
                "nights": budget.nights,
                "adults": request.travellers,
                "currency": request.currency,
            }
            transport: list[tuple[list[dict[str, Any]], str]] = []
            if request.origin_iata:
                flights = await self.tools.execute(
                    "travel_search", agent, self.role, common | {"kind": "flights"}, context
                )
                transport.append((flights["options"], flights["provenance"]["source"]))
            if request.origin or request.origin_iata:
                ground = await self.tools.execute(
                    "travel_search", agent, self.role, common | {"kind": "ground"}, context
                )
                transport.append((ground["options"], "estimate"))
            hotels: dict[str, Any] = {"options": [], "provenance": {"source": "fixture"}}
            if budget.nights:
                hotels = await self.tools.execute(
                    "travel_search", agent, self.role, common | {"kind": "hotels"}, context
                )
            options = trip.transport_and_stay(
                request, budget, transport, hotels["options"], hotels["provenance"]["source"]
            )
            # Where you would book it yourself: a search on your travel site. Never booked.
            report_handoff(
                self.tools, agent, context, self.choose_site, "travel", request.destination
            )
            return AgentResult(outputs=options.model_dump(mode="json"))
        if kind == "trip_itinerary":
            request = _request(inputs, destination="-")
            center = Center.model_validate(inputs["center"])
            attractions = tuple(Attraction.model_validate(a) for a in inputs["attractions"])
            capacity = trip.PER_DAY[request.pace] * request.days
            points = [{"lat": center.lat, "lon": center.lon}] + [
                {"lat": a.lat, "lon": a.lon} for a in attractions[: min(24, capacity)]
            ]
            matrix = await self.tools.execute(
                "route_matrix", agent, self.role, {"points": points}, context
            )
            has_transport = inputs.get("transport") is not None
            if inputs.get("transport"):
                Option.model_validate(inputs["transport"])
            plan = trip.itinerary(request, attractions[: len(points) - 1], matrix, has_transport)
            return AgentResult(outputs=plan.model_dump(mode="json"))
        request = reviewer_request(inputs)
        outputs = trip.review(request, inputs).model_dump(mode="json")
        return AgentResult(
            outputs=outputs,
            artifacts=tuple(
                ArtifactDraft(
                    name=name,
                    media_type="text/markdown" if name.endswith(".md") else "text/plain",
                    content=content,
                )
                for name, content in trip_evidence(request, inputs, outputs).items()
            ),
        )
