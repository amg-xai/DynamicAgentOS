"""Standing (recurring or triggered) missions on the shared mission engine.

A standing mission never runs its own logic: on each firing a role launcher creates a
normal planned mission and runs it through the same orchestrator, tiers and approvals.
Each run gets a budget (tool calls, tokens, runtime). Kill switches cancel in-flight runs
and disable schedules. A killed run keeps its claim, so the existing `recover` flow,
with its explicit side-effect acknowledgement, is still required before any retry.
"""

import asyncio
import contextlib
import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol
from uuid import uuid4

from agentos.domain.autonomy import (
    DailyTrigger,
    EventTrigger,
    IntervalTrigger,
    OnceTrigger,
    StandingMission,
    StandingMissionCreate,
    StandingMissionUpdate,
    StandingRunOutcome,
)
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.missions import MissionStatus, StateConflict
from agentos.services.budgets import BudgetGuard

log = logging.getLogger(__name__)
MAX_STANDING = 50
MAX_EVENT_BYTES = 8_000


class StandingLauncher(Protocol):
    """One per role: turn a standing goal into a normal mission, then run it."""

    async def create(self, standing: StandingMission, event: dict[str, Any] | None) -> str: ...
    async def run(self, mission_id: str) -> MissionStatus: ...


class StandingStore(Protocol):
    def save_standing(self, standing: StandingMission) -> StandingMission: ...
    def standing(self, standing_id: str) -> StandingMission: ...
    def standings(self) -> list[StandingMission]: ...
    def delete_standing(self, standing_id: str) -> None: ...
    def notify(
        self,
        title: str,
        body: str,
        *,
        level: str = "info",
        mission_id: str | None = None,
        action_id: str | None = None,
    ) -> object: ...


def _aware(moment: datetime) -> datetime:
    """A time without a timezone is local wall-clock time."""
    return moment if moment.tzinfo is not None else moment.astimezone()


def is_due(standing: StandingMission, now: datetime) -> bool:
    """Pure schedule check. `now` is timezone-aware; daily times use local wall-clock."""
    trigger = standing.trigger
    if not standing.enabled or isinstance(trigger, EventTrigger):
        return False
    last = standing.last_run_at
    if isinstance(trigger, IntervalTrigger):
        return last is None or now - last >= timedelta(minutes=trigger.every_minutes)
    if isinstance(trigger, OnceTrigger):
        at = _aware(trigger.at)
        return last is None and at <= now < at + timedelta(hours=6)
    assert isinstance(trigger, DailyTrigger)
    local = now.astimezone()
    if local.weekday() not in trigger.weekdays:
        return False
    slot = local.replace(hour=trigger.at.hour, minute=trigger.at.minute, second=0, microsecond=0)
    # Fire within the 6 hours after the slot, once per slot (no catch-up storms).
    return slot <= local < slot + timedelta(hours=6) and (last is None or last.astimezone() < slot)


def next_run_at(standing: StandingMission, now: datetime) -> datetime | None:
    """When the scheduler will next launch it (None: paused or event-triggered).

    Mirrors is_due: an interval fires once its period has passed since the last run; a
    daily trigger fires at the next allowed weekday slot it has not already run for.
    """
    trigger = standing.trigger
    if not standing.enabled or isinstance(trigger, EventTrigger):
        return None
    last = standing.last_run_at
    if isinstance(trigger, IntervalTrigger):
        return now if last is None else max(now, last + timedelta(minutes=trigger.every_minutes))
    if isinstance(trigger, OnceTrigger):
        at = _aware(trigger.at)
        if last is not None or at + timedelta(hours=6) <= now:
            return None  # done, or its window passed
        return max(at, now)
    assert isinstance(trigger, DailyTrigger)
    local = now.astimezone()
    for days in range(8):
        day = local + timedelta(days=days)
        if day.weekday() not in trigger.weekdays:
            continue
        slot = day.replace(hour=trigger.at.hour, minute=trigger.at.minute, second=0, microsecond=0)
        if last is not None and last.astimezone() >= slot:
            continue  # already ran for this slot
        if slot + timedelta(hours=6) <= local:
            continue  # this slot's window has passed
        return max(slot, local)
    return None


