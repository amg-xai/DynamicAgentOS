"""Product search: SerpAPI Google Shopping (live) or Tavily (free tier) via official APIs.

No page scraping. SerpAPI returns structured prices; the Tavily fallback only keeps
results whose snippet states a price, and marks those specs as "from snippet". Both
return untrusted text that the shopping service sanitises and scans.
"""

import re
from typing import Any

from agentos.integrations.base import IntegrationFailure, secret
from agentos.integrations.http import IntegrationHttpClient

SERPAPI_URL = "https://serpapi.com/search.json"
TAVILY_URL = "https://api.tavily.com/search"
_PRICE = re.compile(r"(?:₹|rs\.?|inr|\$|€|£)\s?([\d,]+(?:\.\d{1,2})?)", re.I)


def parse_price(text: str) -> float | None:
    match = _PRICE.search(text or "")
    if not match:
        return None
    try:
        value = float(match.group(1).replace(",", ""))
    except ValueError:
        return None
    return value if value > 0 else None


class ProductSearchProvider:
    id: str = "product_search"
    # Any one key works (SerpAPI, then Firecrawl, then Tavily). Without one, health says so
    # instead of claiming "ready" and quietly serving fixtures.
    credential_env: tuple[str, ...] = ("SERPAPI_API_KEY", "FIRECRAWL_API_KEY", "TAVILY_API_KEY")
    credential_any: bool = True
    free_without_credentials: bool = False

    def __init__(self, http: IntegrationHttpClient) -> None:
        self.http = http

    async def call(self, operation: str, params: dict[str, Any]) -> dict[str, Any]:
        if operation != "search":
            raise IntegrationFailure("unsupported_operation")
        # A store-specific search needs a web index (site: filter); Google Shopping has none.
        if not params.get("site_domain") and (key := secret("SERPAPI_API_KEY")):
            return await self._serpapi(key, params)
        if key := secret("FIRECRAWL_API_KEY"):
            from agentos.integrations.firecrawl import product_search

            return await product_search(self.http, key, params)
        if key := secret("TAVILY_API_KEY"):
            return await self._tavily(key, params)
        raise IntegrationFailure("missing_credentials")

    async def _serpapi(self, key: str, params: dict[str, Any]) -> dict[str, Any]:
        body = await self.http.request_json(
            "GET",
            SERPAPI_URL,
            params={
                "engine": "google_shopping",
                "q": params["query"],
                "gl": "in" if params.get("currency", "INR") == "INR" else "us",
                "hl": "en",
                "num": params["max_results"],
                "api_key": key,
            },
        )
        items = body.get("shopping_results") if isinstance(body, dict) else None
        if not isinstance(items, list):
            raise IntegrationFailure("invalid_response")
        products = []
        for item in items[: params["max_results"]]:
            price = item.get("extracted_price") or parse_price(str(item.get("price", "")))
            link = item.get("product_link") or item.get("link") or ""
            if not price or not isinstance(link, str):
                continue
            products.append(
                {
                    "title": str(item.get("title", ""))[:200],
                    "price": float(price),
                    "seller": str(item.get("source", ""))[:120],
                    "url": link[:2000],
                    "rating": item.get("rating"),
                    "reviews_count": item.get("reviews"),
                    "specs": {},
                    "review_snippets": [str(s)[:400] for s in (item.get("extensions") or [])[:4]],
                }
            )
        return {"products": products}

    async def _tavily(self, key: str, params: dict[str, Any]) -> dict[str, Any]:
        body = await self.http.request_json(
            "POST",
            TAVILY_URL,
            json_body={
                "query": f"{params['query']} price",
                "max_results": params["max_results"],
                "search_depth": "basic",
                **(
                    {"include_domains": [params["site_domain"]]}
                    if params.get("site_domain")
                    else {}
                ),
            },
            headers={"Authorization": f"Bearer {key}"},
        )
        products = []
        for item in body.get("results") or []:
            snippet = str(item.get("content") or "")
            price = parse_price(snippet)
            if price is None or not isinstance(item.get("url"), str):
                continue
            products.append(
                {
                    "title": str(item.get("title", ""))[:200],
                    "price": price,
                    "seller": "",
                    "url": item["url"][:2000],
                    "rating": None,
                    "reviews_count": None,
                    "specs": {"price_source": "from snippet"},
                    "review_snippets": [],
                }
            )
        return {"products": products}
