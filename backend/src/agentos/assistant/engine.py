"""How a question becomes an answer.

1. Intent: a greeting, "open approvals", "plan a trip to Goa" (start a mission), "talk to a
   person" (handoff) or a question. Actions are only offered as buttons; nothing runs here.
2. Follow-ups ("and in demo mode?") are joined with the previous question for retrieval.
3. FAQ fast path: a question that means the same as an FAQ gets that FAQ, no model call.
4. Retrieval (hybrid index). Below the relevance threshold: "not in the docs", logged.
5. With a model: it writes the answer from the retrieved chunks only and cites them; uncited
   answers are not trusted. Without one (demo, budget used, provider down): extractive.
"""

import re
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from agentos.assistant.index import Hit, HybridIndex, tokens
from agentos.assistant.knowledge import Chunk

Mode = Literal["faq", "model", "extractive", "unknown", "action", "smalltalk"]
Intent = Literal["question", "navigate", "start", "handoff", "greeting"]

FAQ_MATCH = 0.72  # same meaning as an FAQ question (bge-small cosine, tuned on the FAQ)
FAQ_SURE = 0.80  # above this the FAQ is used even if other passages rank higher
RELEVANT = 0.55  # best passage similarity for a grounded answer
KEYWORD_ONLY = 0.5  # without embeddings: share of query words a passage must contain
MAX_CONTEXT = 5

SCREENS = {
    "approval": "approvals",
    "mission": "missions",
    "role": "roles",
    "deck": "deck",
    "live": "live",
    "autopilot": "autopilot",
    "integration": "integrations",
    "memory": "memory",
    "help": "help",
    "faq": "help",
    "command": "command",
}

# "this app", "the platform", "here" mean AgentOS: retrieval should know.
_SELF = re.compile(
    r"\b(?:this|the|your)\s+(?:app|application|platform|project|tool|system|product|site|website|software)\b",
    re.IGNORECASE,
)
_HERE = re.compile(r"\bhere\b(?=[\s?.!]*$)", re.IGNORECASE)
# The overview question, however it is phrased (after "this app" became "AgentOS").
_ABOUT = re.compile(
    r"^\s*(?:what\s+(?:is|does)\s+AgentOS(?:\s+(?:do|for|about))?|what\s+can\s+i\s+do\s+in\s+AgentOS"
    r"|(?:explain|describe)\s+(?:the\s+)?(?:purpose\s+of\s+)?AgentOS|purpose\s+of\s+AgentOS"
    r"|what\s+is\s+the\s+purpose\s+of\s+AgentOS)\s*[?.!]*\s*$",
    re.IGNORECASE,
)
_GREETING = re.compile(
    r"^\s*(?:hi|hello|hey|hiya|good (?:morning|afternoon|evening)|namaste"
    r"|thanks?|thank you|ok(?:ay)?|cool|great)\b[\s!.?]*$",
    re.IGNORECASE,
)
_HANDOFF = re.compile(
    r"\b(?:human|real person|a person|someone|support|operator|admin)\b.*"
    r"|\b(?:talk|speak|chat)\s+(?:to|with)\b",
    re.IGNORECASE,
)
_NAVIGATE = re.compile(
    r"^\s*(?:please\s+)?(?:open|go to|show(?: me)?|take me to|navigate to)\s+(?:the\s+)?(\w+)",
    re.IGNORECASE,
)
_QUESTION = re.compile(
    r"^\s*(?:what|why|how|when|where|which|who|whose|can|could|should|would|will|is|are"
    r"|do|does|did|was|were|explain|tell me|help me understand)\b|\?\s*$",
    re.IGNORECASE,
)
_TASK = re.compile(
    r"^\s*(?:please\s+)?(?:plan|find|fix|write|make|create|triage|cook|suggest|schedule|compare|book|draft|prepare|study|research|build)\b",
    re.IGNORECASE,
)
_CONNECTOR = re.compile(
    r"^\s*(?:and|also|but|what about|how about|and if|then|so|same for)\b", re.IGNORECASE
)
_PRONOUN = re.compile(r"\b(?:it|that|this|they|them|those|there|its)\b", re.IGNORECASE)


