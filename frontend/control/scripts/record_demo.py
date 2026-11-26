"""Record real offline missions for the deck's "Play demo mission" replay.

Runs six roles through the real API in offline demo mode (fixtures, no keys, no network)
and writes their task lists and event logs to src/deck/demo-runs.json. The deck replays
these events, paced for viewing and labelled DEMO; nothing in the fixture is hand-written.

    .venv-runtime/Scripts/python.exe frontend/control/scripts/record_demo.py
"""

import json
import shutil
import tempfile
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from agentos.api.app import create_app

REPO = Path(__file__).resolve().parents[3]
OUT = REPO / "frontend" / "control" / "src" / "deck" / "demo-runs.json"
START = date.today() + timedelta(days=1)

MISSIONS: list[tuple[str, dict[str, Any]]] = [
    (
        "/workflows/scheduler",
        {
            "goal": "Plan my exam revision",
            "settings": {"start_date": START.isoformat()},
            "subjects": [
                {
                    "id": "maths",
                    "name": "Maths",
                    "exam_date": (START + timedelta(days=19)).isoformat(),
                    "difficulty": 4,
                    "weight": 5,
                    "material": "- Calculus\n- Algebra",
                },
                {
                    "id": "physics",
                    "name": "Physics",
                    "exam_date": (START + timedelta(days=15)).isoformat(),
                    "difficulty": 3,
                },
            ],
        },
    ),
    ("/workflows/mail", {"goal": "Triage my inbox"}),
    (
        "/workflows/shopping",
        {
            "goal": "Find the best noise cancelling headphones under 10k",
            "must_have": ["anc"],
        },
    ),
    (
        "/workflows/trip",
        {
            "goal": "4-day Jaipur trip",
            "destination": "Jaipur",
            "origin": "Delhi",
            "start_date": (START + timedelta(days=10)).isoformat(),
            "days": 4,
            "interests": ["fort"],
        },
    ),
    (
        "/workflows/home",
        {
            "goal": "Bedtime routine and chores",
            "routine": "bedtime",
            "allowed_entities": [
                "light.living_room",
                "light.bedroom",
                "light.kitchen",
                "switch.geyser",
                "switch.tv_plug",
                "fan.bedroom",
                "climate.bedroom_ac",
            ],
            "chores": [{"name": "Water plants", "every_days": 3}],
            "appliances": [{"name": "Kitchen RO", "kind": "water_purifier"}],
        },
    ),
    (
        "/workflows/food",
        {
            "goal": "Dinner from what I have",
            "ingredients": ["200 g paneer", "2 onion", "rice"],
            "dish_id": "paneer_butter_masala",
        },
    ),
]

KEEP_DETAILS = {
    "status",
    "agent_id",
    "from",
    "to",
    "tool_id",
    "activity",
    "provider_mode",
}


def slim(outputs: dict[str, Any] | None) -> dict[str, Any]:
    """Task outputs for the role showcases, without message bodies (subjects are enough)."""
    out = dict(outputs or {})
    if isinstance(out.get("messages"), list):
        out["messages"] = [
            {k: v for k, v in m.items() if k not in {"body", "rfc_message_id"}}
            for m in out["messages"]
        ]
    return out


def compact(event: dict[str, Any], start: datetime) -> dict[str, Any]:
    at = datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00"))
    return {
        "seq": event["sequence"],
        "ms": int((at - start).total_seconds() * 1000),
        "action": event["action"],
        "task": event["task_id"],
        "details": {k: v for k, v in event["details"].items() if k in KEEP_DETAILS},
    }


def main() -> None:
    root = Path(tempfile.mkdtemp()) / "repo"
    shutil.copytree(REPO / "packages", root / "packages")
    shutil.copytree(REPO / "samples", root / "samples")
    (root / "frontend" / "dist").mkdir(parents=True)
    (root / "frontend" / "dist" / "index.html").write_text("demo", encoding="utf-8")
    api = TestClient(create_app(demo_root=root), raise_server_exceptions=True)
    runs = []
    for path, body in MISSIONS:
        mission = api.post(path, json=body).json()
        finished = api.post(
            f"/missions/{mission['id']}/run", json={"expected_version": 1}
        ).json()
        outputs = {t["id"]: slim(t["outputs"]) for t in finished["tasks"]}
        events = api.get(f"/missions/{mission['id']}/events?limit=1000").json()
        start = datetime.fromisoformat(events[0]["timestamp"].replace("Z", "+00:00"))
        runs.append(
            {
                "role": mission["role_id"],
                "goal": mission["goal"],
                "status": finished["status"],
                "tasks": [
                    {
                        "id": t["id"],
                        "title": t["title"],
                        "agent_id": t["agent_id"],
                        "dependencies": t["dependencies"],
                        "review_required": t["review_required"],
                        "outputs": outputs.get(t["id"], {}),
                    }
                    for t in mission["tasks"]
                ],
                "events": [compact(e, start) for e in events],
            }
        )
        print(f"{mission['role_id']:<9} {finished['status']:<17} {len(events)} events")
    OUT.write_text(
        json.dumps(
            {
                "recorded_at": datetime.now(UTC).isoformat(timespec="seconds"),
                "note": "Real offline runs (fixtures, no keys). Replayed paced for viewing; labelled DEMO.",
                "runs": runs,
            },
            indent=1,
        )
        + "\n",
        encoding="utf-8",
    )
    print(f"wrote {OUT.relative_to(REPO)}")


if __name__ == "__main__":
    main()
