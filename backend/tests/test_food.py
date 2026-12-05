"""Food & Groceries: pantry -> dishes -> priced grocery links -> review. Never orders."""

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from agentos.adapters.food import FoodExecutor
from agentos.adapters.manifests import load_registry
from agentos.adapters.sites import load_sites
from agentos.api.app import create_app
from agentos.domain.food import CartLine, DishPlan, PantryItem
from agentos.domain.governance import UserRole
from agentos.domain.missions import StateConflict
from agentos.services import food
from agentos.services.execution import ExecutorRegistry
from agentos.services.food_planning import FoodContract, food_agents, handoff

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture(autouse=True)
def sites() -> None:
    load_sites(REPO / "packages" / "sites.json")


def items(*names: str) -> tuple[PantryItem, ...]:
    return food.parse_pantry(names).items


# ---------------------------------------------------------------- pantry


def test_pantry_reads_names_quantities_and_units() -> None:
    pantry = food.parse_pantry(
        ["Paneer 200g", "2 onions", "1.5 kg rice", "500 ml cream", "pyaz", "spring onions", "??"]
    )
    by_name = {i.name: (i.quantity, i.unit) for i in pantry.items}
    assert by_name["paneer"] == (200, "g")
    assert by_name["onion"] == (2, "pcs")  # "pyaz" is the same onion: first mention kept
    assert by_name["rice"] == (1500, "g")
    assert by_name["cream"] == (500, "ml")
    assert by_name["spring_onion"] == (None, None)  # not mistaken for plain onion
    assert pantry.unknown == ("??",)


# ---------------------------------------------------------------- suggestions


def test_dishes_rank_by_how_many_of_your_ingredients_they_use() -> None:
    ranked = food.suggest(items("paneer", "onion", "rice"), "veg", ())
    assert ranked[0].name == "Paneer bhurji"
    assert set(ranked[0].uses) == {"paneer", "onion"}
    assert all(len(s.uses) >= len(ranked[-1].uses) for s in ranked)


@pytest.mark.parametrize(
    ("diet", "allowed", "forbidden"),
    [
        ("vegan", "dal_tadka", "paneer_bhurji"),
        ("jain", "jain_paneer_capsicum", "paneer_bhurji"),  # no onion/garlic
        ("veg", "paneer_bhurji", "chicken_curry"),
        ("non_veg", "chicken_curry", None),
    ],
)
def test_diet_rules(diet: Any, allowed: str, forbidden: str | None) -> None:
    catalogue = food.catalogue()
    assert food.eligible(catalogue.dish(allowed), diet, ())
    if forbidden:
        assert not food.eligible(catalogue.dish(forbidden), diet, ())


def test_exclusions_remove_dishes() -> None:
    ranked = food.suggest(items("paneer", "onion", "tomato"), "veg", ("paneer",))
    assert ranked and all("paneer" not in s.dish_id for s in ranked)


def test_choice_and_scaling() -> None:
    have = items("paneer", "onion")
    _, chosen_by, dish = food.choose(have, 4, "veg", (), None)
    assert chosen_by == "top_match" and dish.servings == 4
    paneer = next(n for n in dish.needs if n.name == "paneer")
    assert (paneer.quantity, paneer.have) == (400, True)  # 200 g for 2 -> 400 g for 4
    _, chosen_by, dish = food.choose(have, 3, "veg", (), "palak_paneer")
    assert chosen_by == "you"
    assert next(n for n in dish.needs if n.name == "onion").quantity == 2  # 1.5 pcs rounds up
    for bad in ("chicken_curry", "no_such_dish"):
        with pytest.raises(ValueError):
            food.choose(have, 2, "veg", (), bad)
    with pytest.raises(ValueError):
        food.choose(items("chicken"), 2, "vegan", (), None)


def _need(name: str) -> food.Need:
    dish = food.plan_dish(food.catalogue().dish("paneer_bhurji"), 2, ())
    return next(n for n in dish.needs if n.name == name)


