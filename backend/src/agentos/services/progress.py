"""Mission progress and honest time estimates, derived from the event log.

Durations come from `task_state_changed` timestamps: RUNNING -> COMPLETED (or -> WAITING_APPROVAL,
where the machine work ends and a human wait begins). Estimates are the median duration of
earlier tasks with the same capability and provider mode; without samples they fall back
to the capability in any mode, then to conservative defaults. Confidence comes from the
sample count. Time waiting for a human is never estimated: work that can only start after
an approval is reported separately ("after your approval"), not folded into the ETA.
"""

import statistics
from collections.abc import Callable, Iterable, Mapping
from datetime import UTC, datetime, timedelta
from typing import Literal

from pydantic import Field

from agentos.domain.base import Definition
from agentos.domain.missions import Mission, MissionEvent, MissionStatus, TaskStatus

Confidence = Literal["low", "medium", "high"]
MODE_RANK = {"local": 0, "offline": 1, "free": 2, "live": 3}
DEFAULT_TOOL_SECONDS = 30.0  # conservative: a live tool call with retries
DEFAULT_LOCAL_SECONDS = 5.0
MEDIUM_SAMPLES = 3
HIGH_SAMPLES = 8


class TaskProgress(Definition):
    id: str
    title: str
    agent_id: str
    capability: str | None
    status: TaskStatus
    started_at: datetime | None
    finished_at: datetime | None
    elapsed_seconds: float | None
    estimated_seconds: float
    low_seconds: float
    high_seconds: float
    samples: int
    predicted_start_seconds: float | None  # from now; None when done or after your approval
    predicted_end_seconds: float | None
    waiting_for_you: bool
    after_approval: bool  # cannot start until you approve an earlier step
    overdue: bool  # running longer than its high estimate


class MissionProgress(Definition):
    mission_id: str
    status: MissionStatus
    computed_at: datetime
    percent: int = Field(ge=0, le=100)
    eta_seconds: float | None  # machine work left before the mission finishes or needs you
    eta_low_seconds: float | None
    eta_high_seconds: float | None
    eta_at: datetime | None  # only while running
    after_approval_seconds: float  # work that can only start once you approve
    waiting_for_you: tuple[str, ...]
    confidence: Confidence
    basis: str
    tasks: tuple[TaskProgress, ...]


# ---------------------------------------------------------------- history


Key = tuple[str, str]  # (capability, mode)


def run_spans(
    events: Iterable[MissionEvent],
) -> dict[str, tuple[datetime | None, datetime | None, str, TaskStatus | None]]:
    """Per task, its latest run: (started, machine-work ended, provider mode, last status)."""
    spans: dict[str, tuple[datetime | None, datetime | None, str, TaskStatus | None]] = {}
    for event in sorted(events, key=lambda e: e.sequence):
        task = event.task_id
        if task is None:
            continue
        start, end, mode, status = spans.get(task, (None, None, "local", None))
        if event.action == "task_state_changed":
            to = str(event.details.get("to", ""))
            if to == TaskStatus.RUNNING:
                start, end, mode = event.timestamp, None, "local"  # a new run of this task
            elif to in (TaskStatus.COMPLETED, TaskStatus.WAITING_APPROVAL, TaskStatus.FAILED):
                end = end or event.timestamp
            status = TaskStatus(to) if to in TaskStatus.__members__ else status
        elif event.action == "tool_started":
            used = str(event.details.get("provider_mode") or "local")
            if MODE_RANK.get(used, 0) > MODE_RANK.get(mode, 0):
                mode = used
        spans[task] = (start, end, mode, status)
    return spans


class History:
    """Completed task durations keyed by (capability, provider mode)."""

    def __init__(self) -> None:
        self.by_key: dict[Key, list[float]] = {}
        self.by_capability: dict[str, list[float]] = {}

    def add(self, capability: str, mode: str, seconds: float) -> None:
        self.by_key.setdefault((capability, mode), []).append(seconds)
        self.by_capability.setdefault(capability, []).append(seconds)

    @classmethod
    def build(
        cls,
        missions: Iterable[Mission],
        events_of: Callable[[str], list[MissionEvent]],
        capability_of: Callable[[str], str | None],
    ) -> "History":
        history = cls()
        for mission in missions:
            agents = {t.id: t.agent_id for t in mission.tasks}
            for task_id, (start, end, mode, status) in run_spans(events_of(mission.id)).items():
                if start is None or end is None or status == TaskStatus.FAILED:
                    continue
                capability = capability_of(agents.get(task_id, ""))
                if capability:
                    history.add(capability, mode, max(0.0, (end - start).total_seconds()))
        return history

    def estimate(
        self, capability: str | None, mode: str, has_tools: bool
    ) -> tuple[float, float, float, int]:
        """(median, low, high, samples). Ranges widen when samples are few."""
        samples = (
            self.by_key.get((capability or "", mode))
            or self.by_capability.get(capability or "")
            or []
        )
        if not samples:
            base = DEFAULT_TOOL_SECONDS if has_tools else DEFAULT_LOCAL_SECONDS
            return base, base * 0.5, base * 2.5, 0
        median = statistics.median(samples)
        if len(samples) >= MEDIUM_SAMPLES:
            q = statistics.quantiles(samples, n=4, method="inclusive")
            low, high = q[0], q[2]
        else:
            low, high = median * 0.5, median * 2
        return median, min(low, median), max(high, median), len(samples)


