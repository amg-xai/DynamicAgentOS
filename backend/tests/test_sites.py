"""Site Registry: verified hand-off templates, safe links, and your choice per category."""

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from agentos.adapters.manifests import load_registry
from agentos.adapters.sites import SitesError, load_sites
from agentos.api.app import create_app
from agentos.domain.activity import Activity, register_site_domains
from agentos.domain.governance import UserRole
from agentos.domain.sites import Site, SiteRegistry

REPO = Path(__file__).resolve().parents[2]
SITES = REPO / "packages" / "sites.json"


@pytest.fixture(autouse=True)
def reset_sites() -> Iterator[None]:
    yield
    register_site_domains({})


def site(**overrides: Any) -> Site:
    return Site.model_validate(
        {
            "id": "shop",
            "name": "Shop",
            "category": "grocery",
            "domain": "shop.example",
            "home_url": "https://shop.example/",
            "search_url": "https://shop.example/s?q={query}",
            "icon": "shopping-basket",
            "capabilities": ["search_handoff"],
            "verified": "2026-11-26",
        }
        | overrides
    )


# ---------------------------------------------------------------- the shipped registry


def test_shipped_sites_are_valid_and_verified() -> None:
    registry = load_sites(SITES)
    sites = registry.all()
    assert {s.category for s in sites} == {"grocery", "travel", "shopping"}
    assert {"blinkit", "zepto", "bigbasket", "makemytrip", "amazon_in", "flipkart"} <= {
        s.id for s in sites
    }
    for s in sites:
        assert s.home_url.startswith("https://")
        if s.search_url is not None:
            assert s.search_url.count("{query}") == 1 and s.verified is not None
            link = registry.handoff(s.id, "red onions")
            assert link.searched and urlsplit(link.url).hostname.endswith(s.domain)  # type: ignore[union-attr]
        else:
            assert s.capabilities == ("open_only",)
            assert registry.handoff(s.id, "Jaipur").url == s.home_url


def test_manifest_loader_ignores_the_sites_file() -> None:
    assert load_registry(REPO / "packages").role("trip").id == "trip"


def test_loading_installs_the_activity_site_allowlist() -> None:
    with pytest.raises(ValidationError):
        Activity(agent_id="a", verb="handoff", icon="search", site="blinkit")
    load_sites(SITES)
    ok = Activity(
        agent_id="a",
        verb="handoff",
        icon="shopping-basket",
        site="blinkit",
        url="https://blinkit.com/s/?q=onions",
    )
    assert ok.site == "blinkit"


# ---------------------------------------------------------------- validation


