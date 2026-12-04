"""Free-text goal routing: what you mean (intent), then which role does it. No model is involved.

Two signals, both deterministic and explainable:
- Intent: phrase patterns over the whole goal ("order milk and eggs" is buying groceries,
  "draft mails" is email, "remind me to water the plants" is a home chore). An intent
  names the role and outweighs single keywords, so "buy atta and dal" goes to Food, not
  Shopping, and "my holiday, put it on the calendar" is not a trip.
- Keywords each role declares in its manifest (phrases count double).
Words are compared in a simple singular form, so "mails", "groceries" and "tomatoes" match.
No match, or a tie, is rejected with the list of supported roles, matching the existing
"unsupported plans are rejected before execution" behaviour.
"""

import re
from dataclasses import dataclass

from pydantic import Field

from agentos.domain.base import Definition, Identifier
from agentos.domain.missions import MissionValidationError
from agentos.domain.roles import RolePackage
from agentos.services.basket import GENERAL_STORE, split_items, store_for


class RouteCandidate(Definition):
    role_id: Identifier
    score: int = Field(ge=0)
    matched: tuple[str, ...]


# Not a role package: single calendar events are staged straight for approval.
CALENDAR_ROLE_ID = "calendar"
CALENDAR_ROLE_NAME = "Your calendar"
# Not a role package either: a goal naming an email address is a new email to write and send.
COMPOSE_ROLE_ID = "compose"
COMPOSE_ROLE_NAME = "New email"
_ADDRESS = re.compile(r"[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}")
_READING = re.compile(
    r"\b(?:summar|digest|unread|inbox|check|read|search|find|show|list|archive|triage)\w*\b"
    r"(?:(?!\b(?:write|send|tell|ask|reply)\b).)*\b(?:e-?mails?|mails?|messages?)\s+from\b",
    re.IGNORECASE,
)


class RouteDecision(Definition):
    role_id: Identifier
    role_name: str
    score: int
    matched: tuple[str, ...]
    alternatives: tuple[RouteCandidate, ...]
    intent: str | None = None  # what the goal was understood as ("Buying groceries")


# ------------------------------------------------------------------ normalising


def _singular(word: str) -> str:
    if len(word) <= 3 or word.endswith(("ss", "us", "is")):
        return word
    if word.endswith("ies"):
        return word[:-3] + "y"
    if word.endswith(("toes", "ches", "shes", "xes")):  # tomatoes, not shoes
        return word[:-2]
    if word.endswith("s"):
        return word[:-1]
    return word


def normalise(text: str) -> str:
    """Lower case, punctuation removed, each word in a simple singular form, space padded."""
    words = re.sub(r"[^a-z0-9₹ ]+", " ", text.casefold()).split()
    return " " + " ".join(_singular(w) for w in words) + " "


# ------------------------------------------------------------------ intents


def _any(words: str) -> str:
    return r"(?:" + "|".join(w.replace(" ", r"\s") for w in words.split(",")) + r")"


