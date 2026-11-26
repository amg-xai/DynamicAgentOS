"""End-to-end offline demo through the HTTP API: create, run, review, approve."""

from pathlib import Path

from fastapi.testclient import TestClient

from agentos.adapters.demo import DEMO_GOAL
from agentos.api.app import create_app


def client(root: Path) -> TestClient:
    return TestClient(create_app(demo_root=root), raise_server_exceptions=False)


def test_roles_are_exposed(demo_root: Path) -> None:
    roles = {r["id"] for r in client(demo_root).get("/roles").json()}
    assert {"developer", "creator", "student"} <= roles


def test_demo_rejects_other_goals(demo_root: Path) -> None:
    response = client(demo_root).post("/workflows/developer", json={"goal": "Do anything"})
    assert response.status_code == 409


def test_developer_demo_journey_requires_exact_digest(demo_root: Path) -> None:
    api = client(demo_root)
    mission = api.post("/workflows/developer", json={"goal": DEMO_GOAL}).json()
    mission = api.post(
        f"/missions/{mission['id']}/run", json={"expected_version": mission["version"]}
    ).json()
    assert mission["status"] == "WAITING_APPROVAL"
    (approval,) = api.get(f"/missions/{mission['id']}/approvals").json()
    decision = {"expected_version": mission["version"], "decision": "approve"}
    wrong = api.post(
        f"/approvals/{approval['id']}/decision", json=decision | {"payload_digest": "0" * 64}
    )
    assert wrong.status_code == 409
    done = api.post(
        f"/approvals/{approval['id']}/decision",
        json=decision | {"payload_digest": approval["payload_digest"]},
    ).json()
    assert done["status"] == "COMPLETED"
    events = api.get(f"/missions/{mission['id']}/events").json()
    assert any(e["action"] == "approval_decided" for e in events)
