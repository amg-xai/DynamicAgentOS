"""Trip and Shopping hand you off to your chosen site (activity only; never a booking)."""

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from agentos.api.app import create_app

TRIP = {
    "goal": "4-day Jaipur trip",
    "destination": "Jaipur",
    "start_date": "2026-12-10",
    "days": 4,
    "interests": ["fort"],
}
SHOP = {"goal": "Find me the best noise cancelling headphones under 10k", "must_have": ["anc"]}


def handoffs(api: TestClient, path: str, body: dict[str, Any]) -> list[dict[str, Any]]:
    mission = api.post(path, json=body).json()
    run = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    assert run["status"] == "WAITING_APPROVAL", run
    events = api.get(f"/missions/{mission['id']}/events?limit=1000").json()
    return [
        e["details"]["activity"]
        for e in events
        if e["action"] == "agent_activity" and e["details"]["activity"]["verb"] == "handoff"
    ]


def test_trip_and_shopping_hand_off_to_your_sites(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root), raise_server_exceptions=False)

    (trip,) = handoffs(api, "/workflows/trip", TRIP)
    assert trip["agent_id"] == "trip_transport_stay" and trip["site"] == "booking_com"
    assert trip["url"] == "https://www.booking.com/searchresults.html?ss=Jaipur"
    (shop,) = handoffs(api, "/workflows/shopping", SHOP)
    assert shop["agent_id"] == "shop_recommend" and shop["site"] == "amazon_in"
    assert shop["url"].startswith("https://www.amazon.in/s?k=")

    # Your saved choice wins; an open-only site gets its home page, never a guessed link.
    api.put("/sites/preferred/travel", json={"site_id": "makemytrip"})
    api.put("/sites/preferred/shopping", json={"site_id": "flipkart"})
    (trip,) = handoffs(api, "/workflows/trip", TRIP)
    assert (trip["site"], trip["url"]) == ("makemytrip", "https://www.makemytrip.com/")
    assert trip["subject"] == "MakeMyTrip home page"
    (shop,) = handoffs(api, "/workflows/shopping", SHOP)
    assert shop["site"] == "flipkart" and shop["url"].startswith(
        "https://www.flipkart.com/search?q="
    )
