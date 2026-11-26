"""Deterministic free-text goal routing from role manifests. No model is involved.

A goal routes to exactly one role when that role's declared keywords clearly win.
No match, or a tie, is rejected with the list of supported roles, matching the
existing "unsupported plans are rejected before execution" behaviour.
"""

import re

from pydantic import Field

from agentos.domain.base import Definition, Identifier
from agentos.domain.missions import MissionValidationError
from agentos.domain.roles import RolePackage


class RouteCandidate(Definition):
    role_id: Identifier
    score: int = Field(ge=0)
    matched: tuple[str, ...]


class RouteDecision(Definition):
    role_id: Identifier
    role_name: str
    score: int
    matched: tuple[str, ...]
    alternatives: tuple[RouteCandidate, ...]


def _score(goal: str, role: RolePackage) -> RouteCandidate:
    text = " " + re.sub(r"[^a-z0-9₹ ]+", " ", goal.casefold()) + " "
    matched = tuple(
        keyword
        for keyword in role.keywords
        if f" {re.sub(r'[^a-z0-9₹ ]+', ' ', keyword.casefold()).strip()} " in text
    )
    # Phrases are more specific than single words.
    score = sum(2 if " " in keyword.strip() else 1 for keyword in matched)
    return RouteCandidate(role_id=role.id, score=score, matched=matched)


def route_goal(goal: str, roles: list[RolePackage]) -> RouteDecision:
    if not goal.strip():
        raise MissionValidationError("Describe a goal to route")
    routable = [role for role in roles if role.keywords]
    candidates = sorted(
        (_score(goal, role) for role in routable), key=lambda item: (-item.score, item.role_id)
    )
    supported = ", ".join(role.name for role in sorted(routable, key=lambda r: r.id))
    if not candidates or candidates[0].score == 0:
        raise MissionValidationError(
            f"Unsupported goal: no registered role handles it. Supported roles: {supported}"
        )
    best = candidates[0]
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
    )
