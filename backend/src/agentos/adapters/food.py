"""Food & Groceries executor. Code does every step; it reports each one as activity.

There is no order, cart or payment tool in this role: the Cart agent prices items with
product search and hands you search links on your grocery site.
"""

from typing import Any

from agentos.domain.activity import Activity
from agentos.domain.agents import AgentDefinition, AgentResult, ExecutionContext
from agentos.domain.artifacts import ArtifactDraft
from agentos.domain.food import (
    AUTO_SITE,
    CartLine,
    CartOutput,
    DataSource,
    DishPlan,
    PantryItem,
    Pick,
    RecipesOutput,
    StoreScore,
)
from agentos.domain.governance import UserRole
from agentos.domain.sites import active_sites
from agentos.services import food
from agentos.services.food_planning import _review, food_evidence, food_kind
from agentos.services.tools import ToolRegistry

_RANK: dict[str, int] = {"fixture": 0, "cache": 1, "live": 2}
Picked = tuple[dict[str, Any], int, Pick]  # listing, packs, why (food.pick_product)


class FoodExecutor:
    def __init__(self, tools: ToolRegistry, role: UserRole) -> None:
        self.tools = tools
        self.role = role

    def _say(self, agent: AgentDefinition, context: ExecutionContext, **activity: Any) -> None:
        self.tools.record_activity(agent, context, Activity(agent_id=agent.id, **activity))

    async def execute(
        self, agent: AgentDefinition, inputs: dict[str, Any], context: ExecutionContext
    ) -> AgentResult:
        kind = food_kind(agent)
        if kind == "food_pantry":
            pantry = food.parse_pantry(inputs["ingredients"])
            self._say(
                agent,
                context,
                verb="read",
                icon="refrigerator",
                subject=f"{len(pantry.items)} ingredient(s) you have",
                count=len(pantry.items),
            )
            return AgentResult(outputs=pantry.model_dump(mode="json"))

        if kind == "food_chef":
            items = tuple(PantryItem.model_validate(i) for i in inputs["items"])
            suggestions, chosen_by, dish = food.choose(
                items,
                inputs["servings"],
                inputs["diet"],
                tuple(inputs["exclude"]),
                inputs["dish_id"],
            )
            self._say(
                agent,
                context,
                verb="select",
                icon="chef-hat",
                subject=f"{dish.name} ({'your pick' if chosen_by == 'you' else 'top match'})",
                count=len(suggestions),
            )
            found = await self.tools.execute(
                "web_research",
                agent,
                self.role,
                {"query": f"{dish.name} recipe", "max_results": 5},
                context,
            )
            output = RecipesOutput(
                suggestions=suggestions,
                chosen_by=chosen_by,  # type: ignore[arg-type]
                dish=dish,
                web_ideas=food.web_ideas(found.get("results", [])),
                web_source=found.get("provenance", {}).get("source", "fixture"),
            )
            return AgentResult(outputs=output.model_dump(mode="json"))

        if kind == "food_cart":
            dish = DishPlan.model_validate(inputs["dish"])
            needs = food.to_buy(dish)
            lines: list[CartLine] = []
            sources: list[DataSource] = []
            notices: list[str] = []
            comparison: tuple[StoreScore, ...] = ()
            matches: dict[str, Picked | None] = {}

            async def search(params: dict[str, Any]) -> list[dict[str, Any]]:
                found = await self.tools.execute(
                    "product_search", agent, self.role, params, context
                )
                provenance = found.get("provenance", {})
                raw_source = provenance.get("source", "fixture")
                sources.append(raw_source if raw_source in _RANK else "fixture")
                if provenance.get("notice"):
                    notices.append(str(provenance["notice"]))
                return list(found.get("products", []))

            if inputs["site"] == AUTO_SITE:
                # Compare the grocery stores: each item's price per store from web search
                # results for that store (its pages are not opened), plus its app rating.
                stores = active_sites().all("grocery")
                found_prices: dict[str, dict[str, float]] = {}
                per_store: dict[str, dict[str, Picked | None]] = {}
                for store in stores:
                    if "search_handoff" not in store.capabilities:
                        continue
                    per_store[store.id] = {}
                    for need in needs:
                        picked = food.pick_product(
                            await search(
                                {"query": need.display, "max_results": 5, "currency": "INR",
                                 "site_domain": store.domain, "snippets_only": True}
                            ),
                            need,
                        )  # fmt: skip
                        per_store[store.id][need.name] = picked
                        if picked:
                            # What covering the recipe's amount costs there (packs x price).
                            product, packs, _ = picked
                            found_prices.setdefault(store.id, {})[need.name] = round(
                                float(product["price"]) * packs, 2
                            )
                comparison = food.rank_stores(
                    found_prices,
                    len(needs),
                    {s.id: (s.app.rating, s.app.ratings) if s.app else None for s in stores},
                    {s.id: "search_handoff" in s.capabilities for s in stores},
                )
                site = active_sites().get(comparison[0].site)
                best = comparison[0]
                self._say(
                    agent,
                    context,
                    verb="compare",
                    icon="scale",
                    subject=f"{site.name} is best for this list (score {best.score:.2f}, "
                    f"{best.priced}/{best.needed} priced, rated {best.rating})",
                    count=len(comparison),
                )
                matches = per_store.get(site.id, {})
            else:
                site = active_sites().get(inputs["site"])
            for need in needs:
                if inputs["site"] == AUTO_SITE:
                    picked = matches.get(need.name)
                else:
                    picked = food.pick_product(
                        await search({"query": need.display, "max_results": 5, "currency": "INR"}),
                        need,
                    )
                match, packs, pick = picked if picked else (None, 1, None)
                link = active_sites().handoff(site.id, need.display)
                lines.append(
                    CartLine(
                        name=need.name,
                        display=need.display,
                        quantity=need.quantity,
                        unit=need.unit,
                        query=need.display,
                        match_title=match["title"] if match else None,
                        price=match["price"] if match else None,
                        seller=str(match.get("seller", ""))[:120] if match else "",
                        handoff_url=link.url,
                        searched=link.searched,
                        packs=packs,
                        pick=pick,
                    )
                )
                self._say(
                    agent,
                    context,
                    verb="handoff",
                    icon=site.icon,
                    site=site.id,
                    subject=need.display,
                    count=1 if match else 0,
                    url=link.url,
                )
            # The weakest source used labels the whole list (one sample price = sample).
            source: DataSource = min(sources, key=lambda s: _RANK[s], default="fixture")
            notice = notices[0] if notices else ("" if lines else "Nothing to buy.")
            cart = CartOutput(
                site=site.id,
                lines=tuple(lines),
                data_source=source,
                data_notice=notice[:300],
                comparison=comparison,
            )
            return AgentResult(outputs=cart.model_dump(mode="json"))

        checked = _review(inputs)
        self._say(
            agent,
            context,
            verb="compare",
            icon="list-checks",
            subject=f"{checked.priced_lines} priced item(s), estimated {checked.total:,.0f} INR",
            count=sum(1 for c in checked.verification if c.passed),
        )
        outputs = checked.model_dump(mode="json")
        return AgentResult(
            outputs=outputs,
            artifacts=tuple(
                ArtifactDraft(
                    name=name,
                    media_type="text/markdown" if name.endswith(".md") else "text/plain",
                    content=content,
                )
                for name, content in food_evidence(inputs, outputs).items()
            ),
        )
