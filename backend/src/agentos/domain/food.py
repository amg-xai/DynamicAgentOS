"""Food & Groceries contracts (role `food`, contract food_v1).

pantry -> recipes -> cart -> review (human review). You say what you have; the Chef
suggests dishes from a curated catalogue (you pick one, or the top match is used);
the Cart agent prices the missing items and builds search links on the grocery site
you chose; the Checker recomputes everything. Nothing is ever ordered: you open the
links and check out yourself. Product titles and web ideas are untrusted data.
"""

from typing import Annotated, Any, Literal

from pydantic import Field

from agentos.domain.base import Definition, Identifier
from agentos.domain.schema_tools import self_contained

FOOD_CONTRACT = "food_v1"
Diet = Literal["veg", "vegan", "jain", "non_veg"]
Unit = Literal["g", "ml", "pcs"]
DataSource = Literal["live", "cache", "fixture"]
IngredientText = Annotated[str, Field(min_length=1, max_length=80)]
Keyword = Annotated[str, Field(min_length=1, max_length=40)]
Name = Annotated[str, Field(min_length=1, max_length=80)]
Note = Annotated[str, Field(min_length=1, max_length=400)]


AUTO_SITE = "auto"  # compare the grocery stores for this cart and use the best


class FoodRequest(Definition):
    goal: str = Field(min_length=1, max_length=2000)
    # Empty: you have nothing, so everything the dish needs is bought.
    ingredients: tuple[IngredientText, ...] = Field(default=(), max_length=30)
    servings: int = Field(default=2, ge=1, le=12)
    diet: Diet = "veg"
    budget_max: float | None = Field(default=None, gt=0, le=1_000_000)
    site: Identifier = "blinkit"  # or "auto": compare the grocery stores and pick the best
    exclude: tuple[Keyword, ...] = Field(default=(), max_length=10)
    # Your pick from the suggestions; None means the top match is used (and labelled so).
    dish_id: Identifier | None = None


class PantryItem(Definition):
    name: Identifier  # canonical catalogue id, e.g. "onion"
    quantity: float | None = Field(default=None, gt=0, le=100_000)
    unit: Unit | None = None
    raw: IngredientText


class PantryOutput(Definition):
    items: tuple[PantryItem, ...] = Field(max_length=30)
    unknown: tuple[IngredientText, ...] = Field(max_length=30)


class Suggestion(Definition):
    dish_id: Identifier
    name: Name
    uses: tuple[Identifier, ...] = Field(max_length=20)
    missing: tuple[Identifier, ...] = Field(max_length=20)
    score: int = Field(ge=0, le=100)


class Need(Definition):
    name: Identifier
    display: Name
    quantity: float = Field(gt=0, le=100_000)
    unit: Unit
    have: bool
    staple: bool


class DishPlan(Definition):
    dish_id: Identifier
    name: Name
    servings: int = Field(ge=1, le=12)
    minutes: int = Field(ge=1, le=600)
    needs: tuple[Need, ...] = Field(max_length=20)
    steps: tuple[Note, ...] = Field(max_length=10)


class WebIdea(Definition):
    title: Annotated[str, Field(max_length=200)]
    url: Annotated[str, Field(max_length=2000)]


class RecipesOutput(Definition):
    suggestions: tuple[Suggestion, ...] = Field(max_length=3)
    chosen_by: Literal["you", "top_match"]
    dish: DishPlan
    web_ideas: tuple[WebIdea, ...] = Field(max_length=5)
    web_source: DataSource


Reason = Annotated[str, Field(min_length=1, max_length=160)]


class Pick(Definition):
    """Why this listing is the best pick for an item: computed by code from the search
    results (untrusted listing data). Signals a listing does not state are left out and
    named in `missing`, never guessed."""

    score: float = Field(ge=0, le=1)
    pack: Annotated[str, Field(max_length=40)] | None  # "500 g", read from the listing title
    unit_price: Annotated[str, Field(max_length=40)] | None  # "₹48/kg"
    considered: int = Field(ge=1, le=50)  # listings that named the item and were compared
    reasons: tuple[Reason, ...] = Field(max_length=6)
    missing: tuple[Annotated[str, Field(max_length=40)], ...] = Field(default=(), max_length=6)


