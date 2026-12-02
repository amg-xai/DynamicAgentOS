"""Deterministic cross-role exam-prep steps, reusing the Student scheduler services."""

import json
from datetime import date, datetime, timedelta
from typing import Any

from agentos.domain.exam_prep import (
    MAX_EVENTS,
    MAX_REMINDERS,
    CalendarOutput,
    Check,
    Contact,
    EmailDraft,
    ExamPrepRequest,
    FollowupsOutput,
    PlannedEvent,
    PlannedReminder,
    RemindersOutput,
    ReviewOutput,
    ScheduleOutput,
)
from agentos.domain.scheduler import (
    SchedulerSettings,
    Subject,
    Timetable,
    TimetableOutput,
    Verification,
)
from agentos.services.scheduler import analyse_material, prioritise
from agentos.services.timetable import build_timetable, render_ics, render_markdown, verify
from agentos.services.untrusted import URL, strip_urls


def schedule(subjects: tuple[Subject, ...], settings: SchedulerSettings) -> ScheduleOutput:
    material = analyse_material(subjects)
    output = build_timetable(subjects, settings, material, prioritise(subjects, settings, material))
    return ScheduleOutput(timetable=output.timetable, verification=output.verification)


def _local(day: date, at: Any) -> datetime:
    return datetime.combine(day, at).astimezone()


def calendar(subjects: tuple[Subject, ...], timetable: Timetable) -> CalendarOutput:
    names = {s.id: s.name for s in subjects}

    def title(s: Any) -> str:
        # The topic goes in the title so the calendar grid shows what each session covers.
        verb = "Revise" if s.kind == "revision" else "Study"
        topic = s.topic.strip()
        named = topic and topic.casefold() not in {"study", "revision", "revise"}
        return f"{verb}: {names[s.subject_id]}" + (f" — {topic}" if named else "")[:300]

    events = [
        PlannedEvent(
            summary=title(s)[:300],
            description=f"AgentOS study plan. Topic: {s.topic}"[:1000],
            start=_local(s.date, s.start),
            end=_local(s.date, s.end),
        )
        for s in timetable.sessions
    ]
    return CalendarOutput(events=tuple(events[:MAX_EVENTS]), truncated=len(events) > MAX_EVENTS)


def reminders(
    subjects: tuple[Subject, ...],
    settings: SchedulerSettings,
    timetable: Timetable,
    reminder_time: Any,
) -> RemindersOutput:
    names = {s.id: s.name for s in subjects}
    items: list[PlannedReminder] = []
    for subject in subjects:
        for days, label in ((7, "one week"), (1, "tomorrow")):
            day = subject.exam_date - timedelta(days=days)
            if day >= settings.start_date:
                items.append(
                    PlannedReminder(
                        due_at=_local(day, reminder_time),
                        title=f"{subject.name} exam {label}",
                        body=f"{subject.name} exam on {subject.exam_date:%a %d %b}. "
                        "Check your revision sessions.",
                    )
                )
    by_day: dict[date, list[str]] = {}
    for session in timetable.sessions:
        by_day.setdefault(session.date, []).append(
            f"{session.start:%H:%M} {names[session.subject_id]} ({session.kind})"
        )
    for day in sorted(by_day)[:30]:
        items.append(
            PlannedReminder(
                due_at=_local(day, reminder_time),
                title=f"Study plan for {day:%a %d %b}",
                body="; ".join(by_day[day])[:2000],
            )
        )
    items.sort(key=lambda r: (r.due_at, r.title))
    return RemindersOutput(reminders=tuple(items[:MAX_REMINDERS]))


def followups(
    subjects: tuple[Subject, ...], contacts: tuple[Contact, ...], timetable: Timetable
) -> FollowupsOutput:
    by_id = {s.id: s for s in subjects}
    emails = []
    for contact in contacts:
        subject = by_id.get(contact.subject_id or "") or min(subjects, key=lambda s: s.exam_date)
        revision = next(
            (s for s in timetable.sessions if s.subject_id == subject.id and s.kind == "revision"),
            None,
        )
        first = contact.name.split()[0]
        if contact.purpose == "study_partner":
            when = (
                f"on {revision.date:%a %d %b} around {revision.start:%H:%M}"
                if revision
                else "sometime this week"
            )
            line = (
                f"My {subject.name} exam is on {subject.exam_date:%d %b}. "
                f"Would you like to do a revision session together {when}?"
            )
            title = f"Revision session for {subject.name}?"
        else:
            line = (
                f"I am preparing for the {subject.name} exam on {subject.exam_date:%d %b}. "
                "Could you confirm the topics and any material I should focus on?"
            )
            title = f"Question about the {subject.name} exam"
        emails.append(
            EmailDraft(
                to=contact.email,
                name=contact.name,
                purpose=contact.purpose,
                subject=title[:300],
                body=strip_urls(f"Hi {first},\n\n{line}\n\nThanks,")[:3000],
            )
        )
    return FollowupsOutput(emails=tuple(emails))


