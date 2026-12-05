"""Food & Groceries logic: plain code, deterministic, recomputed by the contract.

Parsing what you have, suggesting dishes from the curated catalogue, scaling a dish,
picking the best listing for each item, and verifying the cart. No model writes any of
it, and nothing here can order: the output is search links you open yourself.
"""

import csv
import io
import json
import math
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any

from agentos.adapters.cart_bot import BOT_SITES
from agentos.domain.activity import clean_subject
from agentos.domain.food import (
    CartLine,
    Check,
    DataSource,
    Diet,
    DishPlan,
    Need,
    PantryItem,
    PantryOutput,
    Pick,
    RecipesOutput,
    ReviewOutput,
    StoreScore,
    Suggestion,
    Unit,
    WebIdea,
)

CATALOGUE = Path(__file__).resolve().parent.parent / "data" / "recipes.json"
BASE_SERVINGS = 2
MAX_SUGGESTIONS = 3


@dataclass(frozen=True)
class Ingredient:
    id: str
    display: str
    staple: bool
    aliases: tuple[str, ...]


@dataclass(frozen=True)
class Dish:
    id: str
    name: str
    diets: frozenset[str]
    minutes: int
    ingredients: tuple[tuple[str, float, Unit], ...]
    steps: tuple[str, ...]


@dataclass(frozen=True)
class Catalogue:
    ingredients: dict[str, Ingredient]
    dishes: tuple[Dish, ...]

    def dish(self, dish_id: str) -> Dish:
        for dish in self.dishes:
            if dish.id == dish_id:
                return dish
        raise KeyError(f"Unknown dish: {dish_id}")


@cache
def catalogue() -> Catalogue:
    data = json.loads(CATALOGUE.read_text(encoding="utf-8"))
    ingredients = {
        key: Ingredient(
            id=key,
            display=value.get("display", key.replace("_", " ")),
            staple=bool(value.get("staple", False)),
            aliases=tuple(a.lower() for a in value.get("aliases", [])),
        )
        for key, value in data["ingredients"].items()
    }
    dishes = []
    for item in data["dishes"]:
        for name, _, unit in item["ingredients"]:
            if name not in ingredients or unit not in ("g", "ml", "pcs"):
                raise ValueError(f"Recipe catalogue: bad ingredient {name!r} in {item['id']}")
        dishes.append(
            Dish(
                id=item["id"],
                name=item["name"],
                diets=frozenset(item["diets"]),
                minutes=int(item["minutes"]),
                ingredients=tuple((n, float(q), u) for n, q, u in item["ingredients"]),
                steps=tuple(item["steps"]),
            )
        )
    return Catalogue(ingredients=ingredients, dishes=tuple(dishes))


# ---------------------------------------------------------------- pantry

_UNITS: dict[str, tuple[Unit, float]] = {
    "kg": ("g", 1000), "kgs": ("g", 1000), "g": ("g", 1), "gm": ("g", 1), "gms": ("g", 1),
    "gram": ("g", 1), "grams": ("g", 1), "l": ("ml", 1000), "litre": ("ml", 1000),
    "litres": ("ml", 1000), "liter": ("ml", 1000), "ml": ("ml", 1), "pc": ("pcs", 1),
    "pcs": ("pcs", 1), "piece": ("pcs", 1), "pieces": ("pcs", 1), "nos": ("pcs", 1),
}  # fmt: skip
_NUM = r"(\d+(?:\.\d+)?)"
_UNIT = r"(" + "|".join(sorted(_UNITS, key=len, reverse=True)) + r")?"
_QTY_FIRST = re.compile(rf"^{_NUM}\s*{_UNIT}\s+(.+)$")
_QTY_LAST = re.compile(rf"^(.+?)\s+{_NUM}\s*{_UNIT}$")


def _names() -> list[tuple[str, str]]:
    """(spelling, ingredient id), longest spelling first so 'spring onion' beats 'onion'."""
    pairs = []
    for ingredient in catalogue().ingredients.values():
        for spelling in {ingredient.id.replace("_", " "), ingredient.display, *ingredient.aliases}:
            pairs.append((spelling.lower(), ingredient.id))
    return sorted(pairs, key=lambda p: (-len(p[0]), p[0]))


def identify(text: str) -> str | None:
    name = " ".join(re.sub(r"[^a-z ]", " ", text.lower()).split())
    for spelling, ingredient in _names():
        if name == spelling or re.search(rf"\b{re.escape(spelling)}\b", name):
            return ingredient
    return None


