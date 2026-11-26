"""Per-mission budgets for autonomous (standing) runs. In-process and fail-closed."""

import threading

from agentos.domain.autonomy import Budget, BudgetUsage
from agentos.domain.governance import PermissionDenied


class BudgetExceeded(PermissionDenied):
    """A mission used its tool-call or token allowance."""


class BudgetGuard:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._budgets: dict[str, Budget] = {}
        self._usage: dict[str, BudgetUsage] = {}
        self._exceeded: set[str] = set()

    def open(self, mission_id: str, budget: Budget) -> None:
        with self._lock:
            self._budgets[mission_id] = budget
            self._usage[mission_id] = BudgetUsage()
            self._exceeded.discard(mission_id)

    def close(self, mission_id: str) -> BudgetUsage | None:
        with self._lock:
            self._budgets.pop(mission_id, None)
            return self._usage.pop(mission_id, None)

    def usage(self, mission_id: str) -> BudgetUsage | None:
        with self._lock:
            return self._usage.get(mission_id)

    def exceeded(self, mission_id: str) -> bool:
        with self._lock:
            return mission_id in self._exceeded

    def charge_tool_call(self, mission_id: str) -> None:
        """Missions without an open budget (interactive runs) are not limited here."""
        with self._lock:
            budget = self._budgets.get(mission_id)
            if budget is None:
                return
            usage = self._usage[mission_id]
            if usage.tool_calls + 1 > budget.max_tool_calls:
                self._exceeded.add(mission_id)
                raise BudgetExceeded("Standing mission tool-call budget exhausted")
            self._usage[mission_id] = usage.model_copy(update={"tool_calls": usage.tool_calls + 1})

    def charge_tokens(self, mission_id: str, tokens: int) -> None:
        """Called where a provider reports token usage; unreported usage is not counted."""
        with self._lock:
            budget = self._budgets.get(mission_id)
            if budget is None or tokens <= 0:
                return
            usage = self._usage[mission_id]
            total = usage.tokens + tokens
            self._usage[mission_id] = usage.model_copy(update={"tokens": total})
            if total > budget.max_tokens:
                self._exceeded.add(mission_id)
                raise BudgetExceeded("Standing mission token budget exhausted")
