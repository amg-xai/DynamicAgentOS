"""Shopping Assistant executor and the local price-history tool. No purchase path exists."""

from collections import defaultdict
from typing import Any

from agentos.adapters.handoff import SiteChooser, no_preference, report_handoff
from agentos.domain.agents import AgentDefinition, AgentResult, ExecutionContext
from agentos.domain.artifacts import ArtifactDraft
from agentos.domain.governance import UserRole
from agentos.domain.shopping import (
    SHOPPING_CONTRACT,
    Candidate,
    Compared,
    Offer,
    Requirements,
    ReviewSummary,
    SearchOutput,
    ShoppingRequest,
)
from agentos.services import shopping
from agentos.services.runtime import RuntimeRepository
from agentos.services.shopping_planning import shop_kind, shopping_evidence
from agentos.services.tools import ToolRegistry


def search_query(requirements: Requirements) -> str:
    """Your must-haves go into the store search (e.g. "laptop college 16GB"). The budget does
    not: price words make stores return listing pages instead of products. Budget and
    must-haves are still checked on every offer."""
    words = " ".join([requirements.query, *requirements.must_have])
    return words[:200]  # the product_search tool accepts at most 200 characters


class PriceHistoryTool:
    """Prices AgentOS observed in earlier shopping missions: honest, local, no scraping."""

    def __init__(self, repository: RuntimeRepository) -> None:
        self.repository = repository

    async def execute(self, inputs: dict[str, Any], context: ExecutionContext) -> dict[str, Any]:
        wanted = set(inputs["product_keys"])
        daily: dict[str, dict[str, float]] = defaultdict(dict)
        for mission in self.repository.list_missions(limit=100):
            if (
                mission.id == context.mission_id
                or mission.planning is None
                or mission.planning.contract != SHOPPING_CONTRACT
            ):
                continue
            search = next((t for t in mission.tasks if t.id == "search"), None)
            if search is None or not search.outputs:
                continue
            if search.outputs.get("data_source") != "live":
                continue  # fixture or cached data is not a real observation
            day = mission.created_at.date().isoformat()
            for offer in search.outputs.get("offers", []):
                key = offer.get("product_key")
                if key in wanted and offer.get("source") == "search":
                    price = float(offer["price"])
                    daily[key][day] = min(price, daily[key].get(day, price))
        return {
            "history": {
                key: [{"observed_on": d, "price": p} for d, p in sorted(days.items())][-30:]
                for key, days in daily.items()
            }
        }


class ShoppingExecutor:
    def __init__(
        self, tools: ToolRegistry, role: UserRole, choose_site: SiteChooser = no_preference
    ) -> None:
        self.tools = tools
        self.role = role
        self.choose_site = choose_site

    async def execute(
        self, agent: AgentDefinition, inputs: dict[str, Any], context: ExecutionContext
    ) -> AgentResult:
        kind = shop_kind(agent)
        if kind == "shop_requirements":
            request = ShoppingRequest.model_validate(
                {k: inputs[k] for k in inputs if k in ShoppingRequest.model_fields}
            )
            return AgentResult(outputs=shopping.requirements(request).model_dump(mode="json"))
        if kind == "shop_search":
            requirements = Requirements.model_validate(inputs["requirements"])
            raw = await self.tools.execute(
                "product_search",
                agent,
                self.role,
                {
                    "query": search_query(requirements),
                    "max_results": inputs["max_results"],
                    "currency": requirements.currency,
                },
                context,
            )
            provenance = raw.get("provenance", {})
            found = shopping.build_offers(
                raw.get("products", []),
                tuple(Candidate.model_validate(c) for c in inputs["candidates"]),
                requirements.currency,
                provenance.get("source", "fixture"),
                provenance.get("notice") or "",
            )
            return AgentResult(outputs=found.model_dump(mode="json"))
        offers = tuple(Offer.model_validate(o) for o in inputs["offers"])
        if kind == "shop_compare":
            history = await self.tools.execute(
                "price_history",
                agent,
                self.role,
                {"product_keys": sorted({o.product_key for o in offers})[:40]},
                context,
            )
            comparison = shopping.compare(
                Requirements.model_validate(inputs["requirements"]), offers, history["history"]
            )
            return AgentResult(outputs=comparison.model_dump(mode="json"))
        compared = tuple(Compared.model_validate(c) for c in inputs["compared"])
        if kind == "shop_reviews":
            return AgentResult(outputs=shopping.reviews(offers, compared).model_dump(mode="json"))
        SearchOutput.model_validate(
            {
                "offers": inputs["offers"],
                "data_source": inputs["data_source"],
                "data_notice": inputs["data_notice"],
            }
        )
        output = shopping.recommend(
            Requirements.model_validate(inputs["requirements"]),
            offers,
            inputs["data_source"],
            compared,
            tuple(ReviewSummary.model_validate(r) for r in inputs["reviews"]),
            inputs.get("watch_below"),
        )
        outputs = output.model_dump(mode="json")
        # Where you could buy it yourself: a search on your shopping site. Never purchased.
        report_handoff(
            self.tools,
            agent,
            context,
            self.choose_site,
            "shopping",
            Requirements.model_validate(inputs["requirements"]).query,
        )
        return AgentResult(
            outputs=outputs,
            artifacts=tuple(
                ArtifactDraft(
                    name=name,
                    media_type="text/markdown" if name.endswith(".md") else "text/plain",
                    content=content,
                )
                for name, content in shopping_evidence(inputs, outputs).items()
            ),
        )