def parse_pantry(lines: Iterable[str]) -> PantryOutput:
    items: dict[str, PantryItem] = {}
    unknown: list[str] = []
    for raw in lines:
        text = clean_subject(raw) or ""
        if not text:
            continue
        lowered = text.lower()
        quantity: float | None = None
        unit: Unit | None = None
        name = lowered
        if match := _QTY_FIRST.match(lowered):
            number, unit_text, name = match.groups()
        elif match := _QTY_LAST.match(lowered):
            name, number, unit_text = match.groups()
        else:
            number = unit_text = None
        if number is not None:
            unit, factor = _UNITS[unit_text] if unit_text else ("pcs", 1.0)
            quantity = round(float(number) * factor, 2)
        ingredient = identify(name)
        if ingredient is None:
            unknown.append(text[:80])
            continue
        previous = items.get(ingredient)
        if previous and previous.unit == unit and previous.quantity and quantity:
            quantity = previous.quantity + quantity
        elif previous:
            continue  # keep the first mention when units differ
        items[ingredient] = PantryItem(name=ingredient, quantity=quantity, unit=unit, raw=text[:80])
    return PantryOutput(items=tuple(items.values()), unknown=tuple(unknown[:30]))


# ---------------------------------------------------------------- suggestions


def _excluded(dish: Dish, exclude: Iterable[str]) -> bool:
    words = [w.lower().strip() for w in exclude if w.strip()]
    for name, _, _ in dish.ingredients:
        ingredient = catalogue().ingredients[name]
        spellings = {ingredient.id.replace("_", " "), ingredient.display, *ingredient.aliases}
        if any(word in spelling for word in words for spelling in spellings):
            return True
    return any(word in dish.name.lower() for word in words)


def eligible(dish: Dish, diet: Diet, exclude: Iterable[str]) -> bool:
    fits = diet == "non_veg" or diet in dish.diets
    return fits and not _excluded(dish, exclude)


def _main(dish: Dish) -> list[str]:
    return [n for n, _, _ in dish.ingredients if not catalogue().ingredients[n].staple]


# Words that do not tell dishes apart ("rice", "curry"), and short names people use for a dish.
_GENERIC = {"masala", "curry", "rice", "veg", "vegetable", "kanda", "rava", "jain", "chawal"}
_ALIASES = {"dal": "dal_tadka", "rajma": "rajma_chawal", "omelette": "masala_omelette"}


def _tokens(text: str) -> set[str]:
    words = re.findall(r"[a-z]+", text.casefold())
    return {w[:-1] if len(w) > 4 and w.endswith("s") else w for w in words}


def dish_in_goal(goal: str, diet: Diet, exclude: Iterable[str]) -> str | None:
    """The catalogue dish your goal names ("make paneer butter masala"), if it fits your diet."""
    words = _tokens(goal)
    exclude = tuple(exclude)
    best: tuple[int, str] | None = None
    for dish in catalogue().dishes:
        name = _tokens(dish.name)
        key = (name - _GENERIC) or name
        if key <= words and eligible(dish, diet, exclude):
            if best is None or len(key) > best[0]:  # the most specific name wins
                best = (len(key), dish.id)
    if best:
        return best[1]
    for word, dish_id in _ALIASES.items():
        if word in words and eligible(catalogue().dish(dish_id), diet, exclude):
            return dish_id
    return None


def suggest(
    items: Iterable[PantryItem], diet: Diet, exclude: Iterable[str]
) -> tuple[Suggestion, ...]:
    """Dishes that use what you have; with nothing at home, the simplest dishes (buy it all)."""
    have = {item.name for item in items}
    exclude = tuple(exclude)
    ranked = []
    for dish in catalogue().dishes:
        if not eligible(dish, diet, exclude):
            continue
        main = _main(dish)
        uses = [n for n in main if n in have]
        if have and not uses:
            continue
        ranked.append(
            Suggestion(
                dish_id=dish.id,
                name=dish.name,
                uses=tuple(uses),
                missing=tuple(n for n in main if n not in have),
                score=round(100 * len(uses) / len(main)),
            )
        )
    # Most of *your* ingredients first, then the fewest to buy, then coverage.
    minutes = {d.id: d.minutes for d in catalogue().dishes}
    ranked.sort(key=lambda s: (-len(s.uses), len(s.missing), -s.score, minutes[s.dish_id], s.name))
    return tuple(ranked[:MAX_SUGGESTIONS])


