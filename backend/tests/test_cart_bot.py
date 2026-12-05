"""Cart bot: which listing it picks, which items it adds, and when it refuses (no browser)."""

from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from agentos.adapters.cart_bot import (
    FORBIDDEN_URL,
    NEEDS_YOU,
    CartItem,
    _asin,
    best_listing,
    pick_listing,
)
from agentos.api.app import create_app


def test_it_picks_the_listing_that_matches_the_approved_pick() -> None:
    item = CartItem(name="Milk", query="toned milk", title="Amul Taaza Toned Milk 500 ml")
    listings = [
        "12 MINS\nPride of Cows Farm Cow Milk\n500 ml\n₹85\nADD",
        "12 MINS\nAmul Taaza Toned Milk\n500 ml\n₹31\nADD",
        "12 MINS\nAmul Gold Full Cream Milk\n1 ltr\n₹76\nADD",
    ]
    assert best_listing(item, listings) == 1


def test_it_adds_nothing_when_no_listing_names_the_item() -> None:
    item = CartItem(name="Saffron", query="saffron")
    assert best_listing(item, ["Amul Butter 100 g\n₹56\nADD", "Tata Salt 1 kg\n₹28\nADD"]) is None


def test_amazon_product_ids_are_read_from_links() -> None:
    assert _asin("https://www.amazon.in/Noise-Buds/dp/B0CQJZD55X?th=1") == "B0CQJZD55X"
    assert _asin("https://www.amazon.in/s?k=earbuds") is None


def test_it_stops_at_checkout_and_hands_sign_in_to_you() -> None:
    assert FORBIDDEN_URL.search("https://www.amazon.in/gp/buy/spc/handlers/display.html")
    assert FORBIDDEN_URL.search("https://blinkit.com/checkout")
    assert not FORBIDDEN_URL.search("https://blinkit.com/s/?q=milk")
    assert NEEDS_YOU.search("Please provide your delivery location to see products")
    assert NEEDS_YOU.search("Enter the characters you see below. Type the characters")


@pytest.fixture
def api(demo_root: Path) -> TestClient:
    return TestClient(create_app(demo_root=demo_root), raise_server_exceptions=False)


def test_demo_mode_never_opens_stores(api: TestClient) -> None:
    status = api.get("/cart-bot").json()
    assert status["available"] is False and "demo" in status["reason"]
    refused = api.post("/cart-bot/missions/anything", json={})
    assert refused.status_code == 409


def test_a_store_that_refuses_the_browser_stops_the_run_with_links() -> None:
    from agentos.adapters.cart_bot import CartJob, ItemResult, refused

    job = CartJob(id="j", site="zepto", mission_id="m", items=[ItemResult("Paneer", 1, link="x")])
    refused(job, 429)
    assert job.state == "failed"
    assert "Zepto refused" in job.message and "HTTP 429" in job.message
    assert job.view()["items"][0]["link"] == "x"


def test_zepto_is_never_driven_by_the_bot() -> None:
    from agentos.adapters.cart_bot import BOT_SITES

    assert "zepto" not in BOT_SITES and "blinkit" in BOT_SITES


def test_your_cart_edits_decide_what_is_added() -> None:
    from agentos.api.cart import EditedItem, edited_items

    approved = [
        CartItem(
            name="Milk",
            query="amul milk 500ml",
            title="Amul Taaza 500 ml",
            quantity=2,
            url="https://blinkit.com/prn/amul/prid/1",
        ),
        CartItem(name="Paneer", query="paneer 200g", quantity=1),
        CartItem(name="Onion", query="onion 1kg", quantity=1),
    ]
    edits = [
        EditedItem(name="paneer", quantity=3),  # more of an approved item
        EditedItem(name="Milk", quantity=1),  # fewer
        EditedItem(name="  Coriander  leaves ", quantity=1),  # one you added
    ]  # Onion removed
    items = edited_items(approved, edits)
    assert [(i.name, i.quantity) for i in items] == [
        ("Paneer", 3),
        ("Milk", 1),
        ("Coriander leaves", 1),
    ]
    # Approved items keep their reviewed pick and link; added ones are searched by name.
    assert items[1].title == "Amul Taaza 500 ml" and items[1].url.startswith("https://blinkit")
    assert items[2].query == "Coriander leaves" and items[2].url is None


