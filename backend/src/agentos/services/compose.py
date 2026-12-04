"""A new email from a typed goal: "email riya@example.com asking to move tomorrow's meeting".

The address comes from the goal; the rest of the goal is what the email should say. The model
writes it (Mail allowance); without a model, or with the allowance used up, a plain, correct
email is written from your words and the card says so. Nothing is sent here: the email is
staged for your approval and goes out only after you hold to approve it.
"""

import re
from dataclasses import dataclass

from agentos.domain.agents import AgentDefinition
from agentos.domain.missions import MissionValidationError

EMAIL = re.compile(r"[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}")
_LEAD = re.compile(
    r"^\s*(?:please\s+|pls\s+|can you\s+|could you\s+)?"
    r"(?:send\s+(?:an?\s+)?(?:e-?mail|mail|message)"
    r"|write\s+(?:an?\s+)?(?:e-?mail|mail|message)|draft\s+(?:an?\s+)?(?:e-?mail|mail)"
    r"|e-?mail|mail|message|write)\s*(?:to\s+)?",
    re.IGNORECASE,
)
_NOT_A_NAME = re.compile(
    r"^(?:info|hr|admin|support|contact|hello|team|office|sales|careers|jobs|noreply|no-reply"
    r"|mail|help|accounts?|billing|enquiry|enquiries|principal|dean|registrar)$",
    re.IGNORECASE,
)

WRITER = AgentDefinition(
    id="mail_composer",
    name="Email writer",
    description="Writes one new email from what you asked for.",
    role="mail",
    instructions=(
        "You write one email on behalf of the user, from their request. Write the best version"
        " of what they asked for: clear, natural, warm and to the point, in the tone the request"
        " implies (polite and professional unless they say otherwise; Indian English is fine)."
        " Rules: say only what the request says or clearly implies. Never invent facts, dates,"
        " times, prices, names, attachments or promises. No placeholders in square brackets."
        " Greet the recipient by name when the request or the address gives one, otherwise"
        " 'Hello,'. Keep it short: 2 to 4 short paragraphs. End with a polite closing line and"
        " 'Best regards,' on its own line; do not add a name after it unless the request gives"
        " the user's name. The subject is specific and under 70 characters. Plain text only."
    ),
    input_schema={
        "type": "object",
        "properties": {
            "to": {"type": "string"},
            "recipient_name": {"type": "string"},
            "request": {"type": "string"},
        },
        "required": ["to", "recipient_name", "request"],
        "additionalProperties": False,
    },
    output_schema={
        "type": "object",
        "properties": {
            "subject": {"type": "string", "minLength": 1, "maxLength": 120},
            "body": {"type": "string", "minLength": 1, "maxLength": 3000},
        },
        "required": ["subject", "body"],
        "additionalProperties": False,
    },
)


@dataclass
class EmailRequest:
    to: str
    recipient_name: str  # "" when the address gives none
    request: str  # what the email should say, in your words


@dataclass
class EmailDraft:
    to: str
    subject: str
    body: str
    written_by: str  # "model" or "template"


def read_request(goal: str) -> EmailRequest:
    """The one address in the goal and what to say. Several addresses: name one per goal."""
    addresses = list(dict.fromkeys(m.group(0).strip(".") for m in EMAIL.finditer(goal)))
    if not addresses:
        raise MissionValidationError(
            "Put the recipient's email address in the goal, e.g. 'email riya@example.com"
            " asking to move our meeting to Friday'"
        )
    if len(addresses) > 1:
        raise MissionValidationError(
            "One recipient per email: name one address, then send another goal for the next"
        )
    to = addresses[0]
    rest = EMAIL.sub(" ", goal)
    rest = _LEAD.sub("", " ".join(rest.split())).strip(" ,.:;-")
    rest = re.sub(r"^(?:to|at|on)\s+", "", rest, flags=re.IGNORECASE)
    if len(rest.split()) < 2:
        raise MissionValidationError(
            f"Say what the email to {to} should say, e.g. 'asking to move our meeting to Friday'"
        )
    return EmailRequest(to=to, recipient_name=name_from_address(to), request=rest[:1500])


def name_from_address(address: str) -> str:
    """'riya.sharma@x.com' -> 'Riya'; role mailboxes and numbers give ''."""
    local = address.split("@", 1)[0]
    first = re.split(r"[._+\-\d]", local)[0]
    if len(first) < 2 or _NOT_A_NAME.match(first) or not first.isalpha():
        return ""
    return first.capitalize()


