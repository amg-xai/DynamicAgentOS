"""Deterministic study timetable with OR-Tools CP-SAT, plus an independent verifier.

Model (all integers, one worker, fixed seed, so identical inputs give identical plans):
- Each day is cut into slots of `session_minutes` separated by `break_minutes`; the
  number of slots fits inside that weekday's available hours. One subject per slot,
  so sessions can never overlap and breaks are built in.
- A subject may only be studied strictly before its exam date, at most
  `max_sessions_per_subject_per_day` times a day.
- Hard: never schedule more than a subject needs (study + revision sessions).
- Soft, weighted by priority: shortfall of required sessions; missing spaced revision
  in the windows 1, 2-3 and 4-7 days before the exam; long idle stretches (sessions are
  spread from the start date to the exam, so a plan starts now); same-day clustering.
The verifier re-derives every property from the produced sessions and never trusts
the solver.
"""

import hashlib
import math
from collections import defaultdict
from datetime import date, datetime, time, timedelta

from ortools.sat.python import cp_model

from agentos.domain.scheduler import (
    Check,
    Coverage,
    MaterialOutput,
    PriorityOutput,
    SchedulerSettings,
    Session,
    Subject,
    Timetable,
    TimetableOutput,
    Verification,
)

REVISION_WINDOWS = ((1, 1), (2, 3), (4, 7))  # days before the exam, inclusive
SOLVER_SECONDS = 10.0


def slots_for(settings: SchedulerSettings, day: date) -> int:
    minutes = settings.daily_hours[day.weekday()] * 60
    return max(
        0,
        int(
            (minutes + settings.break_minutes)
            // (settings.session_minutes + settings.break_minutes)
        ),
    )


def slot_time(settings: SchedulerSettings, slot: int) -> tuple[time, time]:
    start = datetime.combine(date.min, settings.day_start) + timedelta(
        minutes=slot * (settings.session_minutes + settings.break_minutes)
    )
    end = start + timedelta(minutes=settings.session_minutes)
    return start.time(), end.time()


def required_sessions(hours: float, settings: SchedulerSettings) -> int:
    return math.ceil(hours * 60 / settings.session_minutes - 1e-9)


