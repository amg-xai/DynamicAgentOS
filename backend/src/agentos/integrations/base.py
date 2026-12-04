"""Provider contract and the resilient gateway every integration goes through.

Modes are chosen by configuration, never by an agent:
- offline (default): scripted fixtures only; no network, no keys.
- free: free tiers or local services (for example Ollama, OSM) when configured.
- live: user-supplied keys from environment variables.

A failing or unconfigured provider degrades to its last cached result or to its
fixture, and every result says so. Credentials never appear in results or events.
"""

import json
import os
import time
from collections.abc import Callable
from datetime import UTC, datetime
from functools import cache
from pathlib import Path
from typing import Any, Literal, Protocol, cast

from pydantic import Field

from agentos.domain.autonomy import IntegrationCallEvent, IntegrationMode
from agentos.domain.base import Definition, Identifier

FIXTURES = Path(__file__).with_name("fixtures")
OFFLINE_NOTICE = "offline: scripted fixture data, not live results"
DEGRADED_NOTICE = "offline/cached: the live provider was unavailable"


class IntegrationFailure(RuntimeError):
    """Safe failure category only; never a response body, URL query or header."""

    def __init__(self, category: str, message: str | None = None) -> None:
        super().__init__(message or category)
        self.category = category


class ProviderResult(Definition):
    data: dict[str, Any]
    mode: IntegrationMode
    source: Literal["live", "cache", "fixture"]
    degraded: bool
    notice: str | None = None

    def labelled(self) -> dict[str, Any]:
        """Data plus provenance, for tool outputs and artifacts."""
        return self.data | {
            "provenance": {
                "mode": self.mode.value,
                "source": self.source,
                "degraded": self.degraded,
                "notice": self.notice,
            }
        }


class ProviderHealth(Definition):
    provider: Identifier
    mode: IntegrationMode
    status: Literal["offline", "ready", "missing_credentials", "degraded"]
    detail: str = Field(max_length=300)
    credentials: tuple[str, ...] = ()


class LiveProvider(Protocol):
    """A provider's real implementation. Only the gateway calls it."""

    id: str
    credential_env: tuple[str, ...]
    free_without_credentials: bool

    async def call(self, operation: str, params: dict[str, Any]) -> dict[str, Any]: ...


# Operations with a real effect. In live mode they fail plainly instead of showing samples.
WRITE_OPERATIONS = frozenset({"send", "archive", "create_event", "create_events", "call"})


def configured_mode(provider_id: str) -> IntegrationMode:
    specific = os.environ.get(f"AGENTOS_{provider_id.upper()}_MODE")
    value = specific or os.environ.get("AGENTOS_INTEGRATION_MODE") or "offline"
    try:
        return IntegrationMode(value.strip().lower())
    except ValueError:
        return IntegrationMode.OFFLINE


def secret(name: str) -> str | None:
    """Read a credential from the environment only. Never log the value."""
    value = os.environ.get(name, "").strip()
    return value or None


@cache
def _fixture_file(provider_id: str) -> dict[str, Any]:
    path = FIXTURES / f"{provider_id}.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("operations"), dict):
        raise ValueError(f"Fixture {path.name} must define operations")
    return data


def fixture_response(provider_id: str, operation: str, params: dict[str, Any]) -> dict[str, Any]:
    """Deterministic scripted data: the first case whose `match` keys all appear in params."""
    cases = _fixture_file(provider_id)["operations"].get(operation)
    if not cases:
        raise IntegrationFailure("no_fixture", f"No offline fixture for {provider_id}.{operation}")
    for case in cases:
        match: dict[str, Any] = case.get("match", {})
        if all(
            str(value).lower() in str(params.get(key, "")).lower() for key, value in match.items()
        ):
            response = case["response"]
            if not isinstance(response, dict):
                raise IntegrationFailure("invalid_fixture")
            return cast(dict[str, Any], json.loads(json.dumps(response)))
    raise IntegrationFailure("no_fixture", f"No matching fixture for {provider_id}.{operation}")


def _cache_key(operation: str, params: dict[str, Any]) -> str:
    return operation + ":" + json.dumps(params, sort_keys=True, separators=(",", ":"))


