"""Firecrawl as a web research and product search provider (personal key, untrusted data)."""

import asyncio
import json
from typing import Any

import httpx
import pytest

from agentos.domain.autonomy import IntegrationMode
from agentos.integrations.base import IntegrationFailure, IntegrationGateway
from agentos.integrations.http import IntegrationHttpClient
from agentos.integrations.products import ProductSearchProvider
from agentos.integrations.tavily import TavilyProvider


def client(reply: Any, seen: list[dict[str, Any]]) -> IntegrationHttpClient:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(
            {
                "url": str(request.url),
                "auth": request.headers.get("authorization"),
                "body": json.loads(request.content),
            }
        )
        return httpx.Response(200, json=reply)

    return IntegrationHttpClient(transport=httpx.MockTransport(handler))


@pytest.fixture(autouse=True)
def only_firecrawl(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("TAVILY_API_KEY", "SERPAPI_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("FIRECRAWL_API_KEY", "fc-test")


def test_web_research_uses_firecrawl_when_it_is_the_only_key() -> None:
    seen: list[dict[str, Any]] = []
    items = [
        {"url": f"https://r.test/{i}", "title": "T", "description": "d" * 5000} for i in range(9)
    ]
    reply = {"success": True, "data": {"web": [*items, {"title": "no url"}]}}
    data = asyncio.run(
        TavilyProvider(client(reply, seen)).call("search", {"query": "q", "max_results": 3})
    )
    assert [r["url"] for r in data["results"]] == [f"https://r.test/{i}" for i in range(3)]
    assert len(data["results"][0]["snippet"]) == 1200
    assert seen[0]["url"] == "https://api.firecrawl.dev/v2/search"
    assert seen[0]["auth"] == "Bearer fc-test" and seen[0]["body"]["limit"] == 3


def test_products_take_extracted_prices_and_drop_unpriced_offers() -> None:
    seen: list[dict[str, Any]] = []
    reply = {
        "success": True,
        "data": {
            "web": [
                {
                    "url": "https://www.amazon.in/Sonix-WH-500/dp/B0TEST0001",
                    "title": "Page A",
                    "json": {
                        "product_name": "Sonix WH-500",
                        "price": 7999,
                        "seller": "ShopA",
                        "rating": 4.4,
                        "reviews_count": 2310,
                    },
                },  # fmt: skip
                {
                    "url": "https://www.flipkart.com/b/p/itm123",
                    "title": "B",
                    "description": "Now ₹4,499 only",
                },
                {
                    "url": "https://www.croma.com/c/p/123",
                    "title": "No price here",
                    "json": {"price": -1},
                },
                {
                    "url": "https://www.croma.com/d/p/456",
                    "title": "Odd",
                    "json": {"price": 3999, "rating": 9},
                },
                # Not product pages: a video, an article, a store's listing page.
                {
                    "url": "https://www.youtube.com/watch?v=x",
                    "title": "Review",
                    "json": {"price": 5000},
                },
                {
                    "url": "https://news.test/best-laptops",
                    "title": "Top 10",
                    "json": {"price": 6000},
                },
                {
                    "url": "https://www.flipkart.com/laptops/pr?sid=6bo",
                    "title": "All",
                    "json": {"price": 7000},
                },
                # A real product page, but an accessory-level price: a misread, dropped.
                {
                    "url": "https://www.amazon.in/x/dp/B0TEST0002",
                    "title": "Misread",
                    "json": {"price": 740},
                },
            ]
        },
    }
    params = {"query": "headphones", "max_results": 5, "currency": "INR"}
    data = asyncio.run(ProductSearchProvider(client(reply, seen)).call("search", params))
    products = data["products"]
    assert [p["url"] for p in products] == [
        "https://www.amazon.in/Sonix-WH-500/dp/B0TEST0001",
        "https://www.flipkart.com/b/p/itm123",
        "https://www.croma.com/d/p/456",
    ]
    # The seller comes from the store's address, never from text on the page.
    assert [p["seller"] for p in products] == ["Amazon", "Flipkart", "Croma"]
    assert products[0]["title"] == "Sonix WH-500" and products[0]["price"] == 7999
    assert products[0]["specs"]["price_source"] == "page"
    assert products[1]["price"] == 4499 and products[1]["specs"]["price_source"] == "from snippet"
    assert products[2]["rating"] is None  # out of range: not trusted
    body = seen[0]["body"]
    assert body["country"] == "IN" and body["scrapeOptions"]["formats"][0]["type"] == "json"
    assert "site:amazon.in OR site:flipkart.com" in body["query"]  # scoped to the stores


def test_malformed_replies_fail_safely() -> None:
    for reply in ({"success": False}, {"success": True, "data": {"web": "x"}}, ["nope"]):
        with pytest.raises(IntegrationFailure):
            asyncio.run(TavilyProvider(client(reply, [])).call("search", {"query": "q"}))


def test_either_key_configures_web_research(monkeypatch: pytest.MonkeyPatch) -> None:
    gateway = IntegrationGateway(TavilyProvider(client({}, [])), mode=IntegrationMode.LIVE)
    assert gateway.health().status == "ready"
    monkeypatch.delenv("FIRECRAWL_API_KEY")
    health = gateway.health()
    assert health.status == "missing_credentials" and health.detail.startswith("Set one of")
