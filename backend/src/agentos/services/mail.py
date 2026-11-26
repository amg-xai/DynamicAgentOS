"""Deterministic Email & Task Manager steps.

These rules run in every mode and are the complete offline behaviour. When a model is
configured, it may only replace summary text and draft wording; `guard_*` functions
re-apply the same structural rules to anything a model returns.
"""

import re
from collections.abc import Mapping
from datetime import date, datetime, time, timedelta
from typing import Any, Literal

from agentos.domain.mail import (
    CalendarSuggestion,
    Check,
    DigestEntry,
    Draft,
    DraftOutput,
    EmailMessage,
    ExtractedTask,
    FollowUp,
    FollowupOutput,
    Priority,
    PriorityOutput,
    SummaryOutput,
    TasksOutput,
)
from agentos.integrations.google import sender_address
from agentos.services.untrusted import URL, injection_flags, sanitise, strip_urls

_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_ADDRESS = re.compile(r"^[^@\s<>,;]{1,64}@[^@\s<>,;]{1,190}$")
_SENTENCES = re.compile(r"(?<=[.!?])\s+|\n+")
_GREETING = re.compile(r"^(hi|hello|hey|dear)\b[^,.!?\n]{0,40}[,!]\s*", re.I)
_URGENT = re.compile(r"\b(urgent|asap|immediately|today|tonight|deadline|due|blocks?)\b", re.I)
_BULK = re.compile(r"\b(unsubscribe|newsletter|% off|sale|deals?|promo(tion)?|no-?reply)\b", re.I)
_ACTION = re.compile(
    r"\b(please|need to|must|remember|reminder|submit|review|confirm|due|deadline|"
    r"let me know|can you|could you|are you free)\b",
    re.I,
)
_MEETING = re.compile(r"\b(meet|meeting|call|session|tutorial|presentation|interview)\b", re.I)
_ISO = re.compile(r"\b(20\d\d)-(\d\d)-(\d\d)\b")
_DAY_MONTH = re.compile(
    r"\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b", re.I
)
_WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
_WEEKDAY = re.compile(r"\b(" + "|".join(_WEEKDAYS) + r")\b", re.I)
_RELATIVE = re.compile(r"\b(today|tonight|tomorrow)\b", re.I)
_TIME = re.compile(r"\b([01]?\d|2[0-3])[:.]([0-5]\d)\b|\b(1[0-2]|0?[1-9])\s*(am|pm)\b", re.I)
_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")


# ------------------------------------------------------------------ parsing


def parse_messages(raw: dict[str, Any]) -> tuple[EmailMessage, ...]:
    """Raw provider records -> sanitised, flagged messages. Unusable records are dropped."""
    me = str(raw.get("me", "")).lower()
    messages = []
    for record in raw.get("messages", []):
        name, address = sender_address(str(record.get("from", "")))
        if not _ADDRESS.match(address or "") or not _ID.match(str(record.get("id", ""))):
            continue
        thread = str(record.get("thread_id") or record["id"])
        try:
            received = datetime.fromisoformat(str(record.get("date")))
        except ValueError:
            continue
        subject_raw, body_raw = str(record.get("subject", "")), str(record.get("body", ""))
        flags = injection_flags(subject_raw, body_raw)
        messages.append(
            EmailMessage(
                id=record["id"],
                thread_id=thread if _ID.match(thread) else record["id"],
                sender=address,
                sender_name=sanitise(name, 120),
                to_me=not me or me in str(record.get("to", "")).lower(),
                subject=sanitise(subject_raw, 300),
                received_at=received,
                rfc_message_id=str(record.get("message_id", ""))[:300],
                body=sanitise(body_raw, 4000),
                suspicious=bool(flags),
                flags=flags,
            )
        )
    return tuple(messages)


def sentences(text: str) -> list[str]:
    return [s.strip() for s in _SENTENCES.split(text) if s.strip()]


# ------------------------------------------------------------------ steps


def summarise(
    messages: tuple[EmailMessage, ...], source: str = "fixture", notice: str = ""
) -> SummaryOutput:
    digest = []
    for message in messages:
        if message.suspicious:
            summary = (
                "Possible injected instructions; not acted on (" + "; ".join(message.flags) + ")."
            )
        else:
            body = [s for s in sentences(_GREETING.sub("", message.body)) if len(s) > 3]
            summary = " ".join(body[:2]) or message.subject or "(no content)"
        digest.append(DigestEntry(email_id=message.id, summary=strip_urls(summary)[:300]))
    return SummaryOutput(
        messages=messages,
        digest=tuple(digest),
        source=source,  # type: ignore[arg-type]
        source_notice=notice[:300],
    )


def guard_digest(
    proposed: tuple[DigestEntry, ...], fallback: SummaryOutput
) -> tuple[DigestEntry, ...]:
    """Model summaries only for known, unflagged emails; everything else keeps the rules."""
    flagged = {m.id for m in fallback.messages if m.suspicious}
    model = {
        d.email_id: d.model_copy(update={"summary": strip_urls(d.summary)[:300]})
        for d in proposed
        if d.email_id not in flagged
    }
    return tuple(model.get(d.email_id, d) for d in fallback.digest)