GROCERY = _any(
    "milk,egg,bread,atta,flour,maida,dal,rice,paneer,tofu,tomato,onion,potato,vegetable,"
    "veggie,sabzi,fruit,banana,apple,mango,orange,grape,butter,curd,yogurt,dahi,ghee,oil,"
    "sugar,salt,jaggery,masala,spice,chicken,mutton,fish,prawn,coriander,dhaniya,chilli,"
    "garlic,ginger,lemon,cheese,biscuit,tea,coffee,maggi,noodle,pasta,cereal,oat,poha,"
    "suji,besan,juice,cream,grocery,ration,kirana,capsicum,spinach,palak,carrot,"
    "cucumber,cabbage,cauliflower,pea,chana,rajma,soya,honey,jam,ketchup,water bottle,"
    "aloo,pyaaz,pyaz,tamatar,bhindi,gobhi,doodh,anda,chawal,sabji,vegetable"
)
PRODUCT = _any(
    "laptop,phone,smartphone,mobile,iphone,earbud,earphone,headphone,headset,monitor,tv,"
    "television,smartwatch,watch,keyboard,mouse,camera,tablet,ipad,speaker,charger,"
    "power bank,printer,router,ssd,hard disk,pendrive,shoe,sneaker,backpack,phone cover,"
    "chair,desk,fridge,refrigerator,washing machine,microwave,mixer,trimmer,"
    "jacket,tshirt,t shirt,jeans,kurta,perfume,gadget,console,controller,gpu,processor,"
    "gift,saree,dress,handbag,wallet,sunglass,mattress,sofa,air purifier,"
    "air conditioner,water purifier,vacuum cleaner,iron,kettle,induction,cooker,bicycle,"
    "helmet,toy"
)
DISH = _any(
    "biryani,curry,paneer butter masala,butter chicken,pulao,khichdi,paratha,roti,dosa,"
    "idli,upma,sandwich,salad,soup,omelette,pasta,pizza,noodle,fried rice,dal makhani,"
    "chole,rajma chawal,sabzi,kheer,halwa,cake,smoothie,dal chawal,dal tadka,dal fry,"
    "chicken curry,tikka,korma,kebab,momo,chaat,pav bhaji,poha,thali,aloo paratha,"
    "aloo gobi,bhindi masala,paneer tikka,palak paneer,shahi paneer,matar paneer,egg curry,"
    "fish curry,maggi,chowmein,manchurian,sambar,rasam,curd rice,lemon rice,khichri"
)
# Places people plan trips to (a place alone is not a trip; with days, nights or budget it is).
DEST = _any(
    "goa,manali,shimla,kerala,jaipur,udaipur,jodhpur,jaisalmer,ladakh,leh,kashmir,srinagar,"
    "rishikesh,haridwar,ooty,coorg,munnar,darjeeling,gangtok,sikkim,meghalaya,shillong,"
    "andaman,pondicherry,puducherry,varanasi,agra,mumbai,delhi,bangalore,bengaluru,mysore,"
    "hyderabad,chennai,kolkata,pune,amritsar,mussoorie,nainital,dharamshala,kasol,spiti,"
    "hampi,gokarna,lonavala,mahabaleshwar,alleppey,kochi,wayanad,dubai,bali,thailand,"
    "bangkok,phuket,singapore,malaysia,vietnam,maldives,sri lanka,nepal,bhutan,paris,"
    "london,europe,switzerland,japan,tokyo,new york,usa"
)
GET = _any("buy,order,get,add,need,purchase,reorder,restock,bring,pick up,send")


@dataclass(frozen=True)
class Intent:
    role_id: str | None  # None: a recognised request no role handles yet
    label: str
    pattern: re.Pattern[str]
    weight: int


def _intent(role_id: str | None, label: str, pattern: str, weight: int) -> Intent:
    return Intent(role_id, label, re.compile(pattern), weight)