class CartLine(Definition):
    name: Identifier
    display: Name
    quantity: float = Field(gt=0, le=100_000)
    unit: Unit
    query: Name
    match_title: Annotated[str, Field(max_length=200)] | None
    price: float | None = Field(default=None, gt=0, le=1_000_000)  # one pack of the pick
    seller: Annotated[str, Field(max_length=120)]
    handoff_url: Annotated[str, Field(max_length=2000)]
    searched: bool  # False: the site only opens its home page
    packs: int = Field(default=1, ge=1, le=50)  # packs of the pick that cover the quantity
    pick: Pick | None = None  # why the listing was chosen (None: nothing priced)


class StoreScore(Definition):
    """How one grocery store compares for this cart. Prices come from web search results for
    that store (its own pages are never opened); ratings from its public app listing."""

    site: Identifier
    priced: int = Field(ge=0)  # items with a price found for this store
    needed: int = Field(ge=0)
    total: float = Field(ge=0)  # sum of the prices found
    price_index: float | None = Field(default=None, ge=1)  # 1 = cheapest for every item found
    rating: float | None = Field(default=None, ge=0, le=5)
    ratings: int | None = Field(default=None, ge=0)
    searchable: bool  # has a search link, so a guided shopping run is possible
    score: float = Field(ge=0, le=1)


class CartOutput(Definition):
    site: Identifier
    lines: tuple[CartLine, ...] = Field(max_length=20)
    data_source: DataSource
    data_notice: Annotated[str, Field(max_length=300)]
    # With site "auto": every grocery store compared, best first; the cart uses the first.
    comparison: tuple[StoreScore, ...] = Field(default=(), max_length=8)


class Check(Definition):
    name: Identifier
    passed: bool
    detail: str = Field(max_length=400)


class ReviewOutput(Definition):
    total: float = Field(ge=0)
    priced_lines: int = Field(ge=0)
    unpriced: tuple[Identifier, ...] = Field(max_length=20)
    within_budget: bool | None
    verification: tuple[Check, ...] = Field(max_length=10)


FoodKind = Literal["food_pantry", "food_chef", "food_cart", "food_review"]
OUTPUTS: dict[str, type[Definition]] = {
    "food_pantry": PantryOutput,
    "food_chef": RecipesOutput,
    "food_cart": CartOutput,
    "food_review": ReviewOutput,
}
STEPS: tuple[tuple[str, str], ...] = (
    ("pantry", "food_pantry"),
    ("recipes", "food_chef"),
    ("cart", "food_cart"),
    ("review", "food_review"),
)
# Request fields each step receives directly (besides the goal).
DIRECT: dict[str, tuple[str, ...]] = {
    "food_pantry": ("ingredients",),
    "food_chef": ("servings", "diet", "exclude", "dish_id"),
    "food_cart": ("site",),
    "food_review": ("budget_max", "site"),
}
# Outputs each step receives from earlier steps.
BOUND: dict[str, tuple[str, ...]] = {
    "food_pantry": (),
    "food_chef": ("items",),
    "food_cart": ("dish",),
    "food_review": (
        "items",
        "unknown",
        "suggestions",
        "chosen_by",
        "dish",
        "web_ideas",
        "web_source",
        "lines",
        "data_source",
        "data_notice",
    ),
}
SOURCES: dict[str, tuple[str, type[Definition]]] = {
    "items": ("pantry", PantryOutput),
    "unknown": ("pantry", PantryOutput),
    "suggestions": ("recipes", RecipesOutput),
    "chosen_by": ("recipes", RecipesOutput),
    "dish": ("recipes", RecipesOutput),
    "web_ideas": ("recipes", RecipesOutput),
    "web_source": ("recipes", RecipesOutput),
    "lines": ("cart", CartOutput),
    "data_source": ("cart", CartOutput),
    "data_notice": ("cart", CartOutput),
}


def input_schema(kind: FoodKind) -> dict[str, Any]:
    request = self_contained(FoodRequest)["properties"]
    properties: dict[str, Any] = {"goal": request["goal"]}
    for key in DIRECT[kind]:
        properties[key] = request[key]
    for key in BOUND[kind]:
        _, model = SOURCES[key]
        properties[key] = self_contained(model)["properties"][key]
    required = sorted(properties)
    if kind == "food_review":
        # Only with site "auto": the store the cart chose (optional, so older plans validate).
        properties["store"] = self_contained(CartOutput)["properties"]["site"]
    return {
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": False,
    }


def output_schema(kind: FoodKind) -> dict[str, Any]:
    return self_contained(OUTPUTS[kind])