def test_best_pick_covers_the_amount_and_ignores_passing_mentions() -> None:
    paneer = _need("paneer")  # 200 g
    products = [
        {"title": "Paneer 500 g", "price": 225},
        {"title": "Paneer 200 g", "price": 95},
        {"title": "Tofu, cheaper than paneer?", "price": 10},  # only mentions paneer
        {"title": "Cheese slices", "price": 5},  # does not name paneer
        {"title": "Paneer free", "price": 0},  # no price
    ]
    product, packs, pick = food.pick_product(products, paneer)  # type: ignore[misc]
    assert (product["title"], packs) == ("Paneer 200 g", 1)
    assert pick.pack == "200 g" and pick.unit_price == "₹475/kg" and pick.considered == 2
    assert "cheapest for what you need" in pick.reasons
    assert pick.missing == ("rating", "review count")  # not stated, so not guessed
    assert food.pick_product([{"title": "Cheese", "price": 5}], paneer) is None


def test_best_pick_weighs_freshness_rating_and_the_right_form() -> None:
    tomato = _need("tomato")  # 1 piece, about 100 g
    products = [
        {"title": "Tomato 500 g", "price": 24},
        {"title": "Tomato Ketchup 1 kg", "price": 20},  # another product: never picked
        {"title": "Fresh tomato hybrid 500 g", "price": 26, "rating": 4.4, "reviews_count": 1200},
        {"title": "Frozen tomato 500 g", "price": 22},
    ]
    product, packs, pick = food.pick_product(products, tomato)  # type: ignore[misc]
    assert (product["title"], packs) == ("Fresh tomato hybrid 500 g", 1)
    assert "listed as fresh" in pick.reasons and "rated 4.4/5 from 1,200 ratings" in pick.reasons
    assert pick.missing == ()


def test_best_pick_buys_enough_packs_and_prefers_less_waste() -> None:
    paneer = _need("paneer")  # 200 g
    product, packs, pick = food.pick_product(  # type: ignore[misc]
        [{"title": "Paneer 100 g", "price": 40}, {"title": "Paneer 1 kg", "price": 300}], paneer
    )
    # 2 x 100 g (₹80, nothing left over) beats 1 kg (₹300, 800 g left over).
    assert (product["title"], packs, pick.pack) == ("Paneer 100 g", 2, "100 g")
    assert pick.reasons[0] == "2 x 100 g covers 200 g for ₹80 (₹400/kg)"


# ---------------------------------------------------------------- review


def dish(name: str = "paneer_bhurji") -> DishPlan:
    return food.plan_dish(food.catalogue().dish(name), 2, ("paneer",))


def line(need: Any, price: float | None = 50, url: str | None = None) -> CartLine:
    link, searched = handoff("blinkit", need.display)
    return CartLine(
        name=need.name,
        display=need.display,
        quantity=need.quantity,
        unit=need.unit,
        query=need.display,
        match_title=f"Sample {need.display}" if price else None,
        price=price,
        seller="",
        handoff_url=url or link,
        searched=searched,
    )


def checks(output: Any) -> dict[str, bool]:
    return {c.name: c.passed for c in output.verification}


def test_review_recomputes_total_budget_and_links() -> None:
    plan = dish()
    lines = tuple(line(n) for n in food.to_buy(plan))
    good = food.review(plan, lines, "blinkit", 1000, "fixture", handoff)
    assert all(checks(good).values()) and good.total == 50 * len(lines)
    over = food.review(plan, lines, "blinkit", 10, "fixture", handoff)
    assert not checks(over)["within_budget"] and over.within_budget is False
    forged = (line(food.to_buy(plan)[0], url="https://evil.example/?q=x"),) + lines[1:]
    assert not checks(food.review(plan, forged, "blinkit", None, "fixture", handoff))[
        "links_on_your_site"
    ]
    assert not checks(food.review(plan, lines[1:], "blinkit", None, "fixture", handoff))[
        "cart_matches_recipe"
    ]


# ---------------------------------------------------------------- manifests


def test_manifest_schemas_match_the_code() -> None:
    registry = load_registry(REPO / "packages")
    agents = food_agents(registry)  # raises if any schema, tool or permission drifted
    assert set(agents["food_cart"].tools) == {"product_search"}
    assert all("untrusted data" in a.instructions for a in registry.role_agents("food"))
    assert not any(
        t in {"gmail_send", "ha_call_service", "calendar_create_event"}
        for a in registry.role_agents("food")
        for t in a.tools
    )