def is_bulk(message: EmailMessage) -> bool:
    return bool(_BULK.search(message.subject + " " + message.body + " " + message.sender))


def prioritise(messages: tuple[EmailMessage, ...], vip_senders: tuple[str, ...]) -> PriorityOutput:
    vips = {v.lower() for v in vip_senders}
    result = []
    for message in messages:
        reasons: list[str] = []
        score = 0
        text = message.subject + " " + message.body
        if message.suspicious:
            result.append(
                Priority(
                    email_id=message.id,
                    level="low",
                    reasons=("Suspicious content: review manually, nothing was acted on",),
                )
            )
            continue
        if message.sender in vips:
            score += 2
            reasons.append("From a VIP sender")
        if _URGENT.search(text):
            score += 2
            reasons.append("Mentions urgency or a deadline")
        if message.to_me and "?" in message.body:
            score += 1
            reasons.append("Asks you a question")
        if is_bulk(message):
            result.append(
                Priority(email_id=message.id, level="low", reasons=("Bulk or promotional mail",))
            )
            continue
        level: Literal["urgent", "high", "normal"] = (
            "urgent" if score >= 4 else "high" if score >= 2 else "normal"
        )
        result.append(Priority(email_id=message.id, level=level, reasons=tuple(reasons[:4])))
    return PriorityOutput(priorities=tuple(result))


def find_date(text: str, anchor: date) -> tuple[date | None, str]:
    """(date, confidence) from explicit or relative phrases, relative to the email date."""
    if match := _ISO.search(text):
        try:
            return date(int(match[1]), int(match[2]), int(match[3])), "high"
        except ValueError:
            pass
    if match := _DAY_MONTH.search(text):
        month = _MONTHS.index(match[2].lower()[:3]) + 1
        try:
            found = date(anchor.year, month, int(match[1]))
        except ValueError:
            found = None
        if found:
            if found < anchor:
                found = found.replace(year=anchor.year + 1)
            return found, "high"
    if match := _RELATIVE.search(text):
        offset = 1 if match[1].lower() == "tomorrow" else 0
        return anchor + timedelta(days=offset), "medium"
    if match := _WEEKDAY.search(text):
        target = _WEEKDAYS.index(match[1].lower())
        ahead = (target - anchor.weekday()) % 7 or 7
        return anchor + timedelta(days=ahead), "medium"
    return None, "low"


def find_time(text: str) -> time | None:
    match = _TIME.search(text)
    if not match:
        return None
    if match[1] is not None:
        return time(int(match[1]), int(match[2]))
    hour = int(match[3]) % 12 + (12 if match[4].lower() == "pm" else 0)
    return time(hour, 0)


def actionable(message: EmailMessage, levels: Mapping[str, str]) -> bool:
    return not message.suspicious and levels.get(message.id) != "low"


def extract_tasks(messages: tuple[EmailMessage, ...], priorities: PriorityOutput) -> TasksOutput:
    levels = {p.email_id: p.level for p in priorities.priorities}
    tasks, events = [], []
    for message in messages:
        if not actionable(message, levels):
            continue
        anchor = message.received_at.date()
        for sentence in sentences(message.body):
            if _MEETING.search(sentence):
                day, _ = find_date(sentence, anchor)
                at = find_time(sentence)
                if day and at:
                    start = datetime.combine(day, at).astimezone()
                    events.append(
                        CalendarSuggestion(
                            email_id=message.id,
                            summary=strip_urls(message.subject or "Meeting")[:300],
                            start=start,
                            end=start + timedelta(hours=1),
                        )
                    )
            if _ACTION.search(sentence):
                due, confidence = find_date(sentence, anchor)
                tasks.append(
                    ExtractedTask(
                        email_id=message.id,
                        title=strip_urls(_GREETING.sub("", sentence) or sentence)[:300],
                        due=due,
                        confidence=confidence,  # type: ignore[arg-type]
                    )
                )
    return TasksOutput(tasks=tuple(tasks[:50]), calendar_suggestions=tuple(events[:25]))


def follow_ups(messages: tuple[EmailMessage, ...], priorities: PriorityOutput) -> FollowupOutput:
    levels = {p.email_id: p.level for p in priorities.priorities}
    items = []
    for message in messages:
        if not actionable(message, levels) or not message.to_me or "?" not in message.body:
            continue
        due, _ = find_date(message.body, message.received_at.date())
        reply_by = due or message.received_at.date() + timedelta(days=2)
        items.append(FollowUp(email_id=message.id, reason="Asks you a question", reply_by=reply_by))
    return FollowupOutput(followups=tuple(items))


def reply_subject(subject: str) -> str:
    clean = subject.strip() or "your email"
    return clean if clean.lower().startswith("re:") else f"Re: {clean}"[:300]


