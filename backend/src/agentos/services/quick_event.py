"""One calendar event from a typed goal ("dentist friday 5pm", "call with Riya tomorrow 11:30").

Deterministic: the date, time and length are read with small rules, the rest of the goal is
the title. Nothing is guessed silently: a missing time is reported as `assumed`, so the
approval card says "no time given, set to 10:00" and you can deny it and retype.
"""

import re
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta

from agentos.domain.missions import MissionValidationError

DEFAULT_TIME = time(10, 0)
DEFAULT_MINUTES = 60

_WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
_MONTHS = (
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
)  # fmt: skip
_MONTH = r"(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*"
_DAY = r"(\d{1,2})(?:st|nd|rd|th)?"
_FILLER = re.compile(
    r"\b(?:please|pls|can you|could you|add|put|map|mark|block|create|schedule|set up|book|"
    r"remind me (?:about|of|to)?|remind me|an? (?:event|meeting|reminder) (?:for|called)?|"
    r"(?:on|to|in|into) (?:my |the )?(?:google )?calendar|on it|it)\b",
    re.IGNORECASE,
)


@dataclass
class QuickEvent:
    summary: str
    start: datetime
    end: datetime
    assumed: list[str] = field(default_factory=list)

    def describe(self) -> str:
        when = f"{self.start:%a %d %b %Y, %H:%M}–{self.end:%H:%M}"
        note = f" ({'; '.join(self.assumed)})" if self.assumed else ""
        return f"Add '{self.summary}' to your calendar on {when}{note}"


def _take(pattern: str, text: str) -> tuple[re.Match[str] | None, str]:
    """Find a pattern and cut it out of the text, so what remains becomes the title."""
    match = re.search(pattern, text, re.IGNORECASE)
    if not match:
        return None, text
    return match, f"{text[: match.start()]} {text[match.end() :]}"


def _date(text: str, today: date) -> tuple[date | None, str]:
    m, text = _take(r"\bday after tomorrow\b", text)
    if m:
        return today + timedelta(days=2), text
    m, text = _take(r"\b(?:tomorrow|tmrw|tmr)\b", text)
    if m:
        return today + timedelta(days=1), text
    m, text = _take(r"\b(?:today|tonight)\b", text)
    if m:
        return today, text
    m, text = _take(rf"\b(next )?({'|'.join(_WEEKDAYS)}|mon|tue|wed|thu|fri|sat|sun)\b", text)
    if m:
        wanted = next(i for i, d in enumerate(_WEEKDAYS) if d.startswith(m.group(2).lower()))
        ahead = (wanted - today.weekday()) % 7 or 7  # "friday" on a Friday means next week
        return today + timedelta(days=ahead), text
    for pattern, day_group, month_group in (
        (rf"\b{_DAY} {_MONTH}\b", 1, 2),
        (rf"\b{_MONTH} {_DAY}\b", 2, 1),
    ):
        m, rest = _take(pattern, text)
        if m:
            month = _MONTHS.index(m.group(month_group).lower()[:3]) + 1
            return _future(int(m.group(day_group)), month, today), rest
    m, rest = _take(r"\b(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?\b", text)  # 5/12 is 5 December
    if m:
        return _future(int(m.group(1)), int(m.group(2)), today, m.group(3)), rest
    return None, text


def _future(day: int, month: int, today: date, year: str | None = None) -> date:
    try:
        if year:
            return date(int(year) + (2000 if len(year) == 2 else 0), month, day)
        found = date(today.year, month, day)
        return found if found >= today else date(today.year + 1, month, day)
    except ValueError:
        raise MissionValidationError(f"{day}/{month} is not a date") from None


def _time(text: str) -> tuple[time | None, str]:
    m, text = _take(r"\b(?:at )?(\d{1,2})(?:[:.](\d{2}))? ?(am|pm)\b", text)
    if m:
        hour, minute = int(m.group(1)) % 12, int(m.group(2) or 0)
        hour += 12 if m.group(3).lower() == "pm" else 0
        return _clock(hour, minute), text
    m, text = _take(r"\b(?:at )?([01]?\d|2[0-3])[:.]([0-5]\d)\b", text)
    if m:
        return _clock(int(m.group(1)), int(m.group(2))), text
    m, text = _take(r"\bat (\d{1,2})\b", text)
    if m:  # "at 5": office hours read as the afternoon
        hour = int(m.group(1))
        return _clock(hour + 12 if 1 <= hour <= 7 else hour, 0), text
    for word, at in (("noon", 12), ("midnight", 0), ("morning", 9), ("afternoon", 15),
                     ("evening", 18), ("night", 20)):  # fmt: skip
        m, text = _take(rf"\b(?:in the |this )?{word}\b", text)
        if m:
            return time(at, 0), text
    return None, text


def _clock(hour: int, minute: int) -> time:
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise MissionValidationError(f"{hour}:{minute:02d} is not a time")
    return time(hour, minute)


def _minutes(text: str) -> tuple[int | None, str]:
    m, text = _take(r"\bfor (\d+(?:\.\d+)?) ?(h|hrs?|hours?|m|mins?|minutes?)\b", text)
    if m:
        amount = float(m.group(1))
        minutes = amount * 60 if m.group(2).lower().startswith("h") else amount
        return max(5, min(int(minutes), 12 * 60)), text
    m, text = _take(r"\bfor (?:an?|one) hour\b", text)
    if m:
        return 60, text
    m, text = _take(r"\bfor half an hour\b", text)
    return (30, text) if m else (None, text)


def parse_event(goal: str, now: datetime) -> QuickEvent:
    """Read one event from a goal. `now` must be timezone-aware (your local time)."""
    text = " ".join(goal.split())
    if not text:
        raise MissionValidationError("Describe the event, e.g. 'dentist friday 5pm'")
    assumed: list[str] = []
    minutes, text = _minutes(text)
    on, text = _date(text, now.date())
    at, text = _time(text)
    if at is None:
        at = DEFAULT_TIME
        assumed.append(f"no time given, set to {DEFAULT_TIME:%H:%M}")
    if on is None:
        on = (
            now.date()
            if datetime.combine(now.date(), at, now.tzinfo) > now
            else (now.date() + timedelta(days=1))
        )
        assumed.append("no date given, set to the next " + f"{at:%H:%M}")
    if minutes is None:
        minutes = DEFAULT_MINUTES
    title = _FILLER.sub(" ", text)
    title = re.sub(r"\b(?:on|at|for|from|by)\s*$", "", " ".join(title.split()), flags=re.I)
    title = re.sub(r"^(?:on|at|for|to|a|an)\b\s*", "", title, flags=re.I).strip(" ,.-:")
    # "tomorrow is my holiday": once the date is cut out, "is my" is left over, not the title.
    title = re.sub(r"^(?:is|are|will be)\s+(?:my\s+|our\s+)?", "", title, flags=re.I)
    if not title:
        raise MissionValidationError("Say what the event is, e.g. 'dentist friday 5pm'")
    start = datetime.combine(on, at, now.tzinfo)
    if start < now - timedelta(minutes=1):
        raise MissionValidationError(f"{start:%a %d %b %H:%M} has already passed")
    return QuickEvent(
        summary=title[0].upper() + title[1:300],
        start=start,
        end=start + timedelta(minutes=minutes),
        assumed=assumed,
    )