# ---------------------------------------------------------------- progress


def confidence_of(samples: Iterable[int]) -> Confidence:
    counts = list(samples)
    least = min(counts) if counts else 0
    return "high" if least >= HIGH_SAMPLES else "medium" if least >= MEDIUM_SAMPLES else "low"


def mission_progress(
    mission: Mission,
    events: list[MissionEvent],
    history: History,
    capability_of: Callable[[str], str | None],
    mode_of_agent: Callable[[str], tuple[str, bool]],
    now: datetime | None = None,
) -> MissionProgress:
    now = now or datetime.now(UTC)
    spans = run_spans(events)
    order = _topo(mission)
    tasks = {t.id: t for t in mission.tasks}
    finish: dict[str, float] = {}  # seconds from now when each task's machine work ends
    low_f: dict[str, float] = {}
    high_f: dict[str, float] = {}
    gated: dict[str, bool] = {}  # waits on an approval that has not happened
    rows: list[TaskProgress] = []
    total = done = 0.0

    for task_id in order:
        task = tasks[task_id]
        capability = capability_of(task.agent_id)
        mode, has_tools = mode_of_agent(task.agent_id)
        est, low, high, samples = history.estimate(capability, mode, has_tools)
        start, end, _, _ = spans.get(task_id, (None, None, "local", None))
        deps = [d for d in task.dependencies if d in tasks]
        gate = any(gated.get(d) or tasks[d].status == TaskStatus.WAITING_APPROVAL for d in deps)
        ready_at = max((finish.get(d, 0.0) for d in deps), default=0.0)
        ready_low = max((low_f.get(d, 0.0) for d in deps), default=0.0)
        ready_high = max((high_f.get(d, 0.0) for d in deps), default=0.0)
        elapsed = (now - start).total_seconds() if start and not end else None
        status = task.status
        predicted_start: float | None = None
        overdue = False

        if status in (TaskStatus.COMPLETED, TaskStatus.WAITING_APPROVAL, TaskStatus.CANCELLED):
            finish[task_id] = low_f[task_id] = high_f[task_id] = 0.0
            done += est
        elif status == TaskStatus.RUNNING:
            spent = elapsed or 0.0
            overdue = spent > high
            finish[task_id] = max(0.0, est - spent)
            low_f[task_id] = max(0.0, low - spent)
            high_f[task_id] = max(0.0, high - spent) if not overdue else est * 0.5
            predicted_start = 0.0
            done += min(spent, est)
        elif status == TaskStatus.FAILED or status == TaskStatus.BLOCKED:
            finish[task_id] = low_f[task_id] = high_f[task_id] = 0.0
        else:  # PENDING / READY: runs after its dependencies
            finish[task_id] = ready_at + est
            low_f[task_id] = ready_low + low
            high_f[task_id] = ready_high + high
            predicted_start = ready_at
        gated[task_id] = gate
        total += est
        rows.append(
            TaskProgress(
                id=task_id,
                title=task.title,
                agent_id=task.agent_id,
                capability=capability,
                status=status,
                started_at=start,
                finished_at=end,
                elapsed_seconds=None if elapsed is None else round(elapsed, 2),
                estimated_seconds=round(est, 2),
                low_seconds=round(low, 2),
                high_seconds=round(high, 2),
                samples=samples,
                predicted_start_seconds=None
                if gate or predicted_start is None
                else round(predicted_start, 2),
                predicted_end_seconds=None
                if gate
                or status
                in (
                    TaskStatus.COMPLETED,
                    TaskStatus.WAITING_APPROVAL,
                    TaskStatus.FAILED,
                    TaskStatus.CANCELLED,
                )
                else round(finish[task_id], 2),
                waiting_for_you=status == TaskStatus.WAITING_APPROVAL,
                after_approval=gate and status not in (TaskStatus.COMPLETED, TaskStatus.CANCELLED),
                overdue=overdue,
            )
        )

    open_rows = [
        r
        for r in rows
        if r.status not in (TaskStatus.COMPLETED, TaskStatus.CANCELLED, TaskStatus.WAITING_APPROVAL)
    ]
    machine = [r for r in open_rows if not r.after_approval]
    gated_rows = [r for r in open_rows if r.after_approval]
    finished = mission.status == MissionStatus.COMPLETED
    failed = mission.status in (
        MissionStatus.FAILED,
        MissionStatus.CANCELLED,
        MissionStatus.BLOCKED,
    )
    eta = None if failed else max((finish[r.id] for r in machine), default=0.0)
    eta_low = None if failed else max((low_f[r.id] for r in machine), default=0.0)
    eta_high = None if failed else max((high_f[r.id] for r in machine), default=0.0)
    # Work after an approval, measured from the moment you approve.
    after = max((finish[r.id] for r in gated_rows), default=0.0)
    percent = 100 if finished else int(min(99, round(100 * done / total))) if total else 0
    considered = [r.samples for r in (open_rows or rows)]
    running = mission.status == MissionStatus.RUNNING
    return MissionProgress(
        mission_id=mission.id,
        status=mission.status,
        computed_at=now,
        percent=percent,
        eta_seconds=None if eta is None else round(eta, 1),
        eta_low_seconds=None if eta_low is None else round(eta_low, 1),
        eta_high_seconds=None if eta_high is None else round(eta_high, 1),
        eta_at=now + timedelta(seconds=eta) if running and eta is not None else None,
        after_approval_seconds=round(after, 1),
        waiting_for_you=tuple(r.id for r in rows if r.waiting_for_you),
        confidence=confidence_of(considered),
        basis=_basis(mission.status, considered),
        tasks=tuple(rows),
    )