def _scale(quantity: float, unit: Unit, servings: int) -> float:
    value = quantity * servings / BASE_SERVINGS
    if unit == "pcs":
        return float(max(1, math.ceil(value - 1e-9)))
    return float(max(5, round(value / 5) * 5))


def plan_dish(dish: Dish, servings: int, have: Iterable[str]) -> DishPlan:
    owned = set(have)
    return DishPlan(
        dish_id=dish.id,
        name=dish.name,
        servings=servings,
        minutes=dish.minutes,
        needs=tuple(
            Need(
                name=name,
                display=catalogue().ingredients[name].display,
                quantity=_scale(quantity, unit, servings),
                unit=unit,
                have=name in owned,
                staple=catalogue().ingredients[name].staple,
            )
            for name, quantity, unit in dish.ingredients
        ),
        steps=dish.steps,
    )


def choose(
    items: tuple[PantryItem, ...],
    servings: int,
    diet: Diet,
    exclude: tuple[str, ...],
    dish_id: str | None,
) -> tuple[tuple[Suggestion, ...], str, DishPlan]:
    """(suggestions, chosen_by, dish). Raises ValueError when nothing fits."""
    suggestions = suggest(items, diet, exclude)
    if dish_id is not None:
        try:
            dish = catalogue().dish(dish_id)
        except KeyError:
            raise ValueError(f"Unknown dish: {dish_id}") from None
        if not eligible(dish, diet, exclude):
            raise ValueError(f"{dish.name} does not fit your diet or exclusions")
        chosen_by = "you"
    elif suggestions:
        dish = catalogue().dish(suggestions[0].dish_id)
        chosen_by = "top_match"
    else:
        raise ValueError("No dish in the catalogue fits these ingredients and your diet")
    return suggestions, chosen_by, plan_dish(dish, servings, (i.name for i in items))


def web_ideas(results: Iterable[dict[str, Any]]) -> tuple[WebIdea, ...]:
    """Untrusted search results -> short, clean title + http(s) link, at most 5."""
    ideas = []
    for result in results:
        title = clean_subject(result.get("title"))
        url = str(result.get("url", ""))
        if title and url.startswith(("https://", "http://")) and len(url) <= 2000:
            ideas.append(WebIdea(title=title[:200], url=url))
    return tuple(ideas[:5])


# ---------------------------------------------------------------- cart


# How a store is ranked for a cart: cheaper, finds more of the list, better rated, more used.
STORE_WEIGHTS = {"price": 0.40, "coverage": 0.25, "rating": 0.20, "popularity": 0.15}


def rank_stores(
    found: dict[str, dict[str, float]],
    needed: int,
    apps: dict[str, tuple[float, int] | None],
    searchable: dict[str, bool],
) -> tuple[StoreScore, ...]:
    """Score each store from per-item prices (store -> item -> price) and app ratings.

    Pure and deterministic, so the contract can recompute it. Price uses each item's cheapest
    price across stores (index 1.0 = cheapest for everything it found). A store with no search
    link cannot host a guided shopping run and always ranks after those that can. Equal scores
    go to the store with more items priced, then the cheaper total.
    """
    cheapest: dict[str, float] = {}
    for prices in found.values():
        for item, price in prices.items():
            cheapest[item] = min(price, cheapest.get(item, price))
    max_ratings = max((a[1] for a in apps.values() if a), default=0)
    scores = []
    for site in sorted(set(found) | set(apps)):
        prices = found.get(site, {})
        index = (
            round(sum(price / cheapest[item] for item, price in prices.items()) / len(prices), 4)
            if prices
            else None
        )
        app = apps.get(site)
        parts = {
            "price": 1 / index if index else 0.0,
            "coverage": len(prices) / needed if needed else 0.0,
            "rating": (app[0] / 5) if app else 0.0,
            "popularity": (
                math.log10(1 + app[1]) / math.log10(1 + max_ratings) if app and max_ratings else 0.0
            ),
        }
        score = round(sum(STORE_WEIGHTS[k] * v for k, v in parts.items()), 4)
        scores.append(
            StoreScore(
                site=site,
                priced=len(prices),
                needed=needed,
                total=round(sum(prices.values()), 2),
                price_index=index,
                rating=app[0] if app else None,
                ratings=app[1] if app else None,
                searchable=searchable.get(site, False),
                score=min(1.0, score),
            )
        )
    return tuple(sorted(scores, key=store_order))