def build_timetable(
    subjects: tuple[Subject, ...],
    settings: SchedulerSettings,
    material: MaterialOutput,
    priorities: PriorityOutput,
) -> TimetableOutput:
    by_subject = {s.id: s for s in subjects}
    prio = {p.subject_id: p for p in priorities.priorities}
    topics = {m.subject_id: m.topics for m in material.material}
    if set(prio) != set(by_subject) or set(topics) != set(by_subject):
        raise ValueError("Priorities and material must cover exactly the requested subjects")
    last_exam = max(s.exam_date for s in subjects)
    days = [
        settings.start_date + timedelta(days=offset)
        for offset in range((last_exam - settings.start_date).days)
    ]
    model = cp_model.CpModel()
    windows = {
        subject.id: [
            (
                max(0, (subject.exam_date - settings.start_date).days - high),
                (subject.exam_date - settings.start_date).days - low,
            )
            for low, high in REVISION_WINDOWS[: settings.revision_sessions]
        ]
        for subject in subjects
    }
    # study[s, d, k] and revise[s, d, k]: the solver chooses the kind of each session.
    study: dict[tuple[str, int, int], cp_model.IntVar] = {}
    revise: dict[tuple[str, int, int], cp_model.IntVar] = {}
    for d_index, day in enumerate(days):
        for k in range(slots_for(settings, day)):
            for subject in subjects:
                if day >= subject.exam_date:
                    continue
                study[subject.id, d_index, k] = model.new_bool_var(f"s_{subject.id}_{d_index}_{k}")
                if any(first <= d_index <= last for first, last in windows[subject.id]):
                    revise[subject.id, d_index, k] = model.new_bool_var(
                        f"r_{subject.id}_{d_index}_{k}"
                    )
    slot_vars: dict[tuple[int, int], list[cp_model.IntVar]] = defaultdict(list)
    day_vars: dict[tuple[str, int], list[cp_model.IntVar]] = defaultdict(list)
    for (sid, d_index, k), var in [*study.items(), *revise.items()]:
        slot_vars[d_index, k].append(var)
        day_vars[sid, d_index].append(var)
    for variables in slot_vars.values():
        model.add(sum(variables) <= 1)  # one session per slot: no overlaps
    penalties: list[cp_model.LinearExprT] = []
    for (sid, d_index), variables in day_vars.items():
        model.add(sum(variables) <= settings.max_sessions_per_subject_per_day)
        extra = model.new_int_var(
            0, settings.max_sessions_per_subject_per_day, f"e_{sid}_{d_index}"
        )
        model.add(extra >= sum(variables) - 1)
        penalties.append(extra)
    # Compact days: use earlier slots first (also breaks symmetry).
    for d_index, day in enumerate(days):
        for k in range(slots_for(settings, day) - 1):
            model.add(sum(slot_vars[d_index, k]) >= sum(slot_vars[d_index, k + 1]))
    for subject in subjects:
        needed = required_sessions(prio[subject.id].required_hours, settings)
        studied = sum(var for (sid, _, _), var in study.items() if sid == subject.id)
        model.add(studied <= needed)  # never schedule more than the subject needs
        shortfall = model.new_int_var(0, needed, f"short_{subject.id}")
        model.add(shortfall >= needed - studied)
        penalties.append(10 * (100 + prio[subject.id].score) * shortfall)
        for index, (first, last) in enumerate(windows[subject.id]):
            in_window = [
                var
                for (sid, d_index, _), var in revise.items()
                if sid == subject.id and first <= d_index <= last
            ]
            model.add(sum(in_window) <= 1)
            miss = model.new_bool_var(f"miss_{subject.id}_{index}")
            model.add(sum(in_window) + miss >= 1)
            penalties.append(50 * miss)
        # Spread the work from the start date to the exam: every run of `gap` days should
        # hold a session, so the plan starts now (not in the last days) and stays spaced.
        before_exam = (subject.exam_date - settings.start_date).days
        gap = max(1, before_exam // max(1, needed + len(windows[subject.id])))
        sessions_on: dict[int, list[cp_model.IntVar]] = defaultdict(list)
        for (sid, d_index, _), var in [*study.items(), *revise.items()]:
            if sid == subject.id:
                sessions_on[d_index].append(var)
        for first in range(0, max(0, before_exam - gap + 1)):
            run = [var for d in range(first, first + gap) for var in sessions_on.get(d, [])]
            if not run:
                continue  # no study time on those days
            idle = model.new_bool_var(f"idle_{subject.id}_{first}")
            model.add(sum(run) + idle >= 1)
            penalties.append(5 * idle)
    model.minimize(sum(penalties))
    solver = cp_model.CpSolver()
    solver.parameters.num_workers = 1
    solver.parameters.random_seed = 0
    solver.parameters.max_time_in_seconds = SOLVER_SECONDS
    status = solver.solve(model)
    status_name = solver.status_name(status)
    solved = status in (cp_model.OPTIMAL, cp_model.FEASIBLE)
    chosen = [
        (key, kind)
        for kind, variables in (("study", study), ("revision", revise))
        for key, var in variables.items()
        if solved and solver.value(var)
    ]
    sessions = _label(chosen, days, settings, topics)
    coverage = tuple(
        Coverage(
            subject_id=s.id,
            required_hours=prio[s.id].required_hours,
            scheduled_hours=round(
                sum(1 for item in sessions if item.subject_id == s.id and item.kind == "study")
                * settings.session_minutes
                / 60,
                2,
            ),
        )
        for s in subjects
    )
    warnings = [
        f"{by_subject[c.subject_id].name}: needs {c.required_hours:g} h but only "
        f"{c.scheduled_hours:g} h fit before the exam."
        for c in coverage
        if c.scheduled_hours + 1e-9 < c.required_hours
    ]
    if not solved:
        warnings.append(f"The solver could not find a plan ({status_name}).")
    timetable = Timetable(
        sessions=sessions,
        coverage=coverage,
        feasible=not warnings,
        warnings=tuple(warnings[:24]),
        solver_status=status_name,  # type: ignore[arg-type]
    )
    return TimetableOutput(timetable=timetable, verification=verify(timetable, subjects, settings))


def _label(
    chosen: list[tuple[tuple[str, int, int], str]],
    days: list[date],
    settings: SchedulerSettings,
    topics: dict[str, tuple[str, ...]],
) -> tuple[Session, ...]:
    """Chronological sessions; study sessions cycle through the subject's topics."""
    sessions = []
    topic_index: dict[str, int] = defaultdict(int)
    for (sid, d_index, slot), kind in sorted(chosen, key=lambda item: (item[0][1], item[0][2])):
        start, end = slot_time(settings, slot)
        if kind == "revision":
            topic = "Spaced revision: all topics"
        else:
            items = topics[sid]
            topic = items[topic_index[sid] % len(items)] if items else "Study"
            topic_index[sid] += 1
        sessions.append(
            Session(
                date=days[d_index],
                start=start,
                end=end,
                subject_id=sid,
                kind=kind,  # type: ignore[arg-type]
                topic=topic,
            )
        )
    return tuple(sessions)


def verify(
    timetable: Timetable, subjects: tuple[Subject, ...], settings: SchedulerSettings
) -> Verification:
    by_subject = {s.id: s for s in subjects}
    checks: list[Check] = []

    def check(name: str, passed: bool, detail: str) -> None:
        checks.append(Check(name=name, passed=passed, detail=detail[:400]))

    unknown = sorted({s.subject_id for s in timetable.sessions} - set(by_subject))
    check(
        "known_subjects",
        not unknown,
        "All sessions use requested subjects" if not unknown else f"Unknown: {unknown}",
    )

    per_day: dict[date, list[Session]] = defaultdict(list)
    for item in timetable.sessions:
        per_day[item.date].append(item)
    overlaps, over_hours, bad_length = [], [], []
    for day, items in sorted(per_day.items()):
        ordered = sorted(items, key=lambda s: s.start)
        minutes = 0
        for previous, current in zip(ordered, ordered[1:], strict=False):
            gap = _minutes(current.start) - _minutes(previous.end)
            if gap < settings.break_minutes:
                overlaps.append(f"{day} {previous.start}-{current.start}")
        for item in ordered:
            length = _minutes(item.end) - _minutes(item.start)
            minutes += length
            if length != settings.session_minutes:
                bad_length.append(f"{day} {item.start}")
        if minutes > settings.daily_hours[day.weekday()] * 60 + 1e-6:
            over_hours.append(str(day))
    check(
        "no_overlaps_with_breaks",
        not overlaps,
        "Sessions never overlap and keep breaks" if not overlaps else f"Overlaps: {overlaps[:5]}",
    )
    check(
        "daily_hours_respected",
        not over_hours,
        "Every day fits the available hours"
        if not over_hours
        else f"Too long on: {over_hours[:5]}",
    )
    check(
        "session_length",
        not bad_length,
        "Every session has the configured length"
        if not bad_length
        else f"Wrong length: {bad_length[:5]}",
    )
    late = [
        f"{s.subject_id} on {s.date}"
        for s in timetable.sessions
        if s.subject_id in by_subject and s.date >= by_subject[s.subject_id].exam_date
    ]
    check(
        "before_exams",
        not late,
        "All sessions are before their exam" if not late else f"After exam: {late[:5]}",
    )

    scheduled: dict[str, float] = defaultdict(float)
    for item in timetable.sessions:
        if item.kind == "study":
            scheduled[item.subject_id] += settings.session_minutes / 60
    stated = {c.subject_id: c for c in timetable.coverage}
    mismatch = [
        sid
        for sid in by_subject
        if sid not in stated or abs(stated[sid].scheduled_hours - scheduled[sid]) > 0.01
    ]
    check(
        "coverage_consistent",
        not mismatch,
        "Coverage table matches the sessions" if not mismatch else f"Mismatch: {mismatch}",
    )
    short = [
        by_subject[sid].name
        for sid, item in stated.items()
        if sid in by_subject and scheduled[sid] + 1e-9 < item.required_hours
    ]
    check(
        "all_subjects_covered",
        not short,
        "Every subject gets its required hours" if not short else f"Short of time: {short}",
    )
    return Verification(passed=all(c.passed for c in checks), checks=tuple(checks))


def _minutes(value: time) -> int:
    return value.hour * 60 + value.minute


# ------------------------------------------------------------------ evidence renderers


def render_markdown(output: TimetableOutput, subjects: tuple[Subject, ...]) -> str:
    names = {s.id: s.name for s in subjects}
    table = output.timetable
    lines = ["# Study timetable", ""]
    lines.append(
        "Deterministic plan from OR-Tools CP-SAT "
        f"(solver status: {table.solver_status}). Review before relying on it."
    )
    lines += [
        "",
        "## Coverage",
        "",
        "| Subject | Exam | Required h | Scheduled h |",
        "| --- | --- | --- | --- |",
    ]
    exams = {s.id: s.exam_date for s in subjects}
    for row in table.coverage:
        lines.append(
            f"| {names[row.subject_id]} | {exams[row.subject_id]} | "
            f"{row.required_hours:g} | {row.scheduled_hours:g} |"
        )
    if table.warnings:
        lines += ["", "## Warnings", ""] + [f"- {w}" for w in table.warnings]
    lines += ["", "## Verification", ""]
    lines += [
        f"- [{'x' if c.passed else ' '}] {c.name}: {c.detail}" for c in output.verification.checks
    ]
    lines += ["", "## Sessions"]
    current: date | None = None
    for item in table.sessions:
        if item.date != current:
            current = item.date
            lines += ["", f"### {item.date:%A %d %b %Y}", ""]
        label = "Revision" if item.kind == "revision" else "Study"
        lines.append(
            f"- {item.start:%H:%M}-{item.end:%H:%M} **{names[item.subject_id]}** "
            f"({label}): {item.topic}"
        )
    return "\n".join(lines).rstrip() + "\n"


def _ics_text(value: str) -> str:
    return value.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


def render_ics(output: TimetableOutput, subjects: tuple[Subject, ...], stamp: date) -> str:
    """Calendar file the user imports themselves; floating local times, stable UIDs."""
    names = {s.id: s.name for s in subjects}
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//AgentOS//Study Scheduler//EN",
        "CALSCALE:GREGORIAN",
    ]
    for item in output.timetable.sessions:
        uid = hashlib.sha256(
            f"{item.date}{item.start}{item.subject_id}{item.kind}".encode()
        ).hexdigest()[:24]
        summary = f"{'Revise' if item.kind == 'revision' else 'Study'}: {names[item.subject_id]}"
        lines += [
            "BEGIN:VEVENT",
            f"UID:{uid}@agentos.local",
            f"DTSTAMP:{stamp:%Y%m%d}T000000Z",
            f"DTSTART:{item.date:%Y%m%d}T{item.start:%H%M%S}",
            f"DTEND:{item.date:%Y%m%d}T{item.end:%H%M%S}",
            f"SUMMARY:{_ics_text(summary)}",
            f"DESCRIPTION:{_ics_text(item.topic)}",
            "END:VEVENT",
        ]
    lines.append("END:VCALENDAR")
    return "\r\n".join(lines) + "\r\n"
