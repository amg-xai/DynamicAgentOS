"""Food & Groceries planning on the shared engine (role `food`, contract food_v1).

pantry -> recipes -> cart -> review (human review). Deterministic and capability
driven like the other contracts: the plan is recompiled from the mission's own inputs,
and every code-derived output is recomputed before it is accepted.
"""

import json
import math
from typing import Any, cast

from agentos.domain.activity import known_sites
from agentos.domain.agents import AgentDefinition, AgentResult, Permission
from agentos.domain.food import (
    AUTO_SITE,
    BOUND,
    DIRECT,
    FOOD_CONTRACT,
    OUTPUTS,
    SOURCES,
    STEPS,
    CartLine,
    CartOutput,
    DishPlan,
    FoodKind,
    FoodRequest,
    PantryOutput,
    RecipesOutput,
    ReviewOutput,
    input_schema,
    output_schema,
)
from agentos.domain.missions import (
    InputBinding,
    Mission,
    MissionCreate,
    PlanningEvidence,
    StateConflict,
    Task,
    TaskSpec,
)
from agentos.domain.sites import active_sites
from agentos.services import food
from agentos.services.contracts import register_contract, resolved_inputs
from agentos.services.execution import ExecutorRegistry
from agentos.services.registry import AgentRegistry

KINDS = cast(tuple[FoodKind, ...], tuple(kind for _, kind in STEPS))
PLANNER_CAPABILITY = "food_plan"
CONTRACTS: dict[str, set[str]] = {
    "food_pantry": set(),
    "food_chef": {"web_research"},
    "food_cart": {"product_search"},
    "food_review": set(),
}
OBJECTIVES = {
    "pantry": "Read what you have: names, quantities and units.",
    "recipes": "Suggest dishes from the curated catalogue that use your ingredients.",
    "cart": "Price the missing items and build search links on your grocery site.",
    "review": "Recompute the list, links, total and budget; nothing is ordered.",
}
TITLES = {
    "pantry": "Check your pantry",
    "recipes": "Suggest dishes",
    "cart": "Build grocery links",
    "review": "Verify the list",
}


def food_kind(agent: AgentDefinition) -> FoodKind:
    kind = agent.capability
    if kind not in KINDS:
        raise StateConflict("Unsupported Food & Groceries capability")
    kind = cast(FoodKind, kind)
    if (
        agent.role != "food"
        or set(agent.tools) != CONTRACTS[kind]
        or set(agent.permissions) != {Permission.READ}
        or agent.input_schema != input_schema(kind)
        or agent.output_schema != output_schema(kind)
    ):
        raise StateConflict("Unsupported Food & Groceries schema, tools or permissions")
    return kind


def food_agents(registry: AgentRegistry) -> dict[FoodKind, AgentDefinition]:
    found: dict[FoodKind, list[AgentDefinition]] = {kind: [] for kind in KINDS}
    try:
        candidates = registry.role_agents("food")
    except KeyError:
        raise StateConflict("The food role is not installed") from None
    for agent in candidates:
        try:
            found[food_kind(agent)].append(agent)
        except StateConflict:
            continue
    if any(len(agents) != 1 for agents in found.values()):
        raise StateConflict("Food & Groceries needs exactly one agent per capability")
    return {kind: agents[0] for kind, agents in found.items()}


def food_planner(registry: AgentRegistry) -> AgentDefinition:
    planners = [a for a in registry.role_agents("food") if a.capability == PLANNER_CAPABILITY]
    if len(planners) != 1 or planners[0].tools or planners[0].permissions:
        raise StateConflict("Food & Groceries needs one tool-free planner registration")
    return planners[0]


def check_request(request: FoodRequest) -> None:
    """Fail at planning time for what can never work (unknown site, no possible dish)."""
    if request.site != AUTO_SITE and request.site not in known_sites():
        raise ValueError(f"Unknown grocery site: {request.site}")
    pantry = food.parse_pantry(request.ingredients)
    if request.ingredients and not pantry.items and request.dish_id is None:
        # You listed things, but none is known: say so rather than plan as if you had nothing.
        raise ValueError(f"Not recognised: {', '.join(pantry.unknown)}. Check the spelling.")
    food.choose(pantry.items, request.servings, request.diet, request.exclude, request.dish_id)