def review(request: ExamPrepRequest, inputs: dict[str, Any]) -> ReviewOutput:
    timetable = Timetable.model_validate(inputs["timetable"])
    verification = Verification.model_validate(inputs["verification"])
    expected_calendar = calendar(request.subjects, timetable)
    calendar_ok = (
        tuple(PlannedEvent.model_validate(e) for e in inputs["events"]) == expected_calendar.events
        and inputs["truncated"] == expected_calendar.truncated
    )
    planned = tuple(PlannedReminder.model_validate(r) for r in inputs["reminders"])
    reminders_ok = (
        planned
        == reminders(request.subjects, request.settings, timetable, request.reminder_time).reminders
    )
    last_exam = max(s.exam_date for s in request.subjects)
    in_range = all(request.settings.start_date <= r.due_at.date() < last_exam for r in planned)
    emails = tuple(EmailDraft.model_validate(e) for e in inputs["emails"])
    allowed = {c.email for c in request.contacts}
    strangers = [e.to for e in emails if e.to not in allowed]
    linked = [e.to for e in emails if URL.search(e.body)]
    checks = (
        Check(
            name="timetable_verified",
            passed=verification.passed
            and verification == verify(timetable, request.subjects, request.settings),
            detail="Timetable passes all solver checks"
            if verification.passed
            else "Timetable has shortfalls; see warnings",
        ),
        Check(
            name="calendar_matches_timetable",
            passed=calendar_ok,
            detail=f"{len(expected_calendar.events)} events from the sessions"
            + (" (first 60)" if expected_calendar.truncated else ""),
        ),
        Check(
            name="reminders_consistent",
            passed=reminders_ok and in_range,
            detail=f"{len(planned)} reminders, all before the last exam",
        ),
        Check(
            name="emails_to_your_contacts_only",
            passed=not strangers,
            detail="Every email goes to a contact you listed"
            if not strangers
            else f"Unknown recipients: {strangers}",
        ),
        Check(name="emails_link_free", passed=not linked, detail="Drafts contain no links"),
        Check(
            name="nothing_sent_or_scheduled",
            passed=True,
            detail=(
                "Nothing is sent, added to your calendar or scheduled until you apply and approve"
            ),
        ),
    )
    failed = [c.name for c in checks if not c.passed]
    summary = (
        "Ready to apply: reminders, one calendar batch and emails each need your go-ahead."
        if not failed
        else "Needs attention: " + ", ".join(failed)
    )
    return ReviewOutput(checks=checks, summary=summary[:400])


def render_plan(request: ExamPrepRequest, inputs: dict[str, Any], output: ReviewOutput) -> str:
    timetable = Timetable.model_validate(inputs["timetable"])
    verification = Verification.model_validate(inputs["verification"])
    body = render_markdown(
        TimetableOutput(timetable=timetable, verification=verification), request.subjects
    )
    lines = [f"# Exam prep: {request.goal}", "", f"**{output.summary}**", ""]
    lines += [
        "## What applying will do",
        "",
        f"- Schedule {len(inputs['reminders'])} AgentOS reminders (inbox notifications).",
        f"- Stage one calendar batch of {len(inputs['events'])} events for your approval"
        + (" (first 60 sessions)." if inputs["truncated"] else "."),
        f"- Stage {len(inputs['emails'])} email(s), each needing your approval.",
        "",
    ]
    for email in inputs["emails"]:
        lines += [
            f"### Email to {email['name']} <{email['to']}>: {email['subject']}",
            "",
            email["body"],
            "",
        ]
    lines += ["## Reminders", ""]
    lines += [f"- {r['due_at'][:16].replace('T', ' ')}: {r['title']}" for r in inputs["reminders"]]
    lines += ["", "## Checks", ""]
    lines += [f"- [{'x' if c.passed else ' '}] {c.name}: {c.detail}" for c in output.checks]
    lines += ["", body.replace("# Study timetable", "## Timetable", 1)]
    return "\n".join(lines).rstrip() + "\n"


def exam_evidence(
    request: ExamPrepRequest, inputs: dict[str, Any], outputs: dict[str, Any]
) -> dict[str, str]:
    output = ReviewOutput.model_validate(outputs)
    timetable = Timetable.model_validate(inputs["timetable"])
    verification = Verification.model_validate(inputs["verification"])
    return {
        "exam-plan.md": render_plan(request, inputs, output),
        "timetable.ics": render_ics(
            TimetableOutput(timetable=timetable, verification=verification),
            request.subjects,
            request.settings.start_date,
        ),
        "verification.json": json.dumps(
            [c.model_dump(mode="json") for c in output.checks], indent=2, sort_keys=True
        )
        + "\n",
    }
