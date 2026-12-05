"""Cart bot API: after you approve a Food or Shopping mission, add its items to your store cart.

Starting it needs the operator role, an approved (completed) mission, live mode and the
opt-in flag. The bot stops at the cart: checking out is always yours.
"""

import time
from dataclasses import replace
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from agentos.adapters.cart_bot import BOT_SITES, STORE_NAMES, CartBot, CartItem, bot_available
from agentos.domain.food import FOOD_CONTRACT
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.missions import Mission, MissionStatus, StateConflict
from agentos.domain.shopping import SHOPPING_CONTRACT, Offer, Requirements
from agentos.services.basket import (
    GENERAL_STORE,
    GROCERY_STORE,
    named_store,
    split_items,
    store_for,
)
from agentos.services.runtime import RuntimeRepository
from agentos.services.shopping import unstated_must_haves


def _outputs(mission: Mission, task_id: str) -> dict[str, Any]:
    task = next((t for t in mission.tasks if t.id == task_id), None)
    return dict(task.outputs or {}) if task else {}


def cart_items(mission: Mission) -> tuple[str, list[CartItem]]:
    """The store and the items to add, from the mission's approved outputs."""
    contract = mission.planning.contract if mission.planning else None
    if contract == FOOD_CONTRACT:
        cart = _outputs(mission, "cart")
        items = [
            CartItem(
                name=str(line.get("display") or line.get("name") or line["query"]),
                query=str(line["query"]),
                title=line.get("match_title"),
                quantity=max(1, min(int(line.get("packs") or 1), 20)),
                url=line.get("handoff_url") if line.get("searched") else None,
            )
            for line in cart.get("lines", [])
            if line.get("query")
        ]
        site = str(cart.get("site") or "")
        if site not in BOT_SITES:
            # The bot cannot fill that store (e.g. Zepto): Blinkit's search finds the same
            # groceries by name. Its links and product titles are the other store's: dropped.
            site = GROCERY_STORE
            items = [replace(i, url=None, title=None) for i in items]
        return site, items
    if contract == SHOPPING_CONTRACT:
        plan = cart_plan(mission)
        return plan[0] if plan else ("", [])
    raise StateConflict("Only Food and Shopping results can be added to a cart")


def _sample(mission: Mission) -> bool:
    """True when the shopping search served offline sample products, not real listings."""
    return _outputs(mission, "search").get("data_source") == "fixture"


def _requirements(mission: Mission) -> dict[str, Any]:
    """Your budget, excludes and the must-haves listings state, for the cart bot to hold
    the store's listing to. A must-have no listing mentions was left for you to check, so the
    store's listing is not held to it either."""
    raw = _outputs(mission, "requirements").get("requirements") or {}
    try:
        req = Requirements.model_validate(raw)
        offers = tuple(
            Offer.model_validate(o) for o in _outputs(mission, "search").get("offers", [])
        )
    except ValueError:
        return {}
    unstated = unstated_must_haves(req, offers)
    return {
        "max_price": req.budget_max,
        "must_have": tuple(w for w in req.must_have if w not in unstated),
        "exclude": tuple(req.exclude),
    }


def _shopping_plan(mission: Mission) -> list[tuple[str, list[CartItem]]]:
    """The researched pick, plus every other thing the goal named, each in its store."""
    shortlist = _outputs(mission, "recommend").get("shortlist", [])
    offers = {o["id"]: o for o in _outputs(mission, "search").get("offers", [])}
    top = offers.get(shortlist[0]["offer_id"]) if shortlist else None
    query = str((_outputs(mission, "requirements").get("requirements") or {}).get("query", ""))
    groups: dict[str, list[CartItem]] = {}
    if top:
        host = (urlsplit(str(top.get("url", ""))).hostname or "").removeprefix("www.")
        title = str(top.get("title", ""))
        if host == "amazon.in" or host.endswith(".amazon.in"):
            pick = CartItem(name=title, query=title, title=title, url=top.get("url"))
        elif _sample(mission):  # live search was down: no real pick, search Amazon by name
            pick = CartItem(name=query or title, query=query or title)
        else:  # sold elsewhere: find the same thing on Amazon by name
            pick = CartItem(name=query or title, query=query or title, title=title)
        store = named_store(mission.goal) or GENERAL_STORE
        if store != GENERAL_STORE:  # "... from blinkit": that store's search finds it by name
            pick = CartItem(name=query or title, query=query or title)
        groups.setdefault(store, []).append(replace(pick, **_requirements(mission)))
    things = split_items(mission.goal)
    if len(things) > 1:
        for thing in things:
            if top and thing.name.lower() == query.lower():
                continue  # that one is the researched pick
            item = CartItem(name=thing.name, query=thing.name, quantity=thing.quantity)
            groups.setdefault(thing.store, []).append(item)
    if not groups:
        raise StateConflict("This mission has no recommended product to add")
    return sorted(groups.items(), key=lambda g: g[0] != GENERAL_STORE)


def cart_plan(mission: Mission) -> list[tuple[str, list[CartItem]]]:
    """Every store cart this approved result fills, with its items (Shopping may fill two)."""
    contract = mission.planning.contract if mission.planning else None
    if contract == SHOPPING_CONTRACT:
        return _shopping_plan(mission)
    site, items = cart_items(mission)
    return [(site, items)]


