"""Approve from your phone: a Telegram bot that tells you what is waiting and takes your decision.

- Pairing: the app shows a one-time code; you send `/link <code>` to your bot. Only that chat
  is listened to from then on (everything else is ignored).
- Every waiting result or action becomes one message: what it is, what approving will do,
  and Approve / Deny buttons. Approve asks once more ("Yes, approve"), standing in for the
  hold in the app. The decision goes through the same digest-checked path as the app, so a
  result that changed since the message was sent is refused.
- After a result is approved here, the server itself does what the app would: the result's
  follow-ups (calendar, replies) and its store carts.

The bot token is a secret from the environment (TELEGRAM_BOT_TOKEN); it is never logged or
shown. Long polling: no public URL or webhook is needed.
"""

import asyncio
import contextlib
import json
import logging
import os
import secrets
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter

from agentos.adapters.autonomy_store import SQLiteAutonomyStore
from agentos.domain.autonomy import ActionApproval, ActionStatus
from agentos.domain.governance import Approval, ApprovalDecision, UserRole, require_operator
from agentos.domain.missions import Mission, MissionStatus, StateConflict
from agentos.services.approvals import ApprovalService
from agentos.services.runtime import RuntimeRepository
from agentos.services.tools import ToolRegistry

log = logging.getLogger(__name__)
ACTOR = "telegram"
API = "https://api.telegram.org"

AfterApproval = Callable[[Mission], Awaitable[str]]
Describe = Callable[[Mission], list[str]]


def bot_token() -> str | None:
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    return token or None


class PhoneState:
    """Pairing and delivery bookkeeping, in one small JSON file beside the mission store."""

    def __init__(self, path: Path) -> None:
        self.path = path
        data: dict[str, Any] = {}
        if path.exists():
            with contextlib.suppress(ValueError, OSError):
                data = json.loads(path.read_text(encoding="utf-8"))
        env_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
        self.chat_id: int | None = data.get("chat_id") or (
            int(env_chat) if env_chat.lstrip("-").isdigit() else None
        )
        self.link_code: str = data.get("link_code") or self._code()
        self.offset: int = int(data.get("offset", 0))
        # key ("result:<id>" / "action:<id>") -> message id, so each is sent once
        self.sent: dict[str, int] = dict(data.get("sent", {}))
        # short button token -> [kind, id, digest]
        self.buttons: dict[str, list[str]] = dict(data.get("buttons", {}))

    @staticmethod
    def _code() -> str:
        return f"{secrets.randbelow(900_000) + 100_000}"

    def new_code(self) -> str:
        self.link_code = self._code()
        self.save()
        return self.link_code

    def button(self, kind: str, item_id: str, digest: str) -> str:
        token = secrets.token_urlsafe(6)
        self.buttons[token] = [kind, item_id, digest]
        if len(self.buttons) > 400:  # keep the file small: forget the oldest
            for old in list(self.buttons)[:100]:
                del self.buttons[old]
        return token

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        sent = dict(list(self.sent.items())[-500:])
        payload = {
            "chat_id": self.chat_id,
            "link_code": self.link_code,
            "offset": self.offset,
            "sent": sent,
            "buttons": self.buttons,
        }
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload), encoding="utf-8")
        tmp.replace(self.path)
        with contextlib.suppress(OSError):
            os.chmod(self.path, 0o600)