# ---------------------------------------------------------------- API


def client(root: Path, role: UserRole | None = None) -> TestClient:
    return TestClient(create_app(demo_root=root, user_role=role), raise_server_exceptions=False)


BODY: dict[str, Any] = {
    "goal": "Dinner for 2 from what I have",
    "ingredients": ["paneer 200 g", "2 onions", "rice"],
    "budget_max": 300,
}


def test_food_journey_offline(demo_root: Path) -> None:
    api = client(demo_root)
    routed = api.post("/route", json={"goal": "I have paneer and rice, what can I cook?"}).json()
    assert routed["role_id"] == "food"
    suggested = api.post("/workflows/food/suggest", json={"ingredients": BODY["ingredients"]})
    first = suggested.json()["suggestions"][0]
    assert (
        first["name"] == "Paneer bhurji"
        and suggested.json()["names"]["green_chilli"] == "green chilli"
    )

    # Your saved grocery site is used when the request names none.
    api.put("/sites/preferred/grocery", json={"site_id": "zepto"})
    mission = api.post("/workflows/food", json=BODY | {"dish_id": first["dish_id"]}).json()
    assert [t["id"] for t in mission["tasks"]] == ["pantry", "recipes", "cart", "review"]
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    assert mission["status"] == "WAITING_APPROVAL", mission

    by_id = {t["id"]: t for t in mission["tasks"]}
    cart = by_id["cart"]["outputs"]
    assert cart["site"] == "zepto" and cart["data_source"] == "fixture"
    assert [line["display"] for line in cart["lines"]] == ["tomato", "green chilli"]
    assert all(
        line["handoff_url"].startswith("https://www.zepto.com/search?query=")
        for line in cart["lines"]
    )
    assert all(c["passed"] for c in by_id["review"]["outputs"]["verification"])

    events = api.get(f"/missions/{mission['id']}/events?limit=1000").json()
    handoffs = [
        e["details"]["activity"]
        for e in events
        if e["action"] == "agent_activity" and e["details"]["activity"]["verb"] == "handoff"
    ]
    assert [h["subject"] for h in handoffs] == ["tomato", "green chilli"]
    assert all(
        h["site"] == "zepto" and h["url"].startswith("https://www.zepto.com/") for h in handoffs
    )
    verbs = [e["details"]["activity"]["verb"] for e in events if e["action"] == "agent_activity"]
    assert verbs == ["read", "select", "handoff", "handoff", "compare"]

    names = {a["name"]: a["id"] for a in api.get(f"/missions/{mission['id']}/artifacts").json()}
    assert set(names) == {
        "recipe-plan.md",
        "shopping-list.csv",
        "handoff.json",
        "verification.json",
    }
    plan = api.get(f"/artifacts/{names['recipe-plan.md']}/content").text
    assert "Paneer bhurji" in plan and "never orders" in plan and "Zepto" in plan
    links = json.loads(api.get(f"/artifacts/{names['handoff.json']}/content").text)
    assert links["site"] == "zepto" and len(links["items"]) == 2

    (approval,) = api.get(f"/missions/{mission['id']}/approvals").json()
    check = api.get(f"/approvals/{approval['id']}/check").json()
    assert check == {"approvable": True, "problem": None}
    done = api.post(
        f"/approvals/{approval['id']}/decision",
        json={
            "expected_version": mission["version"],
            "decision": "approve",
            "payload_digest": approval["payload_digest"],
        },
    ).json()
    assert done["status"] == "COMPLETED"
    assert api.get(f"/actions?mission_id={mission['id']}").json() == []  # nothing staged
    assert api.get(f"/approvals/{approval['id']}/check").json()["problem"] == "Already decided"