def store_order(s: StoreScore) -> tuple[bool, bool, float, int, float, str]:
    """How compared stores rank: those with a search link, then those the cart bot can fill
    (so an approved cart can be filled for you), then by score. Ties (equal score) go to the
    cheaper basket among stores that priced as many items."""
    return (not s.searchable, s.site not in BOT_SITES, -s.score, -s.priced, s.total, s.site)


def to_buy(dish: DishPlan) -> tuple[Need, ...]:
    return tuple(n for n in dish.needs if not n.have and not n.staple)[:20]


# ---------------------------------------------------------------- best pick per item
#
# Each item's listings (untrusted search results) are scored by code on what they state:
#   value      45%  what covering the recipe's amount costs (packs x price), vs the cheapest
#   freshness  20%  "fresh", "organic", "farm fresh" up; "frozen", "dried", "canned" down
#   fit        15%  how little is left over (1 x 500 g for 300 g beats 1 x 2 kg)
#   rating     12%  the listing's star rating, when it has one
#   reviews     8%  how many ratings back it (log scale), when stated
# A signal a listing does not state is left out and the rest re-weighted; the pick names it.
# Listings in another form than the recipe uses ("tomato ketchup" for tomato) or that only
# mention the item in passing ("cheaper than paneer") are not candidates. When some listings
# state a pack size we can compare, only those compete: an unknown amount is not a bargain.

PICK_WEIGHTS = {"value": 0.45, "freshness": 0.20, "fit": 0.15, "rating": 0.12, "reviews": 0.08}
_FORMS = {
    "ketchup", "sauce", "puree", "paste", "powder", "pickle", "achar", "chips", "juice", "soup",
    "masala", "flakes", "seeds", "oil", "jam", "candy", "namkeen", "bhujia", "papad", "noodles",
    "mix", "cubes", "essence", "flavour", "flavor", "biscuits", "cake", "chocolate",
}  # fmt: skip
_PASSING = re.compile(r"\b(?:than|free|substitute|alternative|vs|versus|instead|like)\b")
_FRESH = re.compile(r"\b(?:fresh|organic|farm[- ]fresh|handpicked|hand[- ]picked|natural)\b")
_STALE = re.compile(r"\b(?:frozen|dried|dehydrated|canned|tinned|preserved|instant)\b")
_PACK = re.compile(
    r"(?:(\d+)\s*[x×]\s*)?(\d+(?:\.\d+)?)\s*"
    r"(kgs?|g|gms?|grams?|ml|l|ltrs?|litres?|liters?|pcs?|pieces?|units?|nos|bunch(?:es)?|dozen)\b"
)
# About how much one piece weighs, so a recipe in pieces can be compared with packs by weight.
PIECE_GRAMS = {
    "tomato": 100, "onion": 150, "potato": 150, "capsicum": 150, "carrot": 80,
    "green_chilli": 5, "cauliflower": 600, "spring_onion": 15, "egg": 50,
}  # fmt: skip


def _pack(title: str) -> tuple[float, str] | None:
    """The pack size a listing title states, as (amount, "g" | "ml" | "pcs")."""
    match = _PACK.search(title.lower())
    if not match:
        return None
    count = int(match[1]) if match[1] else 1
    amount, unit = float(match[2]) * count, match[3]
    if amount <= 0:
        return None
    if unit.startswith("kg"):
        return amount * 1000, "g"
    if unit in {"g", "gm", "gms", "gram", "grams"}:
        return amount, "g"
    if unit == "ml":
        return amount, "ml"
    if unit.startswith(("l", "ltr")):
        return amount * 1000, "ml"
    if unit == "dozen":
        return amount * 12, "pcs"
    return amount, "pcs"  # pieces, units, nos, bunches


def _needed(need: Need, unit: str) -> float | None:
    """The recipe's amount in the pack's unit, or None when they cannot be compared."""
    if need.unit == unit or {need.unit, unit} == {"g", "ml"}:  # water-like: 1 g ~ 1 ml
        return need.quantity
    grams = PIECE_GRAMS.get(need.name)
    if grams and need.unit == "pcs" and unit in {"g", "ml"}:
        return need.quantity * grams
    if grams and need.unit in {"g", "ml"} and unit == "pcs":
        return need.quantity / grams
    return None