INTENTS: tuple[Intent, ...] = (
    # Food & groceries
    _intent("food", "Buying groceries", rf" {GET} (?:.* )?{GROCERY} ", 8),
    _intent("food", "Buying groceries", rf" {GROCERY} (?:.* )?(?:cart|delivered|delivery) ", 8),
    _intent("food", "Buying groceries", rf" {GROCERY} (?:and|,) (?:.* )?{GROCERY} ", 5),
    _intent(
        "food",
        "Deciding what to cook",
        r" what (?:to|can i|should i|do i|shall i|could i) (?:cook|make|eat|have) ",
        8,
    ),
    _intent("food", "Cooking a dish", rf" (?:cook|make|prepare|try) (?:.* )?{DISH} ", 8),
    _intent("food", "Cooking a meal", r" (?:cook|make|prepare) (?:.* )?(?:tonight|today) ", 6),
    _intent("food", "Cooking from what you have", r" i have (?:.* )?(?:at home|in the fridge)", 6),
    # A dish named on its own ("biryani for 6", "dal chawal for 4") is a meal to plan.
    _intent("food", "Cooking a dish", rf" {DISH} ", 6),
    _intent("food", "Deciding what to cook", r" (?:make|cook) (?:me )?(?:something|anything) ", 7),
    # Hinglish: "kuch khane ko banao", "aloo pyaaz hai kya banau"
    _intent(
        "food",
        "Deciding what to cook",
        r" (?:khana|khane|banao|banau|banaun|banaye|pakao|nashta|bhojan|kya banau) ",
        7,
    ),
    # Shopping (products)
    _intent("shopping", "Choosing a product", rf" {PRODUCT} ", 4),
    _intent(
        "shopping",
        "Choosing a product",
        rf" (?:buy|find|best|cheapest|compare|recommend|suggest|need) (?:.* )?{PRODUCT} ",
        4,
    ),
    _intent("shopping", "Watching a price", r" (?:price drop|price alert|track the price) ", 6),
    _intent("shopping", "Choosing a gift", r" (?:gift|present) (?:for|idea) ", 6),
    # Email
    _intent("mail", "Handling email", r" (?:inbox|e mail|email|mail|gmail|unread|newsletter) ", 6),
    _intent(
        "mail",
        "Replying to email",
        r" (?:draft|write|send|compose) (?:a |an |the )?(?:reply|replie|response|mail|email) ",
        6,
    ),
    # Trips
    _intent(
        "trip",
        "Planning a trip",
        r" (?:trip|travel|tour|getaway|vacation|itinerary|holiday) (?:to|in|around) ",
        6,
    ),
    _intent("trip", "Booking travel", r" (?:book|find) (?:a |an |the )?(?:hotel|flight|stay) ", 6),
    _intent(
        "trip",
        "Planning a trip",
        r" (?:honeymoon|getaway|vacation|backpacking|road trip|trek|itinerary|sightseeing) ",
        6,
    ),
    _intent(
        "trip",
        "Planning a trip",
        rf" {DEST} (?:.* )?(?:\d+ (?:day|night)|budget|trip|weekend|week|hotel|stay|visit) "
        rf"| (?:\d+ (?:day|night)|weekend|trip|visit|go to|going to|travel to) (?:.* )?{DEST} ",
        6,
    ),
    # Study
    _intent(
        "student", "Studying", r" (?:make|create|write|give me) (?:.* )?(?:note|quiz|flashcard)", 5
    ),
    _intent("student", "Planning study time", r" (?:study plan|timetable|revision plan) ", 5),
    _intent(
        "student",
        "Preparing for a test",
        r" (?:a|my|the|an) (?:[a-z]+ ){0,2}(?:test|viva|quiz|midterm|mid sem|end sem) "
        r"(?:on|in|tomorrow|next|today|this|at) ",
        5,
    ),
    _intent(
        "assistant",
        "Exam preparation end to end",
        r" exam (?:.* )?(?:calendar|reminder|partner|email|everything) ",
        7,
    ),
    # Home
    _intent(
        "home",
        "Running the home",
        r" (?:turn|switch) (?:on|off) | (?:light|fan|geyser|ac|heater|plant|laundry|dish|"
        r"garbage|trash|chore|cleaning|appliance|electricity bill|power bill) ",
        5,
    ),
    _intent(
        "home",
        "Fixing something at home",
        r" (?:leak|leaking|tap|pipe|plumber|electrician|carpenter|ac service|service due"
        r"|maintenance|repair|broken|seepage|pest|rent|maid|cook salary|society bill) ",
        6,
    ),
    _intent(
        "home",
        "A home reminder",
        r" remind me to (?:.* )?(?:water|clean|wash|change|pay|switch|turn) ",
        6,
    ),
    # Developer
    _intent(
        "developer",
        "Fixing code",
        r" (?:bug|stack trace|traceback|exception|failing test|unit test|pull request|repo) ",
        5,
    ),
    # Creator
    _intent(
        "creator",
        "Making content",
        r" (?:youtube|reel|youtube short|video|podcast|thumbnail|instagram) ",
        4,
    ),
    # One calendar event, staged straight for your approval (no role mission).
    _intent(
        None,
        "A calendar event",
        r" (?:on|to|in|into) (?:my |the )?calendar "
        r"| (?:map|put|add|block|mark) (?:it |this )?(?:on|in) ",
        6,
    ),
    _intent(
        None,
        "A calendar event",
        r" (?:meeting|appointment|appt|dentist|doctor|interview|call with|catch up|catchup"
        r"|standup|stand up|sync with|birthday party|haircut|lunch with|dinner with"
        r"|breakfast with|coffee with|drinks with|date with|party|class|lecture|gym|yoga"
        r"|movie with|flight at|train at) .*"
        r"(?:today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday"
        r"| \d{1,2} ?(?:am|pm)| \d{1,2} \d\d (?:am|pm )?| at \d)",
        7,  # a time and a person or place beats "lunch" meaning food
    ),
    _intent(
        None,
        "A calendar event",
        r" block (?:out )?(?:\d+ |an |a |one |two )?(?:hour|hr|min|minute|slot|time|evening"
        r"|morning|afternoon) ",
        7,
    ),
)