def test_bad_requests_fail_before_planning(demo_root: Path) -> None:
    api = client(demo_root)
    assert api.post("/workflows/food", json=BODY | {"site": "makemytrip"}).status_code == 422
    assert api.post("/workflows/food", json=BODY | {"site": "nope"}).status_code == 422
    assert api.post("/workflows/food", json=BODY | {"dish_id": "chicken_curry"}).status_code == 422
    nothing = BODY | {"ingredients": ["kryptonite"]}
    assert api.post("/workflows/food", json=nothing).status_code == 422
    viewer = client(demo_root, UserRole.VIEWER)
    assert viewer.post("/workflows/food", json=BODY).status_code == 403
    assert viewer.post("/workflows/food/suggest", json={"ingredients": ["rice"]}).status_code == 200


def test_with_nothing_at_home_the_goal_dish_is_bought_whole(demo_root: Path) -> None:
    api = client(demo_root)
    body = {"goal": "Paneer butter masala for 2", "ingredients": [], "site": "blinkit"}
    suggested = api.post("/workflows/food/suggest", json={"goal": body["goal"]}).json()
    assert suggested["suggestions"][0]["dish_id"] == "paneer_butter_masala"
    mission = api.post("/workflows/food", json=body).json()
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    by_id = {t["id"]: t for t in mission["tasks"]}
    assert by_id["recipes"]["outputs"]["dish"]["dish_id"] == "paneer_butter_masala"
    bought = {line["name"] for line in by_id["cart"]["outputs"]["lines"]}
    needed = {n["name"] for n in by_id["recipes"]["outputs"]["dish"]["needs"] if not n["staple"]}
    assert bought == needed and "paneer" in bought  # everything, since you have nothing


def test_contract_rejects_a_tampered_plan(demo_root: Path) -> None:
    api = client(demo_root)
    created = api.post("/workflows/food", json=BODY).json()
    repository = api.app.state.tools._activity_audit.__self__  # type: ignore[attr-defined]
    mission = repository.get(created["id"])
    registry = load_registry(demo_root / "packages")
    executors = ExecutorRegistry()
    for agent in registry.role_agents("food"):
        executors.register_agent(agent.id, FoodExecutor(api.app.state.tools, UserRole.OPERATOR))  # type: ignore[attr-defined]
    FoodContract().validate(mission, registry, executors)  # the stored plan is valid
    tampered = mission.model_copy(
        update={
            "tasks": tuple(
                t.model_copy(update={"inputs": t.inputs | {"site": "makemytrip"}})
                if t.id == "cart"
                else t
                for t in mission.tasks
            )
        }
    )
    with pytest.raises(StateConflict):
        FoodContract().validate(tampered, registry, executors)


def test_ingredient_options_feed_the_suggestion_box(demo_root: Path) -> None:
    options = client(demo_root).get("/workflows/food/ingredients").json()
    by_id = {o["id"]: o for o in options}
    assert options[0]["id"] == "onion" and options[0]["dishes"] > 5  # most used first
    assert "pyaz" in by_id["onion"]["aliases"] and by_id["salt"]["staple"] is True
    assert all(o["staple"] for o in options[options.index(by_id["salt"]) :])  # staples last
    # Everything offered parses back to itself, so a picked suggestion is always understood.
    for option in options:
        assert food.identify(option["display"]) == option["id"]


def test_shopping_list_csv_neutralises_formulas_in_untrusted_titles() -> None:
    need = food.to_buy(dish())[0]
    hostile = line(need).model_copy(
        update={"match_title": '=HYPERLINK("https://evil.example","click")', "seller": "@SUM(A1)"}
    )
    text = food.shopping_csv((hostile,), "live")
    assert "'=HYPERLINK" in text and "'@SUM(A1)" in text
    assert ",=" not in text and ",@" not in text


# ---------------------------------------------------------------- best store ("auto")