def _size(amount: float, unit: str) -> str:
    if unit == "g" and amount >= 1000:
        return f"{amount / 1000:g} kg"
    if unit == "ml" and amount >= 1000:
        return f"{amount / 1000:g} l"
    if unit == "pcs":
        return f"{amount:g} pc" if amount == 1 else f"{amount:g} pcs"
    return f"{amount:g} {unit}"


def _per(price: float, amount: float, unit: str) -> str:
    if unit == "pcs":
        return f"₹{price / amount:,.1f}/pc"
    per = {"g": "kg", "ml": "l"}[unit]
    return f"₹{price / amount * 1000:,.0f}/{per}"


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, int | float) and not isinstance(value, bool) else None


@dataclass(frozen=True)
class _Candidate:
    product: dict[str, Any]  # the listing, title cleaned and price as a number
    price: float
    pack: tuple[float, str] | None  # comparable pack size, else None
    wanted: float  # the recipe's amount in the pack's unit (0 when not comparable)
    packs: int
    rating: float | None
    reviews: float | None
    fresh: float

    @property
    def cost(self) -> float:
        return self.price * self.packs


def pick_product(
    products: Iterable[dict[str, Any]], need: Need
) -> tuple[dict[str, Any], int, Pick] | None:
    """The best listing for one item, how many packs cover the recipe, and why (pure)."""
    ingredient = catalogue().ingredients[need.name]
    spellings = {need.display.lower(), ingredient.id.replace("_", " "), *ingredient.aliases}
    own_words = {w for s in spellings for w in s.split()}
    candidates: list[_Candidate] = []
    for product in products:
        title = (clean_subject(product.get("title")) or "")[:200]
        price = _number(product.get("price"))
        lower = title.lower()
        names_it = any(re.search(rf"\b{re.escape(s)}", lower) for s in spellings)
        if not price or price <= 0 or not names_it:
            continue
        words = set(re.findall(r"[a-z]+", lower))
        if (words & _FORMS) - own_words or _PASSING.search(lower):
            continue  # another product made from it, or only mentioned in passing
        stated = _pack(title)
        wanted = _needed(need, stated[1]) if stated else None
        pack = stated if stated and wanted else None
        packs = min(50, max(1, math.ceil(wanted / pack[0] - 1e-9))) if pack and wanted else 1
        rating = _number(product.get("rating"))
        reviews = _number(product.get("reviews_count"))
        candidates.append(
            _Candidate(
                product={**product, "title": title, "price": price},
                price=price,
                pack=pack,
                wanted=wanted or 0.0,
                packs=packs,
                rating=rating if rating and 0 < rating <= 5 else None,
                reviews=reviews if reviews and reviews > 0 else None,
                fresh=0.1 if _STALE.search(lower) else 1.0 if _FRESH.search(lower) else 0.6,
            )
        )
    pool = [c for c in candidates if c.pack] or candidates
    if not pool:
        return None
    cheapest = min(c.cost for c in pool)
    most_reviews = max((c.reviews for c in pool if c.reviews), default=0.0)

    def parts(c: _Candidate) -> dict[str, float]:
        found = {"value": cheapest / c.cost, "freshness": c.fresh}
        if c.pack:
            bought = c.packs * c.pack[0]
            found["fit"] = max(0.0, 1 - (bought - c.wanted) / bought)
        if c.rating:
            found["rating"] = c.rating / 5
        if c.reviews and most_reviews > 0:
            found["reviews"] = math.log10(1 + c.reviews) / math.log10(1 + most_reviews)
        return found

    def score(c: _Candidate) -> float:
        found = parts(c)
        weight = sum(PICK_WEIGHTS[k] for k in found)
        return round(sum(PICK_WEIGHTS[k] * v for k, v in found.items()) / weight, 4)

    best = min(pool, key=lambda c: (-score(c), c.cost, c.product["title"]))
    found = parts(best)
    reasons = []
    if best.pack:
        amount, unit = best.pack
        reasons.append(
            f"{best.packs} x {_size(amount, unit)} covers {_amount(need.quantity, need.unit)}"
            f" for ₹{best.cost:,.0f} ({_per(best.price, amount, unit)})"
        )
    else:
        reasons.append(f"₹{best.cost:,.0f}; pack size not stated in the listing")
    if len(pool) > 1:
        reasons.append(
            "cheapest for what you need"
            if best.cost == cheapest
            else f"₹{best.cost - cheapest:,.0f} more than the cheapest, better on the rest"
        )
    if best.rating:
        count = f" from {best.reviews:,.0f} ratings" if best.reviews else ""
        reasons.append(f"rated {best.rating:.1f}/5{count}")
    if best.fresh == 1.0:
        reasons.append("listed as fresh")
    elif best.fresh < 0.5:
        reasons.append("frozen, dried or canned form")
    if found.get("fit", 0.0) >= 0.8:
        reasons.append("little left over")
    missing = [
        label
        for key, label in (("rating", "rating"), ("reviews", "review count"), ("fit", "pack size"))
        if key not in found
    ]
    pick = Pick(
        score=score(best),
        pack=_size(*best.pack) if best.pack else None,
        unit_price=_per(best.price, *best.pack) if best.pack else None,
        considered=min(len(pool), 50),
        reasons=tuple(r[:160] for r in reasons[:6]),
        missing=tuple(missing),
    )
    return best.product, best.packs, pick


