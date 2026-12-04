"""A failed model call says why on the task, without exposing provider text or secrets."""

from agentos.adapters.provider import ProviderFailure, ProviderRateLimitFailure
from agentos.services.orchestration import model_failure_text


def test_model_failures_say_why() -> None:
    cut = model_failure_text(ProviderFailure("Provider response was incomplete"))
    assert cut == "Model call failed: the model's reply was cut off at its length limit"
    limited = model_failure_text(ProviderRateLimitFailure("Provider rate limit reached", 30))
    assert limited is not None and "per-minute limit" in limited
    assert model_failure_text(ProviderFailure("Provider request failed")) == (
        "Model call failed (Provider request failed)"
    )
    assert model_failure_text(ValueError("secret stuff")) is None
