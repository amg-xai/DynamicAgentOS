"""Deterministic Shopping Assistant steps. Arithmetic and ranking are code, not a model.

Product titles, specs and review snippets are untrusted: they are sanitised, scanned
for injected instructions, and flagged offers are never shortlisted. Links shown to
you are the provider's result URLs, never generated text. There is no purchase path.
"""

import csv
import io
import math
import re
from collections import Counter
from typing import Any

from agentos.domain.shopping import (
    Candidate,
    Check,
    Compared,
    CompareOutput,
    Offer,
    Pick,
    PricePoint,
    RecommendOutput,
    Requirements,
    RequirementsOutput,
    ReviewsOutput,
    ReviewSummary,
    SearchOutput,
    ShoppingRequest,
)
from agentos.services.basket import GENERAL_STORE, split_items
from agentos.services.untrusted import injection_flags, sanitise

_BUDGET = re.compile(
    r"\b(?:under|below|less than|within|upto|up to|max(?:imum)?|budget(?: of)?|for)\s*"
    r"(?:₹|rs\.?|inr|\$|usd|€|£)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|lakh|lac|l)?\b",
    re.I,
)
_FILLER = re.compile(
    r"\b(find|me|i|want|need|buy|get|a|an|the|best|good|cheap|some|please|recommend|"
    r"suggest|looking|for|to|with|of|my|show|top|options?)\b",
    re.I,
)
_STOP = {"with", "and", "for", "the", "new", "edition", "pack", "combo", "black", "white"}
_POSITIVE = re.compile(
    r"\b(great|excellent|best|comfortable|good|accurate|premium|solid|long|love|amazing)\b", re.I
)
_NEGATIVE = re.compile(
    r"\b(average|poor|plasticky|expensive|bad|issue|broke|heavy|weak|no wireless|cheap feel)\b",
    re.I,
)
_NEGATED = {"no", "n/a", "none", "false", "0", "-"}


# ------------------------------------------------------------------ requirements


def parse_budget(text: str) -> float | None:
    match = _BUDGET.search(text)
    if not match:
        return None
    value = float(match.group(1).replace(",", ""))
    unit = (match.group(2) or "").lower()
    if unit == "k":
        value *= 1_000
    elif unit in ("lakh", "lac", "l"):
        value *= 100_000
    return value if value > 0 else None


def requirements(request: ShoppingRequest) -> RequirementsOutput:
    notes: list[str] = []
    budget = request.budget_max
    if budget is None and (budget := parse_budget(request.goal)) is not None:
        notes.append(f"Budget {budget:,.0f} {request.currency} taken from your goal.")
    query = request.query
    things = split_items(request.goal) if query is None else []
    if len(things) > 1:
        # Several things named: research the main one; the rest go in their store's cart
        # by name once you approve (shown on the result card).
        main = next((t for t in things if t.store == GENERAL_STORE), things[0])
        query = main.name
        others = ", ".join(t.name for t in things if t is not main)
        notes.append(f"Researched '{query}'; also going in your cart: {others}."[:300])
    if query is None:
        stripped = _BUDGET.sub(" ", request.goal)
        words = [w for w in re.split(r"[^\w-]+", _FILLER.sub(" ", stripped)) if w][:8]
        query = " ".join(words) or request.goal[:200]
        notes.append(f"Search query derived from your goal: '{query}'.")
    if budget is None:
        notes.append("No budget given; ranking uses price relative to the results.")
    return RequirementsOutput(
        requirements=Requirements(
            query=sanitise(query, 200),
            budget_max=budget,
            currency=request.currency,
            must_have=request.must_have,
            nice_to_have=request.nice_to_have,
            exclude=request.exclude,
            notes=tuple(notes),
        )
    )


# ------------------------------------------------------------------ search


def product_key(title: str) -> str:
    words = [w for w in re.findall(r"[a-z0-9]+", title.lower()) if w not in _STOP]
    return "-".join(words[:6])[:120] or "item"


def _url(value: str) -> str:
    value = (value or "").strip()
    return value[:2000] if value.lower().startswith(("https://", "http://")) else ""