# ---------------------------------------------------------------- review

Handoff = Callable[[str, str], tuple[str, bool]]  # (site, query) -> (url, searched)


def review(
    dish: DishPlan,
    lines: tuple[CartLine, ...],
    site: str,
    budget_max: float | None,
    data_source: DataSource,
    handoff: Handoff,
) -> ReviewOutput:
    expected = to_buy(dish)
    priced = [line for line in lines if line.price is not None]
    total = round(sum((line.price or 0) * line.packs for line in priced), 2)  # all packs
    within = None if budget_max is None else total <= budget_max
    links_ok = True
    for line in lines:
        url, searched = handoff(site, line.query)
        links_ok &= line.handoff_url == url and line.searched == searched
    same_items = [(n.name, n.quantity, n.unit) for n in expected] == [
        (line.name, line.quantity, line.unit) for line in lines
    ]
    queries_ok = all(line.query == line.display for line in lines)
    sourced = all(line.match_title for line in priced) and all(
        line.match_title is None for line in lines if line.price is None
    )
    label = {
        "live": "live product search",
        "cache": "a cached search",
        "fixture": "offline sample prices, not real",
    }[data_source]
    checks = (
        Check(
            name="cart_matches_recipe",
            passed=same_items,
            detail=f"{len(lines)} item(s) to buy for {dish.servings} serving(s) of {dish.name}",
        ),
        Check(
            name="links_on_your_site",
            passed=links_ok and queries_ok,
            detail=f"Every link is a search on {site} built from the item name only",
        ),
        Check(
            name="prices_have_a_source",
            passed=sourced,
            detail=f"{len(priced)} priced from {label}; unpriced items show no price",
        ),
        Check(
            name="within_budget",
            passed=within is not False,
            detail="No budget set"
            if budget_max is None
            else f"Estimated {total:,.0f} vs budget {budget_max:,.0f}",
        ),
        Check(
            name="nothing_ordered",
            passed=True,
            detail="Only search links: no cart, order or payment action exists in this role",
        ),
    )
    return ReviewOutput(
        total=total,
        priced_lines=len(priced),
        unpriced=tuple(line.name for line in lines if line.price is None),
        within_budget=within,
        verification=checks,
    )


# ---------------------------------------------------------------- evidence


def display(ingredient_id: str) -> str:
    found = catalogue().ingredients.get(ingredient_id)
    return found.display if found else ingredient_id.replace("_", " ")


def _amount(quantity: float, unit: Unit) -> str:
    value = f"{quantity:g}"
    if unit == "pcs":
        return f"{value} pc" if quantity == 1 else f"{value} pcs"
    return f"{value} {unit}"


def _cell(text: str) -> str:
    return text.replace("|", "/").replace("\n", " ")


