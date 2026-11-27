"""Site Registry: the places agents hand you off to (never scraped, never ordered from).

An agent turns a product or destination into a search link on the site you chose;
you open it and do anything further yourself. Links are built only from verified
templates, stay on the site's own domain, and never carry personal data.
"""

import re
from collections.abc import Iterable
from datetime import date
from typing import Literal, Self
from urllib.parse import quote_plus, urlsplit

from pydantic import Field, field_validator, model_validator

from agentos.domain.activity import ACTIVITY_ICONS, clean_subject
from agentos.domain.base import Definition, Identifier

SiteCategory = Literal["grocery", "travel", "shopping"]
Capability = Literal["search_handoff", "open_only"]
# Whether the site's terms and robots.txt permit browser automation (assisted browsing).
Automation = Literal["allowed", "forbidden", "unknown"]
QUERY_MAX = 120

# Things that must never travel in a URL: email addresses and phone numbers.
_EMAIL = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")
_PHONE = re.compile(r"(?:\+?\d[\s-]?){10,}")


def _on_domain(url: str, domain: str) -> bool:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    return (
        parts.scheme == "https"
        and parts.username is None
        and parts.password is None
        and (host == domain or host.endswith("." + domain))
    )


class AppRating(Definition):
    """A store's public app rating: how well people rate it and how many do (dated, sourced)."""

    rating: float = Field(ge=0, le=5)
    ratings: int = Field(ge=0)
    source: str = Field(min_length=1, max_length=200)
    checked: date


class Site(Definition):
    id: Identifier
    name: str = Field(min_length=1, max_length=60)
    category: SiteCategory
    domain: str = Field(pattern=r"^[a-z0-9-]+(\.[a-z0-9-]+)+$", max_length=100)
    home_url: str = Field(max_length=300)
    search_url: str | None = Field(default=None, max_length=300)
    icon: str
    capabilities: tuple[Capability, ...] = Field(min_length=1)
    verified: date | None = None
    note: str | None = Field(default=None, max_length=300)
    automation: Automation = "unknown"
    automation_evidence: str | None = Field(default=None, max_length=400)
    automation_checked: date | None = None
    app: AppRating | None = None

    @field_validator("icon")
    @classmethod
    def allowlisted_icon(cls, value: str) -> str:
        if value not in ACTIVITY_ICONS:
            raise ValueError(f"Unknown icon: {value}")
        return value

    @model_validator(mode="after")
    def consistent(self) -> Self:
        if not _on_domain(self.home_url, self.domain):
            raise ValueError(f"{self.id}: home_url must be https on {self.domain}")
        searchable = "search_handoff" in self.capabilities
        if searchable == ("open_only" in self.capabilities):
            raise ValueError(f"{self.id}: exactly one of search_handoff / open_only")
        if searchable:
            if self.search_url is None or self.search_url.count("{query}") != 1:
                raise ValueError(f"{self.id}: search_url needs exactly one {{query}}")
            if self.verified is None:
                raise ValueError(f"{self.id}: a search link must record when it was verified")
            if not _on_domain(self.search_url.replace("{query}", "x"), self.domain):
                raise ValueError(f"{self.id}: search_url must be https on {self.domain}")
        elif self.search_url is not None:
            raise ValueError(f"{self.id}: open_only sites have no search_url")
        if self.automation != "unknown" and (
            not self.automation_evidence or self.automation_checked is None
        ):
            raise ValueError(f"{self.id}: an automation policy needs its evidence and date")
        return self


class Handoff(Definition):
    site: Identifier
    url: str
    query: str | None
    searched: bool  # False: the site only opens its home page


def safe_query(text: str) -> str:
    """A short product/place query, or ValueError if it is empty or looks personal."""
    query = clean_subject(text)
    if query is None:
        raise ValueError("Empty search query")
    if _EMAIL.search(query) or _PHONE.search(query):
        raise ValueError("Search links never carry email addresses or phone numbers")
    return query[:QUERY_MAX]


class SiteRegistry:
    def __init__(self, sites: Iterable[Site]) -> None:
        self._sites: dict[str, Site] = {}
        for site in sites:
            if site.id in self._sites:
                raise ValueError(f"Duplicate site: {site.id}")
            self._sites[site.id] = site

    def all(self, category: SiteCategory | None = None) -> list[Site]:
        return [s for s in self._sites.values() if category is None or s.category == category]

    def get(self, site_id: str) -> Site:
        if site_id not in self._sites:
            raise KeyError(f"Unknown site: {site_id}")
        return self._sites[site_id]

    def domains(self) -> dict[str, str]:
        return {site.id: site.domain for site in self._sites.values()}

    def handoff(self, site_id: str, query: str | None) -> Handoff:
        """The link you open: a search on the site, or its home page for open_only sites."""
        site = self.get(site_id)
        if site.search_url is None or query is None:
            return Handoff(site=site.id, url=site.home_url, query=None, searched=False)
        clean = safe_query(query)
        url = site.search_url.replace("{query}", quote_plus(clean))
        if not _on_domain(url, site.domain):  # defence in depth; templates are validated
            raise ValueError("Hand-off left the site's domain")
        return Handoff(site=site.id, url=url, query=clean, searched=True)


_ACTIVE = SiteRegistry(())


def activate(registry: SiteRegistry) -> None:
    """Install the registry loaded at startup (contracts recheck hand-off links with it)."""
    global _ACTIVE
    _ACTIVE = registry


def active_sites() -> SiteRegistry:
    return _ACTIVE
