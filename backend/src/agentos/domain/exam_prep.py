"""Cross-role "exam prep" mission (role `assistant`, contract `exam_prep_v1`).

One normal mission on the shared engine that reuses other roles' tested services:
Student's CP-SAT timetable, Google Calendar (batch, approval), AgentOS reminders and
Gmail drafts (approval). Recipients come only from contacts you supply.
"""

from datetime import datetime, time
from typing import Annotated, Any, Literal

from pydantic import Field

from agentos.domain.base import Definition, Identifier
from agentos.domain.scheduler import SchedulerSettings, Subject, Timetable, Verification
from agentos.domain.schema_tools import self_contained

EXAM_PREP_CONTRACT = "exam_prep_v1"
Address = Annotated[str, Field(pattern=r"^[^@\s<>,;]{1,64}@[^@\s<>,;]{1,190}$")]
Note = Annotated[str, Field(min_length=1, max_length=400)]
MAX_EVENTS = 60
MAX_REMINDERS = 60


class Contact(Definition):
    name: str = Field(min_length=1, max_length=80)
    email: Address
    purpose: Literal["study_partner", "teacher"]
    subject_id: Identifier | None = None


class ExamPrepRequest(Definition):
    goal: str = Field(min_length=1, max_length=2000)
    subjects: tuple[Subject, ...] = Field(min_length=1, max_length=12)
    settings: SchedulerSettings
    reminder_time: time = time(8, 0)
    contacts: tuple[Contact, ...] = Field(default=(), max_length=5)


class ScheduleOutput(Definition):
    timetable: Timetable
    verification: Verification


class PlannedEvent(Definition):
    summary: str = Field(min_length=1, max_length=300)
    description: str = Field(max_length=1000)
    start: datetime
    end: datetime


class CalendarOutput(Definition):
    events: tuple[PlannedEvent, ...] = Field(max_length=MAX_EVENTS)
    truncated: bool


class PlannedReminder(Definition):
    due_at: datetime
    title: str = Field(min_length=1, max_length=160)
    body: str = Field(max_length=2000)


class RemindersOutput(Definition):
    reminders: tuple[PlannedReminder, ...] = Field(max_length=MAX_REMINDERS)


class EmailDraft(Definition):
    to: Address
    name: str = Field(max_length=80)
    purpose: Literal["study_partner", "teacher"]
    subject: str = Field(min_length=1, max_length=300)
    body: str = Field(min_length=1, max_length=3000)


class FollowupsOutput(Definition):
    emails: tuple[EmailDraft, ...] = Field(max_length=5)


class Check(Definition):
    name: Identifier
    passed: bool
    detail: str = Field(max_length=400)


class ReviewOutput(Definition):
    checks: tuple[Check, ...] = Field(max_length=10)
    summary: Note


XrKind = Literal["xr_schedule", "xr_calendar", "xr_reminders", "xr_followups", "xr_review"]
OUTPUTS: dict[str, type[Definition]] = {
    "xr_schedule": ScheduleOutput,
    "xr_calendar": CalendarOutput,
    "xr_reminders": RemindersOutput,
    "xr_followups": FollowupsOutput,
    "xr_review": ReviewOutput,
}
STEPS: tuple[tuple[str, str], ...] = (
    ("schedule", "xr_schedule"),
    ("calendar", "xr_calendar"),
    ("reminders", "xr_reminders"),
    ("followups", "xr_followups"),
    ("review", "xr_review"),
)
DIRECT: dict[str, tuple[str, ...]] = {
    "xr_schedule": ("subjects", "settings"),
    "xr_calendar": ("subjects",),
    "xr_reminders": ("subjects", "settings", "reminder_time"),
    "xr_followups": ("subjects", "contacts"),
    "xr_review": ("subjects", "settings", "reminder_time", "contacts"),
}
BOUND: dict[str, tuple[str, ...]] = {
    "xr_schedule": (),
    "xr_calendar": ("timetable",),
    "xr_reminders": ("timetable",),
    "xr_followups": ("timetable",),
    "xr_review": ("timetable", "verification", "events", "truncated", "reminders", "emails"),
}
SOURCES: dict[str, tuple[str, type[Definition]]] = {
    "timetable": ("schedule", ScheduleOutput),
    "verification": ("schedule", ScheduleOutput),
    "events": ("calendar", CalendarOutput),
    "truncated": ("calendar", CalendarOutput),
    "reminders": ("reminders", RemindersOutput),
    "emails": ("followups", FollowupsOutput),
}


def input_schema(kind: XrKind) -> dict[str, Any]:
    request = self_contained(ExamPrepRequest)["properties"]
    properties: dict[str, Any] = {"goal": request["goal"]}
    for key in DIRECT[kind]:
        properties[key] = request[key]
    for key in BOUND[kind]:
        _, model = SOURCES[key]
        properties[key] = self_contained(model)["properties"][key]
    return {
        "type": "object",
        "properties": properties,
        "required": sorted(properties),
        "additionalProperties": False,
    }


def output_schema(kind: XrKind) -> dict[str, Any]:
    return self_contained(OUTPUTS[kind])