def _basis(status: MissionStatus, samples: list[int]) -> str:
    least = min(samples) if samples else 0
    where = "if started now" if status == MissionStatus.PENDING else "from now"
    if least == 0:
        return f"Default estimates {where}: no earlier runs of some steps yet."
    plural = "s" if least != 1 else ""
    return f"Median of earlier runs {where} (at least {least} sample{plural} per step)."


def _topo(mission: Mission) -> list[str]:
    ids = {t.id for t in mission.tasks}
    done: set[str] = set()
    order: list[str] = []
    while len(order) < len(mission.tasks):
        ready = [
            t.id
            for t in mission.tasks
            if t.id not in done and all(d in done or d not in ids for d in t.dependencies)
        ]
        if not ready:
            break
        done.update(ready)
        order.extend(ready)
    return order


def most_capable_mode(modes: Mapping[str, str | None], tools: Iterable[str]) -> tuple[str, bool]:
    """The provider mode an agent's tools would use now ("local" without tools)."""
    tools = list(tools)
    best = "local"
    for tool in tools:
        mode = modes.get(tool) or "local"
        if MODE_RANK.get(mode, 0) > MODE_RANK.get(best, 0):
            best = mode
    return best, bool(tools)


class ProgressService:
    """Builds the duration history from all missions' logs.

    Cached until any mission changes (keyed on every mission's id and version), so a run
    that just finished is always counted; only the event logs are expensive to re-read.
    """

    def __init__(
        self,
        list_missions: Callable[[int, int], list[Mission]],
        events_of: Callable[[str], list[MissionEvent]],
        capability_of: Callable[[str], str | None],
        agent_tools: Callable[[str], list[str]],
        mode_of_tool: Callable[[str], str | None],
    ) -> None:
        self.list_missions = list_missions
        self.events_of = events_of
        self.capability_of = capability_of
        self.agent_tools = agent_tools
        self.mode_of_tool = mode_of_tool
        self._history: tuple[frozenset[tuple[str, int]], History] | None = None

    def history(self) -> History:
        missions: list[Mission] = []
        offset = 0
        while True:
            page = self.list_missions(100, offset)
            missions.extend(page)
            if len(page) < 100:
                break
            offset += 100
        key = frozenset((m.id, m.version) for m in missions)
        if self._history is None or self._history[0] != key:
            self._history = (key, History.build(missions, self.events_of, self.capability_of))
        return self._history[1]

    def progress(self, mission: Mission, now: datetime | None = None) -> MissionProgress:
        now = now or datetime.now(UTC)

        def mode_of_agent(agent_id: str) -> tuple[str, bool]:
            tools = self.agent_tools(agent_id)
            return most_capable_mode({t: self.mode_of_tool(t) for t in tools}, tools)

        return mission_progress(
            mission,
            self.events_of(mission.id),
            self.history(),
            self.capability_of,
            mode_of_agent,
            now,
        )
