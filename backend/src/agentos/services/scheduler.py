"""Deterministic Study Scheduler steps: material -> priority -> (progress) re-plan.

Supplied material is untrusted text. It is only split into bounded topic strings; no
line of it is ever interpreted as an instruction, a setting or a command.
"""

import math
import re

from agentos.domain.scheduler import (
    MaterialOutput,
    PriorityOutput,
    ProgressOutput,
    ProgressRecord,
    SchedulerSettings,
    Subject,
    SubjectMaterial,
    SubjectPriority,
)

_BULLET = re.compile(r"^\s*(?:[-*•]|\d+[.)]|#{1,6}|[ivxlc]+[.)])\s+(.*\S)\s*$", re.IGNORECASE)
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_LIST_SPLIT = re.compile(r"[,;\n]+")
_SENTENCE = re.compile(r"[.!?:]\s|[.!?]$")


def extract_topics(material: str, limit: int = 40) -> tuple[str, ...]:
    """Bulleted, numbered or heading lines become topics; prose lines are ignored.

    Without any bullets, a plain comma, semicolon or line list of short labels is used.
    """
    topics: list[str] = []
    seen: set[str] = set()
    for line in material.splitlines():
        match = _BULLET.match(line)
        if not match:
            continue
        topic = _CONTROL.sub(" ", match.group(1)).strip()[:160]
        key = topic.casefold()
        if topic and key not in seen:
            seen.add(key)
            topics.append(topic)
        if len(topics) >= limit:
            break
    if not topics:
        # No bullets: a plain list ("LSTM, GRU, GANs" or one per line) still names topics.
        # Short label-like pieces only; sentences stay ignored. Topics are labels, never run.
        for piece in _LIST_SPLIT.split(material):
            topic = _CONTROL.sub(" ", piece).strip(" .-*\t")[:160]
            key = topic.casefold()
            if (
                topic
                and len(topic) <= 60
                and len(topic.split()) <= 6
                and not _SENTENCE.search(topic)
                and key not in seen
            ):
                seen.add(key)
                topics.append(topic)
            if len(topics) >= limit:
                break
    return tuple(topics)


def estimate_hours(subject: Subject, topic_count: int) -> float:
    """Effort model: topics drive the base; difficulty scales it. Rounded to 0.5 h.

    A heuristic only; a subject's explicit `target_hours` always wins.
    """
    if subject.target_hours is not None:
        return min(200.0, math.ceil(subject.target_hours * 2) / 2)
    base = topic_count * 0.75 if topic_count else 4.0
    raw = base * (0.6 + 0.2 * subject.difficulty) + 1.0
    return min(200.0, math.ceil(raw * 2) / 2)


def analyse_material(subjects: tuple[Subject, ...]) -> MaterialOutput:
    items, notes = [], []
    for subject in subjects:
        topics = extract_topics(subject.material)
        if subject.material.strip() and not topics:
            notes.append(f"{subject.name}: no bulleted topics found; using a default estimate.")
        items.append(
            SubjectMaterial(
                subject_id=subject.id,
                topics=topics,
                estimated_hours=estimate_hours(subject, len(topics)),
            )
        )
    return MaterialOutput(material=tuple(items), notes=tuple(notes))


def remaining_hours(subject: Subject, estimated: float) -> float:
    hours = max(0.0, estimated - subject.hours_done)
    if subject.confidence is not None and subject.confidence <= 2:
        hours = hours * 1.25 + 1.0  # low confidence: extra consolidation time
    return math.ceil(hours * 2) / 2


def prioritise(
    subjects: tuple[Subject, ...], settings: SchedulerSettings, material: MaterialOutput
) -> PriorityOutput:
    estimates = {item.subject_id: item.estimated_hours for item in material.material}
    if set(estimates) != {s.id for s in subjects}:
        raise ValueError("Material analysis must cover exactly the requested subjects")
    days = {s.id: (s.exam_date - settings.start_date).days for s in subjects}
    nearest = min(days.values())
    result = []
    for subject in subjects:
        urgency = nearest / days[subject.id]  # 1.0 for the closest exam
        score = round(
            100 * (0.4 * urgency + 0.35 * subject.difficulty / 5 + 0.25 * subject.weight / 5)
        )
        reasons = [f"Exam in {days[subject.id]} days"]
        if subject.difficulty >= 4:
            reasons.append("High difficulty")
        if subject.confidence is not None and subject.confidence <= 2:
            reasons.append("Low reported confidence")
        if subject.hours_done:
            reasons.append(f"{subject.hours_done:g} h already done")
        result.append(
            SubjectPriority(
                subject_id=subject.id,
                score=max(0, min(100, score)),
                days_left=days[subject.id],
                required_hours=remaining_hours(subject, estimates[subject.id]),
                reasons=tuple(reasons),
            )
        )
    result.sort(key=lambda p: (-p.score, p.subject_id))
    return PriorityOutput(priorities=tuple(result))


def apply_progress(
    subjects: tuple[Subject, ...], progress: tuple[ProgressRecord, ...]
) -> ProgressOutput:
    by_id = {record.subject_id: record for record in progress}
    unknown = set(by_id) - {s.id for s in subjects}
    if unknown or len(by_id) != len(progress):
        raise ValueError("Progress must reference each known subject at most once")
    updated, notes = [], []
    for subject in subjects:
        record = by_id.get(subject.id)
        if record is None:
            updated.append(subject)
            continue
        updated.append(
            subject.model_copy(
                update={"hours_done": record.hours_done, "confidence": record.confidence}
            )
        )
        notes.append(
            f"{subject.name}: {record.hours_done:g} h done, confidence {record.confidence}/5."
        )
    return ProgressOutput(subjects=tuple(updated), notes=tuple(notes))