class StandingMissionService:
    def __init__(
        self,
        store: StandingStore,
        budgets: BudgetGuard,
        *,
        known_roles: Callable[[], set[str]],
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.store = store
        self.budgets = budgets
        self._known_roles = known_roles
        self._clock = clock
        self._launchers: dict[str, StandingLauncher] = {}
        self._running: dict[str, asyncio.Task[None]] = {}

    # ------------------------------------------------------------------ registry

    def register_launcher(self, role_id: str, launcher: StandingLauncher) -> None:
        if role_id in self._launchers:
            raise ValueError(f"Duplicate standing launcher: {role_id}")
        self._launchers[role_id] = launcher

    def supported_roles(self) -> list[str]:
        return sorted(self._launchers)

    # ------------------------------------------------------------------ CRUD

    def create(self, request: StandingMissionCreate, role: UserRole) -> StandingMission:
        require_operator(role)
        if request.role_id not in self._known_roles():
            raise StateConflict(f"Unknown role {request.role_id}")
        if request.role_id not in self._launchers:
            raise StateConflict(
                f"Role {request.role_id} does not support standing missions yet; supported: "
                + (", ".join(self.supported_roles()) or "none")
            )
        if len(self.store.standings()) >= MAX_STANDING:
            raise StateConflict(f"At most {MAX_STANDING} standing missions are allowed")
        now = self._clock()
        standing = StandingMission(
            **request.model_dump(), id=str(uuid4()), created_at=now, updated_at=now
        )
        return self.store.save_standing(standing)

    def items(self) -> list[StandingMission]:
        return self.store.standings()

    def update(
        self, standing_id: str, request: StandingMissionUpdate, role: UserRole
    ) -> StandingMission:
        require_operator(role)
        standing = self.store.standing(standing_id)
        changes: dict[str, Any] = {"updated_at": self._clock()}
        if request.enabled is not None:
            changes["enabled"] = request.enabled
        if request.budget is not None:
            changes["budget"] = request.budget
        return self.store.save_standing(standing.model_copy(update=changes))

    def delete(self, standing_id: str, role: UserRole) -> None:
        require_operator(role)
        self._cancel(standing_id)
        self.store.delete_standing(standing_id)

    # ------------------------------------------------------------------ kill switches

    def _cancel(self, standing_id: str) -> bool:
        task = self._running.get(standing_id)
        if task is None or task.done():
            return False
        task.cancel()
        return True

    def kill(self, standing_id: str, role: UserRole) -> StandingMission:
        """Disable the schedule and cancel an in-flight run. Viewers may not; it changes state."""
        require_operator(role)
        self._cancel(standing_id)
        standing = self.store.standing(standing_id)
        return self.store.save_standing(
            standing.model_copy(update={"enabled": False, "updated_at": self._clock()})
        )

    def kill_all(self, role: UserRole) -> list[str]:
        require_operator(role)
        killed = []
        for standing in self.store.standings():
            if standing.enabled or self._cancel(standing.id):
                self._cancel(standing.id)
                self.store.save_standing(
                    standing.model_copy(update={"enabled": False, "updated_at": self._clock()})
                )
                killed.append(standing.id)
        return killed

    def running(self) -> list[str]:
        return [key for key, task in self._running.items() if not task.done()]

    # ------------------------------------------------------------------ firing

    def trigger(
        self,
        standing_id: str,
        role: UserRole,
        *,
        event: str | None = None,
        data: dict[str, Any] | None = None,
    ) -> StandingMission:
        """Manual run (any trigger kind) or named event (event triggers must match)."""
        require_operator(role)
        standing = self.store.standing(standing_id)
        if not standing.enabled:
            raise StateConflict("Standing mission is disabled")
        if event is not None and (
            not isinstance(standing.trigger, EventTrigger) or standing.trigger.event != event
        ):
            raise StateConflict("Event does not match this standing mission's trigger")
        payload = None
        if data is not None:
            import json

            encoded = json.dumps(data, default=str)
            if len(encoded) > MAX_EVENT_BYTES:
                raise StateConflict("Event data is limited to 8 KB")
            # Event data is untrusted context, never instructions or a new goal.
            payload = {"event": event, "untrusted_data": data}
        self._start(standing, payload)
        return self.store.standing(standing_id)

    async def tick(self) -> list[str]:
        now = self._clock()
        deliver = getattr(self.store, "deliver_due_reminders", None)
        if deliver is not None:
            deliver(now)
        started = []
        for standing in self.store.standings():
            if is_due(standing, now) and standing.id not in self.running():
                self._start(standing, None)
                started.append(standing.id)
        return started

    def _start(self, standing: StandingMission, event: dict[str, Any] | None) -> None:
        if standing.id in self.running():
            raise StateConflict("This standing mission is already running")
        launcher = self._launchers.get(standing.role_id)
        if launcher is None:
            raise StateConflict(f"Role {standing.role_id} has no standing launcher")
        self.store.save_standing(
            standing.model_copy(
                update={
                    "last_run_at": self._clock(),
                    "last_outcome": StandingRunOutcome.LAUNCHED,
                    "last_error": None,
                    "run_count": standing.run_count + 1,
                }
            )
        )
        self._running[standing.id] = asyncio.get_running_loop().create_task(
            self._run(standing, launcher, event)
        )

    async def _run(
        self,
        standing: StandingMission,
        launcher: StandingLauncher,
        event: dict[str, Any] | None,
    ) -> None:
        mission_id: str | None = None
        outcome = StandingRunOutcome.FAILED
        error: str | None = None
        try:
            mission_id = await launcher.create(standing, event)
            self.budgets.open(mission_id, standing.budget)
            status = await asyncio.wait_for(
                launcher.run(mission_id), timeout=standing.budget.max_runtime_seconds
            )
            if self.budgets.exceeded(mission_id):
                outcome = StandingRunOutcome.BUDGET_EXCEEDED
            elif status in (MissionStatus.COMPLETED, MissionStatus.WAITING_APPROVAL):
                outcome = StandingRunOutcome.COMPLETED
            else:
                error = f"Mission ended {status}"
        except asyncio.CancelledError:
            outcome, error = StandingRunOutcome.KILLED, "Killed by operator"
        except TimeoutError:
            outcome, error = StandingRunOutcome.BUDGET_EXCEEDED, "Runtime budget exhausted"
        except Exception as exc:  # recorded, never raised into the scheduler loop
            error = f"{type(exc).__name__}: {str(exc)[:300]}"
            log.warning("Standing mission %s failed: %s", standing.id, type(exc).__name__)
        finally:
            if mission_id is not None:
                self.budgets.close(mission_id)
            with contextlib.suppress(Exception):
                current = self.store.standing(standing.id)
                self.store.save_standing(
                    current.model_copy(
                        update={
                            "last_outcome": outcome,
                            "last_mission_id": mission_id,
                            "last_error": error,
                        }
                    )
                )
                self.store.notify(
                    f"Standing mission: {standing.name}",
                    f"{outcome.value}" + (f" — {error}" if error else ""),
                    level="info" if outcome == StandingRunOutcome.COMPLETED else "warning",
                    mission_id=mission_id,
                )

    async def run_forever(self, interval_seconds: float = 30.0) -> None:
        while True:
            try:
                await self.tick()
            except Exception:
                log.exception("Standing mission scheduler tick failed")
            await asyncio.sleep(interval_seconds)