def build_offers(
    products: list[dict[str, Any]],
    candidates: tuple[Candidate, ...],
    currency: str,
    data_source: str,
    data_notice: str,
) -> SearchOutput:
    offers: list[Offer] = []
    seen: set[tuple[str, float]] = set()
    rows = [("search", p) for p in products] + [
        (
            "you",
            c.model_dump(mode="json")
            | {"rating": None, "reviews_count": None, "review_snippets": []},
        )
        for c in candidates
    ]
    for index, (source, item) in enumerate(rows):
        raw_title = str(item.get("title", ""))
        title = sanitise(raw_title, 200)
        try:
            price = float(item.get("price") or 0)
        except (TypeError, ValueError):
            continue
        if not title or price <= 0 or (title.lower(), price) in seen:
            continue
        seen.add((title.lower(), price))
        snippets = tuple(sanitise(str(s), 400) for s in (item.get("review_snippets") or [])[:6])
        specs = {
            sanitise(str(k), 60).lower(): sanitise(str(v), 120)
            for k, v in list((item.get("specs") or {}).items())[:20]
            if sanitise(str(k), 60)
        }
        flags = injection_flags(raw_title, str(item.get("seller", "")), *snippets)
        rating = item.get("rating")
        reviews = item.get("reviews_count")
        offers.append(
            Offer(
                id=f"{'s' if source == 'search' else 'u'}{index + 1}",
                product_key=product_key(title),
                title=title,
                price=round(price, 2),
                currency=currency,  # type: ignore[arg-type]
                seller=sanitise(str(item.get("seller", "")), 120),
                url=_url(str(item.get("url", ""))),
                rating=float(rating)
                if isinstance(rating, int | float) and 0 <= rating <= 5
                else None,
                reviews_count=int(reviews) if isinstance(reviews, int) and reviews >= 0 else None,
                specs=specs,
                review_snippets=snippets,
                source=source,  # type: ignore[arg-type]
                suspicious=bool(flags),
                flags=flags,
            )
        )
    return SearchOutput(
        offers=tuple(offers[:40]),
        data_source=data_source,  # type: ignore[arg-type]
        data_notice=data_notice[:300],
    )


# ------------------------------------------------------------------ compare


_FILLER_WORDS = {"a", "an", "of", "in", "on", "to", "or", "type", "with", "and", "for", "the"}


def _has(offer: Offer, keyword: str) -> bool:
    """Whether the offer has a must-have. A short one ("anc", "16GB") must appear as
    written; a longer description pasted from a spec sheet ("Type: Analog instant camera
    Lens") passes when most of its words appear, since no listing repeats it word for word."""
    word = keyword.lower().strip()
    word = re.sub(r"^[a-z ]{1,20}:\s*", "", word)  # "Type: ..." -> "..."
    if not word:
        return True
    texts = [offer.title.lower()]
    for key, value in offer.specs.items():
        if value.strip().lower() in _NEGATED:
            continue
        texts.extend((key.lower(), value.lower()))
    if any(word in text for text in texts):
        return True
    words = [w for w in re.findall(r"[a-z0-9]+", word) if w not in _FILLER_WORDS]
    if len(words) < 3:
        return False
    found = set(re.findall(r"[a-z0-9]+", " ".join(texts)))
    return sum(w in found for w in words) * 2 >= len(words)


def unstated_must_haves(requirements: Requirements, offers: tuple[Offer, ...]) -> list[str]:
    """Must-haves no listing mentions. Search results are mostly a title and a price, so a
    feature none of them states ("analog lens") can't tell them apart: rejecting on it
    would leave nothing to choose. These are left for you to check instead."""
    listed = [o for o in offers if not o.suspicious]
    return [w for w in requirements.must_have if listed and not any(_has(o, w) for o in listed)]


