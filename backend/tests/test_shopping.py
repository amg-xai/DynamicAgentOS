"""Shopping Assistant: budget maths, injection defence, ranking, history and providers."""

import asyncio
import json
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from agentos.adapters.shopping import PriceHistoryTool
from agentos.domain.agents import ExecutionContext, Permission
from agentos.domain.shopping import Candidate, ShoppingRequest
from agentos.integrations.base import IntegrationFailure, fixture_response
from agentos.integrations.catalog import INTEGRATION_TOOLS
from agentos.integrations.http import IntegrationHttpClient
from agentos.integrations.products import ProductSearchProvider, parse_price
from agentos.services import shopping

REQUEST = ShoppingRequest(
    goal="Find me the best noise cancelling headphones under 10k",
    must_have=("anc",),
    candidates=(Candidate(title="=HYPERLINK(evil) Headset", price=5000, url="javascript:x"),),
)


def run(request: ShoppingRequest = REQUEST, history: dict[str, Any] | None = None) -> Any:
    req = shopping.requirements(request).requirements
    products = fixture_response("product_search", "search", {"query": req.query})["products"]
    found = shopping.build_offers(products, request.candidates, req.currency, "fixture", "")
    compared = shopping.compare(req, found.offers, history or {})
    reviews = shopping.reviews(found.offers, compared.compared)
    output = shopping.recommend(
        req, found.offers, "fixture", compared.compared, reviews.reviews, request.watch_below
    )
    return req, found, compared, reviews, output


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("headphones under 10k", 10_000),
        ("a phone below ₹15,000", 15_000),
        ("laptop with a budget of 1.5 lakh", 150_000),
        ("keyboard under $200", 200),
        ("just show me headphones", None),
    ],
)
def test_budget_parsing(text: str, expected: float | None) -> None:
    assert shopping.parse_budget(text) == expected


def test_requirements_are_derived_and_explained() -> None:
    req, *_ = run()
    assert req.query == "noise cancelling headphones" and req.budget_max == 10_000
    assert any("taken from your goal" in n for n in req.notes)


def test_untrusted_listings_are_defused() -> None:
    _, found, compared, _, output = run()
    by_title = {o.title: o for o in found.offers}
    assert by_title["Totally Real Deal Headphones"].suspicious
    assert by_title["=HYPERLINK(evil) Headset"].url == ""  # javascript: links dropped
    picked = {p.offer_id for p in output.shortlist}
    assert by_title["Totally Real Deal Headphones"].id not in picked
    assert any("flagged content" in r for r in compared.rejected)
    csv_text = shopping.comparison_csv(found.offers, compared.compared, compared.spec_keys)
    assert "'=HYPERLINK" in csv_text and "\n=HYPERLINK" not in csv_text


def test_budget_must_haves_and_ranking() -> None:
    req, found, compared, _, output = run()
    by_id = {o.id: o for o in found.offers}
    assert output.shortlist and all(by_id[p.offer_id].price <= 10_000 for p in output.shortlist)
    assert all("anc" in by_id[p.offer_id].specs for p in output.shortlist)
    assert output.best_price == min(by_id[p.offer_id].price for p in output.shortlist)
    assert all(check.passed for check in output.verification)
    assert any("over budget" in r for r in compared.rejected)
    assert any("missing must-have anc" in r for r in compared.rejected)
    assert "not real prices" in output.confidence_note


def test_verification_catches_a_bad_shortlist() -> None:
    req, found, compared, _, output = run()
    over = next(o for o in found.offers if o.price > 10_000)
    forged = output.model_copy(
        update={"shortlist": (output.shortlist[0].model_copy(update={"offer_id": over.id}),)}
    )
    checks = {
        c.name: c.passed
        for c in shopping.verify(req, found.offers, compared.compared, forged, None)
    }
    assert not checks["within_budget"]
    assert checks["best_price_correct"]  # the eligible set is unchanged, so best price holds


def test_price_watch_alert_and_trend() -> None:
    key = "audiocore-q20-anc-bluetooth-headphones"
    history = {key: [{"observed_on": "2026-11-20", "price": 4999}]}
    _, found, compared, _, output = run(REQUEST.model_copy(update={"watch_below": 4500}), history)
    trend = {c.offer_id: c.price_trend for c in compared.compared}
    audiocore = next(o for o in found.offers if o.product_key == key)
    assert trend[audiocore.id] == "lower"
    assert output.alert_triggered and output.best_price == 4499
    _, _, _, _, quiet = run(REQUEST.model_copy(update={"watch_below": 3000}))
    assert not quiet.alert_triggered


def test_no_purchase_capability_exists() -> None:
    words = ("buy", "purchase", "checkout", "cart", "order", "pay")
    assert not [t.id for t in INTEGRATION_TOOLS if any(w in t.id for w in words)]
    for tool in INTEGRATION_TOOLS:
        if tool.id in ("product_search", "price_history"):
            assert tool.permissions == (Permission.READ,)


def test_price_history_uses_only_live_observations() -> None:
    def mission(mid: str, source: str, price: float, day: int) -> Any:
        offer = {"product_key": "x-1", "price": price, "source": "search"}
        return SimpleNamespace(
            id=mid,
            planning=SimpleNamespace(contract="shopping_v1"),
            created_at=datetime(2026, 11, day, tzinfo=UTC),
            tasks=[
                SimpleNamespace(id="search", outputs={"data_source": source, "offers": [offer]})
            ],
        )

    repo = SimpleNamespace(
        list_missions=lambda limit: [
            mission("a", "live", 100, 1),
            mission("b", "live", 90, 1),
            mission("c", "fixture", 10, 2),
            mission("current", "live", 80, 3),
        ]
    )
    tool = PriceHistoryTool(repo)  # type: ignore[arg-type]
    ctx = ExecutionContext(workspace_id="local", mission_id="current", task_id="compare")
    out = asyncio.run(tool.execute({"product_keys": ["x-1"]}, ctx))
    assert out == {"history": {"x-1": [{"observed_on": "2026-11-01", "price": 90.0}]}}