def render_plan(
    pantry: PantryOutput,
    recipes: RecipesOutput,
    lines: tuple[CartLine, ...],
    site_name: str,
    data_notice: str,
    output: ReviewOutput,
) -> str:
    dish = recipes.dish
    picked = "you picked it" if recipes.chosen_by == "you" else "top match for what you have"
    lines_md = [
        f"# {dish.name}",
        "",
        f"{dish.servings} serving(s), about {dish.minutes} minutes ({picked}).",
        "",
        "AgentOS never orders. Open the links below on "
        f"{site_name} and check out yourself. Product data: {data_notice or 'see below'}.",
        "",
        "## You have",
        "",
    ]
    lines_md += [f"- {item.raw}" for item in pantry.items] or ["- (nothing recognised)"]
    if pantry.unknown:
        lines_md += ["", "Not recognised: " + ", ".join(pantry.unknown)]
    lines_md += ["", "## Other dishes you could make", ""]
    for s in recipes.suggestions:
        mark = " (chosen)" if s.dish_id == dish.dish_id else ""
        uses = ", ".join(display(n) for n in s.uses)
        lines_md.append(f"- {s.name}{mark}: uses {uses}; needs {len(s.missing)} more")
    lines_md += ["", "## Ingredients", ""]
    for need in dish.needs:
        state = "have" if need.have else ("check your kitchen" if need.staple else "buy")
        lines_md.append(f"- {need.display}: {_amount(need.quantity, need.unit)} ({state})")
    lines_md += ["", "## Method", ""] + [f"{i}. {s}" for i, s in enumerate(dish.steps, 1)]
    lines_md += ["", f"## To buy on {site_name}", ""]
    if not lines:
        lines_md.append("Nothing to buy: you have everything that is not a pantry staple.")
    else:
        lines_md += [
            "| Item | Amount | Best pick | Packs | Cost | Why | Open |",
            "| --- | --- | --- | --- | --- | --- | --- |",
        ]
        for line in lines:
            cost = f"{line.price * line.packs:,.0f}" if line.price is not None else "-"
            why = "; ".join(line.pick.reasons) if line.pick else "no listing named it"
            if line.pick and line.pick.missing:
                why += f" (not stated: {', '.join(line.pick.missing)})"
            label = "search" if line.searched else "home page"
            lines_md.append(
                f"| {line.display} | {_amount(line.quantity, line.unit)} | "
                f"{_cell(line.match_title or 'no match found')} | "
                f"{line.packs if line.price is not None else '-'} | {cost} | {_cell(why)} | "
                f"[{label}]({line.handoff_url}) |"
            )
        lines_md += [
            "",
            "Best pick: scored by code on value for the amount you need, freshness, how little "
            "is left over, and rating and reviews where the listing states them.",
        ]
        lines_md += [
            "",
            f"Estimated total: {output.total:,.0f} INR ({output.priced_lines} priced).",
        ]
    if recipes.web_ideas:
        lines_md += ["", "## More ideas from the web (untrusted links)", ""]
        lines_md += [f"- [{_cell(i.title)}]({i.url})" for i in recipes.web_ideas]
    lines_md += ["", "## Verification", ""]
    lines_md += [
        f"- [{'x' if c.passed else ' '}] {c.name}: {c.detail}" for c in output.verification
    ]
    return "\n".join(lines_md).rstrip() + "\n"


def shopping_csv(lines: tuple[CartLine, ...], data_source: DataSource) -> str:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(
        [
            "item",
            "quantity",
            "unit",
            "query",
            "match",
            "price",
            "packs",
            "score",
            "seller",
            "source",
            "link",
        ]
    )
    for line in lines:
        row = [
            line.display,
            f"{line.quantity:g}",
            line.unit,
            line.query,
            line.match_title or "",
            "" if line.price is None else f"{line.price:.2f}",
            "" if line.price is None else str(line.packs),
            f"{line.pick.score:.2f}" if line.pick else "",
            line.seller,
            data_source if line.price is not None else "",
            line.handoff_url,
        ]
        writer.writerow([_safe(cell) for cell in row])
    return buffer.getvalue()


# Cells starting with these run as formulas in spreadsheets (CSV injection, OWASP list).
_FORMULA = ("=", "+", "-", "@", "\t", "\r")


def _safe(cell: str) -> str:
    """Neutralise formulas in untrusted cells such as product titles from live search."""
    return "'" + cell if cell.startswith(_FORMULA) else cell


def handoff_json(site: str, lines: tuple[CartLine, ...]) -> str:
    payload = {
        "site": site,
        "note": "Search links only. Open them yourself; AgentOS never orders or pays.",
        "items": [
            {
                "item": line.display,
                "query": line.query,
                "url": line.handoff_url,
                "searched": line.searched,
            }
            for line in lines
        ],
    }
    return json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
