"""Web research: Tavily or Firecrawl (personal keys, free tiers). Results are untrusted data."""

from typing import Any

from agentos.integrations.base import IntegrationFailure, secret
from agentos.integrations.http import IntegrationHttpClient

SEARCH_URL = "https://api.tavily.com/search"


class TavilyProvider:
    id: str = "web_research"
    credential_env: tuple[str, ...] = ("TAVILY_API_KEY", "FIRECRAWL_API_KEY")
    credential_any: bool = True  # either key is enough
    free_without_credentials: bool = False

    def __init__(self, http: IntegrationHttpClient) -> None:
        self.http = http

    async def call(self, operation: str, params: dict[str, Any]) -> dict[str, Any]:
        if operation != "search":
            raise IntegrationFailure("unsupported_operation")
        key = secret("TAVILY_API_KEY")
        if key is None:
            if firecrawl_key := secret("FIRECRAWL_API_KEY"):
                from agentos.integrations.firecrawl import web_search

                return await web_search(self.http, firecrawl_key, params)
            raise IntegrationFailure("missing_credentials")
        body = await self.http.request_json(
            "POST",
            SEARCH_URL,
            json_body={
                "query": params["query"],
                "max_results": params.get("max_results", 5),
                "search_depth": "basic",
                "include_answer": False,
            },
            headers={"Authorization": f"Bearer {key}"},
        )
        items = body.get("results") if isinstance(body, dict) else None
        if not isinstance(items, list):
            raise IntegrationFailure("invalid_response")
        results = []
        for item in items[: params.get("max_results", 5)]:
            if not isinstance(item, dict) or not isinstance(item.get("url"), str):
                continue
            results.append(
                {
                    "title": str(item.get("title") or item["url"])[:300],
                    "url": item["url"][:2000],
                    "snippet": str(item.get("content") or "")[:1200],
                }
            )
        return {"results": results}
