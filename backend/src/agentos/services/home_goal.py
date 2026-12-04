"""Read chores, repairs and appliances out of a typed Home goal.

"my kitchen tap is leaking and plan this week's chores" should schedule something even when
the Home form was left empty: the repair becomes a one-off job for today, and "chores" with no
saved list becomes a usual weekly set spread over the week (not all on one morning).
"""

import re
from datetime import date, timedelta

from agentos.domain.home import Appliance, ApplianceKind, Chore

_REPAIR = re.compile(
    r"\b(?:leak(?:s|ing|y)?|broken|break(?:s|ing)?|not working|stopped working|"
    r"doesn'?t work|won'?t (?:work|start|turn on)|repair|fix|clogged|blocked|cracked|"
    r"tripping|faulty|dripping)\b",
    re.IGNORECASE,
)
_CHORES_ASKED = re.compile(
    r"\b(?:chores?|house ?work|home tasks?|cleaning schedule|clean(?:ing)? (?:the )?house)\b",
    re.IGNORECASE,
)
# (words that name it, chore, every N days)
_NAMED: tuple[tuple[str, str, int], ...] = (
    (r"laundry|wash(?:ing)? clothes", "Laundry", 7),
    (r"dishes|utensils", "Wash the dishes", 1),
    (r"vacuum|mop|sweep|floors?", "Sweep and mop the floors", 3),
    (r"dust(?:ing)?", "Dust the furniture", 7),
    (r"bathroom|toilet clean", "Clean the bathroom", 7),
    (r"bed ?sheets?|linen", "Change the bedsheets", 7),
    (r"trash|garbage|bins?", "Take out the trash", 2),
    (r"plants?", "Water the plants", 2),
    (r"iron(?:ing)?", "Ironing", 7),
    (r"fridge clean|clean (?:the )?fridge", "Clean out the fridge", 14),
    (r"groceries|grocery run", "Grocery run", 7),
)
_WEEKLY: tuple[tuple[str, int], ...] = (
    ("Laundry", 7),
    ("Sweep and mop the floors", 3),
    ("Clean the bathroom", 7),
    ("Change the bedsheets", 7),
    ("Dust the furniture", 7),
    ("Take out the trash", 2),
    ("Grocery run", 7),
)
_APPLIANCES: tuple[tuple[str, ApplianceKind, str], ...] = (
    (r"\bac\b|air ?conditioner", "air_conditioner", "AC"),
    (r"water purifier|\bro\b", "water_purifier", "Water purifier"),
    (r"geyser|water heater", "geyser", "Geyser"),
    (r"fridge|refrigerator", "refrigerator", "Refrigerator"),
    (r"chimney", "chimney", "Kitchen chimney"),
    (r"washing machine", "washing_machine", "Washing machine"),
    (r"smoke (?:detector|alarm)", "smoke_detector", "Smoke detector"),
    (r"\bcar\b", "car", "Car"),
)
_SERVICE = re.compile(r"\b(?:service|servicing|maintenance|clean(?:ing)?|filter|check)\b", re.I)
_CLAUSE = re.compile(r"\s*(?:,|;|\band\b|\balso\b|\bthen\b|\bplus\b)\s*", re.IGNORECASE)
_LEAD = re.compile(r"^(?:please\s+|also\s+|my\s+|the\s+|our\s+)+", re.IGNORECASE)


def _clauses(goal: str) -> list[str]:
    return [c.strip(" .!?") for c in _CLAUSE.split(goal) if c and c.strip(" .!?")]


def chores_from_goal(goal: str, today: date, known: tuple[Chore, ...] = ()) -> list[Chore]:
    """Extra chores the goal asks for, beyond the ones already given."""
    have = {c.name.casefold() for c in known}
    found: list[Chore] = []

    def add(chore: Chore) -> None:
        if chore.name.casefold() not in have and len(found) + len(known) < 30:
            have.add(chore.name.casefold())
            found.append(chore)

    for clause in _clauses(goal):
        if _REPAIR.search(clause) and not _CHORES_ASKED.search(clause):
            job = _LEAD.sub("", clause)
            job = _LEAD.sub("", re.sub(r"^(?:fix|repair)\s+", "", job, flags=re.IGNORECASE))
            add(Chore(name=f"Fix: {job}"[:120], every_days=1, once=True))
    named = False
    for words, name, every in _NAMED:
        if re.search(rf"\b(?:{words})\b", goal, re.IGNORECASE):
            named = True
            add(Chore(name=name, every_days=every))
    if _CHORES_ASKED.search(goal) and not named and not known:
        # Spread the week: one new chore a day, each first due on its own day.
        for offset, (name, every) in enumerate(_WEEKLY):
            first = today + timedelta(days=offset)
            add(Chore(name=name, every_days=every, last_done=first - timedelta(days=every)))
    return found


def appliances_from_goal(goal: str, known: tuple[Appliance, ...] = ()) -> list[Appliance]:
    """Appliances the goal asks to service or clean, beyond the ones already given."""
    kinds = {a.kind for a in known}
    found = []
    for clause in _clauses(goal):
        if not _SERVICE.search(clause) or _REPAIR.search(clause):
            continue  # a broken appliance is a repair job, not routine service
        for words, kind, name in _APPLIANCES:
            if kind not in kinds and re.search(words, clause, re.IGNORECASE):
                kinds.add(kind)
                found.append(Appliance(name=name, kind=kind))
    return found[: max(0, 20 - len(known))]
