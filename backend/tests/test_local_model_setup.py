"""`agentos local-model` provisioning and the site chat keeping Groq beside a local model."""

from pathlib import Path

import pytest

from agentos.adapters.groq_adapter import DEFAULT_GROQ_MODEL, GroqAgentEngine
from agentos.adapters.live_limits import LiveRequestLedger, LiveRequestPolicy
from agentos.cli import provision_local_model


def test_provisioning_writes_a_valid_pair_and_keeps_the_old_one(tmp_path: Path) -> None:
    policy_path, ledger_path = provision_local_model(
        tmp_path, "qwen3:8b", "http://127.0.0.1:11434", 30
    )
    policy = LiveRequestPolicy.model_validate_json(policy_path.read_bytes())
    policy.check("http://127.0.0.1:11434", "qwen3:8b")
    LiveRequestLedger(ledger_path, policy).validate()
    assert policy.max_requests == 26
    provision_local_model(tmp_path, "qwen3:8b", "http://127.0.0.1:11434", 30)
    kept = sorted(p.name for p in policy_path.parent.iterdir())
    assert kept.count("policy.json") == 1 and len([k for k in kept if k.startswith("policy-")]) == 1
    assert len([k for k in kept if k.startswith("ledger-")]) == 1


def test_site_chat_keeps_its_groq_model_beside_a_local_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AGENTOS_MODEL_PROVIDER", "ollama")
    monkeypatch.setenv("AGENTOS_MODEL", "qwen3:8b")
    monkeypatch.delenv("AGENTOS_GROQ_MODEL", raising=False)
    assert GroqAgentEngine(api_key="k").model == DEFAULT_GROQ_MODEL
    monkeypatch.setenv("AGENTOS_GROQ_MODEL", "llama-3.3-70b-versatile")
    assert GroqAgentEngine(api_key="k").model == "llama-3.3-70b-versatile"
    monkeypatch.setenv("AGENTOS_MODEL_PROVIDER", "groq")
    monkeypatch.delenv("AGENTOS_GROQ_MODEL")
    monkeypatch.setenv("AGENTOS_MODEL", "openai/gpt-oss-20b")
    assert GroqAgentEngine(api_key="k").model == "openai/gpt-oss-20b"


def test_cloud_model_policy_matches_env_and_needs_your_spend_statement(tmp_path: Path) -> None:
    from agentos.adapters.live_limits import LiveRequestPolicy
    from agentos.cli import cloud_model_target, provision_cloud_model

    env = {"AGENTOS_MODEL_PROVIDER": "openrouter", "AGENTOS_MODEL": "anthropic/claude-x"}
    assert cloud_model_target(None, env) == ("anthropic/claude-x", "https://openrouter.ai/api/v1")
    with pytest.raises(ValueError):  # a policy for another model would never match
        cloud_model_target("openai/gpt-4.1-mini", env)
    with pytest.raises(ValueError):  # not set up for a cloud provider yet
        cloud_model_target(None, {"AGENTOS_MODEL": "qwen3:8b", "AGENTOS_MODEL_PROVIDER": "ollama"})
    # Groq: its own default endpoint, the one ModelSettings will call.
    groq = {"AGENTOS_MODEL_PROVIDER": "groq", "AGENTOS_MODEL": "openai/gpt-oss-120b"}
    assert cloud_model_target(None, groq) == (
        "openai/gpt-oss-120b",
        "https://api.groq.com/openai/v1",
    )
    os_env = {
        **groq,
        "AGENTOS_MODEL_KEY": "gsk_test",
        "AGENTOS_LIVE_REQUEST_POLICY": "p.json",
        "AGENTOS_LIVE_REQUEST_LEDGER": "l.sqlite",
    }
    with pytest.MonkeyPatch.context() as patch:
        for name in ("AGENTOS_MODEL_URL", "OPENROUTER_API_KEY", "GROQ_API_KEY"):
            patch.delenv(name, raising=False)
        for name, value in os_env.items():
            patch.setenv(name, value)
        from agentos.adapters.provider import ModelSettings

        settings = ModelSettings.from_environment()
    assert settings is not None and settings.provider == "groq"
    assert (settings.model, settings.base_url) == cloud_model_target(None, groq)
    with pytest.raises(ValueError):  # spending control is never assumed
        provision_cloud_model(
            tmp_path, "anthropic/claude-x", "https://openrouter.ai/api/v1", 30, " "
        )
    policy_path, _ = provision_cloud_model(
        tmp_path, "anthropic/claude-x", "https://openrouter.ai/api/v1", 30, "key limit $5"
    )
    policy = LiveRequestPolicy.model_validate_json(policy_path.read_bytes())
    policy.check("https://openrouter.ai/api/v1", "anthropic/claude-x")
    assert policy.spend_control_reference.startswith("key limit $5 (confirmed by the user)")
