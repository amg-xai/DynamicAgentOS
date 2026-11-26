import threading

import pytest

from agentos.adapters.dynamic_tools import DynamicTools
from agentos.services import grocery_planner
from agentos.services.background_watcher import BackgroundWatcherService


def test_custom_watcher_commands_disabled_by_default() -> None:
    service = BackgroundWatcherService.__new__(BackgroundWatcherService)
    service._watchers = {}
    service._lock = threading.Lock()
    with pytest.raises(PermissionError):
        service.add_watcher(name="x", command="rm -rf /")
    assert service.add_watcher(name="git", command="git status -s")


def test_grocery_cart_automation_refused_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(*args: object, **kwargs: object) -> None:
        raise AssertionError("browser automation must not start")

    monkeypatch.setattr(grocery_planner.GroceryPlannerService, "launch_blinkit_and_add_cart", boom)
    monkeypatch.setattr(
        grocery_planner.GroceryPlannerService,
        "extract_main_ingredients_via_groq",
        classmethod(lambda cls, dishes: cls._extract_main_ingredients_fallback(dishes)),
    )
    result = DynamicTools.__new__(DynamicTools).plan_and_order_blinkit_groceries(
        "poha", "dal rice", "roti", open_browser=True
    )
    assert result["blinkit_automation"]["status"] == "refused"
    assert "Nothing was purchased" in result["summary"]
