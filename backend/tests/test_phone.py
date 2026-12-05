"""Approve from your phone: pairing, alerts, two-tap approve and deny, on a fake Telegram."""

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from agentos.api.app import create_app
from agentos.api.phone import PhoneBridge, PhoneState
from agentos.domain.governance import UserRole
from agentos.domain.missions import MissionStatus

HOME = {
    "goal": "Plan this week's chores",
    "chores": [{"name": "Water plants", "every_days": 3, "last_done": "2026-11-20"}],
}


class FakeTelegram:
    """Records what the bot sends; plays back the updates you queue."""

    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self.edits: list[dict[str, Any]] = []
        self.updates: list[dict[str, Any]] = []
        self.next_id = 100

    def handler(self, request: httpx.Request) -> httpx.Response:
        method = request.url.path.rsplit("/", 1)[-1]
        body = json.loads(request.content or b"{}")
        if method == "sendMessage":
            self.next_id += 1
            self.sent.append(body)
            return httpx.Response(200, json={"ok": True, "result": {"message_id": self.next_id}})
        if method == "editMessageText":
            self.edits.append(body)
        if method == "getUpdates":
            updates, self.updates = self.updates, []
            return httpx.Response(200, json={"ok": True, "result": updates})
        return httpx.Response(200, json={"ok": True, "result": True})


def bridge_for(api: TestClient, tmp: Path, fake: FakeTelegram) -> PhoneBridge:
    state = api.app.state  # type: ignore[attr-defined]
    return PhoneBridge(
        token="123:fake",
        state=PhoneState(tmp / "telegram.json"),
        role=UserRole.OPERATOR,
        repository=state.repository,
        approvals=state.approvals,
        actions=state.autonomy_store,
        tools=state.tools,
        waiting=lambda: state.repository.list_missions(100, status=MissionStatus.WAITING_APPROVAL),
        describe=state.phone_describe,
        after_approval=state.after_phone_approval,
        app_url="http://127.0.0.1:8000",
        client=httpx.AsyncClient(transport=httpx.MockTransport(fake.handler)),
    )


def text(chat: int, words: str, update: int) -> dict[str, Any]:
    return {"update_id": update, "message": {"chat": {"id": chat}, "text": words}}


def press(chat: int, data: str, message: int, update: int) -> dict[str, Any]:
    return {
        "update_id": update,
        "callback_query": {
            "id": f"q{update}",
            "data": data,
            "message": {"chat": {"id": chat}, "message_id": message},
        },
    }


@pytest.fixture
def api(demo_root: Path) -> TestClient:
    return TestClient(create_app(demo_root=demo_root), raise_server_exceptions=False)


def test_only_the_linked_chat_is_listened_to(api: TestClient, tmp_path: Path) -> None:
    fake = FakeTelegram()
    bridge = bridge_for(api, tmp_path, fake)
    code = bridge.state.link_code
    fake.updates = [text(666, "/link 000000", 1), text(666, "/pending", 2)]
    asyncio.run(bridge.poll_once(0))
    assert bridge.state.chat_id is None and fake.sent == []  # strangers get nothing
    fake.updates = [text(42, f"/link {code}", 3)]
    asyncio.run(bridge.poll_once(0))
    assert bridge.state.chat_id == 42 and "Linked" in fake.sent[0]["text"]
    assert bridge.state.link_code != code  # the code works once
    assert PhoneState(tmp_path / "telegram.json").chat_id == 42  # remembered


def test_approve_a_result_from_the_phone(api: TestClient, tmp_path: Path) -> None:
    mission = api.post("/workflows/home", json=HOME).json()
    mission = api.post(f"/missions/{mission['id']}/run", json={"expected_version": 1}).json()
    assert mission["status"] == "WAITING_APPROVAL"
    fake = FakeTelegram()
    bridge = bridge_for(api, tmp_path, fake)
    bridge.state.chat_id = 42
    assert asyncio.run(bridge.scan()) == 1
    alert = fake.sent[-1]
    assert "Plan this week's chores" in alert["text"]
    assert "Approving will:" in alert["text"] and "Google Calendar" in alert["text"]
    assert asyncio.run(bridge.scan()) == 0  # each item is sent once
    ask = alert["reply_markup"]["inline_keyboard"][0][0]["callback_data"]
    token = ask.split(":", 1)[1]
    message = fake.next_id
    fake.updates = [press(42, ask, message, 10)]
    asyncio.run(bridge.poll_once(0))
    assert api.get(f"/missions/{mission['id']}").json()["status"] == "WAITING_APPROVAL"
    assert "Approve this?" in fake.edits[-1]["text"]  # one tap is not enough
    fake.updates = [press(42, f"yes:{token}", message, 11)]
    asyncio.run(bridge.poll_once(0))
    done = api.get(f"/missions/{mission['id']}").json()
    assert done["status"] == "COMPLETED"
    assert "Approved" in fake.edits[-1]["text"] and "Done: Add" in fake.edits[-1]["text"]
    actions = api.get(f"/actions?mission_id={mission['id']}").json()
    assert [a["status"] for a in actions] == ["EXECUTED"]  # the chores went on the calendar
    events = api.get(f"/missions/{mission['id']}/events").json()
    assert any(e.get("actor") == "telegram" for e in events)
    # The app says what the phone approval did, on the result's notification.
    notes = api.get("/notifications?limit=50").json()
    note = next(n for n in notes if n["mission_id"] == mission["id"])
    assert note["title"].startswith("Approved from your phone") and "Done: Add" in note["body"]
    # A used button cannot decide twice.
    fake.updates = [press(42, f"yes:{token}", message, 12)]
    asyncio.run(bridge.poll_once(0))
    assert "expired" in fake.edits[-1]["text"]


def test_deny_an_email_from_the_phone(api: TestClient, tmp_path: Path) -> None:
    action = api.post(
        "/mail/compose", json={"goal": "email riya@example.com asking to move our meeting"}
    ).json()
    fake = FakeTelegram()
    bridge = bridge_for(api, tmp_path, fake)
    bridge.state.chat_id = 42
    asyncio.run(bridge.scan())
    alert = next(m for m in fake.sent if "riya@example.com" in m["text"])
    assert "Subject:" in alert["text"]
    deny = alert["reply_markup"]["inline_keyboard"][0][1]["callback_data"]
    fake.updates = [press(42, deny, fake.next_id, 20)]
    asyncio.run(bridge.poll_once(0))
    assert api.get(f"/actions/{action['id']}").json()["status"] == "DENIED"
    assert fake.edits[-1]["text"].startswith("❌ Denied")


def test_the_app_shows_how_to_link(api: TestClient) -> None:
    status = api.get("/phone").json()
    assert status["configured"] is False and "TELEGRAM_BOT_TOKEN" in status["reason"]
