"""Agent activity: what an agent is doing, where, shown live in Mission Control.

Activity is always built by code from real tool inputs/outputs (or an agent's own
deterministic step), never written by a model. Everything here is display data drawn
from untrusted sources, so it is validated, sanitised and size-capped.
"""

import unicodedata
from collections.abc import Mapping
from typing import Any, Literal, Self
from urllib.parse import urlsplit

from pydantic import Field, field_validator, model_validator

from agentos.domain.autonomy import IntegrationMode
from agentos.domain.base import Definition, Identifier

ActivityVerb = Literal[
    "think", "read", "search", "compare", "select", "draft", "handoff", "wait_approval", "schedule"
]

# Lucide icon names the frontend knows how to draw. Anything else is rejected.
ACTIVITY_ICONS = frozenset(
    {
        "brain",
        "search",
        "globe",
        "map-pin",
        "map",
        "route",
        "plane",
        "hotel",
        "train-front",
        "mail",
        "mail-open",
        "inbox",
        "pen-line",
        "calendar",
        "calendar-plus",
        "clock",
        "house",
        "lightbulb",
        "plug",
        "thermometer",
        "shopping-cart",
        "shopping-basket",
        "store",
        "chef-hat",
        "refrigerator",
        "list-checks",
        "scale",
        "hand",
        "bell",
        "book-open",
        "graduation-cap",
        "file-text",
        "external-link",
        "check-circle",
        "sparkles",
    }
)

SUBJECT_MAX = 120
URL_MAX = 2000

# Site id -> domain. Filled by the Site Registry; empty means no site is accepted yet.
_SITE_DOMAINS: dict[str, str] = {}


def register_site_domains(domains: Mapping[str, str]) -> None:
    """Install the known sites (id -> bare domain, e.g. "blinkit.com")."""
    _SITE_DOMAINS.clear()
    _SITE_DOMAINS.update({key: value.lower() for key, value in domains.items()})


def known_sites() -> dict[str, str]:
    return dict(_SITE_DOMAINS)


def clean_subject(value: object) -> str | None:
    """Untrusted text -> one short display line, or None when nothing is left."""
    if value is None:
        return None
    text = unicodedata.normalize("NFKC", str(value))
    # Whitespace (tabs, newlines) becomes a space; other control and format characters
    # (NUL, bidi overrides, zero-width) are dropped; runs of spaces collapse to one.
    text = "".join(
        " " if c.isspace() else c
        for c in text
        if c.isspace() or unicodedata.category(c) not in {"Cc", "Cf"}
    )
    text = " ".join(text.split())
    if not text:
        return None
    return text if len(text) <= SUBJECT_MAX else text[: SUBJECT_MAX - 1] + "…"


class Activity(Definition):
    agent_id: Identifier
    verb: ActivityVerb
    icon: str
    site: Identifier | None = None
    subject: str | None = Field(default=None, max_length=SUBJECT_MAX)
    count: int | None = Field(default=None, ge=0, le=1_000_000)
    url: str | None = Field(default=None, max_length=URL_MAX)
    mode: IntegrationMode | None = None

    @field_validator("icon")
    @classmethod
    def allowlisted_icon(cls, value: str) -> str:
        if value not in ACTIVITY_ICONS:
            raise ValueError(f"Unknown activity icon: {value}")
        return value

    @field_validator("subject", mode="before")
    @classmethod
    def sanitised_subject(cls, value: object) -> str | None:
        return clean_subject(value)

    @model_validator(mode="after")
    def site_and_url(self) -> Self:
        if self.site is not None and self.site not in _SITE_DOMAINS:
            raise ValueError(f"Unknown site: {self.site}")
        if self.url is not None:
            if self.site is None:
                raise ValueError("A hand-off URL needs its site")
            parts = urlsplit(self.url)
            host = (parts.hostname or "").lower()
            domain = _SITE_DOMAINS[self.site]
            if (
                parts.scheme != "https"
                or parts.username is not None
                or parts.password is not None
                or not (host == domain or host.endswith("." + domain))
            ):
                raise ValueError("Hand-off URLs must be https on the site's own domain")
        return self


class ToolActivitySpec(Definition):
    """How a tool's real inputs/outputs become an activity line."""

    verb: ActivityVerb
    icon: str
    # Input keys joined (in order) into the subject, e.g. ("kind", "destination_iata").
    subject_inputs: tuple[Identifier, ...] = ()
    # Fixed subject when no input says it well, e.g. "travel times".
    subject_text: str | None = Field(default=None, max_length=SUBJECT_MAX)
    # Output key giving the count: a list counts its items, an int is used as is.
    count_output: Identifier | None = None

    @field_validator("icon")
    @classmethod
    def allowlisted_icon(cls, value: str) -> str:
        return Activity.allowlisted_icon(value)

    def subject(self, inputs: Mapping[str, Any]) -> str | None:
        parts = [str(inputs[key]) for key in self.subject_inputs if inputs.get(key) is not None]
        return clean_subject(" ".join(parts)) if parts else clean_subject(self.subject_text)

    def count(self, outputs: Mapping[str, Any] | None) -> int | None:
        if outputs is None or self.count_output is None:
            return None
        value = outputs.get(self.count_output)
        if isinstance(value, list):
            return len(value)
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
            return value
        return None
