"""Food & Groceries executor. Code does every step; it reports each one as activity.

There is no order, cart or payment tool in this role: the Cart agent prices items with
product search and hands you search links on your grocery site.
"""

from typing import Any

from agentos.domain.activity import Activity
from agentos.domain.agents import AgentDefinition, AgentResult, ExecutionContext
from agentos.domain.artifacts import ArtifactDraft
from agentos.domain.food import (
    CartLine,
    CartOutput,
    DataSource,
    DishPlan,
    PantryItem,
    RecipesOutput,
)
from agentos.domain.governance import UserRole
from agentos.domain.sites import active_sites
from agentos.services import food
from agentos.services.food_planning import _review, food_evidence, food_kind
from agentos.services.tools import ToolRegistry

_RANK: dict[str, int] = {"fixture": 0, "cache": 1, "live": 2}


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
            site = active_sites().get(inputs["site"])
            lines: list[CartLine] = []
            sources: list[DataSource] = []
            notices: list[str] = []
            for need in food.to_buy(dish):
                found = await self.tools.execute(
                    "product_search",
                    agent,
                    self.role,
                    {"query": need.display, "max_results": 5, "currency": "INR"},
                    context,
                )
                provenance = found.get("provenance", {})
                raw_source = provenance.get("source", "fixture")
                sources.append(raw_source if raw_source in _RANK else "fixture")
                if provenance.get("notice"):
                    notices.append(str(provenance["notice"]))
                match = food.best_match(found.get("products", []), need)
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
                site=site.id, lines=tuple(lines), data_source=source, data_notice=notice[:300]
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
