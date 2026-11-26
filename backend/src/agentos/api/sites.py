"""Site Registry API: which sites agents may hand you off to, and your choice per category."""

from typing import get_args

from fastapi import APIRouter, HTTPException, Query

from agentos.adapters.workspace import WorkspaceStore
from agentos.domain.base import Definition, Identifier
from agentos.domain.governance import UserRole, require_operator
from agentos.domain.sites import Handoff, Site, SiteCategory, SiteRegistry
from agentos.services.assisted import AssistedStatus, assisted_status

# Preferences live with the other role preferences, under this pseudo-role.
PREFERENCE_ROLE = "sites"
CATEGORIES: tuple[str, ...] = get_args(SiteCategory)


class SiteChoice(Definition):
    site_id: Identifier


class SitesView(Definition):
    sites: tuple[Site, ...]
    preferred: dict[str, str | None]


def preferred_site(sites: SiteRegistry, memory: WorkspaceStore, category: str) -> str | None:
    """Your saved site for a category, if it still exists in that category."""
    saved = next((p.value for p in memory.preferences(PREFERENCE_ROLE) if p.key == category), None)
    if not isinstance(saved, str):
        return None
    try:
        return saved if sites.get(saved).category == category else None
    except KeyError:
        return None


def sites_router(*, role: UserRole, sites: SiteRegistry, memory: WorkspaceStore) -> APIRouter:
    router = APIRouter()

    def category_or_404(category: str) -> str:
        if category not in CATEGORIES:
            raise HTTPException(404, f"Unknown site category {category}")
        return category

    @router.get("/sites")
    def list_sites(category: SiteCategory | None = None) -> SitesView:
        return SitesView(
            sites=tuple(sites.all(category)),
            preferred={c: preferred_site(sites, memory, c) for c in CATEGORIES},
        )

    @router.put("/sites/preferred/{category}")
    def choose_site(category: str, choice: SiteChoice) -> SitesView:
        require_operator(role)
        category_or_404(category)
        try:
            site = sites.get(choice.site_id)
        except KeyError:
            raise HTTPException(404, f"Unknown site {choice.site_id}") from None
        if site.category != category:
            raise HTTPException(422, f"{site.name} is a {site.category} site, not {category}")
        memory.set_preference(PREFERENCE_ROLE, category, site.id)
        return list_sites()

    @router.delete("/sites/preferred/{category}")
    def clear_site(category: str) -> SitesView:
        require_operator(role)
        memory.delete_preference(PREFERENCE_ROLE, category_or_404(category))
        return list_sites()

    @router.get("/sites/{site_id}/assisted")
    def assisted(site_id: str) -> AssistedStatus:
        """Whether AgentOS may drive a browser on this site for you, and why (not)."""
        try:
            return assisted_status(sites.get(site_id))
        except KeyError:
            raise HTTPException(404, f"Unknown site {site_id}") from None

    @router.get("/sites/{site_id}/handoff")
    def preview_handoff(
        site_id: str, q: str | None = Query(default=None, max_length=400)
    ) -> Handoff:
        """The exact link an agent would give you. Read-only; nothing is opened server-side."""
        try:
            return sites.handoff(site_id, q)
        except KeyError:
            raise HTTPException(404, f"Unknown site {site_id}") from None
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None

    return router
