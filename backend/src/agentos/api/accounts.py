"""Every account AgentOS uses, which identity it runs as, and whether it needs you.

Read-only: it reads settings, asks each service a harmless question ("whose account is this?",
"how much is left?") and looks at the cart browser's cookies by name only. It never shows a
key, never changes an account, and caches the answer for ten minutes.
"""

import asyncio
import contextlib
import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
import time
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter

from agentos.api.login import Auth
from agentos.api.phone import PhoneState
from agentos.domain.governance import UserRole, require_operator
from agentos.integrations.google_identity import linked_google_account

Status = Literal["ok", "attention", "off", "info"]
_TIMEOUT = 10.0


@dataclass(frozen=True)
class Account:
    id: str
    name: str
    used_for: str
    identity: str | None  # whose account it is (an address, a plan, a repository)
    status: Status
    detail: str
    fix: str | None = None  # what to do, when it needs you


def _env(name: str) -> str:
    return os.environ.get(name, "").strip()


def _cookie_names(profile: Path, domain: str) -> set[str] | None:
    """Cookie names (never values) the cart browser holds for a site; None if unreadable."""
    for path in profile.glob("**/Cookies"):
        with tempfile.TemporaryDirectory() as tmp:
            copy = Path(tmp) / "Cookies"
            try:
                shutil.copyfile(path, copy)
                with contextlib.closing(sqlite3.connect(copy)) as db:
                    rows = db.execute(
                        "SELECT name FROM cookies WHERE host_key LIKE ?", (f"%{domain}",)
                    ).fetchall()
            except (OSError, sqlite3.Error):
                return None
        return {str(r[0]) for r in rows}
    return set()


