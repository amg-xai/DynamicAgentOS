"""One shared async HTTP client for every integration.

Timeouts, bounded retries with backoff, a per-host minimum interval (rate limit) and a
small TTL cache for idempotent GETs. Errors carry a category only: never the URL query,
headers or response body, so credentials cannot leak into logs or results.
"""

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import urlsplit

import httpx

from agentos.integrations.base import IntegrationFailure

USER_AGENT = "AgentOS-local/0.1 (+https://github.com/amg-xai/AgentOS)"
RETRY_STATUS = frozenset({429, 500, 502, 503, 504})

# httpx logs full request URLs at INFO; some provider URLs embed tokens (Telegram).
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


class IntegrationHttpClient:
    def __init__(
        self,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout_seconds: float = 15.0,
        retries: int = 2,
        min_interval_seconds: dict[str, float] | None = None,
        cache_ttl_seconds: float = 300.0,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._transport = transport
        self._timeout = timeout_seconds
        self._retries = max(0, min(retries, 4))
        # Nominatim's usage policy is at most one request per second, for example.
        self._intervals = min_interval_seconds or {}
        self._ttl = cache_ttl_seconds
        self._sleep = sleep
        self._clock = clock
        self._last_call: dict[str, float] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        self._cache: dict[str, tuple[float, Any]] = {}

    async def _respect_rate_limit(self, host: str) -> None:
        interval = self._intervals.get(host, 0.0)
        if interval <= 0:
            return
        lock = self._locks.setdefault(host, asyncio.Lock())
        async with lock:
            wait = self._last_call.get(host, -interval) + interval - self._clock()
            if wait > 0:
                await self._sleep(wait)
            self._last_call[host] = self._clock()

    async def request_json(
        self,
        method: str,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        form: dict[str, str] | None = None,
        headers: dict[str, str] | None = None,
        cacheable: bool = False,
        timeout_seconds: float | None = None,
    ) -> Any:
        key = ""
        if cacheable and method.upper() == "GET":
            key = url + "?" + json.dumps(params or {}, sort_keys=True)
            hit = self._cache.get(key)
            if hit and self._clock() - hit[0] <= self._ttl:
                return hit[1]
        host = urlsplit(url).hostname or ""
        merged = {"User-Agent": USER_AGENT, "Accept": "application/json"} | (headers or {})
        attempt = 0
        while True:
            await self._respect_rate_limit(host)
            try:
                async with httpx.AsyncClient(
                    transport=self._transport,
                    timeout=timeout_seconds or self._timeout,
                    follow_redirects=False,
                ) as client:
                    response = await client.request(
                        method, url, params=params, json=json_body, data=form, headers=merged
                    )
            except httpx.TimeoutException:
                category = "timeout"
            except httpx.HTTPError:
                category = "network"
            else:
                if response.status_code in (401, 403):
                    raise IntegrationFailure("auth", f"{host} rejected the credentials")
                if response.status_code in RETRY_STATUS:
                    category = "rate_limited" if response.status_code == 429 else "server_error"
                elif response.status_code == 402:
                    raise IntegrationFailure(
                        "out_of_credits", f"{host}: no credits or quota left (402)"
                    )
                elif response.status_code >= 400:
                    raise IntegrationFailure(
                        "http_error", f"{host} returned {response.status_code}"
                    )
                else:
                    try:
                        data = response.json()
                    except ValueError:
                        raise IntegrationFailure("invalid_response") from None
                    if key:
                        self._cache[key] = (self._clock(), data)
                    return data
            if attempt >= self._retries:
                raise IntegrationFailure(category, f"{host} unavailable ({category})")
            attempt += 1
            await self._sleep(min(8.0, 0.5 * 2**attempt))