class PhoneBridge:
    def __init__(
        self,
        *,
        token: str,
        state: PhoneState,
        role: UserRole,
        repository: RuntimeRepository,
        approvals: ApprovalService,
        actions: SQLiteAutonomyStore,
        tools: ToolRegistry,
        waiting: Callable[[], list[Mission]],
        describe: Describe,
        after_approval: AfterApproval,
        app_url: str,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        self.token = token
        self.state = state
        self.role = role
        self.repository = repository
        self.approvals = approvals
        self.actions = actions
        self.tools = tools
        self.waiting = waiting  # missions waiting for a result approval
        self.describe = describe
        self.after_approval = after_approval
        self.app_url = app_url.rstrip("/")
        self.client = client or httpx.AsyncClient(timeout=40)

    # ------------------------------------------------------------ Telegram calls

    async def _call(self, method: str, **body: Any) -> Any:
        response = await self.client.post(f"{API}/bot{self.token}/{method}", json=body)
        data = response.json()
        if not data.get("ok"):
            raise RuntimeError(f"Telegram {method} failed: {data.get('description', '?')}")
        return data.get("result")

    async def send(self, text: str, buttons: list[list[dict[str, str]]] | None = None) -> int:
        if self.state.chat_id is None:
            raise StateConflict("No phone is linked")
        body: dict[str, Any] = {
            "chat_id": self.state.chat_id,
            "text": text[:3900],
            "disable_web_page_preview": True,
        }
        if buttons:
            body["reply_markup"] = {"inline_keyboard": buttons}
        result = await self._call("sendMessage", **body)
        return int(result["message_id"])

    async def _edit(self, message_id: int, text: str, buttons: list[Any] | None = None) -> None:
        body: dict[str, Any] = {
            "chat_id": self.state.chat_id,
            "message_id": message_id,
            "text": text[:3900],
            "disable_web_page_preview": True,
            "reply_markup": {"inline_keyboard": buttons or []},
        }
        with contextlib.suppress(RuntimeError):  # "message is not modified" etc.
            await self._call("editMessageText", **body)

    # ------------------------------------------------------------ what is waiting

    def pending(self) -> list[tuple[str, Any]]:
        """Everything waiting for you, oldest first: ("result", Approval) / ("action", action)."""
        items: list[tuple[str, Any]] = []
        for mission in self.waiting():
            items.extend(("result", a) for a in self.repository.approvals(mission.id, True))
        items.extend(("action", a) for a in self.actions.actions(ActionStatus.PENDING, None, 100))
        return sorted(items, key=lambda item: item[1].created_at)

    def _text(self, kind: str, item: Any) -> str:
        if kind == "action":
            action: ActionApproval = item
            lines = [f"⚡ Action waiting: {action.summary}"]
            inputs = action.inputs
            if action.tool_id == "gmail_send":
                lines += [f"To: {inputs.get('to')}", f"Subject: {inputs.get('subject')}", ""]
                lines.append(str(inputs.get("body", ""))[:1500])
            elif action.tool_id == "calendar_create_events":
                events = inputs.get("events", [])
                lines += [
                    f"• {e['start'][:16].replace('T', ' ')}  {e['summary']}" for e in events[:15]
                ]
            return "\n".join(lines)
        approval: Approval = item
        mission = self.repository.get(approval.mission_id)
        lines = [f"✅ Result ready ({mission.role_id}): {mission.goal}"]
        does = self.describe(mission)
        if does:
            lines += ["", "Approving will:"] + [f"• {d}" for d in does]
        lines += ["", f"Details: {self.app_url}/app/control/#approvals"]
        return "\n".join(lines)

    def _buttons(self, kind: str, item_id: str, digest: str) -> list[list[dict[str, str]]]:
        token = self.state.button(kind, item_id, digest)
        return [
            [
                {"text": "✅ Approve", "callback_data": f"ask:{token}"},
                {"text": "❌ Deny", "callback_data": f"no:{token}"},
            ]
        ]

    async def scan(self) -> int:
        """Send a message for each waiting item not sent yet. Returns how many were sent."""
        if self.state.chat_id is None:
            return 0
        sent = 0
        for kind, item in self.pending():
            key = f"{kind}:{item.id}"
            if key in self.state.sent:
                continue
            message = await self.send(
                self._text(kind, item), self._buttons(kind, item.id, item.payload_digest)
            )
            self.state.sent[key] = message
            sent += 1
        if sent:
            self.state.save()
        return sent

    # ------------------------------------------------------------ your replies

    async def handle(self, update: dict[str, Any]) -> None:
        if "callback_query" in update:
            await self._press(update["callback_query"])
            return
        message = update.get("message") or {}
        chat = (message.get("chat") or {}).get("id")
        text = str(message.get("text") or "").strip()
        if chat is None or not text:
            return
        if self.state.chat_id is None or chat != self.state.chat_id:
            # Only a correct one-time code links a chat; anything else is ignored silently.
            parts = text.split()
            if (
                len(parts) == 2
                and parts[0] in ("/link", "/start")
                and secrets.compare_digest(parts[1], self.state.link_code)
            ):
                self.state.chat_id = chat
                self.state.new_code()
                await self.send(
                    "📱 Linked. Approvals from AgentOS will come here.\n"
                    "/pending lists what is waiting, /status shows a summary."
                )
                await self.scan()
            return
        if text.startswith("/pending"):
            waiting = self.pending()
            if not waiting:
                await self.send("Nothing is waiting for you. 🎉")
            for kind, item in waiting[:10]:
                await self.send(
                    self._text(kind, item), self._buttons(kind, item.id, item.payload_digest)
                )
        elif text.startswith("/status"):
            waiting = self.pending()
            results = sum(1 for k, _ in waiting if k == "result")
            await self.send(
                f"Waiting for you: {results} result(s), {len(waiting) - results} action(s).\n"
                f"Open the app: {self.app_url}/app/control/"
            )
        else:
            await self.send(
                "I take approvals here. /pending lists what is waiting, /status shows a summary."
                " New goals go in the app for now."
            )

    async def _press(self, query: dict[str, Any]) -> None:
        chat = ((query.get("message") or {}).get("chat") or {}).get("id")
        message_id = (query.get("message") or {}).get("message_id")
        with contextlib.suppress(RuntimeError):
            await self._call("answerCallbackQuery", callback_query_id=query.get("id"))
        if self.state.chat_id is None or chat != self.state.chat_id or message_id is None:
            return
        verb, _, token = str(query.get("data", "")).partition(":")
        entry = self.state.buttons.get(token)
        if entry is None:
            await self._edit(message_id, "This button has expired. Send /pending for a fresh one.")
            return
        kind, item_id, digest = entry
        if verb == "ask":  # the second tap stands in for holding to approve
            text = "Approve this? It takes effect at once.\n\n" + self._current_text(kind, item_id)
            await self._edit(
                message_id,
                text,
                [
                    [
                        {"text": "✅ Yes, approve", "callback_data": f"yes:{token}"},
                        {"text": "Cancel", "callback_data": f"back:{token}"},
                    ]
                ],
            )
        elif verb == "back":
            await self._edit(
                message_id,
                self._current_text(kind, item_id),
                [
                    [
                        {"text": "✅ Approve", "callback_data": f"ask:{token}"},
                        {"text": "❌ Deny", "callback_data": f"no:{token}"},
                    ]
                ],
            )
        elif verb in ("yes", "no"):
            del self.state.buttons[token]
            self.state.save()
            outcome = await self.decide(kind, item_id, digest, verb == "yes")
            await self._edit(message_id, outcome)

    def _current_text(self, kind: str, item_id: str) -> str:
        try:
            item = (
                self.repository.approval(item_id)
                if kind == "result"
                else self.actions.action(item_id)
            )
            return self._text(kind, item)
        except Exception:  # gone or unreadable: say so rather than fail the button
            return "(This item is no longer available.)"

    async def decide(self, kind: str, item_id: str, digest: str, approve: bool) -> str:
        """Decide exactly what the message showed (its digest); report what happened."""
        require_operator(self.role)
        try:
            if kind == "action":
                action = self.actions.decide(item_id, digest, approve, actor=ACTOR)
                if not approve:
                    return f"❌ Denied: {action.summary}"
                done = await self.tools.dispatch_approved(item_id, digest, self.role)
                if done.status == ActionStatus.EXECUTED:
                    return f"✅ Done: {done.summary}"
                return f"⚠️ Approved, but it failed: {done.summary} ({done.error})"
            approval = self.repository.approval(item_id)
            mission = self.repository.get(approval.mission_id)
            decided = await asyncio.to_thread(
                self.approvals.decide,
                item_id,
                ApprovalDecision(
                    expected_version=mission.version,
                    decision="approve" if approve else "deny",
                    payload_digest=digest,
                ),
                self.role,
                ACTOR,
            )
            if not approve:
                return f"❌ Denied: {mission.goal}"
            extra = (
                await self.after_approval(decided)
                if decided.status == MissionStatus.COMPLETED
                else ""
            )
            status = decided.status.value.lower().replace("_", " ")
            return (
                f"✅ Approved: {mission.goal}\nMission is {status}.{(' ' + extra) if extra else ''}"
            )
        except StateConflict as exc:
            return f"⚠️ Not done: {exc}. Send /pending for the current version."

    # ------------------------------------------------------------ the loop

    async def poll_once(self, wait: int = 25) -> None:
        updates = await self._call(
            "getUpdates",
            offset=self.state.offset,
            timeout=wait,
            allowed_updates=["message", "callback_query"],
        )
        for update in updates or []:
            self.state.offset = int(update["update_id"]) + 1
            try:
                await self.handle(update)
            except Exception as exc:  # one bad update never stops the bot
                log.warning("Telegram update failed: %s", type(exc).__name__)
        if updates:
            self.state.save()

    async def run_forever(self) -> None:
        async def listen() -> None:
            while True:
                try:
                    await self.poll_once()
                except Exception as exc:
                    log.warning("Telegram polling failed: %s", type(exc).__name__)
                    await asyncio.sleep(10)

        async def watch() -> None:
            while True:
                try:
                    await self.scan()
                except Exception as exc:
                    log.warning("Telegram alert failed: %s", type(exc).__name__)
                await asyncio.sleep(8)

        await asyncio.gather(listen(), watch())


def phone_router(
    *, role: UserRole, state: PhoneState | None, bridge: PhoneBridge | None
) -> APIRouter:
    router = APIRouter()

    @router.get("/phone")
    def status() -> dict[str, Any]:
        """Whether a phone is linked; the one-time link code while it is not (operator only)."""
        require_operator(role)
        if state is None or bridge is None:
            return {
                "configured": False,
                "linked": False,
                "reason": "Put TELEGRAM_BOT_TOKEN in .env (a bot from @BotFather), then restart.",
            }
        linked = state.chat_id is not None
        return {
            "configured": True,
            "linked": linked,
            "link_code": None if linked else state.link_code,
        }

    @router.post("/phone/unlink")
    def unlink() -> dict[str, Any]:
        require_operator(role)
        if state is None:
            raise StateConflict("Telegram is not set up")
        state.chat_id = None
        state.sent.clear()
        state.buttons.clear()
        state.new_code()
        return {"linked": False, "link_code": state.link_code}

    @router.post("/phone/test")
    async def test() -> dict[str, Any]:
        require_operator(role)
        if bridge is None or state is None or state.chat_id is None:
            raise StateConflict("Link your phone first")
        await bridge.send("👋 Test from AgentOS: your phone is linked.")
        return {"sent": True}

    return router
