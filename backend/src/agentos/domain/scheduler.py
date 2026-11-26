"""Study Scheduler contracts (part of the Student role).

Everything here is deterministic: material parsing, priority scoring and the CP-SAT
timetable are code, not model output, so the arithmetic is reproducible and testable.
Supplied material is untrusted data: it is only split into bounded topic strings.
"""

from datetime import date, time
from typing import Annotated, Any, Literal, Self

from pydantic import Field, model_validator

from agentos.domain.base import Definition, Identifier

SCHEDULER_CONTRACT = "study_schedule_v1"
MAX_HORIZON_DAYS = 120

Hours = Annotated[float, Field(ge=0, le=12)]
TopicText = Annotated[str, Field(min_length=1, max_length=160)]
Note = Annotated[str, Field(min_length=1, max_length=400)]


class Subject(Definition):
    id: Identifier
    name: str = Field(min_length=1, max_length=80)
    exam_date: date
    difficulty: int = Field(ge=1, le=5)
    weight: int = Field(default=3, ge=1, le=5)
    material: str = Field(default="", max_length=12_000)
    # Your own total-hours estimate; overrides the topic-count heuristic when set.
    target_hours: float | None = Field(default=None, ge=0.5, le=200)
    hours_done: float = Field(default=0, ge=0, le=500)
    confidence: int | None = Field(default=None, ge=1, le=5)


class SchedulerSettings(Definition):
    start_date: date
    # Monday..Sunday available study hours.
    daily_hours: tuple[Hours, Hours, Hours, Hours, Hours, Hours, Hours] = (
        2,
        2,
        2,
        2,
        2,
        4,
        4,
    )
    day_start: time = time(17, 0)
    session_minutes: int = Field(default=50, ge=25, le=120)
    break_minutes: int = Field(default=10, ge=5, le=30)
    max_sessions_per_subject_per_day: int = Field(default=2, ge=1, le=4)
    revision_sessions: int = Field(default=2, ge=0, le=3)

    @model_validator(mode="after")
    def fits_in_day(self) -> Self:
        for hours in self.daily_hours:
            end = self.day_start.hour * 60 + self.day_start.minute + hours * 60
            if end > 24 * 60:
                raise ValueError("Daily study hours must end before midnight")
        return self


class SchedulerRequest(Definition):
    goal: str = Field(min_length=1, max_length=2000)
    subjects: tuple[Subject, ...] = Field(min_length=1, max_length=12)
    settings: SchedulerSettings

    @model_validator(mode="after")
    def bounded(self) -> Self:
        ids = [s.id for s in self.subjects]
        if len(set(ids)) != len(ids):
            raise ValueError("Subject ids must be unique")
        for subject in self.subjects:
            if subject.exam_date <= self.settings.start_date:
                raise ValueError(f"{subject.name}: exam must be after the start date")
            if (subject.exam_date - self.settings.start_date).days > MAX_HORIZON_DAYS:
                raise ValueError(f"Plans are limited to {MAX_HORIZON_DAYS} days")
        return self


class ProgressRecord(Definition):
    subject_id: Identifier
    hours_done: float = Field(ge=0, le=500)
    confidence: int = Field(ge=1, le=5)


class ReplanRequest(SchedulerRequest):
    progress: tuple[ProgressRecord, ...] = Field(min_length=1, max_length=12)


# ------------------------------------------------------------------ agent outputs


class SubjectMaterial(Definition):
    subject_id: Identifier
    topics: tuple[TopicText, ...] = Field(max_length=40)
    estimated_hours: float = Field(ge=0, le=200)


class MaterialOutput(Definition):
    material: tuple[SubjectMaterial, ...] = Field(min_length=1, max_length=12)
    notes: tuple[Note, ...] = Field(max_length=12)


class SubjectPriority(Definition):
    subject_id: Identifier
    score: int = Field(ge=0, le=100)
    days_left: int = Field(ge=1, le=MAX_HORIZON_DAYS)
    required_hours: float = Field(ge=0, le=200)
    reasons: tuple[Note, ...] = Field(max_length=4)


class PriorityOutput(Definition):
    priorities: tuple[SubjectPriority, ...] = Field(min_length=1, max_length=12)


class Session(Definition):
    date: date
    start: time
    end: time
    subject_id: Identifier
    kind: Literal["study", "revision"]
    topic: str = Field(max_length=160)


class Coverage(Definition):
    subject_id: Identifier
    required_hours: float = Field(ge=0)
    scheduled_hours: float = Field(ge=0)


class Check(Definition):
    name: Identifier
    passed: bool
    detail: str = Field(max_length=400)


class Verification(Definition):
    passed: bool
    checks: tuple[Check, ...]


class Timetable(Definition):
    sessions: tuple[Session, ...] = Field(max_length=2000)
    coverage: tuple[Coverage, ...] = Field(min_length=1, max_length=12)
    feasible: bool
    warnings: tuple[Note, ...] = Field(max_length=24)
    solver_status: Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN", "MODEL_INVALID"]


class TimetableOutput(Definition):
    timetable: Timetable
    verification: Verification


class ProgressOutput(Definition):
    subjects: tuple[Subject, ...] = Field(min_length=1, max_length=12)
    notes: tuple[Note, ...] = Field(max_length=12)


# ------------------------------------------------------------------ agent IO schemas

SchedulerKind = Literal["study_material", "study_priority", "study_timetable", "study_progress"]


def _bounded_text(max_length: int) -> dict[str, Any]:
    return {"type": "string", "minLength": 1, "maxLength": max_length}


def _inline(node: Any, defs: dict[str, Any]) -> Any:
    if isinstance(node, dict):
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/$defs/"):
            return _inline(defs[ref.removeprefix("#/$defs/")], defs)
        return {key: _inline(value, defs) for key, value in node.items() if key != "$defs"}
    if isinstance(node, list):
        return [_inline(item, defs) for item in node]
    return node


def _model(model: type[Definition]) -> dict[str, Any]:
    """Self-contained schema (no $refs) so properties can be reused in agent manifests."""
    schema = model.model_json_schema()
    inlined: dict[str, Any] = _inline(schema, schema.get("$defs", {}))
    return inlined


def input_schema(kind: SchedulerKind) -> dict[str, Any]:
    subjects = {
        "type": "array",
        "minItems": 1,
        "maxItems": 12,
        "items": _model(Subject),
    }
    properties: dict[str, Any] = {
        "goal": _bounded_text(2000),
        "settings": _model(SchedulerSettings),
        "subjects": subjects,
    }
    if kind == "study_progress":
        properties["progress"] = {
            "type": "array",
            "minItems": 1,
            "maxItems": 12,
            "items": _model(ProgressRecord),
        }
    if kind in ("study_priority", "study_timetable"):
        properties["material"] = _model(MaterialOutput)["properties"]["material"]
    if kind == "study_timetable":
        properties["priorities"] = _model(PriorityOutput)["properties"]["priorities"]
    return {
        "type": "object",
        "properties": properties,
        "required": sorted(properties),
        "additionalProperties": False,
    }


def output_schema(kind: SchedulerKind) -> dict[str, Any]:
    models: dict[str, type[Definition]] = {
        "study_material": MaterialOutput,
        "study_priority": PriorityOutput,
        "study_timetable": TimetableOutput,
        "study_progress": ProgressOutput,
    }
    return _model(models[kind])