@dataclass
class Action:
    kind: Literal["open", "start", "handoff", "faq"]
    label: str
    screen: str = ""
    role: str = ""
    goal: str = ""
    link: str = ""

    def as_dict(self) -> dict[str, str]:
        return {k: v for k, v in self.__dict__.items() if v}


@dataclass
class Source:
    id: str
    label: str
    link: str
    kind: str
    excerpt: str

    @classmethod
    def of(cls, chunk: Chunk) -> "Source":
        return cls(chunk.id, chunk.label, chunk.link, chunk.kind, chunk.text[:240])


@dataclass
class Answer:
    text: str
    mode: Mode
    intent: Intent
    sources: list[Source] = field(default_factory=list)
    actions: list[Action] = field(default_factory=list)
    suggestions: list[str] = field(default_factory=list)
    note: str = ""  # e.g. why the model was not used
    query: str = ""  # what was searched (after follow-up joining)

    def as_dict(self) -> dict[str, Any]:
        return {
            "text": self.text,
            "mode": self.mode,
            "intent": self.intent,
            "sources": [s.__dict__ for s in self.sources],
            "actions": [a.as_dict() for a in self.actions],
            "suggestions": self.suggestions,
            "note": self.note,
        }


Router = Callable[[str], tuple[str, str] | None]  # goal -> (role_id, role_name)
Writer = Callable[[str, list[dict[str, str]], list[dict[str, str]]], Awaitable[dict[str, Any]]]


def classify(message: str, router: Router | None) -> tuple[Intent, Action | None]:
    if _GREETING.match(message):
        return "greeting", None
    if (match := _NAVIGATE.match(message)) and not _QUESTION.match(message):
        word = re.sub(r"(?:ies)$", "y", match[1].lower()).rstrip("s")
        if screen := SCREENS.get(word):
            return "navigate", Action("open", f"Open {screen.capitalize()}", screen=screen)
    if _HANDOFF.search(message) and re.search(
        r"\b(?:talk|speak|contact|chat|reach|need|want)\b", message, re.I
    ):
        return "handoff", Action("handoff", "Send this conversation to the operator")
    if _TASK.match(message) and not _QUESTION.match(message) and router:
        if routed := router(message):
            role, name = routed
            return "start", Action("start", f"Plan it with {name}", role=role, goal=message.strip())
    return "question", None


def search_query(message: str, history: Sequence[dict[str, str]]) -> str:
    """The text to search for: follow-ups carry the previous question; 'this app' is AgentOS."""

    def own(text: str) -> str:
        return _HERE.sub("in AgentOS", _SELF.sub("AgentOS", text))

    query = own(message)
    previous = next((h["content"] for h in reversed(history) if h.get("role") == "user"), "")
    follow_up = _CONNECTOR.match(message) or (
        _PRONOUN.search(message) and len(tokens(message)) <= 6
    )
    if previous and follow_up:
        query = f"{own(previous)} {query}"
    return query.strip()


def relevant(hits: list[Hit], semantic: bool) -> list[Hit]:
    if not hits:
        return []
    if semantic:
        return [
            h
            for h in hits
            if (h.similarity or 0) >= RELEVANT or (h.coverage >= 0.75 and h.keyword >= 0.6)
        ]
    return [h for h in hits if h.coverage >= KEYWORD_ONLY and h.keyword > 0.2]


_SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9`\"(])")


def extract(query: str, hits: list[Hit], limit: int = 3) -> str:
    """The sentences of the best passages that share the most words with the question."""
    words = set(tokens(query))
    best = hits[0].chunk
    if best.kind == "faq":
        return best.text
    sentences = [s.strip() for s in _SENTENCE.split(best.text.replace("\n", " ")) if s.strip()]
    ranked = sorted(
        range(len(sentences)), key=lambda i: (-len(words & set(tokens(sentences[i]))), i)
    )
    keep = sorted(ranked[:limit])
    return " ".join(sentences[i] for i in keep) if keep else best.text[:600]


def suggestions_for(hits: list[Hit], asked: str) -> list[str]:
    seen = {asked.strip().lower()}
    out = []
    for hit in hits:
        if hit.chunk.kind == "faq" and hit.chunk.heading.lower() not in seen:
            seen.add(hit.chunk.heading.lower())
            out.append(hit.chunk.heading)
    return out[:3]


SMALLTALK = (
    "Hi! I'm the AgentOS assistant. Ask me how AgentOS works: approvals, demo and live mode, "
    "Google Calendar, grocery hand-offs, model allowances, or what any role does."
)
UNKNOWN = (
    "I couldn't find that in the AgentOS documentation, so I won't guess. I answer questions "
    "about AgentOS itself: its roles, approvals, modes, integrations and setup."
)


async def answer(
    message: str,
    history: Sequence[dict[str, str]],
    index: HybridIndex,
    *,
    router: Router | None = None,
    writer: Writer | None = None,
    writer_unavailable: str = "",
) -> Answer:
    intent, action = classify(message, router)
    starters = [c.heading for c in index.chunks if c.kind == "faq"][:3]
    if intent == "greeting":
        return Answer(SMALLTALK, "smalltalk", intent, suggestions=starters)
    if intent == "navigate" and action:
        return Answer(
            f"Opening {action.screen.capitalize()} for you.", "action", intent, actions=[action]
        )
    if intent == "handoff" and action:
        return Answer(
            "I can pass this conversation to the AgentOS operator: it lands in their inbox with "
            "your messages. Press the button to send it.",
            "action",
            intent,
            actions=[action],
        )
    if intent == "start" and action:
        return Answer(
            f"That's a task for {action.label.removeprefix('Plan it with ')}. I can open its form "
            "with your goal filled in; you review and create the mission there.",
            "action",
            intent,
            actions=[action],
        )

    query = search_query(message, history)
    match = index.faq_match(query)
    about = next((c for c in index.chunks if c.source == "faq:what"), None)
    if about and _ABOUT.search(query):
        match = (about, 1.0)  # "what is AgentOS / what can I do here": the overview, any index
    hits = index.search(query, 8)
    # A clear FAQ match wins; a borderline one only if the full search agrees it is the best.
    if match and (
        match[1] >= FAQ_SURE or (match[1] >= FAQ_MATCH and hits and hits[0].chunk.id == match[0].id)
    ):
        chunk = match[0]
        return Answer(
            chunk.text,
            "faq",
            intent,
            sources=[Source.of(chunk)],
            actions=[Action("faq", "Open in Help", link=chunk.link)],
            suggestions=suggestions_for([h for h in hits if h.chunk.id != chunk.id], chunk.heading),
            query=query,
        )
    hits = relevant(hits, index.semantic)
    if not hits:
        return Answer(UNKNOWN, "unknown", intent, suggestions=starters, query=query)
    context = hits[:MAX_CONTEXT]
    suggestions = suggestions_for(hits, message)
    if writer:
        try:
            written = await writer(
                message,
                [{"role": h["role"], "content": h["content"][:1500]} for h in history[-6:]],
                [{"id": h.chunk.id, "title": h.chunk.label, "text": h.chunk.text} for h in context],
            )
            cited = [h for h in context if h.chunk.id in set(written.get("sources") or [])]
            text = str(written.get("answer", "")).strip()
            if written.get("found") is False:
                return Answer(
                    UNKNOWN, "unknown", intent, suggestions=suggestions or starters, query=query
                )
            if text and cited:
                return Answer(
                    text,
                    "model",
                    intent,
                    [Source.of(h.chunk) for h in cited],
                    suggestions=suggestions,
                    query=query,
                )
            note = "The AI answer cited no retrieved source, so it was not used."
        except Exception as exc:  # provider down, budget used, invalid output
            note = f"AI answer unavailable ({str(exc)[:120]}); showing the documentation directly."
    else:
        note = writer_unavailable
    return Answer(
        extract(query, context),
        "extractive",
        intent,
        [Source.of(h.chunk) for h in context[:3]],
        suggestions=suggestions,
        note=note,
        query=query,
    )