def draft_replies(
    messages: tuple[EmailMessage, ...],
    tasks: TasksOutput,
    followups: FollowupOutput,
) -> tuple[Draft, ...]:
    """Template drafts for follow-ups. Clearly a starting point; you edit before sending."""
    by_id = {m.id: m for m in messages}
    # Only explicit dates count as deadlines; use the earliest one per email.
    due: dict[str, date] = {}
    for task in tasks.tasks:
        if task.due and task.confidence == "high":
            due[task.email_id] = min(task.due, due.get(task.email_id, task.due))
    meetings = {e.email_id for e in tasks.calendar_suggestions}
    drafts = []
    for item in followups.followups:
        message = by_id[item.email_id]
        words = message.sender_name.split() or ["there"]
        first = " ".join(words[:2]) if words[0].endswith(".") else words[0]
        if item.email_id in due:
            line = (
                f"I've noted the deadline of {due[item.email_id]:%d %b %Y} "
                "and will follow up before then."
            )
        elif item.email_id in meetings:
            line = "The proposed time works for me provisionally; I'll confirm shortly."
        else:
            line = "I'll get back to you soon."
        body = (
            f'Hi {first},\n\nThanks for your email about "{message.subject}". {line}\n\n'
            "Best regards,"
        )
        drafts.append(
            Draft(
                email_id=message.id,
                subject=reply_subject(message.subject),
                body=strip_urls(body)[:3000],
            )
        )
    return tuple(drafts)


def archive_candidates(
    messages: tuple[EmailMessage, ...], priorities: PriorityOutput
) -> tuple[str, ...]:
    levels = {p.email_id: p.level for p in priorities.priorities}
    return tuple(
        m.id for m in messages if not m.suspicious and levels.get(m.id) == "low" and is_bulk(m)
    )


# ------------------------------------------------------------------ guards & verification


def guard_drafts(
    drafts: tuple[Draft, ...], messages: tuple[EmailMessage, ...], allowed: set[str]
) -> tuple[Draft, ...]:
    """Keep only drafts for allowed, known, unflagged emails; strip links; one per email."""
    by_id = {m.id: m for m in messages}
    kept: dict[str, Draft] = {}
    for draft in drafts:
        message = by_id.get(draft.email_id)
        if message is None or message.suspicious or draft.email_id not in allowed:
            continue
        kept.setdefault(
            draft.email_id,
            draft.model_copy(
                update={"body": strip_urls(draft.body), "subject": reply_subject(message.subject)}
            ),
        )
    return tuple(kept.values())


def verify(
    messages: tuple[EmailMessage, ...],
    priorities: PriorityOutput,
    tasks: TasksOutput,
    followups: FollowupOutput,
    drafts: tuple[Draft, ...],
    archive: tuple[str, ...],
) -> tuple[Check, ...]:
    known = {m.id for m in messages}
    flagged = {m.id for m in messages if m.suspicious}
    referenced = (
        [p.email_id for p in priorities.priorities]
        + [t.email_id for t in tasks.tasks]
        + [e.email_id for e in tasks.calendar_suggestions]
        + [f.email_id for f in followups.followups]
        + [d.email_id for d in drafts]
        + list(archive)
    )
    acted = (
        {t.email_id for t in tasks.tasks}
        | {e.email_id for e in tasks.calendar_suggestions}
        | {f.email_id for f in followups.followups}
        | {d.email_id for d in drafts}
        | set(archive)
    )
    unknown = sorted(set(referenced) - known)
    leaked = sorted(acted & flagged)
    linked = [d.email_id for d in drafts if URL.search(d.body)]
    counts = [p.email_id for p in priorities.priorities]
    checks = (
        Check(
            name="references_known_emails",
            passed=not unknown,
            detail="Every item refers to a fetched email" if not unknown else f"Unknown: {unknown}",
        ),
        Check(
            name="suspicious_not_acted_on",
            passed=not leaked,
            detail="Flagged emails produced no tasks, events, drafts or archiving"
            if not leaked
            else f"Acted on flagged: {leaked}",
        ),
        Check(
            name="drafts_link_free",
            passed=not linked,
            detail="Drafts contain no links" if not linked else f"Links in: {linked}",
        ),
        Check(
            name="every_email_prioritised",
            passed=sorted(counts) == sorted(known) and len(counts) == len(set(counts)),
            detail="Each fetched email has exactly one priority",
        ),
        Check(
            name="nothing_sent",
            passed=True,
            detail="This mission cannot send, archive or schedule; those need separate approval",
        ),
    )
    return checks


def finish(
    messages: tuple[EmailMessage, ...],
    priorities: PriorityOutput,
    tasks: TasksOutput,
    followups: FollowupOutput,
    drafts: tuple[Draft, ...],
    draft_source: str = "rules",
) -> DraftOutput:
    allowed = {f.email_id for f in followups.followups}
    drafts = guard_drafts(drafts, messages, allowed)
    archive = archive_candidates(messages, priorities)
    return DraftOutput(
        drafts=drafts,
        archive_suggestions=archive,
        verification=verify(messages, priorities, tasks, followups, drafts, archive),
        draft_source=draft_source,  # type: ignore[arg-type]
    )
