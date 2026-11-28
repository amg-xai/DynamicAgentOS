"""Firecrawl search (personal API key). Results are untrusted data; each call uses credits.

Web research returns titles, links and snippets. Product search additionally asks Firecrawl
to extract a price from each result page; offers without a readable price are dropped, never
guessed.
"""

from typing import Any

from agentos.integrations.base import IntegrationFailure
from agentos.integrations.http import IntegrationHttpClient
from agentos.integrations.products import STORE_QUERY, parse_price, store_offers

SEARCH_URL = "https://api.firecrawl.dev/v2/search"
PRODUCT_SCHEMA = {
    "type": "object",
    "properties": {
        "product_name": {"type": "string"},
        "price": {"type": "number"},
        "currency": {"type": "string"},
        "seller": {"type": "string"},
        "rating": {"type": "number"},
        "reviews_count": {"type": "integer"},
    },
}


async def _search(
    http: IntegrationHttpClient, key: str, body: dict[str, Any]
) -> list[dict[str, Any]]:
    result = await http.request_json(
        "POST", SEARCH_URL, json_body=body, headers={"Authorization": f"Bearer {key}"}
    )
    if not isinstance(result, dict) or result.get("success") is not True:
        raise IntegrationFailure("invalid_response")
    data = result.get("data")
    items = data.get("web") if isinstance(data, dict) else None
    if not isinstance(items, list):
        raise IntegrationFailure("invalid_response")
    return [item for item in items if isinstance(item, dict) and isinstance(item.get("url"), str)]


async def web_search(
    http: IntegrationHttpClient, key: str, params: dict[str, Any]
) -> dict[str, Any]:
    limit = int(params.get("max_results", 5))
    items = await _search(http, key, {"query": params["query"], "limit": limit})
    return {
        "results": [
            {
                "title": str(item.get("title") or item["url"])[:300],
                "url": item["url"][:2000],
                "snippet": str(item.get("description") or "")[:1200],
            }
            for item in items[:limit]
        ]
    }


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, int | float) and value > 0 else None


async def product_search(
    http: IntegrationHttpClient, key: str, params: dict[str, Any]
) -> dict[str, Any]:
    limit = int(params["max_results"])
    country = "IN" if params.get("currency", "INR") == "INR" else "US"
    domain = params.get("site_domain")
    general = not domain and country == "IN"
    # A general search goes to the stores' own pages; a store-specific one keeps its site: filter.
    query = f"{params['query']} price" + (
        f" site:{domain}" if domain else (STORE_QUERY if general else " buy")
    )
    body: dict[str, Any] = {"query": query, "limit": limit, "country": country}
    if not (params.get("snippets_only") or domain):
        # Reading product pages: only for general product searches, never a store's own pages.
        body["scrapeOptions"] = {
            "formats": [
                {
                    "type": "json",
                    "schema": PRODUCT_SCHEMA,
                    "prompt": "The main product on this page: its name, current selling "
                    "price as a number, currency, seller, rating and number of reviews. "
                    "Leave a field out if the page does not show it.",
                }
            ],
            "onlyMainContent": True,
        }
    items = await _search(http, key, body)
    products = []
    for item in items[:limit]:
        extracted: dict[str, Any] = item["json"] if isinstance(item.get("json"), dict) else {}
        price = _number(extracted.get("price")) or parse_price(str(item.get("description") or ""))
        if price is None:
            continue
        rating = _number(extracted.get("rating"))
        reviews = extracted.get("reviews_count")
        products.append(
            {
                "title": str(extracted.get("product_name") or item.get("title") or "")[:200],
                "price": price,
                "seller": str(extracted.get("seller") or "")[:120],
                "url": item["url"][:2000],
                "rating": rating if rating is not None and rating <= 5 else None,
                "reviews_count": reviews if isinstance(reviews, int) and reviews >= 0 else None,
                "specs": {"price_source": "page" if extracted.get("price") else "from snippet"},
                "review_snippets": [],
            }
        )
    return {"products": store_offers(products) if general else products}
