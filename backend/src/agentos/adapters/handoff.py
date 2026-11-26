"""Report a site hand-off as activity: "here is the search on <site>", never a visit.

Display only: it does not change any task output, so existing contracts are untouched.
A site that is unknown or a query that is unsafe (e.g. contains an email) is skipped.
"""

from collections.abc import Callable

from agentos.domain.activity import Activity
from agentos.domain.agents import AgentDefinition, ExecutionContext
from agentos.domain.sites import active_sites
from agentos.services.tools import ToolRegistry

# category ("travel", "shopping", ...) -> your saved site id, if any
SiteChooser = Callable[[str], str | None]
DEFAULTS = {"travel": "booking_com", "shopping": "amazon_in", "grocery": "blinkit"}


def no_preference(category: str) -> str | None:
    return None


def report_handoff(
    tools: ToolRegistry,
    agent: AgentDefinition,
    context: ExecutionContext,
    choose: SiteChooser,
    category: str,
    query: str,
) -> None:
    sites = active_sites()
    site_id = choose(category) or DEFAULTS.get(category)
    if site_id is None:
        return
    try:
        site = sites.get(site_id)
        link = sites.handoff(site.id, query)
        activity = Activity(
            agent_id=agent.id,
            verb="handoff",
            icon=site.icon,
            site=site.id,
            subject=link.query or f"{site.name} home page",
            url=link.url,
        )
    except (KeyError, ValueError):
        return
    tools.record_activity(agent, context, activity)
