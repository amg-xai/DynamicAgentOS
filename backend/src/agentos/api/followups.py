"""What an approved result does next, with no further questions: one approval, then the agent acts.

The result card lists these follow-ups before you approve ("Approving will do this"). They are
computed only from the mission's approved, digest-pinned outputs, so what runs is exactly what
the card showed; the card sends back the plan's digest and a changed plan is refused.

- Mail triage: sends every reply it drafted (to the original sender, in the same thread) and
  adds every meeting or deadline it found to your calendar.
- Trip: puts every stop of every itinerary day on your calendar. It never books or pays.
- Home: puts every chore and appliance service on your calendar on its due day.

Each follow-up is still recorded as its own action with its own digest and audit trail; your
result approval is recorded as the decision on each one.
"""

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Any

from fastapi import APIRouter
from pydantic import Field

from agentos.adapters.autonomy_store import SQLiteAutonomyStore
from agentos.api.mail import StageRequest, staged_inputs
from agentos.domain.agents import AgentDefinition, ExecutionContext
from agentos.domain.autonomy import ActionStatus
from agentos.domain.base import Definition
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.home import HOME_CONTRACT, MaintenanceOutput
from agentos.domain.home import TasksOutput as HomeTasks
from agentos.domain.mail import MAIL_CONTRACT, DraftOutput, SummaryOutput, TasksOutput
from agentos.domain.missions import Mission, MissionStatus, StateConflict
from agentos.domain.trip import TRIP_CONTRACT, ItineraryOutput
from agentos.services.registry import AgentRegistry
from agentos.services.runtime import RuntimeRepository
from agentos.services.tools import ToolRegistry