# Pronouns about the recipient become "you": "tell him the party is at 8" -> "the party is at 8".
_YOU = [
    (r"\b(?:him|her|them)\b", "you"),
    (r"\b(?:his|their)\b", "your"),
    (r"\b(?:he|she|they) (?:is|are)\b", "you are"),
    (r"\b(?:he|she|they) (?:was|were)\b", "you were"),
    (r"\b(?:he|she|they) (?:has|have)\b", "you have"),
    (r"\b(?:he|she|they)\b", "you"),
]
_TO_YOU = r"(?:\s+(?:him|her|them|you))?"
# Each kind of email: how the goal starts, the opening sentence, the subject, the closing line.
_KINDS: list[tuple[str, str, str, str, str]] = [
    # (kind, pattern for the start of the goal, opening, subject, closing)
    (
        "ask_if",
        rf"^(?:asking|ask|requesting|request){_TO_YOU}\s+(?:if|whether)\s+",
        "I wanted to ask if {x}.",
        "Quick question",
        "Please let me know. Thank you!",
    ),
    (
        "ask_for",
        rf"^(?:asking|ask|requesting|request){_TO_YOU}\s+for\s+",
        "I wanted to request {x}.",
        "Request for {x}",
        "Please let me know if that is possible.",
    ),
    (
        "ask_you_to",
        r"^(?:asking|ask|requesting|request)\s+(?:him|her|them|you)\s+to\s+",
        "Could you please {x}?",
        "Request: {x}",
        "Thank you in advance.",
    ),
    (
        "ask_to",
        r"^(?:asking|ask|requesting|request)\s+to\s+",
        "I wanted to ask if we could {x}.",
        "Request to {x}",
        "Please let me know if that works for you.",
    ),
    (
        "thank",
        rf"^(?:thanking|thank|thanks){_TO_YOU}\s+(?:you\s+)?(?:for\s+)?",
        "Thank you so much for {x}.",
        "Thank you",
        "Thanks again.",
    ),
    (
        "remind",
        rf"^(?:reminding|remind){_TO_YOU}\s+(?=about\s|of\s|that\s|to\s)",
        "Just a friendly reminder {x}.",
        "Reminder: {x}",
        "Thank you.",
    ),
    (
        "remind",
        rf"^(?:reminding|remind){_TO_YOU}\s+",
        "Just a friendly reminder about {x}.",
        "Reminder: {x}",
        "Thank you.",
    ),
    (
        "invite",
        rf"^(?:inviting|invite){_TO_YOU}\s+(?:to\s+|for\s+)?",
        "I would love to invite you to {x}.",
        "Invitation: {x}",
        "Please let me know if you can make it.",
    ),
    (
        "sorry",
        r"^(?:apologi[sz]ing|apologi[sz]e|saying sorry|say sorry|sorry)\s+(?:for\s+)?",
        "I am sorry for {x}.",
        "Apologies for {x}",
        "Thank you for understanding.",
    ),
    (
        "tell",
        rf"^(?:telling|tell|informing|inform|letting|let){_TO_YOU}\s+(?:know\s+)?",
        "I wanted to let you know {x}.",
        "{X}",
        "Please let me know if you have any questions.",
    ),
    (
        "about",
        r"^(?:about|regarding|re:?)\s+",
        "I am writing about {x}.",
        "{X}",
        "Please let me know your thoughts.",
    ),
]


def _you(text: str) -> str:
    for pattern, word in _YOU:
        text = re.sub(pattern, word, text, flags=re.IGNORECASE)
    return text


def _subject(text: str) -> str:
    """A short subject from the request: its main clause, without the reasons."""
    main = re.split(
        r"\s+(?:because|since|as I|as we|so that|so I|but)\b|[,;.!?]", text, maxsplit=1
    )[0]
    main = re.sub(r"^(?:that|to|if|whether|about|of)\s+", "", main.strip(), flags=re.IGNORECASE)
    main = main[:1].upper() + main[1:]
    if len(main) > 60:
        main = main[:57].rsplit(" ", 1)[0] + "…"
    return main or "Hello"


def template_draft(req: EmailRequest) -> EmailDraft:
    """A clear, polite email from your words, for when no model may write it."""
    text = " ".join(req.request.strip().rstrip(".!?").split())
    opening, subject_form, closing = "{x}.", "{X}", "Please let me know if you have any questions."
    for _kind, pattern, said, subj, close in _KINDS:
        match = re.match(pattern, text, re.IGNORECASE)
        if match and text[match.end() :].strip():
            text = text[match.end() :].strip()
            opening, subject_form, closing = said, subj, close
            break
    else:
        if re.match(r"^that\b", text, re.IGNORECASE):
            opening, subject_form = "I wanted to let you know {x}.", "{X}"
    text = _you(text)
    sentence = opening.format(x=text)
    sentence = sentence[0].upper() + sentence[1:]
    short = _subject(text)
    subject = subject_form.format(x=short[:1].lower() + short[1:], X=short)
    if subject == "Quick question" and re.match(r"^you are\b", text, re.IGNORECASE):
        subject = "Are you" + short[7:] + "?"  # "you are free for lunch" -> "Are you free..."
    subject = subject[0].upper() + subject[1:]
    greeting = f"Hi {req.recipient_name}," if req.recipient_name else "Hello,"
    body = f"{greeting}\n\nI hope you are doing well. {sentence}\n\n{closing}\n\nBest regards,"
    return EmailDraft(to=req.to, subject=subject[:120], body=body, written_by="template")
