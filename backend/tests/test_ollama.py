"""Local Ollama adapter: decoding hints for small models never loosen validation."""

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from agentos.adapters.manifests import load_registry
from agentos.adapters.ollama import OUTPUT_RULES, PLAN_RULES, OllamaExecutor, decoding_schema
from agentos.adapters.provider import ModelSettings, ProviderFailure

REPO = Path(__file__).resolve().parents[2]
REGISTRY = load_registry(REPO / "packages")
PLANNERS = (
    "developer_planner",
    "creator_planner",
    "creator_thumbnail_planner",
    "student_planner",
    "student_source_planner",
)


def executor(reply: Any, seen: list[dict[str, Any]]) -> OllamaExecutor:
    digest = "a" * 64

    def handle(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/api/status":
            return httpx.Response(200, json={"cloud": {"disabled": True}})
        if path == "/api/tags":
            return httpx.Response(
                200, json={"models": [{"name": "qwen3:8b", "size": 1, "digest": digest}]}
            )
        if path == "/api/show":
            return httpx.Response(
                200, json={"capabilities": ["completion"], "model_info": {"x": 1}}
            )
        seen.append(json.loads(request.content))
        content = reply if isinstance(reply, str) else json.dumps(reply)
        return httpx.Response(
            200,
            json={
                "model": "qwen3:8b",
                "done": True,
                "done_reason": "stop",
                "message": {"role": "assistant", "content": content},
            },
        )

    settings = ModelSettings(provider="ollama", model="qwen3:8b", base_url="http://127.0.0.1:11434")
    return OllamaExecutor(settings, transport=httpx.MockTransport(handle))


@pytest.mark.parametrize("planner", PLANNERS)
def test_plans_put_rationale_last_and_explain_bindings(planner: str) -> None:
    agent = REGISTRY.agent(planner)
    body = executor({}, []).request_body(agent, {"goal": "g"}, 512)
    assert list(body["format"]["properties"])[-1] == "rationale"
    assert set(body["format"]["properties"]) == set(agent.output_schema["properties"])
    system = body["messages"][0]["content"]
    assert system.startswith(agent.instructions)
    assert OUTPUT_RULES in system and PLAN_RULES in system
    assert body["think"] is False and body["keep_alive"] == 0


def test_non_plans_get_output_rules_only() -> None:
    agent = REGISTRY.agent("student_notes")
    system = executor({}, []).request_body(agent, {"goal": "g"}, 512)["messages"][0]["content"]
    assert OUTPUT_RULES in system and PLAN_RULES not in system


def test_decoding_schema_reorders_nested_objects_without_changing_them() -> None:
    schema = {
        "type": "object",
        "properties": {"rationale": {"type": "string"}, "tasks": {"type": "array"}},
        "$defs": {"X": {"properties": {"rationale": {}, "a": {}}}},
    }
    out = decoding_schema(schema)
    assert list(out["properties"]) == ["tasks", "rationale"]
    assert list(out["$defs"]["X"]["properties"]) == ["a", "rationale"]
    assert list(schema["properties"]) == ["rationale", "tasks"]  # registered schema untouched


def test_results_are_still_validated_against_the_registered_schema() -> None:
    notes = REGISTRY.agent("student_notes")
    seen: list[dict[str, Any]] = []
    run = lambda reply, log: asyncio.run(executor(reply, log).generate(notes, {"goal": "g"}))  # noqa: E731
    assert run({"notes": "A stack is LIFO."}, seen) == {"notes": "A stack is LIFO."}
    assert OUTPUT_RULES in seen[0]["messages"][0]["content"]
    with pytest.raises(ProviderFailure):
        run({"notes": "x", "extra": 1}, [])  # not in the registered schema
    with pytest.raises(ProviderFailure):
        run('{"notes": "unterminated', [])  # truncated output


def test_repetition_penalty_only_for_long_prose_outputs() -> None:
    from pathlib import Path

    from agentos.adapters.manifests import load_registry
    from agentos.adapters.ollama import is_prose

    root = Path(__file__).resolve().parents[2] / "packages"
    prose = {a.id for a in load_registry(root).agents() if is_prose(a.output_schema)}
    # Notes, outline and script loop under greedy decoding; planners, code edits and
    # source-quoting agents must repeat text exactly, so they never get the penalty.
    assert prose == {"student_notes", "creator_outline", "creator_script"}


def test_openrouter_uses_only_its_own_key(monkeypatch: pytest.MonkeyPatch) -> None:
    from agentos.adapters.ollama import create_model_executor
    from agentos.adapters.provider import ModelSettings, OpenRouterExecutor

    monkeypatch.setenv("AGENTOS_MODEL", "openai/gpt-4.1-mini")
    monkeypatch.setenv("AGENTOS_MODEL_PROVIDER", "openrouter")
    monkeypatch.setenv("AGENTOS_MODEL_KEY", "other-provider-key")
    assert ModelSettings.from_environment() is None  # no OpenRouter key: never borrow another
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-test")
    settings = ModelSettings.from_environment()
    assert settings is not None and settings.base_url == "https://openrouter.ai/api/v1"
    assert settings.api_key is not None and settings.api_key.get_secret_value() == "sk-or-test"
    assert isinstance(create_model_executor(settings), OpenRouterExecutor)


def test_every_provider_has_an_executor(monkeypatch: pytest.MonkeyPatch) -> None:
    from agentos.adapters.ollama import create_model_executor
    from agentos.adapters.provider import ModelSettings

    monkeypatch.setenv("AGENTOS_MODEL", "openai/gpt-oss-120b")
    monkeypatch.setenv("AGENTOS_MODEL_PROVIDER", "groq")
    monkeypatch.setenv("AGENTOS_MODEL_KEY", "gsk-test")
    settings = ModelSettings.from_environment()
    assert settings is not None and settings.provider == "groq"
    assert create_model_executor(settings).provider_name == "groq"  # no startup crash
