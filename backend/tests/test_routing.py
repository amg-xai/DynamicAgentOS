"""Goal routing: the intent of a goal picks the role, not a stray keyword."""

from pathlib import Path

import pytest

from agentos.adapters.manifests import load_registry
from agentos.domain.missions import MissionValidationError
from agentos.services.routing import normalise, route_goal

ROLES = load_registry(Path(__file__).resolve().parents[2] / "packages").roles()


@pytest.mark.parametrize(
    ("goal", "role", "intent"),
    [
        ("TRIAGE MY INBOX AND DRAFT MAILS", "mail", "Handling email"),
        ("draft a mail to my landlord", "mail", "Handling email"),
        ("order milk, eggs and bread", "food", "Buying groceries"),
        ("buy atta and dal", "food", "Buying groceries"),
        ("add tomatoes and onions to my blinkit cart", "food", "Buying groceries"),
        ("make paneer butter masala tonight", "food", "Cooking a dish"),
        ("what should i eat tonight", "food", "Deciding what to cook"),
        ("buy wireless earbuds under 2000", "shopping", "Choosing a product"),
        ("find the best monitor for coding", "shopping", "Choosing a product"),
        ("plan a 3 day trip to jaipur under 15000", "trip", "Planning a trip"),
        ("I have a maths test tomorrow", "student", "Preparing for a test"),
        ("make notes on photosynthesis", "student", "Studying"),
        (
            "Exam in 20 days: schedule, calendar, reminders and email my study partner.",
            "assistant",
            "Exam preparation end to end",
        ),
        ("remind me to water the plants every sunday", "home", "A home reminder"),
        ("fix the failing test in calculator", "developer", "Fixing code"),
        ("write a youtube script about focus", "creator", "Making content"),
    ],
)
def test_goals_route_by_intent(goal: str, role: str, intent: str) -> None:
    decision = route_goal(goal, ROLES)
    assert (decision.role_id, decision.intent) == (role, intent)


@pytest.mark.parametrize(
    "goal",
    [
        "tomorrow is my holiday, map it on the calendar",
        "dentist appointment friday 5pm",
        "meeting with Riya tomorrow at 11:30",
    ],
)
def test_a_single_event_goes_to_your_calendar_not_a_role(goal: str) -> None:
    decision = route_goal(goal, ROLES)
    assert (decision.role_id, decision.intent) == ("calendar", "A calendar event")


def test_an_exam_plan_with_a_calendar_still_goes_to_the_assistant() -> None:
    decision = route_goal(
        "Exam in 20 days: schedule, calendar, reminders and email my study partner.", ROLES
    )
    assert decision.role_id == "assistant"


def test_plurals_match_once() -> None:
    assert normalise("Emails, groceries and tomatoes") == " email grocery and tomato "
    assert route_goal("check my unread emails", ROLES).matched == ("email", "unread")


def test_unknown_goals_are_rejected() -> None:
    with pytest.raises(MissionValidationError, match="Unsupported goal"):
        route_goal("tell me a joke", ROLES)
