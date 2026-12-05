"""Several things in one goal: "buy earbuds, a phone charger and 2 packets of milk".

Each thing becomes its own cart item in the store that suits it: groceries and household
staples go to Blinkit, everything else to Amazon. Deterministic and offline: the words come
from your goal, the grocery vocabulary from the Chef's ingredient catalogue plus a short list.
"""

import re
from dataclasses import dataclass
from functools import cache

from agentos.services import food

GROCERY_STORE_NAME = "blinkit"
GENERAL_STORE_NAME = "amazon_in"

_BUDGET = re.compile(
    r"\b(?:under|below|less than|within|upto|up to|max(?:imum)?|budget(?: of)?)\s*"
    r"(?:₹|rs\.?|inr|\$|usd|€|£)?\s*\d[\d,]*(?:\.\d+)?\s*(?:k|lakh|lac|l)?\b",
    re.IGNORECASE,
)
_LEAD = re.compile(
    r"^(?:(?:please|pls|can you|could you|i|we|also|and|then)\s+)*"
    r"(?:(?:want to|need to|would like to|wanna)\s+)?"
    r"(?:buy|order|get|add|find|purchase|shop for|need|want|pick up|grab|put)?\s*"
    r"(?:me\s+|us\s+)?",
    re.IGNORECASE,
)
_TAIL = re.compile(
    r"\s+(?:to|in|into|on)\s+(?:my|the)\s+(?:cart|basket|amazon|blinkit|zepto)\b.*$"
    r"|\s+(?:from|on)\s+(?:amazon|blinkit|flipkart|zepto|swiggy|instamart|bigbasket|jiomart)\b.*$"
    r"|\s+(?:for me|please|asap|today|tonight|tomorrow)\s*$",
    re.IGNORECASE,
)
_ARTICLE = re.compile(
    r"^(?:(?:a|an|the|some|one|few|a few|couple of|a couple of|best|good|nice|cheap|new)\s+)+",
    re.IGNORECASE,
)
_NAMED_STORE = {"amazon": GENERAL_STORE_NAME, "blinkit": GROCERY_STORE_NAME}
_COUNT = re.compile(
    r"^(\d{1,2}|two|three|four|five|six)\s+(?:(?:packets?|packs?|bottles?|boxes?|pieces?|pcs"
    r"|kg|kgs|g|litres?|liters?|l|dozen)\s+(?:of\s+)?)?",
    re.IGNORECASE,
)
GROCERY_STORE = GROCERY_STORE_NAME
GENERAL_STORE = GENERAL_STORE_NAME
_WORDS = {"two": 2, "three": 3, "four": 4, "five": 5, "six": 6}
_SPLIT = re.compile(r"\s*(?:,|;|\n|\+|&|\band\b|\balong with\b|\bplus\b)\s*", re.IGNORECASE)

_GROCERY_EXTRA = {
    "milk", "bread", "eggs", "egg", "butter", "cheese", "curd", "yogurt", "paneer", "atta",
    "flour", "rice", "dal", "sugar", "salt", "tea", "coffee", "biscuits", "chips", "maggi",
    "noodles", "oil", "ghee", "jam", "ketchup", "juice", "water", "soda", "chocolate",
    "chocolates", "snacks", "namkeen", "cereal", "oats", "cornflakes", "vegetables", "fruits",
    "fruit", "banana", "bananas", "apple", "apples", "onion", "onions", "tomato", "tomatoes",
    "potato", "potatoes", "detergent", "soap", "shampoo", "toothpaste", "dishwash",
    "tissues", "tissue", "toilet", "diapers", "sanitizer", "handwash", "ice", "cream",
    "icecream", "honey", "spices", "masala", "pickle", "sauce", "pasta", "vermicelli",
}  # fmt: skip


@dataclass(frozen=True)
class GoalItem:
    name: str
    quantity: int
    store: str


@cache
def _grocery_words() -> frozenset[str]:
    words = set(_GROCERY_EXTRA)
    try:
        for ingredient in food.catalogue().ingredients.values():
            words.update(ingredient.display.lower().split())
            for alias in ingredient.aliases:
                words.update(alias.split())
    except (OSError, ValueError, KeyError):
        pass  # the short list still works
    return frozenset(w for w in words if len(w) > 2)


def store_for(name: str) -> str:
    """Blinkit for groceries and household staples; Amazon for everything else."""
    words = [w for w in re.split(r"[^a-z]+", name.lower()) if w]
    if not words:
        return GENERAL_STORE
    # The last word names the thing ("phone charger", "amul milk"); any grocery word decides
    # short names, so "brown bread" and "eggs" are groceries but "egg boiler machine" is not.
    head = words[-1]
    head_singular = head[:-1] if head.endswith("s") else head
    grocery = _grocery_words()
    if head in grocery or head_singular in grocery:
        return GROCERY_STORE
    return GENERAL_STORE


def named_store(goal: str) -> str | None:
    """The one cart store the goal names ("... from blinkit"), or None (none, or several)."""
    named = {v for k, v in _NAMED_STORE.items() if re.search(rf"\b{k}\b", goal, re.IGNORECASE)}
    return next(iter(named)) if len(named) == 1 else None


def split_items(goal: str) -> list[GoalItem]:
    """The separate things a goal names, in order. One thing gives a one-item list."""
    text = _BUDGET.sub(" ", " ".join(goal.split()))
    # A store you name wins over the guess: "... from amazon" puts everything there.
    chosen = named_store(text)
    text = re.sub(r"\bfor\s+(?:me|us|my \w+)\b", " ", text, flags=re.IGNORECASE)
    items: list[GoalItem] = []
    seen: set[str] = set()
    for part in _SPLIT.split(text):
        part = _TAIL.sub("", _LEAD.sub("", part.strip(" .!?:-"))).strip(" .!?:-")
        quantity = 1
        count = _COUNT.match(part)
        if count:
            word = count.group(1).lower()
            quantity = min(int(word) if word.isdigit() else _WORDS[word], 20) or 1
            part = part[count.end() :]
        part = _ARTICLE.sub("", part).strip(" .!?:-")
        if len(part) < 2 or not re.search(r"[A-Za-z]", part) or part.lower() in seen:
            continue
        seen.add(part.lower())
        store = chosen or store_for(part)
        items.append(GoalItem(name=part[:80], quantity=max(1, quantity), store=store))
    return items[:20]
