"""Shared fixtures. Tests never touch the user's .agentos data or the network."""

import shutil
from collections.abc import Iterator
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture(autouse=True)
def _isolated_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        "AGENTOS_ALLOW_LIVE_MODELS",
        "AGENTOS_ALLOW_LOCAL_MODELS",
        "AGENTOS_INTEGRATION_MODE",
        "AGENTOS_USER_ROLE",
        "AGENTOS_ENABLE_SHELL_WATCHERS",
        "AGENTOS_ENABLE_BROWSER_AUTOMATION",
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
