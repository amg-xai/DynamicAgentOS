"""Shopping Assistant contracts (role `shopping`).

Research and comparison only. There is no purchase tool and no checkout path: the
output is a reviewed shortlist with source links taken from search results, never from
model text. Product titles, specs and review snippets are untrusted data.
"""

from datetime import date
from typing import Annotated, Any, Literal

from pydantic import Field

from agentos.domain.base import Definition, Identifier
from agentos.domain.schema_tools import self_contained

SHOPPING_CONTRACT = "shopping_v1"
Short = Annotated[str, Field(min_length=1, max_length=200)]
Note = Annotated[str, Field(min_length=1, max_length=400)]
Keyword = Annotated[str, Field(min_length=1, max_length=60)]
OfferId = Annotated[str, Field(pattern=r"^[a-z0-9_-]{1,64}$")]
ProductKey = Annotated[str, Field(pattern=r"^[a-z0-9-]{1,120}$")]


class Candidate(Definition):
    """A product you supply yourself (e.g. pasted from a shop page you are viewing)."""

    title: Short
    price: float = Field(gt=0, le=10_000_000)
    url: str = Field(default="", max_length=2000)
    seller: str = Field(default="", max_length=120)
    specs: dict[Keyword, Annotated[str, Field(max_length=120)]] = Field(
        default_factory=dict, max_length=20
    )


class ShoppingRequest(Definition):
    goal: str = Field(min_length=1, max_length=2000)
    query: str | None = Field(default=None, min_length=1, max_length=200)
    budget_max: float | None = Field(default=None, gt=0, le=10_000_000)
    currency: Literal["INR", "USD", "EUR", "GBP"] = "INR"
    must_have: tuple[Keyword, ...] = Field(default=(), max_length=10)
    nice_to_have: tuple[Keyword, ...] = Field(default=(), max_length=10)
    exclude: tuple[Keyword, ...] = Field(default=(), max_length=10)
    candidates: tuple[Candidate, ...] = Field(default=(), max_length=20)
    max_results: int = Field(default=10, ge=1, le=20)
    # Price watch: no human review per run; notify when the best price is at or below this.
    watch_below: float | None = Field(default=None, gt=0, le=10_000_000)


class Requirements(Definition):
    query: Short
    budget_max: float | None
    currency: Literal["INR", "USD", "EUR", "GBP"]
    must_have: tuple[Keyword, ...] = Field(max_length=10)
    nice_to_have: tuple[Keyword, ...] = Field(max_length=10)
    exclude: tuple[Keyword, ...] = Field(max_length=10)
    notes: tuple[Note, ...] = Field(max_length=6)


class RequirementsOutput(Definition):
    requirements: Requirements


class Offer(Definition):
    id: OfferId
    product_key: ProductKey
    title: Short
    price: float = Field(gt=0)
    currency: Literal["INR", "USD", "EUR", "GBP"]
    seller: str = Field(max_length=120)
    url: str = Field(max_length=2000)
    rating: float | None = Field(default=None, ge=0, le=5)
    reviews_count: int | None = Field(default=None, ge=0)
    specs: dict[Keyword, Annotated[str, Field(max_length=120)]] = Field(max_length=20)
    review_snippets: tuple[Annotated[str, Field(max_length=400)], ...] = Field(max_length=6)
    source: Literal["search", "you"]
    suspicious: bool
    flags: tuple[Note, ...] = Field(max_length=6)


class SearchOutput(Definition):
    offers: tuple[Offer, ...] = Field(max_length=40)
    data_source: Literal["live", "cache", "fixture"]
    data_notice: str = Field(max_length=300)


class PricePoint(Definition):
    observed_on: date
    price: float = Field(gt=0)


class Compared(Definition):
    offer_id: OfferId
    score: int = Field(ge=0, le=100)
    within_budget: bool
    must_have_missing: tuple[Keyword, ...] = Field(max_length=10)
    nice_to_have_matched: tuple[Keyword, ...] = Field(max_length=10)
    history: tuple[PricePoint, ...] = Field(max_length=30)
    price_trend: Literal["lower", "higher", "same", "new"]


class CompareOutput(Definition):
    compared: tuple[Compared, ...] = Field(max_length=40)
    rejected: tuple[Note, ...] = Field(max_length=40)
    spec_keys: tuple[Keyword, ...] = Field(max_length=12)


class ReviewSummary(Definition):
    offer_id: OfferId
    pros: tuple[Note, ...] = Field(max_length=4)
    cons: tuple[Note, ...] = Field(max_length=4)
    confidence: Literal["high", "medium", "low"]


class ReviewsOutput(Definition):
    reviews: tuple[ReviewSummary, ...] = Field(max_length=40)


class Check(Definition):
    name: Identifier
    passed: bool
    detail: str = Field(max_length=400)


class Pick(Definition):
    rank: int = Field(ge=1, le=5)
    offer_id: OfferId
    reasons: tuple[Note, ...] = Field(max_length=4)


class RecommendOutput(Definition):
    shortlist: tuple[Pick, ...] = Field(max_length=5)
    best_price: float | None
    alert_triggered: bool
    confidence_note: Note
    verification: tuple[Check, ...] = Field(max_length=10)


ShopKind = Literal[
    "shop_requirements", "shop_search", "shop_compare", "shop_reviews", "shop_recommend"
]
OUTPUTS: dict[str, type[Definition]] = {
    "shop_requirements": RequirementsOutput,
    "shop_search": SearchOutput,
    "shop_compare": CompareOutput,
    "shop_reviews": ReviewsOutput,
    "shop_recommend": RecommendOutput,
}
STEPS: tuple[tuple[str, str], ...] = (
    ("requirements", "shop_requirements"),
    ("search", "shop_search"),
    ("compare", "shop_compare"),
    ("reviews", "shop_reviews"),
    ("recommend", "shop_recommend"),
)
BOUND: dict[str, tuple[str, ...]] = {
    "shop_requirements": (),
    "shop_search": ("requirements",),
    "shop_compare": ("requirements", "offers"),
    "shop_reviews": ("offers", "compared"),
    "shop_recommend": (
        "requirements",
        "offers",
        "data_source",
        "data_notice",
        "compared",
        "rejected",
        "spec_keys",
        "reviews",
    ),
}
SOURCES: dict[str, tuple[str, type[Definition]]] = {
    "requirements": ("requirements", RequirementsOutput),
    "offers": ("search", SearchOutput),
    "data_source": ("search", SearchOutput),
    "data_notice": ("search", SearchOutput),
    "compared": ("compare", CompareOutput),
    "rejected": ("compare", CompareOutput),
    "spec_keys": ("compare", CompareOutput),
    "reviews": ("reviews", ReviewsOutput),
}


def input_schema(kind: ShopKind) -> dict[str, Any]:
    request = self_contained(ShoppingRequest)["properties"]
    properties: dict[str, Any] = {"goal": request["goal"]}
    if kind == "shop_requirements":
        for key in ("query", "budget_max", "currency", "must_have", "nice_to_have", "exclude"):
            properties[key] = request[key]
    if kind == "shop_search":
        properties["candidates"] = request["candidates"]
        properties["max_results"] = request["max_results"]
    if kind == "shop_recommend":
        properties["watch_below"] = request["watch_below"]
    for key in BOUND[kind]:
        _, model = SOURCES[key]
        properties[key] = self_contained(model)["properties"][key]
    return {
        "type": "object",
        "properties": properties,
        "required": sorted(properties),
        "additionalProperties": False,
    }


def output_schema(kind: ShopKind) -> dict[str, Any]:
    return self_contained(OUTPUTS[kind])
