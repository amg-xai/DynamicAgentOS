import threading
from pathlib import Path

import pytest

from agentos.adapters.dynamic_tools import DynamicTools
from agentos.adapters.sites import load_sites
from agentos.services import grocery_planner
from agentos.services.background_watcher import BackgroundWatcherService


def test_custom_watcher_commands_disabled_by_default() -> None:
    service = BackgroundWatcherService.__new__(BackgroundWatcherService)
    service._watchers = {}
    service._lock = threading.Lock()
    with pytest.raises(PermissionError):
        service.add_watcher(name="x", command="rm -rf /")
    assert service.add_watcher(name="git", command="git status -s")


def test_grocery_chat_hands_off_search_links_and_never_drives_a_browser(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The chat grocery tool works out ingredients and gives a search link on the store for
    each; it has no code that opens a browser or fills a cart (store terms forbid robots)."""
    registry = load_sites(Path(__file__).resolve().parents[2] / "packages" / "sites.json")
    monkeypatch.setattr("agentos.domain.sites._ACTIVE", registry)
    monkeypatch.setattr(
        grocery_planner.GroceryPlannerService,
        "extract_main_ingredients_via_groq",
        classmethod(lambda cls, dishes: cls._extract_main_ingredients_fallback(dishes)),
    )
    assert not hasattr(grocery_planner.GroceryPlannerService, "launch_blinkit_and_add_cart")
    assert "playwright" not in Path(grocery_planner.__file__).read_text(encoding="utf-8")

    tools = DynamicTools.__new__(DynamicTools)
    result = tools.plan_meal_groceries("poha", "dal rice", "roti")
    assert result["status"] == "success" and result["handoffs"]
    for link in result["handoffs"]:
        assert link["site"] == "blinkit"
        assert link["url"].startswith("https://blinkit.com/s/?q=")
    assert "Nothing was added to a cart or bought" in result["summary"]
    zepto = tools.plan_meal_groceries("poha", "dal rice", "roti", site="zepto")
    assert all(h["url"].startswith("https://www.zepto.com/") for h in zepto["handoffs"])
    unknown = tools.plan_meal_groceries("poha", "dal rice", "roti", site="evil.example")
    assert all(h["site"] == "blinkit" for h in unknown["handoffs"])  # only registry sites
    names = {t["function"]["name"] for t in tools.get_tool_definitions("grocery_chef")}
    assert "plan_meal_groceries" in names and not any("order" in n for n in names)
