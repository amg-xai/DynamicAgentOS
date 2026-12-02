"""A provider 429 with a short Retry-After is waited out and resent; nothing else is."""

import asyncio
import json
from pathlib import Path

import httpx

from agentos.adapters.manifests import load_registry
from agentos.adapters.provider import (
    GroqExecutor,
    ModelSettings,
    ProviderRateLimitFailure,
    retry_after_seconds,
)

REGISTRY = load_registry(Path(__file__).resolve().parents[2] / "packages")
AGENT = next(
    a for a in REGISTRY.role_agents("student") if a.capability == "student_plan"
).model_copy(update={"output_schema": {"type": "object"}})
PLAN = {"rationale": "r", "constraints": [], "tasks": []}


def run(replies: list[httpx.Response]) -> tuple[int, object]:
    calls = 0

    def handle(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return replies[min(calls, len(replies)) - 1]

    settings = ModelSettings(
        provider="groq", model="openai/gpt-oss-120b", base_url="https://api.groq.com/openai/v1"
    )
    executor = GroqExecutor(settings, transport=httpx.MockTransport(handle))
    result: object
    try:
        result = asyncio.run(executor.generate(AGENT, {"goal": "g"}))
    except ProviderRateLimitFailure as failure:
        result = failure
    return calls, result


def ok() -> httpx.Response:
    text = json.dumps(PLAN)
    return httpx.Response(
        200,
        json={
            "status": "completed",
            "output": [{"type": "message", "content": [{"type": "output_text", "text": text}]}],
        },
    )


def limited(retry_after: str | None) -> httpx.Response:
    headers = {"retry-after": retry_after} if retry_after is not None else {}
    return httpx.Response(429, headers=headers, json={"error": {"message": "TPM"}})


def test_short_retry_after_is_waited_out_and_resent() -> None:
    calls, result = run([limited("0"), limited("0"), ok()])
    assert calls == 3 and result == PLAN


def test_gives_up_after_bounded_retries() -> None:
    calls, result = run([limited("0")])
    assert calls == 3 and isinstance(result, ProviderRateLimitFailure)


def test_no_retry_without_a_usable_retry_after() -> None:
    for header in (None, "soon", "600"):
        calls, result = run([limited(header), ok()])
        assert calls == 1 and isinstance(result, ProviderRateLimitFailure)
    assert retry_after_seconds("10.5") == 10.5 and retry_after_seconds("-1") is None


def test_cloud_executors_build_patches_from_edits() -> None:
    # Hand-written cloud diffs were rejected by git; edits are turned into a diff in code.
    from agentos.adapters.ollama import OllamaExecutor
    from agentos.adapters.provider import OpenRouterExecutor, ResponsesExecutor

    for executor in (ResponsesExecutor, OpenRouterExecutor, GroqExecutor, OllamaExecutor):
        assert executor.prefers_edits is True