def test_organic_results_beat_ads() -> None:
    item = CartItem(name="boat earbuds", query="boat earbuds")
    found = [
        {"asin": "AD1", "title": "boAt Airdopes Prime 800D TWS Earbuds", "sponsored": True},
        {"asin": "ORG", "title": "boAt Airdopes 219 Bluetooth Earbuds", "sponsored": False},
    ]
    assert pick_listing(item, found) == found[1]
    # Only ads name the item: the ad is still better than nothing.
    found[1]["title"] = "Phone cover"
    assert pick_listing(item, found) == found[0]
    assert pick_listing(CartItem(name="milk", query="milk"), found) is None


def test_a_zepto_food_cart_is_filled_on_blinkit(api: TestClient) -> None:
    created = api.post("/workflows/food", json={"goal": "order atta and dal from zepto"}).json()
    api.post(f"/missions/{created['id']}/run", json={"expected_version": 1})
    carts = api.get(f"/cart-bot/missions/{created['id']}/plan").json()["carts"]
    assert [(c["site"], c["bot"]) for c in carts] == [("blinkit", True)]
    # Zepto's links and titles are not Blinkit's: Blinkit's search finds each item by name.
    assert carts[0]["items"] and not any(i["picked"] for i in carts[0]["items"])


def test_the_app_finds_cart_runs_it_did_not_start(tmp_path: Path) -> None:
    from agentos.adapters.cart_bot import CartBot, CartJob

    bot = CartBot(tmp_path)
    assert bot.latest() == []
    for job in (
        CartJob(id="a", site="blinkit", mission_id="old"),
        CartJob(id="b", site="amazon_in", mission_id="phone"),
        CartJob(id="c", site="blinkit", mission_id="phone"),
    ):
        bot._jobs[job.id] = job  # as start() records them, without opening a browser
    assert [j.id for j in bot.latest()] == ["b", "c"]  # the newest result's runs
    assert [j.id for j in bot.jobs_for("old")] == ["a"]
    assert "started" in bot.latest()[0].view()


def test_the_bot_only_adds_a_listing_that_meets_your_requirements() -> None:
    from agentos.adapters.cart_bot import best_listing, breaks_requirements, why_none

    item = CartItem(
        name="instant camera",
        query="instant camera",
        title="Fujifilm Instax Mini 12 Instant Camera",
        max_price=15000,
        exclude=("refurbished",),
    )
    listings = [
        "Instax Mini Film 20 Shots\n₹1,299",  # shares words, but not the reviewed pick
        "Fujifilm Instax Mini 12 Instant Camera (Refurbished)\n₹5,499",  # excluded
        "Fujifilm Instax Mini 12 Instant Camera - Clay White\n₹16,999",  # over budget
        "Fujifilm Instax Mini 12 Instant Camera - Pastel Blue\n₹7,599",
    ]
    assert best_listing(item, listings) == 3
    assert breaks_requirements(item, listings[2]) == "₹16,999 is over your budget of ₹15,000"
    assert "refurbished" in (breaks_requirements(item, listings[1]) or "")
    assert why_none(item, listings[:3]).startswith("Not added: the closest listing")
    # Without a reviewed pick, a listing must name at least half of what you asked for.
    milk = CartItem(name="toned milk", query="toned milk")
    assert best_listing(milk, ["Milk Bikis biscuits", "Amul Taaza Toned Milk 500 ml"]) == 1


def test_must_haves_the_listings_state_are_kept_for_the_cart(tmp_path: Path) -> None:
    from agentos.api.cart import _requirements

    mission = SimpleNamespace(
        tasks=[
            SimpleNamespace(
                id="requirements",
                outputs={
                    "requirements": {
                        "query": "headphones",
                        "budget_max": 5000,
                        "currency": "INR",
                        "must_have": ["anc", "analog lens"],
                        "nice_to_have": [],
                        "exclude": ["wired"],
                        "notes": [],
                    }
                },
            ),
            SimpleNamespace(
                id="search",
                outputs={
                    "offers": [
                        {
                            "id": "s1",
                            "product_key": "x",
                            "title": "Sony ANC headphones",
                            "price": 4000,
                            "currency": "INR",
                            "seller": "Amazon",
                            "url": "https://www.amazon.in/dp/B000000001",
                            "specs": {},
                            "review_snippets": [],
                            "source": "search",
                            "suspicious": False,
                            "flags": [],
                        }
                    ]
                },
            ),
        ]
    )
    reqs = _requirements(mission)  # type: ignore[arg-type]
    assert reqs == {"max_price": 5000, "must_have": ("anc",), "exclude": ("wired",)}
