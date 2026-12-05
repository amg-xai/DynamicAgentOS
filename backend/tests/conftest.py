"""Shared fixtures. Tests never touch the user's .agentos data or the network."""

import os
import shutil
from collections.abc import Iterator
from pathlib import Path

import pytest

# This adapter loads the developer's .env when first imported. Import it now, before any test,
# so the variables it adds are there for _isolated_env to clear, not added mid-test.
import agentos.adapters.groq_adapter  # noqa: F401

REPO = Path(__file__).resolve().parents[2]


SECRET_PREFIXES = (
    "GOOGLE_",
    "TAVILY_",
    "TELEGRAM_",
    "GROQ_",
    "FIRECRAWL_",
    "SERPAPI_",
    "AMADEUS_",
    "OPENROUTER_",
    "ELEVENLABS_",
)


@pytest.fixture(autouse=True)
def _isolated_env(monkeypatch: pytest.MonkeyPatch) -> None:
    # Sign-in is tested on its own (tests/test_login.py); other tests talk to the API directly.
    monkeypatch.setenv("AGENTOS_LOGIN", "0")
    # Some legacy modules call load_dotenv() on import; tests must never see a developer's
    # real credentials or live integration modes (opt-in live tests set them explicitly).
    live_test = os.environ.get("AGENTOS_LIVE_GOOGLE_TEST") == "1"
    for name in list(os.environ):
        if (name.startswith("AGENTOS_") and name.endswith("_MODE")) or (
            name.startswith(SECRET_PREFIXES) and not (live_test and name.startswith("GOOGLE_"))
        ):
            if live_test and name in ("AGENTOS_GMAIL_MODE", "AGENTOS_GOOGLE_CALENDAR_MODE"):
                continue
            monkeypatch.delenv(name, raising=False)
    for name in (
        "AGENTOS_ALLOW_LIVE_MODELS",
        "AGENTOS_ALLOW_LOCAL_MODELS",
        "AGENTOS_INTEGRATION_MODE",
        "AGENTOS_USER_ROLE",
        "AGENTOS_ENABLE_SHELL_WATCHERS",
        "AGENTOS_ENABLE_BROWSER_AUTOMATION",
        # Never post a test's events to a real webhook, or use the developer's local model.
        "AGENTOS_EVENTS_WEBHOOK_URL",
        "AGENTOS_EVENTS_WEBHOOK_SECRET",
        "AGENTOS_MODEL",
        "AGENTOS_MODEL_PROVIDER",
        "AGENTOS_MODEL_URL",
        "AGENTOS_MODEL_KEY",
        "AGENTOS_LIVE_REQUEST_POLICY",
        "AGENTOS_LIVE_REQUEST_LEDGER",
        "AGENTOS_GROQ_MODEL",
        # A developer's server-mode settings (public address, sign-in) stay out of tests.
        "AGENTOS_PUBLIC_ORIGIN",
        "RENDER_EXTERNAL_URL",
        "AGENTOS_ADMIN_PASSWORD",
        "AGENTOS_OWNER_EMAIL",
        "AGENTOS_GOOGLE_LOGIN_ON_SERVER",
        "AGENTOS_LOGIN_GOOGLE_CLIENT_ID",
        "AGENTOS_LOGIN_GOOGLE_CLIENT_SECRET",
    ):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def demo_root(tmp_path: Path) -> Iterator[Path]:
    """A throwaway copy of the pieces offline demo mode reads."""
    root = tmp_path / "repo"
    shutil.copytree(REPO / "packages", root / "packages")
    shutil.copytree(REPO / "samples", root / "samples")
    (root / "frontend" / "dist").mkdir(parents=True)
    (root / "frontend" / "dist" / "index.html").write_text("<!doctype html>", encoding="utf-8")
    yield root


@pytest.fixture
def packages() -> Path:
    return REPO / "packages"