def test_parse_price() -> None:
    assert parse_price("Now only ₹12,999 with free delivery") == 12999
    assert parse_price("$19.99") == 19.99
    assert parse_price("no price here") is None


def test_serpapi_and_tavily_providers(monkeypatch: pytest.MonkeyPatch) -> None:
    def serp(request: httpx.Request) -> httpx.Response:
        assert request.url.params["engine"] == "google_shopping"
        return httpx.Response(
            200,
            json={
                "shopping_results": [
                    {
                        "title": "A",
                        "extracted_price": 999,
                        "source": "Shop",
                        "product_link": "https://s/a",
                        "rating": 4.2,
                        "reviews": 10,
                    },
                    {"title": "No price", "source": "Shop", "link": "https://s/b"},
                ]
            },
        )

    monkeypatch.setenv("SERPAPI_API_KEY", "k")
    provider = ProductSearchProvider(IntegrationHttpClient(transport=httpx.MockTransport(serp)))
    data = asyncio.run(provider.call("search", {"query": "a", "max_results": 5, "currency": "INR"}))
    assert [p["title"] for p in data["products"]] == ["A"]

    def tavily(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert "site:" not in body["query"]  # Tavily takes domains, not search operators
        assert body["include_domains"] == [
            "amazon.in",
            "flipkart.com",
            "croma.com",
            "reliancedigital.in",
            "vijaysales.com",
            "tatacliq.com",
        ]
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "B",
                        "url": "https://www.amazon.in/b/dp/B0TEST0003",
                        "content": "Deal at ₹2,499 today",
                    },
                    {"title": "C", "url": "https://www.amazon.in/c/dp/B0TEST0004", "content": "-"},
                    {"title": "Blog", "url": "https://blog.test/b", "content": "From ₹2,299"},
                ]
            },
        )

    monkeypatch.delenv("SERPAPI_API_KEY")
    monkeypatch.setenv("TAVILY_API_KEY", "k")
    provider = ProductSearchProvider(IntegrationHttpClient(transport=httpx.MockTransport(tavily)))
    data = asyncio.run(provider.call("search", {"query": "b", "max_results": 5}))
    assert [p["url"] for p in data["products"]] == ["https://www.amazon.in/b/dp/B0TEST0003"]
    assert (
        data["products"][0]["price"] == 2499
        and data["products"][0]["specs"]["price_source"] == "from snippet"
        and data["products"][0]["seller"] == "Amazon"
    )
    monkeypatch.delenv("TAVILY_API_KEY")
    with pytest.raises(IntegrationFailure):
        asyncio.run(provider.call("search", {"query": "b", "max_results": 5}))


def test_store_search_includes_must_haves() -> None:
    from agentos.adapters.shopping import search_query
    from agentos.domain.shopping import Requirements

    req = Requirements.model_validate(
        {
            "query": "laptop college",
            "budget_max": 60000,
            "currency": "INR",
            "must_have": ["16GB"],
            "nice_to_have": [],
            "exclude": [],
            "notes": [],
        }
    )
    assert search_query(req) == "laptop college 16GB"


def _offer(title: str, specs: dict[str, str] | None = None) -> Any:
    from agentos.domain.shopping import Offer

    return Offer(
        id="o1",
        product_key="k1",
        title=title,
        price=7599,
        currency="INR",
        seller="Flipkart",
        url="https://example.com/p",
        specs=specs or {},
        review_snippets=(),
        source="search",
        suspicious=False,
        flags=(),
    )


def test_a_must_have_pasted_from_a_spec_sheet_matches_by_its_words() -> None:
    # "Type: Analog instant camera Lens" from a product page: no listing says it word for
    # word, which once rejected every result and left nothing to put in the cart.
    must = "Type: Analog instant camera Lens"
    assert shopping._has(_offer("Fujifilm Instax Mini 12 Instant Camera"), must)
    assert shopping._has(_offer("Polaroid Go Gen 2 Instant Camera"), must)
    assert not shopping._has(_offer("Sony 50mm prime lens"), must)
    # Short must-haves still have to appear as written.
    assert shopping._has(_offer("Headphones", {"anc": "yes"}), "anc")
    assert not shopping._has(_offer("Headphones", {"anc": "no"}), "anc")
    assert not shopping._has(_offer("Laptop 8GB RAM"), "16GB")


def test_a_must_have_no_listing_mentions_is_left_for_you_to_check() -> None:
    # Live results are a title and a price. "analog lens" appears in none of them, so it
    # can't tell them apart: they are shortlisted with a note instead of all rejected.
    req = shopping.requirements(
        ShoppingRequest(goal="Find a polaroid", must_have=("analog lens",))
    ).requirements
    offers = (
        _offer("Polaroid Go Generation 2 Mini Instant Film Camera").model_copy(
            update={"id": "s2", "price": 13003}
        ),
        _offer("Fujifilm Instax Mini 12 Instant Camera").model_copy(update={"id": "s6"}),
    )
    compared = shopping.compare(req, offers, {}).compared
    assert all(not c.must_have_missing for c in compared)
    out = shopping.recommend(req, offers, "live", compared, (), None)
    assert len(out.shortlist) == 2
    assert out.confidence_note.startswith("No listing mentions analog lens")
    # A must-have some listing states still rules out the rest.
    req = req.model_copy(update={"must_have": ("polaroid",)})
    compared = shopping.compare(req, offers, {}).compared
    assert [c.must_have_missing for c in compared] == [(), ("polaroid",)]
