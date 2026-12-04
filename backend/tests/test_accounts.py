"""The Accounts screen: every account AgentOS uses, its identity, and what needs you."""

import asyncio
import json
import sqlite3
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from agentos.api.accounts import AccountsService
from agentos.api.app import create_app
from agentos.api.login import Auth

SECRETS = {
    "GOOGLE_CLIENT_ID": "id.apps.googleusercontent.com",
    "GOOGLE_CLIENT_SECRET": "google-secret-xyz",
    "GOOGLE_REFRESH_TOKEN": "refresh-token-xyz",
    "AGENTOS_MODEL_PROVIDER": "groq",
    "AGENTOS_MODEL": "openai/gpt-oss-120b",
    "AGENTOS_MODEL_URL": "https://api.groq.com/openai/v1",
    "GROQ_API_KEY": "gsk_secret_model_key",
    "OPENROUTER_API_KEY": "sk-or-secret",
    "FIRECRAWL_API_KEY": "fc-secret",
    "ELEVENLABS_API_KEY": "sk_eleven_secret",
    "AGENTOS_EVENTS_WEBHOOK_URL": "https://hooks.example.net/agentos",
}
OWNER = "student@college.example"


def services(request: httpx.Request) -> httpx.Response:
    host, path = request.url.host, request.url.path
    if host == "oauth2.googleapis.com":
        return httpx.Response(
            200,
            json={
                "access_token": "at",
                "scope": "https://www.googleapis.com/auth/gmail.readonly "
                "https://www.googleapis.com/auth/gmail.send "
                "https://www.googleapis.com/auth/calendar.events",
            },
        )
    if host == "gmail.googleapis.com":
        return httpx.Response(200, json={"emailAddress": OWNER})
    if host == "api.groq.com" and path.endswith("/models"):
        return httpx.Response(200, json={"data": []})
    if host == "openrouter.ai":
        return httpx.Response(200, json={"data": {"usage": 0, "limit": 100, "is_free_tier": True}})
    if host == "api.firecrawl.dev":
        return httpx.Response(
            200,
            json={
                "data": {
                    "remainingCredits": -14,
                    "planCredits": 1000,
                    "billingPeriodEnd": "2026-12-27T03:19:46Z",
                }
            },
        )
    if host == "api.elevenlabs.io":
        return httpx.Response(
            200, json={"tier": "free", "character_count": 1892, "character_limit": 10000}
        )
    return httpx.Response(404)


def cart_profile(data_dir: Path) -> None:
    cookies = data_dir / "browser-profile" / "Default" / "Network" / "Cookies"
    cookies.parent.mkdir(parents=True)
    with sqlite3.connect(cookies) as db:
        db.execute("CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT)")
        rows = [
            (".amazon.in", "session-id", "x"),
            (".amazon.in", "ubid-acbin", "x"),
            ("blinkit.com", "gr_1_lat", "27.4"),
            ("blinkit.com", "gr_1_lon", "77.6"),
        ]
        db.executemany("INSERT INTO cookies VALUES (?, ?, ?)", rows)


@pytest.fixture
def report(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, dict[str, object]]:
    for name, value in SECRETS.items():
        monkeypatch.setenv(name, value)
    data = tmp_path / "data"
    cart_profile(data)
    auth = Auth(data / "auth.json")
    auth.remember_owner(OWNER)
    service = AccountsService(
        root=tmp_path,
        data_dir=data,
        auth=auth,
        login_on=True,
        phone_state=None,
        transport=httpx.MockTransport(services),
    )
    body = asyncio.run(service.report())
    raw = json.dumps(body)
    for secret in (
        "google-secret-xyz",
        "refresh-token-xyz",
        "gsk_secret",
        "sk-or-secret",
        "fc-secret",
        "sk_eleven",
    ):
        assert secret not in raw  # keys never leave the server
    return {a["id"]: a for a in body["accounts"]}


def test_it_names_the_google_account_behind_mail_and_calendar(report: dict) -> None:
    google = report["google"]
    assert google["identity"] == OWNER and google["status"] == "ok"
    assert report["sign_in"]["identity"] == OWNER


def test_it_flags_what_needs_you(report: dict) -> None:
    assert report["firecrawl"]["status"] == "attention"
    assert "2026-12-27" in report["firecrawl"]["detail"]
    amazon = report["amazon"]
    assert amazon["status"] == "attention" and amazon["identity"] == "Guest"
    blinkit = report["blinkit"]
    assert blinkit["identity"] == "Location set" and "not signed in" in blinkit["detail"]
    assert report["telegram"]["status"] == "off"
    assert report["model"]["status"] == "attention"  # no request allowance in this folder
    assert report["elevenlabs"]["status"] == "ok" and "1,892" in report["elevenlabs"]["detail"]
    assert report["webhook"]["identity"] == "hooks.example.net"


def test_a_different_sign_in_owner_is_out_of_sync(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in SECRETS.items():
        monkeypatch.setenv(name, value)
    auth = Auth(tmp_path / "auth.json")
    auth.remember_owner("someone.else@gmail.com")
    service = AccountsService(
        root=tmp_path,
        data_dir=tmp_path,
        auth=auth,
        login_on=True,
        phone_state=None,
        transport=httpx.MockTransport(services),
    )
    google = next(a for a in asyncio.run(service.report())["accounts"] if a["id"] == "google")
    assert google["status"] == "attention" and "someone.else@gmail.com" in google["detail"]


def test_the_accounts_endpoint(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root))
    body = api.get("/accounts").json()
    ids = [a["id"] for a in body["accounts"]]
    assert ids[:2] == ["sign_in", "google"] and "amazon" in ids and "github" in ids
    assert api.post("/accounts/refresh", json={}).status_code == 200