def test_auto_compares_every_grocery_store_and_uses_the_best(demo_root: Path) -> None:
    api = client(demo_root)
    mission = api.post("/workflows/food", json=BODY | {"site": "auto"}).json()
    assert mission["tasks"][3]["input_bindings"]["store"] == {
        "task_id": "cart",
        "output_key": "site",
    }
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    assert mission["status"] == "WAITING_APPROVAL", mission
    by_id = {t["id"]: t for t in mission["tasks"]}
    cart = by_id["cart"]["outputs"]
    rows = cart["comparison"]
    assert {r["site"] for r in rows} == {"blinkit", "zepto", "bigbasket", "instamart"}
    assert cart["site"] == rows[0]["site"] and rows[0]["searchable"]
    # No search link (Instamart; BigBasket blocks its search page): cannot host a guided run.
    assert {r["site"] for r in rows[-2:]} == {"instamart", "bigbasket"}
    assert all(r["rating"] and r["ratings"] for r in rows)  # public app ratings, dated
    domain = {"blinkit": "blinkit.com", "zepto": "zepto.com"}
    assert all(domain[cart["site"]] in line["handoff_url"] for line in cart["lines"])
    assert all(c["passed"] for c in by_id["review"]["outputs"]["verification"])


def tampered(cart: dict[str, Any], change: Any) -> None:
    from agentos.domain.food import CartOutput
    from agentos.services.food_planning import check_comparison

    out = CartOutput.model_validate(cart)
    with pytest.raises(StateConflict):
        check_comparison(change(out), sum(1 for _ in out.lines))


def with_rows(rows: list[dict[str, Any]]) -> Any:
    from agentos.domain.food import StoreScore

    return lambda c: c.model_copy(
        update={"comparison": tuple(map(StoreScore.model_validate, rows))}
    )


def test_the_contract_rejects_a_doctored_store_comparison(demo_root: Path) -> None:
    api = client(demo_root)
    mission = api.post("/workflows/food", json=BODY | {"site": "auto"}).json()
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    cart = {t["id"]: t for t in mission["tasks"]}["cart"]["outputs"]
    rows = cart["comparison"]
    tampered(cart, lambda c: c.model_copy(update={"site": rows[1]["site"]}))  # not the best
    tampered(cart, lambda c: c.model_copy(update={"comparison": c.comparison[::-1]}))  # reordered
    boosted = [r | ({"score": 0.99} if i == 1 else {}) for i, r in enumerate(rows)]
    tampered(cart, with_rows(boosted))  # a lower store claims a higher score
    fake = [r | ({"rating": 5.0} if i == 0 else {}) for i, r in enumerate(rows)]
    tampered(cart, with_rows(fake))  # a rating that is not the registry's
    tampered(cart, lambda c: c.model_copy(update={"comparison": c.comparison[:2]}))  # incomplete


def test_ranking_prefers_cheaper_fuller_and_better_rated_stores() -> None:
    apps = {"a": (4.5, 1000), "b": (4.5, 1000), "c": (4.9, 1000)}
    both = {"a": True, "b": True, "c": False}
    ranked = food.rank_stores({"a": {"x": 100}, "b": {"x": 150}}, 1, apps, both)
    assert [r.site for r in ranked] == ["a", "b", "c"]  # cheaper first; no search link last
    assert ranked[1].price_index == 1.5 and ranked[2].price_index is None
    fuller = food.rank_stores({"a": {"x": 100}, "b": {"x": 100, "y": 50}}, 2, apps, both)
    assert fuller[0].site == "b"


def test_the_cart_bot_store_is_chosen_over_a_cheaper_one_it_cannot_fill() -> None:
    # Zepto is cheaper, but the cart bot fills Blinkit carts only: an approved cart must fill.
    apps = {"zepto": (4.5, 1000), "blinkit": (4.5, 1000)}
    both = {"zepto": True, "blinkit": True}
    ranked = food.rank_stores({"zepto": {"x": 100}, "blinkit": {"x": 150}}, 1, apps, both)
    assert [r.site for r in ranked] == ["blinkit", "zepto"]
    assert ranked[1].score > ranked[0].score  # still shown as the better price


def test_equal_scores_go_to_the_cheaper_store() -> None:
    from agentos.services.food import rank_stores

    # Same price index (each is cheapest for one item), so the same score; z is ₹90 cheaper.
    found = {"a": {"x": 10.0, "y": 200.0}, "z": {"x": 20.0, "y": 100.0}}
    apps = {"a": (4.5, 1000), "z": (4.5, 1000)}
    rows = rank_stores(found, 2, apps, {"a": True, "z": True})
    assert rows[0].score == rows[1].score
    assert rows[0].site == "z"
