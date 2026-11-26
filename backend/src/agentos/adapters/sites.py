"""Load packages/sites.json into a SiteRegistry (and the activity site allowlist)."""

import json
from pathlib import Path
from typing import Literal

from pydantic import Field, ValidationError

from agentos.domain.activity import register_site_domains
from agentos.domain.base import Definition
from agentos.domain.sites import Site, SiteRegistry, activate


class SitesManifest(Definition):
    kind: Literal["sites"]
    version: Literal[1]
    notes: str = ""
    sites: tuple[Site, ...] = Field(max_length=100)


class SitesError(ValueError):
    pass


def load_sites(path: Path) -> SiteRegistry:
    """A missing file means no sites (hand-offs are simply unavailable)."""
    if not path.is_file():
        registry = SiteRegistry(())
    else:
        try:
            manifest = SitesManifest.model_validate(json.loads(path.read_text(encoding="utf-8")))
            registry = SiteRegistry(manifest.sites)
        except (OSError, ValueError, ValidationError) as exc:
            raise SitesError(f"{path}: {exc}") from exc
    register_site_domains(registry.domains())
    activate(registry)
    return registry