def compare(
    requirements: Requirements,
    offers: tuple[Offer, ...],
    history: dict[str, list[dict[str, Any]]],
) -> CompareOutput:
    compared: list[Compared] = []
    rejected: list[str] = []
    eligible = [o for o in offers if not o.suspicious]
    for offer in offers:
        if offer.suspicious:
            rejected.append(f"{offer.title}: flagged content ({'; '.join(offer.flags)})")
    reference = requirements.budget_max or max((o.price for o in eligible), default=1)
    unstated = unstated_must_haves(requirements, offers)
    required = [w for w in requirements.must_have if w not in unstated]
    for offer in eligible:
        excluded = [w for w in requirements.exclude if _has(offer, w)]
        if excluded:
            rejected.append(f"{offer.title}: matches excluded '{', '.join(excluded)}'")
            continue
        missing = tuple(w for w in required if not _has(offer, w))
        nice = tuple(w for w in requirements.nice_to_have if _has(offer, w))
        within = requirements.budget_max is None or offer.price <= requirements.budget_max
        value = 40 * max(0.0, 1 - offer.price / reference) if reference else 0
        rating = 30 * (offer.rating / 5) if offer.rating is not None else 15
        trust = 15 * min(1.0, math.log10((offer.reviews_count or 0) + 1) / 4)
        bonus = (
            15 * len(nice) / len(requirements.nice_to_have) if requirements.nice_to_have else 7.5
        )
        points = tuple(
            PricePoint.model_validate(p) for p in history.get(offer.product_key, [])[-30:]
        )
        last = points[-1].price if points else None
        trend = (
            "new"
            if last is None
            else "lower"
            if offer.price < last
            else "higher"
            if offer.price > last
            else "same"
        )
        compared.append(
            Compared(
                offer_id=offer.id,
                score=max(0, min(100, round(value + rating + trust + bonus))),
                within_budget=within,
                must_have_missing=missing,
                nice_to_have_matched=nice,
                history=points,
                price_trend=trend,  # type: ignore[arg-type]
            )
        )
        if not within:
            rejected.append(
                f"{offer.title}: {offer.price:,.0f} is over budget {requirements.budget_max:,.0f}"
            )
        elif missing:
            rejected.append(f"{offer.title}: missing must-have {', '.join(missing)}")
    keys = Counter(k for o in eligible for k in o.specs)
    return CompareOutput(
        compared=tuple(compared),
        rejected=tuple(r[:400] for r in rejected[:40]),
        spec_keys=tuple(k for k, _ in keys.most_common(8)),
    )


# ------------------------------------------------------------------ reviews


def reviews(offers: tuple[Offer, ...], compared: tuple[Compared, ...]) -> ReviewsOutput:
    by_id = {o.id: o for o in offers}
    result = []
    for item in compared:
        offer = by_id[item.offer_id]
        pros = [s for s in offer.review_snippets if _POSITIVE.search(s) and not _NEGATIVE.search(s)]
        cons = [s for s in offer.review_snippets if _NEGATIVE.search(s)]
        count = offer.reviews_count or 0
        if offer.rating is not None and offer.rating >= 4.5 and count >= 100:
            pros.insert(0, f"Highly rated ({offer.rating:g}/5 from {count:,} reviews)")
        if count < 50:
            cons.insert(0, "Few reviews, so the rating is less reliable")
        confidence = "high" if count >= 1000 else "medium" if count >= 100 else "low"
        result.append(
            ReviewSummary(
                offer_id=offer.id,
                pros=tuple(p[:400] for p in pros[:4]),
                cons=tuple(c[:400] for c in cons[:4]),
                confidence=confidence,  # type: ignore[arg-type]
            )
        )
    return ReviewsOutput(reviews=tuple(result))


# ------------------------------------------------------------------ recommend & verify


def eligible_offers(compared: tuple[Compared, ...]) -> list[Compared]:
    return [c for c in compared if c.within_budget and not c.must_have_missing]


def recommend(
    requirements: Requirements,
    offers: tuple[Offer, ...],
    data_source: str,
    compared: tuple[Compared, ...],
    review_summaries: tuple[ReviewSummary, ...],
    watch_below: float | None,
) -> RecommendOutput:
    by_id = {o.id: o for o in offers}
    confidence = {r.offer_id: r.confidence for r in review_summaries}
    ranked = sorted(
        eligible_offers(compared), key=lambda c: (-c.score, by_id[c.offer_id].price, c.offer_id)
    )
    picks = []
    for rank, item in enumerate(ranked[:5], start=1):
        offer = by_id[item.offer_id]
        reasons = [f"Score {item.score}/100 at {offer.price:,.0f} {offer.currency}"]
        if item.nice_to_have_matched:
            reasons.append("Has " + ", ".join(item.nice_to_have_matched))
        if item.price_trend in ("lower", "higher"):
            reasons.append(f"Price is {item.price_trend} than AgentOS last saw")
        reasons.append(f"Review confidence: {confidence.get(item.offer_id, 'low')}")
        picks.append(Pick(rank=rank, offer_id=item.offer_id, reasons=tuple(reasons[:4])))
    best = min((by_id[c.offer_id].price for c in eligible_offers(compared)), default=None)
    alert = watch_below is not None and best is not None and best <= watch_below
    if data_source == "fixture":
        note = "Offline sample catalogue: these are not real prices or products."
    elif data_source == "cache":
        note = "Live search was unavailable; showing a cached result. Prices may have changed."
    elif not picks:
        note = "No product met the budget and must-haves; loosen them or add candidates."
    else:
        low = sum(1 for p in picks if confidence.get(p.offer_id) == "low")
        note = (
            f"{len(picks)} options from live search. Check the seller page before buying; "
            f"{low} pick(s) have few reviews."
        )
    unstated = unstated_must_haves(requirements, offers)
    if unstated and picks:
        note = (
            f"No listing mentions {', '.join(unstated)}; check the product page for it. " + note
        )[:400]
    output = RecommendOutput(
        shortlist=tuple(picks),
        best_price=best,
        alert_triggered=alert,
        confidence_note=note,
        verification=(),
    )
    return output.model_copy(
        update={"verification": verify(requirements, offers, compared, output, watch_below)}
    )