@pytest.mark.parametrize(
    "bad",
    [
        {"search_url": "http://shop.example/s?q={query}"},  # not https
        {"search_url": "https://evil.example/s?q={query}"},  # another domain
        {"search_url": "https://shop.example.evil.example/s?q={query}"},  # look-alike
        {"search_url": "https://shop.example/s?q={query}&r={query}"},  # two placeholders
        {"search_url": "https://shop.example/s"},  # no placeholder
        {"verified": None},  # an unverified search link
        {"capabilities": ["open_only"]},  # open_only with a search link
        {"capabilities": ["search_handoff", "open_only"]},
        {"home_url": "https://evil.example/"},
        {"icon": "skull"},
        {"domain": "Shop Example"},
    ],
)
def test_bad_sites_are_rejected(bad: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        site(**bad)


def test_duplicate_ids_and_broken_files_are_rejected(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        SiteRegistry([site(), site()])
    broken = tmp_path / "sites.json"
    broken.write_text(json.dumps({"kind": "sites", "version": 1, "sites": [{"id": "x"}]}))
    with pytest.raises(SitesError):
        load_sites(broken)
    assert load_sites(tmp_path / "missing.json").all() == []


# ---------------------------------------------------------------- hand-off links


def test_queries_are_encoded_and_cannot_change_the_link() -> None:
    registry = SiteRegistry([site()])
    link = registry.handoff("shop", "milk & bread?q=evil#frag /admin")
    parts = urlsplit(link.url)
    assert (parts.hostname, parts.path, parts.fragment) == ("shop.example", "/s", "")
    assert parse_qs(parts.query) == {"q": ["milk & bread?q=evil#frag /admin"]}


@pytest.mark.parametrize(
    "query", ["me@example.com", "call 98765 43210", "+91-98765-43210", "  \x00 \n "]
)
def test_personal_data_and_empty_queries_never_become_links(query: str) -> None:
    with pytest.raises(ValueError):
        SiteRegistry([site()]).handoff("shop", query)


def test_open_only_sites_and_missing_queries_open_the_home_page() -> None:
    registry = SiteRegistry(
        [site(), site(id="home", search_url=None, capabilities=["open_only"], verified=None)]
    )
    assert registry.handoff("home", "anything").url == "https://shop.example/"
    assert not registry.handoff("shop", None).searched
    with pytest.raises(KeyError):
        registry.handoff("nope", "x")


# ---------------------------------------------------------------- API


def client(root: Path, role: UserRole | None = None) -> TestClient:
    return TestClient(create_app(demo_root=root, user_role=role), raise_server_exceptions=False)


def test_choose_a_site_per_category(demo_root: Path) -> None:
    api = client(demo_root)
    view = api.get("/sites").json()
    assert view["preferred"] == {"grocery": None, "travel": None, "shopping": None}
    assert {s["id"] for s in api.get("/sites?category=grocery").json()["sites"]} == {
        "blinkit",
        "zepto",
        "bigbasket",
        "instamart",
    }
    chosen = api.put("/sites/preferred/grocery", json={"site_id": "blinkit"}).json()
    assert chosen["preferred"]["grocery"] == "blinkit"
    assert api.put("/sites/preferred/grocery", json={"site_id": "makemytrip"}).status_code == 422
    assert api.put("/sites/preferred/grocery", json={"site_id": "nope"}).status_code == 404
    assert api.put("/sites/preferred/pets", json={"site_id": "blinkit"}).status_code == 404
    # Stored with the other preferences, so the Memory screen can show and forget it.
    assert {"role_id": "sites", "key": "grocery", "value": "blinkit"}.items() <= next(
        p for p in api.get("/preferences").json() if p["role_id"] == "sites"
    ).items()
    assert (
        api.request("DELETE", "/sites/preferred/grocery", json={}).json()["preferred"]["grocery"]
        is None
    )


def test_handoff_preview_and_viewer_is_read_only(demo_root: Path) -> None:
    api = client(demo_root)
    link = api.get("/sites/blinkit/handoff", params={"q": "paneer 200 g"}).json()
    assert link == {
        "site": "blinkit",
        "url": "https://blinkit.com/s/?q=paneer+200+g",
        "query": "paneer 200 g",
        "searched": True,
    }
    assert api.get("/sites/blinkit/handoff", params={"q": "me@x.com"}).status_code == 422
    assert api.get("/sites/nope/handoff").status_code == 404
    viewer = client(demo_root, UserRole.VIEWER)
    assert viewer.get("/sites").status_code == 200
    assert viewer.put("/sites/preferred/grocery", json={"site_id": "blinkit"}).status_code == 403


# ---------------------------------------------------------------- assisted browsing gate


def test_every_store_records_that_automation_is_forbidden_with_evidence() -> None:
    for s in load_sites(SITES).all():
        if s.category in {"grocery", "shopping"}:
            assert s.automation == "forbidden", s.id
            assert s.automation_evidence and s.automation_checked is not None, s.id
    with pytest.raises(ValidationError):  # a policy without evidence is rejected
        site(automation="allowed")


def test_gate_refuses_forbidden_unknown_and_unflagged_sites(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from agentos.services.assisted import FLAG, assisted_status

    blinkit = load_sites(SITES).get("blinkit")
    monkeypatch.setenv(FLAG, "1")  # your switch cannot override a site's terms
    status = assisted_status(blinkit)
    assert not status.available and "data mining, robots" in status.reason
    assert not assisted_status(site()).available  # unknown policy -> off
    allowed = site(
        automation="allowed", automation_evidence="test", automation_checked="2026-11-26"
    )
    monkeypatch.delenv(FLAG)
    assert "is off" in assisted_status(allowed).reason
    monkeypatch.setenv(FLAG, "1")
    assert not assisted_status(allowed).available  # and no backend ships in this build


def test_assisted_status_api(demo_root: Path) -> None:
    api = client(demo_root)
    status = api.get("/sites/zepto/assisted").json()
    assert status["available"] is False and "/cart/" in status["reason"]
    assert api.get("/sites/nope/assisted").status_code == 404