class IntegrationGateway:
    """Mode selection, fallback, caching and audit for one provider."""

    def __init__(
        self,
        live: LiveProvider,
        record: Callable[[IntegrationCallEvent], None] | None = None,
        *,
        mode: IntegrationMode | None = None,
        cache_ttl_seconds: float = 6 * 3600,
        clock: Callable[[], float] = time.monotonic,
        cacheable: frozenset[str] = frozenset(),
    ) -> None:
        self.live = live
        self.id = live.id
        self._last_failure: str | None = None  # why the latest live call failed
        self._mode = mode
        self._record = record
        self._ttl = cache_ttl_seconds
        self._clock = clock
        self._cache: dict[str, tuple[float, dict[str, Any]]] = {}
        # Only idempotent reads may be cached and replayed. A write such as "send" must
        # never fall back to a cached success, or a failed send could look delivered.
        self._cacheable = cacheable

    @property
    def mode(self) -> IntegrationMode:
        return self._mode or configured_mode(self.id)

    def _configured(self) -> bool:
        if self.mode == IntegrationMode.FREE and self.live.free_without_credentials:
            return True
        present = [bool(secret(name)) for name in self.live.credential_env]
        return any(present) if getattr(self.live, "credential_any", False) else all(present)

    def health(self) -> ProviderHealth:
        mode = self.mode
        names = self.live.credential_env
        if mode == IntegrationMode.OFFLINE:
            return ProviderHealth(
                provider=self.id,
                mode=mode,
                status="offline",
                detail="Scripted fixtures; no network calls.",
                credentials=names,
            )
        if not self._configured():
            missing = [name for name in names if not secret(name)]
            either = getattr(self.live, "credential_any", False)
            return ProviderHealth(
                provider=self.id,
                mode=mode,
                status="missing_credentials",
                detail=("Set one of " if either else "Set ")
                + ", ".join(missing)
                + "; using fixtures until then.",
                credentials=names,
            )
        if self._last_failure is not None:
            return ProviderHealth(
                provider=self.id,
                mode=mode,
                status="degraded",
                detail=f"The last live call failed ({self._last_failure}); "
                + "showing samples or cached results until it works again.",
                credentials=names,
            )
        return ProviderHealth(
            provider=self.id,
            mode=mode,
            status="ready",
            detail="Configured; calls go to the live provider with fixture fallback.",
            credentials=names,
        )

    async def call(
        self, operation: str, params: dict[str, Any], *, mission_id: str | None = None
    ) -> ProviderResult:
        mode = self.mode
        started = self._clock()
        if mode == IntegrationMode.OFFLINE:
            result = ProviderResult(
                data=fixture_response(self.id, operation, params),
                mode=mode,
                source="fixture",
                degraded=False,
                notice=OFFLINE_NOTICE,
            )
            self._emit(operation, result, started, mission_id)
            return result
        category: str
        if not self._configured():
            category = "missing_credentials"
        else:
            try:
                data = await self.live.call(operation, params)
            except IntegrationFailure as exc:
                category = exc.category
                self._last_failure = str(exc)
            except Exception:
                category = "unexpected"
                self._last_failure = "unexpected error"
            else:
                self._last_failure = None
                if operation in self._cacheable:
                    self._cache[_cache_key(operation, params)] = (self._clock(), data)
                result = ProviderResult(data=data, mode=mode, source="live", degraded=False)
                self._emit(operation, result, started, mission_id)
                return result
        try:
            if operation in WRITE_OPERATIONS:
                # A write that did not happen must never look done: no sample stands in for it.
                raise IntegrationFailure(
                    category, f"{self.id} refused the {operation} ({category})"
                )
            result = self._fallback(operation, params, mode, category)
        except IntegrationFailure:
            if self._record is not None:
                self._record(
                    IntegrationCallEvent(
                        timestamp=datetime.now(UTC),
                        provider=self.id,
                        operation=operation,
                        mode=mode,
                        source="live",
                        outcome="failed",
                        latency_ms=max(0, int((self._clock() - started) * 1000)),
                        error_category=category,
                        mission_id=mission_id,
                    )
                )
            raise
        self._emit(operation, result, started, mission_id, category)
        return result

    def _fallback(
        self, operation: str, params: dict[str, Any], mode: IntegrationMode, category: str
    ) -> ProviderResult:
        cached = self._cache.get(_cache_key(operation, params))
        if cached and self._clock() - cached[0] <= self._ttl:
            return ProviderResult(
                data=cached[1],
                mode=mode,
                source="cache",
                degraded=True,
                notice=f"{DEGRADED_NOTICE} ({category}); showing a cached result",
            )
        try:
            data = fixture_response(self.id, operation, params)
        except IntegrationFailure:
            raise IntegrationFailure(category, f"{self.id} unavailable ({category})") from None
        return ProviderResult(
            data=data,
            mode=mode,
            source="fixture",
            degraded=True,
            notice=f"{DEGRADED_NOTICE} ({category}); showing scripted fixture data",
        )

    def _emit(
        self,
        operation: str,
        result: ProviderResult,
        started: float,
        mission_id: str | None,
        category: str | None = None,
    ) -> None:
        if self._record is None:
            return
        self._record(
            IntegrationCallEvent(
                timestamp=datetime.now(UTC),
                provider=self.id,
                operation=operation,
                mode=result.mode,
                source=result.source,
                outcome="degraded" if result.degraded else "ok",
                latency_ms=max(0, int((self._clock() - started) * 1000)),
                error_category=category,
                mission_id=mission_id,
            )
        )
