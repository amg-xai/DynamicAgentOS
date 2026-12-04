"""Food & Groceries endpoints. Suggests dishes and builds grocery links; never orders."""

import re

from fastapi import APIRouter, HTTPException
from pydantic import Field

from agentos.adapters.workspace import WorkspaceStore
from agentos.api.sites import preferred_site
from agentos.domain.base import Definition, Identifier
from agentos.domain.food import (
    AUTO_SITE,
    Diet,
    FoodRequest,
    IngredientText,
    Keyword,
    PantryOutput,
    Suggestion,
)
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.missions import Mission
from agentos.domain.sites import SiteRegistry
from agentos.services import food
from agentos.services.execution import ExecutorRegistry
from agentos.services.food_planning import check_request, compile_food
from agentos.services.missions import MissionService
from agentos.services.registry import AgentRegistry

DEFAULT_SITE = AUTO_SITE  # no store chosen or saved: compare and pick the best


class SuggestRequest(Definition):
    goal: str = Field(default="", max_length=2000)  # a dish it names is suggested first
    # Empty: you have nothing, so everything the dish needs is bought.
    ingredients: tuple[IngredientText, ...] = Field(default=(), max_length=30)
    diet: Diet = "veg"
    exclude: tuple[Keyword, ...] = Field(default=(), max_length=10)


class SuggestView(Definition):
    pantry: PantryOutput
    suggestions: tuple[Suggestion, ...]
    names: dict[str, str]  # ingredient id -> display name


class IngredientOption(Definition):
    id: str
    display: str
    aliases: tuple[str, ...]
    staple: bool
    dishes: int  # how many catalogue dishes use it


_STORE_WORDS = {"swiggy": "instamart", "big basket": "bigbasket"}


def named_grocery_site(goal: str, sites: SiteRegistry) -> str | None:
    """The grocery store the goal names ("order atta and dal from zepto"), if exactly one."""
    text = goal.casefold()
    for words, site_id in _STORE_WORDS.items():
        text = text.replace(words, site_id)
    named = {
        site.id
        for site in sites.all()
        if site.category == "grocery" and re.search(rf"\b{re.escape(site.id)}\b", text)
    }
    return named.pop() if len(named) == 1 else None


class FoodWorkflowRequest(Definition):
    goal: str = Field(default="Plan a meal from what I have", min_length=1, max_length=2000)
    # Empty: you have nothing, so everything the dish needs is bought.
    ingredients: tuple[IngredientText, ...] = Field(default=(), max_length=30)
    servings: int = Field(default=2, ge=1, le=12)
    diet: Diet = "veg"
    budget_max: float | None = Field(default=None, gt=0, le=1_000_000)
    site: Identifier | None = None  # None: your saved grocery site, else Blinkit
    exclude: tuple[Keyword, ...] = Field(default=(), max_length=10)
    dish_id: Identifier | None = None


def food_router(
    *,
    role: UserRole,
    missions: MissionService,
    registry: AgentRegistry,
    executors: ExecutorRegistry,
    sites: SiteRegistry,
    memory: WorkspaceStore,
) -> APIRouter:
    router = APIRouter()

    @router.get("/workflows/food/ingredients")
    def ingredients() -> list[IngredientOption]:
        """Every ingredient the Chef understands, for the form's suggestion box."""
        catalogue = food.catalogue()
        uses: dict[str, int] = {}
        for dish in catalogue.dishes:
            for name, _, _ in dish.ingredients:
                uses[name] = uses.get(name, 0) + 1
        return sorted(
            (
                IngredientOption(
                    id=i.id,
                    display=i.display,
                    aliases=i.aliases,
                    staple=i.staple,
                    dishes=uses.get(i.id, 0),
                )
                for i in catalogue.ingredients.values()
            ),
            key=lambda o: (o.staple, -o.dishes, o.display),
        )

    @router.post("/workflows/food/suggest")
    def suggest(request: SuggestRequest) -> SuggestView:
        """Read-only: what you have and the dishes it can make, so you can pick one."""
        pantry = food.parse_pantry(request.ingredients)
        suggestions = food.suggest(pantry.items, request.diet, request.exclude)
        named = food.dish_in_goal(request.goal, request.diet, request.exclude)
        if named and all(s.dish_id != named for s in suggestions):
            dish = food.catalogue().dish(named)
            have = {i.name for i in pantry.items}
            main = [n for n, _, _ in dish.ingredients if not food.catalogue().ingredients[n].staple]
            uses = tuple(n for n in main if n in have)
            suggestions = (
                Suggestion(
                    dish_id=dish.id,
                    name=dish.name,
                    uses=uses,
                    missing=tuple(n for n in main if n not in have),
                    score=round(100 * len(uses) / max(1, len(main))),
                ),
                *suggestions,
            )
        elif named:
            suggestions = tuple(sorted(suggestions, key=lambda s: s.dish_id != named))
        ids = {i.name for i in pantry.items} | {
            n for s in suggestions for n in (*s.uses, *s.missing)
        }
        return SuggestView(
            pantry=pantry,
            suggestions=suggestions,
            names={i: food.display(i) for i in sorted(ids)},
        )

    @router.post("/workflows/food", status_code=201)
    def create_food(body: FoodWorkflowRequest) -> Mission:
        require_operator(role)
        site_id = (
            body.site
            or named_grocery_site(body.goal, sites)
            or preferred_site(sites, memory, "grocery")
            or DEFAULT_SITE
        )
        if site_id != AUTO_SITE:  # "auto": the cart compares the grocery stores
            try:
                site = sites.get(site_id)
            except KeyError:
                raise HTTPException(422, f"Unknown site {site_id}") from None
            if site.category != "grocery":
                raise HTTPException(422, f"{site.name} is not a grocery site")
            site_id = site.id
        # The dish your goal names ("paneer butter masala tonight") is the one planned.
        dish_id = body.dish_id or food.dish_in_goal(body.goal, body.diet, body.exclude)
        request = FoodRequest.model_validate(
            body.model_dump() | {"site": site_id, "dish_id": dish_id}
        )
        try:
            check_request(request)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
        return missions.create(compile_food(request, registry, executors))

    return router