def detect_intents(goal: str) -> list[Intent]:
    text = normalise(goal)
    found: list[Intent] = []
    for intent in INTENTS:
        if intent.pattern.search(text) and all(
            (f.role_id, f.label) != (intent.role_id, intent.label) for f in found
        ):
            found.append(intent)
    return found


# ------------------------------------------------------------------ routing


def _score(goal: str, role: RolePackage, intents: list[Intent]) -> RouteCandidate:
    text = normalise(goal)
    seen: set[str] = set()
    matched: list[str] = []
    for keyword in role.keywords:
        form = normalise(keyword)
        if form in text and form not in seen:  # "email" and "emails" count once
            seen.add(form)
            matched.append(keyword)
    # Phrases are more specific than single words.
    score = sum(2 if " " in keyword.strip() else 1 for keyword in matched)
    score += sum(i.weight for i in intents if i.role_id == role.id)
    return RouteCandidate(role_id=role.id, score=score, matched=tuple(matched))


_BUYING = re.compile(
    r"\b(?:buy|order|purchase|get me|add|cart|shop(?:ping)?|need to get)\b", re.IGNORECASE
)
_COOKING = re.compile(
    r"\b(?:cook|recipe|make|dish|hungry|lunch|dinner|breakfast|meal)\b", re.IGNORECASE
)


def route_goal(goal: str, roles: list[RolePackage]) -> RouteDecision:
    if not goal.strip():
        raise MissionValidationError("Describe a goal to route")
    if _ADDRESS.search(goal) and not _READING.search(goal):
        return RouteDecision(
            role_id=COMPOSE_ROLE_ID,
            role_name=COMPOSE_ROLE_NAME,
            score=10,
            matched=(),
            alternatives=(),
            intent="Writing an email",
        )
    routable = [role for role in roles if role.keywords]
    known = {role.id for role in routable}
    intents = [i for i in detect_intents(goal) if i.role_id is None or i.role_id in known]
    candidates = sorted(
        (_score(goal, role, intents) for role in routable),
        key=lambda item: (-item.score, item.role_id),
    )
    supported = ", ".join(role.name for role in sorted(routable, key=lambda r: r.id))
    best = candidates[0] if candidates else None
    role_intent = max(
        (i for i in intents if best and i.role_id == best.role_id),
        key=lambda i: i.weight,
        default=None,
    )
    unhandled = next((i for i in intents if i.role_id is None), None)
    # A request no role handles wins over a stray keyword (but not over a clear role intent).
    if unhandled and (role_intent is None or role_intent.weight < unhandled.weight):
        return RouteDecision(
            role_id=CALENDAR_ROLE_ID,
            role_name=CALENDAR_ROLE_NAME,
            score=unhandled.weight,
            matched=(),
            alternatives=(),
            intent=unhandled.label,
        )
    if best is None or best.score == 0:
        raise MissionValidationError(
            f"Unsupported goal: no registered role handles it. Supported roles: {supported}"
        )
    # Groceries mixed with other things ("earbuds, a charger and milk") is a shopping list:
    # Shopping researches the main thing and fills Amazon and Blinkit carts with the rest.
    buying = _BUYING.search(goal) and not _COOKING.search(goal)
    things = split_items(goal) if buying and best.role_id in ("food", "shopping") else []
    stores = {t.store for t in things}
    # Several things, at least one of them not groceries, and Amazon involved: either the
    # goal mixes stores, or it names Amazon for all of them ("... from amazon").
    general = any(store_for(t.name) == GENERAL_STORE for t in things)
    mixed = len(things) > 1 and GENERAL_STORE in stores and general
    if mixed and "shopping" in known:
        shop = next(role for role in routable if role.id == "shopping")
        return RouteDecision(
            role_id=shop.id,
            role_name=shop.name,
            score=max(best.score, 1),
            matched=best.matched,
            alternatives=tuple(c for c in candidates if c.role_id != shop.id and c.score > 0),
            intent="Shopping for several things",
        )
    if len(candidates) > 1 and candidates[1].score == best.score:
        tied = ", ".join(c.role_id for c in candidates if c.score == best.score)
        raise MissionValidationError(
            f"Ambiguous goal: it matches {tied} equally. Choose a role explicitly."
        )
    role = next(role for role in routable if role.id == best.role_id)
    return RouteDecision(
        role_id=role.id,
        role_name=role.name,
        score=best.score,
        matched=best.matched,
        alternatives=tuple(c for c in candidates[1:] if c.score > 0),
        intent=role_intent.label if role_intent else None,
    )
