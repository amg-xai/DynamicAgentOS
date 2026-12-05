"""Several things in one goal: each goes in the cart of the store that suits it."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agentos.adapters.cart_bot import CartItem
from agentos.api.app import create_app
from agentos.api.cart import EditedItem, edited_plan
from agentos.services.basket import split_items, store_for


@pytest.mark.parametrize(
    ("goal", "items"),
    [
        (
            "buy earbuds, a phone charger and 2 packets of milk",
            [
                ("earbuds", 1, "amazon_in"),
                ("phone charger", 1, "amazon_in"),
                ("milk", 2, "blinkit"),
            ],
        ),
        (
            "order eggs, bread and butter",
            [("eggs", 1, "blinkit"), ("bread", 1, "blinkit"), ("butter", 1, "blinkit")],
        ),
        (
            "find me noise cancelling headphones under 5k",
            [("noise cancelling headphones", 1, "amazon_in")],
        ),
        (
            "I need a laptop stand, mouse pad & brown bread from amazon",
            [
                ("laptop stand", 1, "amazon_in"),
                ("mouse pad", 1, "amazon_in"),
                ("brown bread", 1, "amazon_in"),
            ],
        ),
    ],
)
def test_it_splits_a_goal_into_things_and_stores(
    goal: str, items: list[tuple[str, int, str]]
) -> None:
    assert [(i.name, i.quantity, i.store) for i in split_items(goal)] == items


def test_groceries_go_to_blinkit_and_the_rest_to_amazon() -> None:
    assert store_for("amul milk") == "blinkit" and store_for("brown bread") == "blinkit"
    assert store_for("egg boiler machine") == "amazon_in"
    assert store_for("usb c cable") == "amazon_in"


def test_edits_go_back_to_their_store() -> None:
    plan = [
        (
            "amazon_in",
            [CartItem(name="Boat Airdopes", query="Boat Airdopes", url="https://amazon.in/dp/X")],
        ),
        ("blinkit", [CartItem(name="milk", query="milk", quantity=2)]),
    ]
    edits = [
        EditedItem(name="Boat Airdopes", quantity=1),
        EditedItem(name="milk", quantity=3),
        EditedItem(name="bread", quantity=1),  # you added it: groceries go to Blinkit
        EditedItem(name="phone case", quantity=1),
    ]
    groups = dict(edited_plan(plan, edits))
    assert [(i.name, i.quantity) for i in groups["blinkit"]] == [("milk", 3), ("bread", 1)]
    assert [i.name for i in groups["amazon_in"]] == ["Boat Airdopes", "phone case"]
    assert groups["amazon_in"][0].url == "https://amazon.in/dp/X"  # the reviewed pick


def test_a_shopping_result_names_every_cart_it_fills(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root), raise_server_exceptions=False)
    goal = "buy noise cancelling headphones, a phone charger and 2 packets of milk"
    mission = api.post("/workflows/shopping", json={"goal": goal}).json()
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    reqs = next(t for t in mission["tasks"] if t["id"] == "requirements")["outputs"]
    assert reqs["requirements"]["query"] == "noise cancelling headphones"
    assert "also going in your cart: phone charger, milk" in " ".join(reqs["requirements"]["notes"])
    carts = api.get(f"/cart-bot/missions/{mission['id']}/plan").json()["carts"]
    assert [c["store"] for c in carts] == ["Amazon", "Blinkit"]
    amazon, blinkit = carts
    # The demo searches a sample catalogue: no fake product is passed off as the pick, so
    # Amazon is searched by what was asked for.
    assert amazon["items"][0] == {
        "name": "noise cancelling headphones",
        "quantity": 1,
        "picked": False,
    }
    assert [i["name"] for i in amazon["items"][1:]] == ["phone charger"]
    assert blinkit["items"] == [{"name": "milk", "quantity": 2, "picked": False}]


def test_the_pick_goes_to_the_store_the_goal_names(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root), raise_server_exceptions=False)
    goal = "buy ferrero rocher chocolates from blinkit"
    mission = api.post("/workflows/shopping", json={"goal": goal, "query": "ferrero rocher"})
    mission = api.post(f"/missions/{mission.json()['id']}/run", json={"expected_version": 1})
    carts = api.get(f"/cart-bot/missions/{mission.json()['id']}/plan").json()["carts"]
    assert [c["store"] for c in carts] == ["Blinkit"]
    assert carts[0]["items"] == [{"name": "ferrero rocher", "quantity": 1, "picked": False}]


@pytest.mark.parametrize(
    ("goal", "role"),
    [
        ("buy boat earbuds, a usb c charger and 2 packets of milk", "shopping"),
        ("order eggs, bread and butter", "food"),
        ("paneer butter masala for 2", "food"),
        ("find me noise cancelling headphones under 5k", "shopping"),
        ("get me a phone cover and atta from amazon", "shopping"),
        ("order atta and dal from amazon", "food"),
        ("order atta and dal from zepto", "food"),
        ("I have paneer and rice, what can I cook?", "food"),
    ],
)
def test_mixed_lists_go_to_shopping(demo_root: Path, goal: str, role: str) -> None:
    api = TestClient(create_app(demo_root=demo_root), raise_server_exceptions=False)
    assert api.post("/route", json={"goal": goal}).json()["role_id"] == role


def test_food_uses_the_grocery_store_the_goal_names(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root), raise_server_exceptions=False)
    created = api.post("/workflows/food", json={"goal": "order atta and dal from zepto"})
    assert created.status_code == 201, created.text
    sites = {t["inputs"].get("site") for t in created.json()["tasks"]} - {None}
    assert sites == {"zepto"}