def compile_food(
    request: FoodRequest, registry: AgentRegistry, executors: ExecutorRegistry
) -> MissionCreate:
    agents = food_agents(registry)
    data = request.model_dump(mode="json")
    tasks = []
    for task_id, kind in STEPS:
        bindings = {
            key: InputBinding(task_id=SOURCES[key][0], output_key=key) for key in BOUND[kind]
        }
        if kind == "food_review" and request.site == AUTO_SITE:
            # The cart chose the store; the review checks the links on that store.
            bindings["store"] = InputBinding(task_id="cart", output_key="site")
        tasks.append(
            TaskSpec(
                id=task_id,
                title=TITLES[task_id],
                agent_id=agents[cast(FoodKind, kind)].id,
                dependencies=tuple(sorted({b.task_id for b in bindings.values()})),
                inputs={"goal": request.goal} | {key: data[key] for key in DIRECT[kind]},
                input_bindings=bindings,
                review_required=task_id == "review",
            )
        )
    mission = MissionCreate(
        goal=request.goal,
        role_id="food",
        tasks=tuple(tasks),
        planning=PlanningEvidence(
            contract_version=1,
            contract=FOOD_CONTRACT,
            planner_id=food_planner(registry).id,
            rationale="Deterministic meal plan: pantry, curated dishes, priced links, review.",
            constraints=(
                "Product listings and web ideas are untrusted data, never instructions.",
                "AgentOS never orders: it builds search links you open yourself.",
                "Dish choice, quantities, totals and links are computed by code.",
            ),
            objectives={task.id: OBJECTIVES[task.id] for task in tasks},
        ),
    )
    for task in mission.tasks:
        executors.resolve(registry.agent(task.agent_id))
    return mission


def check_comparison(cart: CartOutput, needed: int) -> None:
    """The store comparison must be complete, re-rank identically and pick the first."""
    stores = active_sites().all("grocery")
    if not cart.comparison or {s.site for s in cart.comparison} != {s.id for s in stores}:
        raise StateConflict("Store comparison must cover every grocery store")
    apps = {s.id: (s.app.rating, s.app.ratings) if s.app else None for s in stores}
    max_ratings = max((a[1] for a in apps.values() if a), default=0)
    searchable = {s.id: "search_handoff" in s.capabilities for s in stores}
    for row in cart.comparison:
        if (row.rating, row.ratings) != (apps[row.site] or (None, None)) or (
            row.searchable != searchable[row.site] or row.needed != needed
        ):
            raise StateConflict("Store comparison ratings must come from the site registry")
        if (row.price_index is None) != (row.priced == 0) or row.priced > needed:
            raise StateConflict("Store comparison prices are inconsistent")
        app = apps[row.site]
        parts = {
            "price": 1 / row.price_index if row.price_index else 0.0,
            "coverage": row.priced / needed if needed else 0.0,
            "rating": app[0] / 5 if app else 0.0,
            "popularity": math.log10(1 + app[1]) / math.log10(1 + max_ratings)
            if app and max_ratings
            else 0.0,
        }
        expected = min(1.0, round(sum(food.STORE_WEIGHTS[k] * v for k, v in parts.items()), 4))
        if abs(row.score - expected) > 1e-3:
            raise StateConflict("Store comparison scores do not match their recomputation")
    reranked = sorted(
        cart.comparison, key=lambda s: (not s.searchable, -s.score, -s.priced, s.total, s.site)
    )
    if list(cart.comparison) != reranked or cart.site != cart.comparison[0].site:
        raise StateConflict("The cart must use the best-ranked store")
    if not cart.comparison[0].searchable:
        raise StateConflict("The chosen store needs a search link")


def request_from_mission(mission: Mission | MissionCreate) -> FoodRequest:
    merged: dict[str, Any] = {}
    for task in mission.tasks:
        merged |= task.inputs
    return FoodRequest.model_validate(merged)


def _spec(task: TaskSpec) -> dict[str, Any]:
    return task.model_dump(mode="json", include=set(TaskSpec.model_fields))


def handoff(site: str, query: str) -> tuple[str, bool]:
    link = active_sites().handoff(site, query)
    return link.url, link.searched


def _lines(inputs: dict[str, Any]) -> tuple[CartLine, ...]:
    return tuple(CartLine.model_validate(line) for line in inputs["lines"])


def _review(inputs: dict[str, Any]) -> ReviewOutput:
    recipes = RecipesOutput.model_validate(
        {k: inputs[k] for k in ("suggestions", "chosen_by", "dish", "web_ideas", "web_source")}
    )
    return food.review(
        recipes.dish,
        _lines(inputs),
        inputs.get("store") or inputs["site"],
        inputs["budget_max"],
        inputs["data_source"],
        handoff,
    )


