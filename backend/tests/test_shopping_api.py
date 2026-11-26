"""Shopping Assistant end to end through the API, offline with the fixture catalogue."""

import asyncio
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from agentos.api.app import create_app

GOAL = {"goal": "Find me the best noise cancelling headphones under 10k", "must_have": ["anc"]}


def client(root: Path) -> TestClient:
    return TestClient(create_app(demo_root=root), raise_server_exceptions=False)


def content(api: TestClient, mission_id: str, name: str) -> str:
    ref = next(
        a["id"] for a in api.get(f"/missions/{mission_id}/artifacts").json() if a["name"] == name
    )
    return api.get(f"/artifacts/{ref}/content").text


def test_shopping_journey_offline(demo_root: Path) -> None:
    api = client(demo_root)
    mission = api.post("/workflows/shopping", json=GOAL).json()
    assert [t["id"] for t in mission["tasks"]] == [
        "requirements",
        "search",
        "compare",
        "reviews",
        "recommend",
    ]
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    assert mission["status"] == "WAITING_APPROVAL", mission
    shortlist = content(api, mission["id"], "shortlist.md")
    assert "offline sample catalogue, not real prices" in shortlist
    assert "Totally Real Deal Headphones: flagged content" in shortlist
    assert "AgentOS never buys anything" in shortlist
    assert "[open](https://example.org/fixtures/audiocore-q20)" in shortlist
    assert content(api, mission["id"], "comparison.csv").startswith("offer,title,price")
    (approval,) = api.get(f"/missions/{mission['id']}/approvals").json()
    done = api.post(
        f"/approvals/{approval['id']}/decision",
        json={
            "expected_version": mission["version"],
            "decision": "approve",
            "payload_digest": approval["payload_digest"],
        },
    ).json()
    assert done["status"] == "COMPLETED"


def test_routing_to_shopping(demo_root: Path) -> None:
    decision = client(demo_root).post("/route", json={"goal": "Compare laptops under 50k"}).json()
    assert decision["role_id"] == "shopping"


def notifications(api: TestClient) -> list[dict[str, Any]]:
    return api.get("/notifications").json()  # type: ignore[no-any-return]


def test_price_watch_notifies_without_review(demo_root: Path) -> None:
    api = client(demo_root)
    watch = api.post(
        "/workflows/shopping/watch",
        json={"name": "ANC under 4.5k", "request": GOAL, "target_price": 4500, "every_minutes": 60},
    )
    assert watch.status_code == 201
    standing_id = watch.json()["id"]
    assert any(
        p["key"].startswith("watch_") for p in api.get("/preferences?role_id=shopping").json()
    )
    launcher = api.app.state.standing_missions._launchers["shopping"]  # type: ignore[attr-defined]
    standing = api.app.state.autonomy_store.standing(standing_id)  # type: ignore[attr-defined]

    async def fire() -> tuple[str, Any]:
        mission_id = await launcher.create(standing, None)
        return mission_id, await launcher.run(mission_id)

    mission_id, status = asyncio.run(fire())
    assert status == "COMPLETED"  # watch runs need no review: nothing leaves AgentOS
    alerts = [n for n in notifications(api) if n["title"] == "Price alert"]
    assert (
        alerts
        and alerts[0]["mission_id"] == mission_id
        and "nothing was bought" in alerts[0]["body"]
    )
    deleted = api.request("DELETE", f"/workflows/shopping/watch/{standing_id}", json={}).json()
    assert deleted == {"deleted": 1}
    assert api.get("/preferences?role_id=shopping").json() == []


def test_viewer_cannot_create(demo_root: Path, monkeypatch: Any) -> None:
    monkeypatch.setenv("AGENTOS_USER_ROLE", "viewer")
    assert client(demo_root).post("/workflows/shopping", json=GOAL).status_code == 403
