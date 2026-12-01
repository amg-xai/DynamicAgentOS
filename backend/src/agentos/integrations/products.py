"""Product search: SerpAPI Google Shopping (live) or Tavily (free tier) via official APIs.

No page scraping. SerpAPI returns structured prices; the Tavily fallback only keeps
results whose snippet states a price, and marks those specs as "from snippet". Both
return untrusted text that the shopping service sanitises and scans.
"""

import re
from typing import Any
from urllib.parse import urlsplit

from agentos.integrations.base import IntegrationFailure, secret
from agentos.integrations.http import IntegrationHttpClient

SERPAPI_URL = "https://serpapi.com/search.json"
TAVILY_URL = "https://api.tavily.com/search"
_PRICE = re.compile(r"(?:₹|rs\.?|inr|\$|€|£)\s?([\d,]+(?:\.\d{1,2})?)", re.I)


# Indian stores whose product pages have a recognisable address. A general product search is
# scoped to them, and only their product pages count as offers: articles, videos, category
# and listing pages are dropped, because a "main product" read off them is invented.
STORES: dict[str, tuple[str, tuple[str, ...]]] = {
    "amazon.in": ("Amazon", ("/dp/", "/gp/product/")),
    "flipkart.com": ("Flipkart", ("/p/itm",)),
    "croma.com": ("Croma", ("/p/",)),
    "reliancedigital.in": ("Reliance Digital", ("/product/", "/p/")),
    "vijaysales.com": ("Vijay Sales", ("/p/",)),
    "tatacliq.com": ("Tata CLiQ", ("/p-mp",)),
}
STORE_QUERY = " (" + " OR ".join(f"site:{domain}" for domain in STORES) + ")"
# A price under this share of the batch's median is an accessory, EMI or snippet misread.
MIN_PRICE_SHARE = 0.25


def store_of(url: str) -> str | None:
    """The store's name if this is an https product page on a known store, else None."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return None
    host = (parts.hostname or "").removeprefix("www.")
    store = STORES.get(host)
    if parts.scheme != "https" or store is None:
        return None
    name, patterns = store
    return name if any(pattern in parts.path for pattern in patterns) else None


def store_offers(products: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Only real store product pages, the seller named from the address (not page text), and
    no price wildly below the rest of the batch."""
    kept = []
    for product in products:
        store = store_of(str(product.get("url", "")))
        if store is not None:
            kept.append(product | {"seller": store})
    prices = sorted(float(p["price"]) for p in kept)
    if len(prices) >= 3:
        median = prices[len(prices) // 2]
        kept = [p for p in kept if float(p["price"]) >= MIN_PRICE_SHARE * median]
    return kept


def _inr(params: dict[str, Any]) -> bool:
    return bool(params.get("currency", "INR") == "INR")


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
                # Tavily filters by domain with include_domains (no site: operators): the
                # store's own domain, or for a general Indian search the known stores.
                **(
                    {"include_domains": [params["site_domain"]]}
                    if params.get("site_domain")
                    else {"include_domains": list(STORES)}
                    if _inr(params)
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
        general = not params.get("site_domain") and _inr(params)
        return {"products": store_offers(products) if general else products}
