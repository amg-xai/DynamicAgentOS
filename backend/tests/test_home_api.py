"""Home Manager end to end through the API against the simulated home."""

import asyncio
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from agentos.api.app import create_app

ALLOWED = [
    "light.living_room",
    "light.bedroom",
    "switch.geyser",
    "media_player.living_room_tv",
    "lock.front_door",
]
BODY: dict[str, Any] = {
    "goal": "Bedtime routine and chores",
    "routine": "bedtime",
    "chores": [{"name": "Water plants", "every_days": 3, "last_done": "2026-11-20"}],
    "appliances": [{"name": "Kitchen RO", "kind": "water_purifier"}],
}


def client(root: Path) -> TestClient:
    return TestClient(create_app(demo_root=root), raise_server_exceptions=False)


def setup(api: TestClient) -> None:
    api.put("/preferences/home/allowed_entities", json={"value": ALLOWED})


def run_and_approve(api: TestClient) -> dict[str, Any]:
    mission = api.post("/workflows/home", json=BODY).json()
    assert [t["id"] for t in mission["tasks"]] == ["devices", "tasks", "maintenance", "energy"]
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    assert mission["status"] == "WAITING_APPROVAL", mission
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
    return done  # type: ignore[no-any-return]


def stage(api: TestClient, mission_id: str, entity_id: str) -> Any:
    return api.post(f"/workflows/home/{mission_id}/stage", json={"entity_id": entity_id})


def test_home_plan_review_stage_and_dry_run(demo_root: Path) -> None:
    api = client(demo_root)
    setup(api)
    assert (
        api.post("/route", json={"goal": "Bedtime routine: lights off"}).json()["role_id"] == "home"
    )
    mission = run_and_approve(api)
    energy = next(t for t in mission["tasks"] if t["id"] == "energy")["outputs"]
    assert {p["entity_id"] for p in energy["proposals"]} == {
        "light.living_room",
        "light.bedroom",
        "media_player.living_room_tv",
        "switch.geyser",
    }
    artifacts = {a["name"]: a["id"] for a in api.get(f"/missions/{mission['id']}/artifacts").json()}
    plan = api.get(f"/artifacts/{artifacts['home-plan.md']}/content").text
    assert "simulated home, not your devices" in plan and "Water plants" in plan
    assert "Excluded for safety (never read or changed): lock.front_door" in plan
    assert "Not found: lock" not in plan
    assert stage(api, mission["id"], "lock.front_door").status_code == 409
    assert stage(api, mission["id"], "light.kitchen").status_code == 409
    action = stage(api, mission["id"], "light.bedroom").json()
    assert action["tool_id"] == "ha_call_service" and action["status"] == "PENDING"
    assert stage(api, mission["id"], "light.bedroom").status_code == 409  # duplicate
    body = {"decision": "approve", "payload_digest": action["payload_digest"], "confirm": True}
    done = api.post(f"/actions/{action['id']}/decision", json=body).json()
    assert done["status"] == "EXECUTED"
    assert done["result"]["dry_run"] is True and done["result"]["called"] is False


def test_allowlist_removal_blocks_an_approved_action(demo_root: Path) -> None:
    api = client(demo_root)
    setup(api)
    mission = run_and_approve(api)
    action = stage(api, mission["id"], "switch.geyser").json()
    api.put(
        "/preferences/home/allowed_entities",
        json={"value": [e for e in ALLOWED if e != "switch.geyser"]},
    )
    body = {"decision": "approve", "payload_digest": action["payload_digest"], "confirm": True}
    done = api.post(f"/actions/{action['id']}/decision", json=body).json()
    assert done["status"] == "FAILED"


def test_unattended_routine_stages_to_inbox(demo_root: Path) -> None:
    api = client(demo_root)
    setup(api)
    created = api.post(
        "/standing-missions",
        json={
            "name": "Bedtime",
            "role_id": "home",
            "goal": "Nightly bedtime routine",
            "trigger": {"kind": "daily", "at": "22:30"},
        },
    )
    assert created.status_code == 201
    launcher = api.app.state.standing_missions._launchers["home"]  # type: ignore[attr-defined]
    standing = api.app.state.autonomy_store.standing(created.json()["id"])  # type: ignore[attr-defined]

    async def fire() -> tuple[str, Any]:
        mission_id = await launcher.create(standing, None)
        return mission_id, await launcher.run(mission_id)

    mission_id, status = asyncio.run(fire())
    assert status == "COMPLETED"
    pending = api.get(f"/actions?mission_id={mission_id}&status=PENDING").json()
    assert {a["inputs"]["entity_id"] for a in pending} == {
        "light.living_room",
        "light.bedroom",
        "media_player.living_room_tv",
        "switch.geyser",  # 2,000 W left on at bedtime
    }
    notes = api.get("/notifications").json()
    assert sum(1 for n in notes if n["level"] == "action_required") == 4