class AccountsService:
    def __init__(
        self,
        *,
        root: Path,
        data_dir: Path,
        auth: Auth | None,
        login_on: bool,
        phone_state: PhoneState | None,
        transport: httpx.AsyncBaseTransport | None = None,
        ttl_seconds: float = 600,
    ) -> None:
        self.root, self.data_dir, self.auth, self.login_on = root, data_dir, auth, login_on
        self.phone_state = phone_state
        self.transport = transport
        self.ttl = ttl_seconds
        self._cached: tuple[float, dict[str, Any]] | None = None
        self._lock = asyncio.Lock()

    async def report(self, refresh: bool = False) -> dict[str, Any]:
        async with self._lock:
            if not refresh and self._cached and time.monotonic() - self._cached[0] < self.ttl:
                return self._cached[1]
            async with httpx.AsyncClient(timeout=_TIMEOUT, transport=self.transport) as http:
                checks: list[Callable[[], Awaitable[Account]]] = [
                    self._sign_in,
                    self._google,
                    lambda: self._model(http),
                    lambda: self._openrouter(http),
                    lambda: self._firecrawl(http),
                    lambda: self._elevenlabs(http),
                    self._telegram,
                    self._amazon,
                    self._blinkit,
                    self._other_stores,
                    self._webhook,
                    self._github,
                    self._hosting,
                ]
                results = await asyncio.gather(*(c() for c in checks), return_exceptions=True)
            accounts = [
                r
                if isinstance(r, Account)
                else Account("check", "A check", "", None, "attention", "This check failed")
                for r in results
            ]
            body = {
                "checked_at": datetime.now(UTC).isoformat(),
                "accounts": [asdict(a) for a in accounts],
                "needs_you": sum(a.status == "attention" for a in accounts),
            }
            self._cached = (time.monotonic(), body)
            return body

    # ---------------------------------------------------------------- AgentOS itself

    async def _sign_in(self) -> Account:
        name, used = "AgentOS sign-in", "Who can open AgentOS"
        if not self.login_on or self.auth is None:
            return Account(
                "sign_in",
                name,
                used,
                None,
                "info",
                "Sign-in is off (offline demo or AGENTOS_LOGIN=0).",
            )
        ways = []
        if self.auth.owner_email:
            ways.append(f"Google ({self.auth.owner_email})")
        if self.auth.ready:
            ways.append("password")
        if not ways:
            return Account(
                "sign_in",
                name,
                used,
                None,
                "attention",
                "No password yet.",
                "Open the sign-in page on this computer and create one.",
            )
        return Account(
            "sign_in", name, used, self.auth.owner_email, "ok", "Signs in with " + " or ".join(ways)
        )

    async def _google(self) -> Account:
        name, used = "Google", "Email (read, send) and Calendar"
        found = await linked_google_account(self.transport)
        relink = "python -m agentos google-auth --allow-send --save, then restart AgentOS"
        if found.email is None:
            status: Status = "off" if "not linked" in (found.error or "") else "attention"
            return Account("google", name, used, None, status, found.error or "", f"Run {relink}")
        missing = [
            s for s in ("gmail.readonly", "gmail.send", "calendar.events") if s not in found.scopes
        ]
        owner = self.auth.owner_email if self.auth else None
        if owner and owner != found.email:
            return Account(
                "google",
                name,
                used,
                found.email,
                "attention",
                f"Mail and calendar use {found.email}, but sign-in belongs to {owner}.",
                "Link the same account to both, or delete auth.json to reset sign-in.",
            )
        if missing:
            return Account(
                "google",
                name,
                used,
                found.email,
                "attention",
                "Missing permission: " + ", ".join(missing),
                f"Run {relink}",
            )
        return Account(
            "google",
            name,
            used,
            found.email,
            "ok",
            "Reads and sends mail and adds events to this account's calendar. A Google app in "
            "Testing mode asks you to link again after 7 days.",
        )

    async def _model(self, http: httpx.AsyncClient) -> Account:
        name, used = "AI model", "Planning, writing and answers"
        provider, model = _env("AGENTOS_MODEL_PROVIDER") or "?", _env("AGENTOS_MODEL") or "?"
        key = _env("AGENTOS_MODEL_KEY") or _env("GROQ_API_KEY")
        url = _env("AGENTOS_MODEL_URL")
        identity = f"{provider.title()} · {model}"
        if not key or not url:
            return Account(
                "model", name, used, None, "off", "No model key in .env: scripted agents only."
            )
        response = await http.get(
            f"{url.rstrip('/')}/models", headers={"Authorization": f"Bearer {key}"}
        )
        if response.status_code in (401, 403):
            return Account(
                "model",
                name,
                used,
                identity,
                "attention",
                "The model key was refused.",
                "Put a new key in .env",
            )
        allowance = self._allowance()
        status: Status = "attention" if allowance and allowance[1] else "ok"
        detail = f"Key works. {allowance[0]}" if allowance else "Key works."
        fix = (
            "Run add-model-allowance.cmd (AgentOS stopped) for a new allowance"
            if status == "attention"
            else None
        )
        return Account("model", name, used, identity, status, detail, fix)

    def _allowance(self) -> tuple[str, bool] | None:
        policy = self.root / (
            _env("AGENTOS_LIVE_REQUEST_POLICY") or ".agentos/cloud-model/policy.json"
        )
        ledger = self.root / (
            _env("AGENTOS_LIVE_REQUEST_LEDGER") or ".agentos/cloud-model/ledger.sqlite"
        )
        if not policy.exists():
            return ("No request allowance is set up.", True)
        data = json.loads(policy.read_text(encoding="utf-8"))
        used = 0
        if ledger.exists():
            with contextlib.closing(
                sqlite3.connect(f"file:{ledger.as_posix()}?mode=ro", uri=True)
            ) as db:
                with contextlib.suppress(sqlite3.Error):
                    used = int(db.execute("SELECT COUNT(*) FROM reservations").fetchone()[0])
        limit = int(data.get("max_requests", 0))
        expires = str(data.get("expires_at", ""))[:10]
        expired = bool(expires) and expires < datetime.now(UTC).date().isoformat()
        text = f"Allowance: {used} of {limit} requests used, until {expires}."
        return (text, used >= limit or expired)

    async def _openrouter(self, http: httpx.AsyncClient) -> Account:
        name, used = "OpenRouter", "Backup model"
        key = _env("OPENROUTER_API_KEY")
        if not key:
            return Account("openrouter", name, used, None, "off", "Not set up (optional).")
        response = await http.get(
            "https://openrouter.ai/api/v1/key", headers={"Authorization": f"Bearer {key}"}
        )
        if response.status_code != 200:
            return Account(
                "openrouter",
                name,
                used,
                None,
                "attention",
                "The key was refused.",
                "Put a new key in .env",
            )
        data = response.json().get("data", {})
        plan = "Free tier" if data.get("is_free_tier") else "Paid"
        return Account(
            "openrouter",
            name,
            used,
            plan,
            "ok",
            f"Used ${data.get('usage', 0):.2f}"
            + (f" of ${data['limit']:.2f}" if data.get("limit") else "")
            + ".",
        )

    async def _firecrawl(self, http: httpx.AsyncClient) -> Account:
        name, used = "Firecrawl", "Live product search and web research"
        key = _env("FIRECRAWL_API_KEY")
        if not key:
            return Account(
                "firecrawl", name, used, None, "off", "Not set up: product research uses samples."
            )
        response = await http.get(
            "https://api.firecrawl.dev/v2/team/credit-usage",
            headers={"Authorization": f"Bearer {key}"},
        )
        if response.status_code != 200:
            return Account(
                "firecrawl",
                name,
                used,
                None,
                "attention",
                "The key was refused.",
                "Put a new key in .env",
            )
        data = response.json().get("data", {})
        left = data.get("remainingCredits", data.get("remaining_credits"))
        resets = str(data.get("billingPeriodEnd", data.get("billing_period_end", "")))[:10]
        plan = data.get("planCredits", data.get("plan_credits"))
        identity = f"{plan} credits a month" if plan else None
        if isinstance(left, int | float) and left <= 0:
            return Account(
                "firecrawl",
                name,
                used,
                identity,
                "attention",
                f"Out of credits until {resets}: product research shows samples.",
                "Wait for the reset, top up, or put a new key in .env",
            )
        return Account(
            "firecrawl", name, used, identity, "ok", f"{left} credits left (resets {resets})."
        )

    async def _elevenlabs(self, http: httpx.AsyncClient) -> Account:
        name, used = "ElevenLabs", "The assistant's voice"
        key = _env("ELEVENLABS_API_KEY")
        if not key:
            return Account(
                "elevenlabs", name, used, None, "off", "Not set up: the browser's voice is used."
            )
        response = await http.get(
            "https://api.elevenlabs.io/v1/user/subscription", headers={"xi-api-key": key}
        )
        if response.status_code != 200:
            return Account(
                "elevenlabs",
                name,
                used,
                None,
                "attention",
                "The key was refused.",
                "Put a new key in .env",
            )
        data = response.json()
        count, limit = int(data.get("character_count", 0)), int(data.get("character_limit", 0))
        status: Status = "attention" if limit and count >= limit else "ok"
        return Account(
            "elevenlabs",
            name,
            used,
            f"{str(data.get('tier', '?')).title()} plan",
            status,
            f"{count:,} of {limit:,} characters used this month.",
            "Wait for next month or upgrade" if status == "attention" else None,
        )

    async def _telegram(self) -> Account:
        name, used = "Telegram", "Approve from your phone"
        if not _env("TELEGRAM_BOT_TOKEN"):
            return Account(
                "telegram",
                name,
                used,
                None,
                "off",
                "Not set up.",
                "Optional: a bot from @BotFather",
            )
        if self.phone_state is None or self.phone_state.chat_id is None:
            return Account(
                "telegram",
                name,
                used,
                None,
                "attention",
                "The bot is set up, but no phone is linked.",
                "Integrations → Approve from your phone",
            )
        return Account("telegram", name, used, "Linked phone", "ok", "Approvals reach your phone.")

    # ---------------------------------------------------------------- stores

    def _profile(self) -> Path:
        return self.data_dir / "browser-profile"

    async def _amazon(self) -> Account:
        name, used = "Amazon (cart bot)", "Shopping carts"
        names = await asyncio.to_thread(_cookie_names, self._profile(), "amazon.in")
        if names is None:
            return Account(
                "amazon", name, used, None, "info", "Can't check while the cart window is open."
            )
        if names & {"at-acbin", "sess-at-acbin", "x-acbin"}:
            return Account(
                "amazon", name, used, "Signed in", "ok", "Items go into your Amazon account's cart."
            )
        return Account(
            "amazon",
            name,
            used,
            "Guest",
            "attention",
            "Not signed in: items go into a guest cart in AgentOS's browser window only, not the "
            "cart on your phone or other browsers.",
            "Sign in to Amazon once in the AgentOS browser window",
        )

    async def _blinkit(self) -> Account:
        name, used = "Blinkit (cart bot)", "Grocery carts"
        names = await asyncio.to_thread(_cookie_names, self._profile(), "blinkit.com")
        if names is None:
            return Account(
                "blinkit", name, used, None, "info", "Can't check while the cart window is open."
            )
        located = "gr_1_lat" in names
        signed = any("accesstoken" in n.lower() or n.lower() == "auth_key" for n in names)
        if signed:
            return Account(
                "blinkit", name, used, "Signed in", "ok", "Groceries go into your Blinkit cart."
            )
        return Account(
            "blinkit",
            name,
            used,
            "Location set" if located else None,
            "attention",
            (
                "Delivery location is set, but you are not signed in."
                if located
                else "No location or sign-in yet."
            )
            + " Blinkit keeps a cart only after sign-in.",
            "Sign in to Blinkit once in the AgentOS browser window",
        )

    async def _other_stores(self) -> Account:
        return Account(
            "other_stores",
            "Zepto, Instamart, BigBasket",
            "Grocery search links",
            None,
            "info",
            "No account needed: AgentOS opens a search on the store; the bot does not fill "
            "their carts.",
        )

    # ---------------------------------------------------------------- the rest

    async def _webhook(self) -> Account:
        url = _env("AGENTOS_EVENTS_WEBHOOK_URL")
        name, used = "Event webhook", "Sends mission events to your automation (n8n)"
        if not url:
            return Account("webhook", name, used, None, "off", "Not set up (optional).")
        host = urlsplit(url).hostname or "?"
        signed = "signed" if _env("AGENTOS_EVENTS_WEBHOOK_SECRET") else "unsigned"
        return Account("webhook", name, used, host, "ok", f"Events go to {host} ({signed}).")

    async def _github(self) -> Account:
        name, used = "GitHub", "Where the code is kept"

        def git(*args: str) -> str:
            done = subprocess.run(
                ["git", "-C", str(self.root), *args],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            return done.stdout.strip() if done.returncode == 0 else ""

        try:
            remote = await asyncio.to_thread(git, "config", "--get", "remote.origin.url")
            author = await asyncio.to_thread(git, "log", "-1", "--format=%an")
        except (OSError, subprocess.SubprocessError):
            remote = author = ""
        if not remote:
            return Account("github", name, used, None, "info", "Not a git checkout here.")
        repo = urlsplit(remote).path.strip("/").removesuffix(".git") or remote
        detail = f"Commits are named “{author}”." if author else "No commits yet."
        return Account("github", name, used, repo, "ok", detail)

    async def _hosting(self) -> Account:
        name, used = "Hosting", "Where AgentOS runs"
        if _env("RENDER"):
            return Account("hosting", name, used, "Render", "ok", "Running on Render.")
        return Account(
            "hosting",
            name,
            used,
            "This computer",
            "info",
            "Runs on this PC. A Render setup (render.yaml) is ready; deploying is on hold.",
        )


def accounts_router(*, service: AccountsService, role: UserRole) -> APIRouter:
    router = APIRouter()

    @router.get("/accounts")
    async def accounts() -> dict[str, Any]:
        return await service.report()

    @router.post("/accounts/refresh")
    async def refresh() -> dict[str, Any]:
        require_operator(role)
        return await service.report(refresh=True)

    return router