def plan_view(plan: list[tuple[str, list[CartItem]]]) -> list[dict[str, Any]]:
    return [
        {
            "site": site,
            "store": STORE_NAMES.get(site, site),
            "bot": site in BOT_SITES,
            "items": [
                {"name": i.name, "quantity": i.quantity, "picked": bool(i.url or i.title)}
                for i in items
            ],
        }
        for site, items in plan
    ]


class EditedItem(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    quantity: int = Field(ge=1, le=20)
    # Which store's cart it goes in; left out, an approved item keeps its store and a new
    # one goes where it suits (groceries to Blinkit, everything else to Amazon).
    site: str | None = Field(default=None, max_length=40)


class CartEdit(BaseModel):
    """Your changes to the approved list: quantities, removals and items you added."""

    items: list[EditedItem] | None = Field(default=None, min_length=1, max_length=40)


def edited_items(approved: list[CartItem], edits: list[EditedItem]) -> list[CartItem]:
    """Your list, in your order. An approved item keeps its reviewed pick and link; an item
    you added is searched by its name. Items you removed are not added."""
    by_name = {item.name.strip().lower(): item for item in approved}
    result: list[CartItem] = []
    for edit in edits:
        name = " ".join(edit.name.split())
        known = by_name.get(name.lower())
        if known is not None:
            result.append(replace(known, quantity=edit.quantity))
        else:
            result.append(CartItem(name=name, query=name, quantity=edit.quantity))
    return result


def edited_plan(
    plan: list[tuple[str, list[CartItem]]], edits: list[EditedItem]
) -> list[tuple[str, list[CartItem]]]:
    """Your edited list, split back into store carts."""
    store_of = {item.name.strip().lower(): site for site, items in plan for item in items}
    approved = [item for _, items in plan for item in items]
    groups: dict[str, list[CartItem]] = {}
    for edit, item in zip(edits, edited_items(approved, edits), strict=True):
        site = edit.site or store_of.get(item.name.strip().lower()) or store_for(item.name)
        groups.setdefault(site, []).append(item)
    return list(groups.items())


def fills_carts(mission: Mission) -> bool:
    contract = mission.planning.contract if mission.planning else None
    return contract in (FOOD_CONTRACT, SHOPPING_CONTRACT)


def fill_carts(
    mission: Mission, bot: CartBot, *, demo: bool, edits: list[EditedItem] | None = None
) -> list[dict[str, Any]]:
    """Start filling every store cart of an approved result; returns the runs (one per store).

    Raises StateConflict when it cannot run here, RuntimeError when the bot is busy elsewhere.
    """
    if demo:
        raise StateConflict("Offline demo mode never opens store sites")
    available, reason = bot_available()
    if not available:
        raise StateConflict(reason)
    if mission.status != MissionStatus.COMPLETED:
        raise StateConflict("Approve the result before its items go in your cart")
    plan = cart_plan(mission)
    if edits is not None:
        plan = edited_plan(plan, edits)
    unsupported = [site for site, _ in plan if site not in BOT_SITES]
    if unsupported:
        raise StateConflict(f"The cart bot does not work on {unsupported[0] or 'this store'} yet")
    try:
        return [bot.start(site, mission.id, items).view() for site, items in plan]
    except ValueError as exc:
        raise StateConflict(str(exc)) from None


def cart_router(
    *, role: UserRole, repository: RuntimeRepository, bot: CartBot, demo: bool
) -> APIRouter:
    router = APIRouter()

    @router.get("/cart-bot")
    def status() -> dict[str, Any]:
        available, reason = bot_available()
        if demo:
            available, reason = False, "Offline demo mode never opens store sites."
        return {"available": available, "reason": reason, "sites": list(BOT_SITES)}

    @router.post("/cart-bot/missions/{mission_id}", status_code=202)
    def fill(mission_id: str, body: CartEdit | None = None) -> dict[str, Any]:
        require_operator(role)
        if demo:
            raise StateConflict("Offline demo mode never opens store sites")
        edits = body.items if body is not None else None
        try:
            jobs = fill_carts(repository.get(mission_id), bot, demo=demo, edits=edits)
        except RuntimeError as exc:
            raise HTTPException(409, str(exc)) from None
        return {**jobs[0], "jobs": jobs}

    @router.get("/cart-bot/missions/{mission_id}/plan")
    def preview(mission_id: str) -> dict[str, Any]:
        """Which store carts approving this result fills, and with what. Nothing runs here."""
        try:
            return {"carts": plan_view(cart_plan(repository.get(mission_id)))}
        except StateConflict as exc:
            return {"carts": [], "reason": str(exc)}

    @router.get("/cart-bot/latest")
    def latest_jobs() -> dict[str, Any]:
        """The newest result's cart runs, so the app shows a run a phone approval started."""
        return {"jobs": [j.view() for j in bot.latest()], "now": time.time()}

    @router.get("/cart-bot/missions/{mission_id}/jobs")
    def mission_jobs(mission_id: str) -> dict[str, Any]:
        """The cart runs for this result, however it was approved (here or on your phone)."""
        return {"jobs": [j.view() for j in bot.jobs_for(mission_id)]}

    @router.get("/cart-bot/jobs/{job_id}")
    def job(job_id: str) -> dict[str, Any]:
        found = bot.job(job_id)
        if found is None:
            raise HTTPException(404, "No such cart run")
        return found.view()

    return router