MAX_EVENTS = 60  # calendar_create_events takes at most 60 in one batch
ACTOR = "result approval"
_AUTOMATED = re.compile(
    r"^(?:no-?reply|do-?not-?reply|notifications?|alerts?|news(?:letter)?|info|updates?"
    r"|marketing|mailer-daemon|support|hello|team)[^@]*@",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class FollowUp:
    tool_id: str
    task_id: str
    inputs: dict[str, Any]
    summary: str


class RunRequest(Definition):
    plan_digest: str = Field(min_length=64, max_length=64)


def _local(day: date, at: time) -> str:
    return datetime.combine(day, at).astimezone().isoformat()


def _batch(task_id: str, events: list[dict[str, str]], what: str) -> list[FollowUp]:
    if not events:
        return []
    events = sorted(events, key=lambda e: e["start"])[:MAX_EVENTS]
    noun = what if len(events) != 1 else what.rstrip("s")
    return [
        FollowUp(
            "calendar_create_events",
            task_id,
            {"events": events},
            f"Add {len(events)} {noun} to your Google Calendar",
        )
    ]


def _trip(mission: Mission, by_id: dict[str, Any]) -> list[FollowUp]:
    itinerary = ItineraryOutput.model_validate(by_id["itinerary"].outputs or {})
    research = by_id["research"].outputs if "research" in by_id else None
    center = str(((research or {}).get("center") or {}).get("name", ""))
    city = center.split(",")[0].strip() or "your"
    events = []
    for number, day in enumerate(itinerary.days, 1):
        for stop in day.stops:
            fee = f" Entry fee about {stop.entry_fee:,.0f}." if stop.entry_fee else ""
            hours = f" Opening hours: {stop.opening_hours}." if stop.opening_hours else ""
            events.append(
                {
                    "summary": f"{stop.name} ({city} trip, day {number})"[:300],
                    "description": f"Planned by AgentOS for '{mission.goal}'.{fee}{hours}"[:1000],
                    "start": _local(day.date, stop.arrive),
                    "end": _local(day.date, stop.depart),
                }
            )
    return _batch("itinerary", events, "trip stops")


def _home(by_id: dict[str, Any], today: date) -> list[FollowUp]:
    events = []
    used: dict[date, int] = {}  # chores on the same day go one after another, not on top
    for r in HomeTasks.model_validate(by_id["tasks"].outputs or {}).reminders:
        day = max(r.due, today)
        slot = used.get(day, 0)
        used[day] = slot + 1
        start = datetime.combine(day, time(9, 0)) + timedelta(minutes=30 * slot)
        late = f" Overdue since {r.due:%d %b}." if r.due < today or r.overdue else ""
        events.append(
            {
                "summary": r.title[:300],
                "description": (
                    f"One-off job planned by AgentOS.{late}"
                    if r.once
                    else f"Chore planned by AgentOS, every {r.every_days} days.{late}"
                ),
                "start": _local(day, start.time()),
                "end": _local(day, (start + timedelta(minutes=30)).time()),
            }
        )
    for m in MaintenanceOutput.model_validate(by_id["maintenance"].outputs or {}).items:
        day = max(m.due, today)
        late = f" Overdue since {m.due:%d %b}." if m.due < today or m.overdue else ""
        events.append(
            {
                "summary": f"{m.appliance}: {m.task}"[:300],
                "description": f"Appliance service planned by AgentOS. {m.basis}{late}"[:1000],
                "start": _local(day, time(10, 0)),
                "end": _local(day, time(11, 0)),
            }
        )
    return _batch("tasks", events, "home tasks")


def _mail(mission: Mission, by_id: dict[str, Any]) -> list[FollowUp]:
    messages = {
        m.id: m for m in SummaryOutput.model_validate(by_id["summarize"].outputs or {}).messages
    }
    drafts = DraftOutput.model_validate(by_id["draft"].outputs or {}).drafts
    ranked = (by_id["priority"].outputs or {}) if "priority" in by_id else {}
    bulk = {
        str(p.get("email_id"))
        for p in ranked.get("priorities", [])
        if any(
            "bulk" in str(r).lower() or "promotional" in str(r).lower()
            for r in p.get("reasons", [])
        )
    }
    events = TasksOutput.model_validate(by_id["tasks"].outputs or {}).calendar_suggestions
    wanted = [("send_draft", d.email_id) for d in drafts]
    wanted += [("calendar_event", e.email_id) for e in events]
    # The same exact inputs the per-item staging uses. The card shows this list before the
    # result is approved; run() itself refuses until it is.
    plans: list[FollowUp] = []
    for kind, email_id in dict.fromkeys(wanted):
        message = messages.get(email_id)
        if message is None or message.suspicious:
            continue  # flagged mail is never acted on
        if kind == "send_draft" and (email_id in bulk or _AUTOMATED.match(message.sender)):
            continue  # nobody reads replies to newsletters, alerts or no-reply senders
        request = StageRequest.model_validate({"kind": kind, "email_id": email_id})
        plans.append(FollowUp(*staged_inputs(mission, request, require_approved=False)))
    return plans


def plan_followups(mission: Mission, today: date | None = None) -> list[FollowUp]:
    """The exact actions approving this mission's result will take (empty: none)."""
    contract = mission.planning.contract if mission.planning else None
    by_id = {t.id: t for t in mission.tasks}
    try:
        if contract == TRIP_CONTRACT and "itinerary" in by_id:
            return _trip(mission, by_id)
        if contract == HOME_CONTRACT and {"tasks", "maintenance"} <= set(by_id):
            return _home(by_id, today or datetime.now().astimezone().date())
        if contract == MAIL_CONTRACT and {"summarize", "draft", "tasks"} <= set(by_id):
            return _mail(mission, by_id)
    except (ValueError, StateConflict):
        return []  # outputs missing or not yet approved: nothing to do
    return []


def plan_digest(plans: list[FollowUp]) -> str:
    text = json.dumps(
        [{"tool": p.tool_id, "task": p.task_id, "inputs": p.inputs} for p in plans],
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class FollowUpRunner:
    """Previews and carries out an approved result's follow-ups (used by the app and the phone)."""

    def __init__(
        self,
        *,
        role: UserRole,
        registry: AgentRegistry,
        tools: ToolRegistry,
        actions: SQLiteAutonomyStore,
    ) -> None:
        self.role, self.registry, self.tools, self.actions = role, registry, tools, actions

    def agent_for(self, mission: Mission, plan: FollowUp) -> AgentDefinition | None:
        task = next((t for t in mission.tasks if t.id == plan.task_id), None)
        if task is not None:
            own = next((a for a in self.registry.agents() if a.id == task.agent_id), None)
            if own is not None and plan.tool_id in own.tools:
                return own
        return next((a for a in self.registry.agents() if plan.tool_id in a.tools), None)

    def view(self, mission: Mission) -> dict[str, Any]:
        plans = plan_followups(mission)
        done = {
            (a.tool_id, json.dumps(a.inputs, sort_keys=True)): a
            for a in self.actions.actions(None, mission.id, 500)
            if a.status not in (ActionStatus.DENIED, ActionStatus.FAILED)
        }
        items = []
        for p in plans:
            prior = done.get((p.tool_id, json.dumps(p.inputs, sort_keys=True)))
            items.append(
                {
                    "tool_id": p.tool_id,
                    "summary": p.summary,
                    "inputs": p.inputs,
                    "available": self.agent_for(mission, p) is not None,
                    "action": prior.model_dump(mode="json") if prior else None,
                }
            )
        return {"mission_id": mission.id, "plan_digest": plan_digest(plans), "followups": items}

    def stage_for_review(self, mission: Mission) -> int:
        """A scheduled run has no result review: put its follow-ups in the action inbox, where
        each still needs your approval before anything happens. Returns how many were added."""
        added = 0
        for plan, item in zip(
            plan_followups(mission), self.view(mission)["followups"], strict=True
        ):
            agent = self.agent_for(mission, plan)
            if item["action"] is not None or agent is None:
                continue
            self.tools.stage(
                plan.tool_id,
                agent,
                self.role,
                plan.inputs,
                ExecutionContext(workspace_id="local", mission_id=mission.id, task_id=plan.task_id),
                plan.summary,
                post_review=True,
            )
            added += 1
        return added

    async def run(self, mission: Mission, digest: str, actor: str = ACTOR) -> dict[str, Any]:
        """Do the follow-ups that were shown (by their digest), once the result is approved."""
        require_operator(self.role)
        if mission.status != MissionStatus.COMPLETED:
            raise StateConflict("Approve the result first; its follow-ups run after that")
        plans = plan_followups(mission)
        if plan_digest(plans) != digest:
            raise StateConflict("What this result would do changed since you saw it; refresh")
        before = self.view(mission)["followups"]
        for plan, item in zip(plans, before, strict=True):
            if item["action"] is not None:
                continue  # already done (or under way): never twice
            agent = self.agent_for(mission, plan)
            if agent is None:
                continue
            staged = self.tools.stage(
                plan.tool_id,
                agent,
                self.role,
                plan.inputs,
                ExecutionContext(workspace_id="local", mission_id=mission.id, task_id=plan.task_id),
                plan.summary,
                post_review=True,
            )
            self.actions.decide(staged.id, staged.payload_digest, True, actor=actor)
            await self.tools.dispatch_approved(staged.id, staged.payload_digest, self.role)
        return self.view(mission)


def followups_router(*, runner: FollowUpRunner, repository: RuntimeRepository) -> APIRouter:
    router = APIRouter()

    @router.get("/missions/{mission_id}/followups")
    def preview(mission_id: str) -> dict[str, Any]:
        """What approving this result will do. Nothing runs here."""
        return runner.view(repository.get(mission_id))

    @router.post("/missions/{mission_id}/followups/run")
    async def run(mission_id: str, body: RunRequest) -> dict[str, Any]:
        """Carry out the follow-ups the card showed, once the result itself is approved."""
        return await runner.run(repository.get(mission_id), body.plan_digest)

    return router
