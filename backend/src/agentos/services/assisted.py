"""Assisted browsing gate: may AgentOS drive a browser on this site for you?

Only when BOTH are true: you switched it on (AGENTOS_ASSISTED_BROWSING=1), and the
Site Registry records that the site's terms and robots.txt allow automation, with the
evidence. Every grocery and shopping site currently in the registry forbids it, so this
gate refuses for all of them; AgentOS ships no browser automation for them. Even where
allowed, it would be an approval-tier action that stops before checkout and never
touches payment, address, login or CAPTCHA screens.
"""

import os

from agentos.domain.base import Definition
from agentos.domain.sites import Site

FLAG = "AGENTOS_ASSISTED_BROWSING"


class AssistedStatus(Definition):
    site: str
    available: bool
    reason: str


def assisted_status(site: Site) -> AssistedStatus:
    if site.automation == "forbidden":
        return AssistedStatus(
            site=site.id,
            available=False,
            reason=f"{site.name} does not allow automation: {site.automation_evidence}",
        )
    if site.automation != "allowed":
        return AssistedStatus(
            site=site.id,
            available=False,
            reason=f"{site.name}'s automation policy has not been reviewed, so it is off.",
        )
    if os.environ.get(FLAG) != "1":
        return AssistedStatus(
            site=site.id,
            available=False,
            reason=f"Assisted browsing is off. Set {FLAG}=1 to allow it on permitted sites.",
        )
    # No site is "allowed" today, and no automation backend ships; refuse until both exist.
    return AssistedStatus(
        site=site.id,
        available=False,
        reason="No assisted-browsing backend is installed in this build.",
    )