def verify(
    requirements: Requirements,
    offers: tuple[Offer, ...],
    compared: tuple[Compared, ...],
    output: RecommendOutput,
    watch_below: float | None,
) -> tuple[Check, ...]:
    by_id = {o.id: o for o in offers}
    scores = {c.offer_id: c for c in compared}
    picks = output.shortlist
    unknown = [p.offer_id for p in picks if p.offer_id not in by_id or p.offer_id not in scores]
    over = [
        p.offer_id
        for p in picks
        if p.offer_id in by_id
        and requirements.budget_max is not None
        and by_id[p.offer_id].price > requirements.budget_max
    ]
    flagged = [p.offer_id for p in picks if p.offer_id in by_id and by_id[p.offer_id].suspicious]
    missing = [
        p.offer_id for p in picks if p.offer_id in scores and scores[p.offer_id].must_have_missing
    ]
    best = min((by_id[c.offer_id].price for c in eligible_offers(compared)), default=None)
    ordered = [scores[p.offer_id].score for p in picks if p.offer_id in scores]
    alert = watch_below is not None and best is not None and best <= watch_below
    return (
        Check(
            name="picks_from_search_results",
            passed=not unknown,
            detail="Every pick is a fetched or supplied offer"
            if not unknown
            else f"Unknown: {unknown}",
        ),
        Check(
            name="within_budget",
            passed=not over,
            detail="All picks are within budget" if not over else f"Over budget: {over}",
        ),
        Check(
            name="must_haves_met",
            passed=not missing,
            detail="Every pick has all must-haves" if not missing else f"Missing: {missing}",
        ),
        Check(
            name="no_flagged_picks",
            passed=not flagged,
            detail="No flagged listing was shortlisted" if not flagged else f"Flagged: {flagged}",
        ),
        Check(
            name="best_price_correct",
            passed=output.best_price == best,
            detail=f"Lowest eligible price: {best}",
        ),
        Check(
            name="ranking_consistent",
            passed=ordered == sorted(ordered, reverse=True)
            and [p.rank for p in picks] == list(range(1, len(picks) + 1)),
            detail="Ranks follow scores",
        ),
        Check(
            name="alert_correct",
            passed=output.alert_triggered == alert,
            detail="Price alert matches the target" if watch_below else "No price watch",
        ),
        Check(
            name="no_purchase",
            passed=True,
            detail="AgentOS has no purchase tool; nothing was bought or added to a cart",
        ),
    )


def comparison_csv(
    offers: tuple[Offer, ...], compared: tuple[Compared, ...], spec_keys: tuple[str, ...]
) -> str:
    by_id = {o.id: o for o in offers}
    buffer = io.StringIO()
    writer = _SafeWriter(csv.writer(buffer, lineterminator="\n"))
    writer.writerow(
        [
            "offer",
            "title",
            "price",
            "currency",
            "seller",
            "rating",
            "reviews",
            "score",
            "within_budget",
            "trend",
            *spec_keys,
            "url",
        ]
    )
    for item in sorted(compared, key=lambda c: -c.score):
        offer = by_id[item.offer_id]
        writer.writerow(
            [
                offer.id,
                offer.title,
                f"{offer.price:.2f}",
                offer.currency,
                offer.seller,
                "" if offer.rating is None else offer.rating,
                "" if offer.reviews_count is None else offer.reviews_count,
                item.score,
                item.within_budget,
                item.price_trend,
                *[offer.specs.get(k, "") for k in spec_keys],
                offer.url,
            ]
        )
    return buffer.getvalue()


class _SafeWriter:
    """Neutralise spreadsheet formulas in untrusted cells (CSV injection)."""

    def __init__(self, writer: Any) -> None:
        self.writer = writer

    def writerow(self, row: list[Any]) -> None:
        self.writer.writerow(
            [
                "'" + cell if isinstance(cell, str) and cell[:1] in ("=", "+", "-", "@") else cell
                for cell in row
            ]
        )