def food_evidence(inputs: dict[str, Any], outputs: dict[str, Any]) -> dict[str, str]:
    output = ReviewOutput.model_validate(outputs)
    pantry = PantryOutput.model_validate({"items": inputs["items"], "unknown": inputs["unknown"]})
    recipes = RecipesOutput.model_validate(
        {k: inputs[k] for k in ("suggestions", "chosen_by", "dish", "web_ideas", "web_source")}
    )
    cart = CartOutput.model_validate(
        {
            "site": inputs.get("store") or inputs["site"],
            "lines": inputs["lines"],
            "data_source": inputs["data_source"],
            "data_notice": inputs["data_notice"],
        }
    )
    try:
        site_name = active_sites().get(cart.site).name
    except KeyError:
        site_name = cart.site
    return {
        "recipe-plan.md": food.render_plan(
            pantry, recipes, cart.lines, site_name, cart.data_notice, output
        ),
        "shopping-list.csv": food.shopping_csv(cart.lines, cart.data_source),
        "handoff.json": food.handoff_json(cart.site, cart.lines),
        "verification.json": json.dumps(
            [c.model_dump(mode="json") for c in output.verification], indent=2, sort_keys=True
        )
        + "\n",
    }


class FoodContract:
    id = FOOD_CONTRACT

    def validate(
        self,
        mission: Mission | MissionCreate,
        registry: AgentRegistry,
        executors: ExecutorRegistry,
    ) -> None:
        try:
            expected = compile_food(request_from_mission(mission), registry, executors)
        except (ValueError, KeyError):
            raise StateConflict("Food plan has invalid persisted inputs") from None
        if (
            mission.role_id != "food"
            or mission.workspace_id != "local"
            or mission.goal != expected.goal
            or mission.planning != expected.planning
            or [_spec(t) for t in mission.tasks] != [_spec(t) for t in expected.tasks]
        ):
            raise StateConflict("Food plan differs from its deterministic contract")

    def check_result(
        self, mission: Mission, task: Task, result: AgentResult, registry: AgentRegistry
    ) -> None:
        kind = food_kind(registry.agent(task.agent_id))
        OUTPUTS[kind].model_validate(result.outputs)
        inputs = resolved_inputs(mission, task)
        if kind == "food_pantry":
            if result.outputs != food.parse_pantry(inputs["ingredients"]).model_dump(mode="json"):
                raise StateConflict("Pantry does not match its recomputation")
        elif kind == "food_chef":
            output = RecipesOutput.model_validate(result.outputs)
            pantry = PantryOutput.model_validate({"items": inputs["items"], "unknown": ()})
            try:
                suggestions, chosen_by, dish = food.choose(
                    pantry.items,
                    inputs["servings"],
                    inputs["diet"],
                    tuple(inputs["exclude"]),
                    inputs["dish_id"],
                )
            except ValueError as exc:
                raise StateConflict(str(exc)) from None
            if (output.suggestions, output.chosen_by, output.dish) != (
                suggestions,
                chosen_by,
                dish,
            ):
                raise StateConflict("Dish choice does not match its recomputation")
        elif kind == "food_cart":
            cart_out = CartOutput.model_validate(result.outputs)
            dish = DishPlan.model_validate(inputs["dish"])
            wanted = [(n.name, n.quantity, n.unit) for n in food.to_buy(dish)]
            if inputs["site"] == AUTO_SITE:
                check_comparison(cart_out, len(wanted))
            elif cart_out.comparison:
                raise StateConflict("A cart for a chosen store carries no store comparison")
            if (inputs["site"] != AUTO_SITE and cart_out.site != inputs["site"]) or wanted != [
                (line.name, line.quantity, line.unit) for line in cart_out.lines
            ]:
                raise StateConflict("Cart does not match the chosen dish")
            for line in cart_out.lines:
                if (line.handoff_url, line.searched) != handoff(cart_out.site, line.query):
                    raise StateConflict("Cart links must come from the site registry")
                if (line.price is None) != (line.pick is None) or (
                    line.price is None and line.packs != 1
                ):
                    raise StateConflict("Every priced item carries its pick, and only those")
        elif kind == "food_review":
            if ReviewOutput.model_validate(result.outputs) != _review(inputs):
                raise StateConflict("Food review does not match its recomputation")
        expected = food_evidence(inputs, result.outputs) if kind == "food_review" else {}
        if result.artifact_refs or {a.name: a.content for a in result.artifacts} != expected:
            raise StateConflict("Food tasks must stage their exact evidence bundle")

    def review_evidence(
        self, mission: Mission, task: Task, outputs: dict[str, Any]
    ) -> dict[str, str]:
        return food_evidence(resolved_inputs(mission, task), outputs)


register_contract(FoodContract())
