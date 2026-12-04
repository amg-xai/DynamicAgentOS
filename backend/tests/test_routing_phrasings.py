"""Everyday phrasings (short, long, Hinglish, no verbs) reach the right role.

Each line is a goal someone typed; the role is where it must go. "calendar" is the single
event flow (staged straight for approval). Add a line whenever a real goal is misrouted.
"""

from pathlib import Path

import pytest

from agentos.adapters.manifests import load_registry
from agentos.services.routing import route_goal

ROLES = load_registry(Path(__file__).resolve().parents[2] / "packages").roles()

CASES = {
    "food": [
        "Paneer butter masala for 2 tonight, I have nothing at home, order everything from Blinkit",
        "I have eggs, onion and bread. Make breakfast for 2 and get the rest from Blinkit",
        "dal chawal for 4",
        "make me something with paneer",
        "what should i cook tonight",
        "need milk bread eggs",
        "order atta and dal from zepto",
        "biryani for 6 people",
        "kuch khane ko banao 2 logo ke liye",
        "ghar mein aloo pyaaz hai kya banau",
        "dinner ideas under 300",
        "grocery list for the week",
        "buy vegetables for this week",
        "i'm hungry, quick lunch",
        "chicken curry for 3",
        "breakfast for tomorrow",
        "groceries from bigbasket",
        "buy tomatoes and potatoes",
    ],
    "shopping": [
        "Find the best wireless earbuds under 2000 with ANC on Amazon",
        "best phone under 20000",
        "buy a laptop for college under 60k",
        "suggest a good mixer grinder",
        "compare iphone 15 vs pixel 8",
        "need running shoes size 9",
        "gift for my mom under 1500",
        "cheapest 55 inch tv",
        "bluetooth speaker recommendation",
        "washing machine for family of 4",
    ],
    "trip": [
        "Plan a 3-day trip to Jaipur for 2 next weekend under 15000",
        "goa trip in january",
        "weekend getaway near bangalore",
        "plan a honeymoon in kerala",
        "manali 5 days budget 25000",
        "book hotels in udaipur for 2 nights",
        "itinerary for 2 days in delhi",
        "vacation with family in december",
    ],
    "mail": [
        "Triage my inbox and draft replies to anything urgent",
        "check my email",
        "reply to my boss's email",
        "any important mails today",
        "clean up my inbox",
        "summarise my unread emails",
    ],
    "assistant": [
        "DBMS exam in 14 days: build my study timetable, add it to my calendar and set reminders",
        "physics exam next week plan everything",
        "prepare me for my maths exam on 20 dec with reminders",
    ],
    "student": [
        "make a study timetable for DBMS and OS",
        "explain photosynthesis with a quiz",
        "notes on operating systems deadlocks",
        "study plan for gate",
    ],
    "calendar": [
        "Dentist appointment Saturday 11am for 30 min",
        "Call with Riya tomorrow 6pm",
        "meeting with team monday 10am",
        "doctor appointment on 12 dec at 4pm",
        "block 2 hours tomorrow for gym",
        "lunch with priya friday 1pm",
        "interview on wednesday at 3",
        "add my sister's birthday party on 20 dec 7pm to calendar",
    ],
    "home": [
        "Remind me to pay the electricity bill on 10 dec",
        "remind me to water plants every morning",
        "fix the leaking tap",
        "ac service due",
        "set up bedtime routine for lights",
        "pay rent reminder on 1st",
    ],
    "creator": [
        "Write a 5-minute YouTube script on how UPI works",
        "instagram reel ideas for my cafe",
        "youtube video on budgeting",
        "write a podcast intro",
        "thumbnail ideas for tech video",
    ],
    "developer": [
        "fix the failing tests in my repo",
        "review my pull request",
        "there's a bug in the login page",
    ],
}


@pytest.mark.parametrize(
    ("role", "goal"), [(role, goal) for role, goals in CASES.items() for goal in goals]
)
def test_goal_reaches_its_role(role: str, goal: str) -> None:
    assert route_goal(goal, ROLES).role_id == role
