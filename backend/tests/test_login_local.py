"""Sign-in on your own computer: first-time password, Google, and the desktop app."""

import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agentos.api.app import create_app
from agentos.api.login import Auth, GoogleLogin, install_login

LOCAL = "http://127.0.0.1:8000"
HERE = ("127.0.0.1", 50123)  # a browser on this computer
OWNER = "owner@college.example"
CLIENT_ID = "agentos-test.apps.googleusercontent.com"
PASSWORD = "a long enough password"


@pytest.fixture
def local_app(demo_root: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("AGENTOS_LOGIN", "1")
    app = create_app(demo_root=demo_root)
    return TestClient(app, base_url=LOCAL, client=HERE, follow_redirects=False)


def test_first_visit_creates_the_password_here(local_app: TestClient, demo_root: Path) -> None:
    assert local_app.get("/missions").status_code == 401
    page = local_app.get("/login")
    assert page.status_code == 200 and "Set up your sign-in" in page.text
    mismatch = {"password": PASSWORD, "confirm": "something else"}
    assert local_app.post("/login", data=mismatch).status_code == 400
    short = {"password": "short", "confirm": "short"}
    assert local_app.post("/login", data=short).status_code == 400
    done = local_app.post("/login", data={"password": PASSWORD, "confirm": PASSWORD})
    assert done.status_code == 303
    assert "Secure" not in done.headers["set-cookie"]  # plain http on this computer
    assert local_app.get("/missions").status_code == 200
    stored = next(demo_root.rglob("auth.json")).read_text(encoding="utf-8")
    assert PASSWORD not in stored
    # Once set, the page asks for it instead of offering to create another.
    local_app.cookies.clear()
    assert "Welcome back" in local_app.get("/login").text
    again = {"password": "a different password!", "confirm": "a different password!"}
    assert local_app.post("/login", data=again).status_code == 401


def test_only_this_computer_can_create_the_password(
    demo_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGENTOS_LOGIN", "1")
    remote = TestClient(create_app(demo_root=demo_root), base_url=LOCAL, client=("10.0.0.7", 1))
    form = {"password": PASSWORD, "confirm": PASSWORD}
    assert remote.post("/login", data=form, follow_redirects=False).status_code == 403


def test_the_desktop_app_uses_its_session_code(
    demo_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGENTOS_LOGIN", "1")
    code = "ab" * 16
    app = TestClient(create_app(demo_root=demo_root, desktop_session=code), base_url=LOCAL)
    assert app.get("/status").status_code == 401
    assert app.get("/status", headers={"X-AgentOS-Desktop": "cd" * 16}).status_code == 401
    assert app.get("/status", headers={"X-AgentOS-Desktop": code}).json()["desktop_session"] == code
    app.cookies.set("agentos_desktop", code)
    assert app.get("/missions").status_code == 200


def fake_google(
    email: str, audience: str = CLIENT_ID, callback: str = f"{LOCAL}/login/google/callback"
) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            form = parse_qs(request.content.decode())
            assert form["code"] == ["the-code"] and form["code_verifier"][0]
            assert form["redirect_uri"] == [callback]
            assert form["client_id"] == [audience]
            return httpx.Response(200, json={"id_token": "signed-by-google"})
        if request.url.path == "/tokeninfo":
            return httpx.Response(
                200,
                json={
                    "aud": audience,
                    "iss": "https://accounts.google.com",
                    "email": email,
                    "email_verified": "true",
                },
            )
        return httpx.Response(404)

    return httpx.MockTransport(handler)


def google_app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, signed_in_as: str) -> TestClient:
    monkeypatch.setenv("GOOGLE_CLIENT_ID", CLIENT_ID)
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "test-secret")

    async def owner() -> str | None:
        return OWNER

    app = FastAPI()

    @app.get("/missions")
    def missions() -> list[str]:
        return []

    google = GoogleLogin(owner_lookup=owner, transport=fake_google(signed_in_as))
    install_login(app, Auth(tmp_path / "auth.json"), google=google)
    return TestClient(app, base_url=LOCAL, client=HERE, follow_redirects=False)


def start(api: TestClient) -> str:
    assert "Continue with Google" in api.get("/login").text
    go = api.get("/login/google")
    assert go.status_code == 303
    target = urlsplit(go.headers["location"])
    query = parse_qs(target.query)
    assert target.netloc == "accounts.google.com"
    assert query["client_id"] == [CLIENT_ID] and query["login_hint"] == [OWNER]
    assert query["redirect_uri"] == [f"{LOCAL}/login/google/callback"]
    assert query["code_challenge_method"] == ["S256"]
    assert "SameSite=lax" in go.headers["set-cookie"]
    return query["state"][0]


def test_continue_with_google_lets_the_owner_in(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = google_app(tmp_path, monkeypatch, OWNER)
    state = start(api)
    back = api.get("/login/google/callback", params={"state": state, "code": "the-code"})
    assert back.status_code == 200 and "url=/app/control/" in back.text
    assert "agentos_session=" in back.headers["set-cookie"]
    assert api.get("/missions").status_code == 200
    saved = json.loads((tmp_path / "auth.json").read_text(encoding="utf-8"))
    assert saved["owner_email"] == OWNER


def test_another_google_account_is_turned_away(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = google_app(tmp_path, monkeypatch, "someone.else@gmail.com")
    state = start(api)
    back = api.get("/login/google/callback", params={"state": state, "code": "the-code"})
    assert back.status_code == 403 and "not the account AgentOS belongs to" in back.text
    assert "agentos_session=" not in back.headers.get("set-cookie", "")
    assert api.get("/missions").status_code == 401


def test_a_forged_return_from_google_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = google_app(tmp_path, monkeypatch, OWNER)
    start(api)
    back = api.get("/login/google/callback", params={"state": "guessed", "code": "the-code"})
    assert back.status_code == 400
    assert api.get("/missions").status_code == 401


PUBLIC = "https://agentos.example.com"
WEB_CLIENT = "agentos-web.apps.googleusercontent.com"


def public_app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, web: bool) -> TestClient:
    """Reached at a public https address through a tunnel that speaks plain http."""
    monkeypatch.setenv("AGENTOS_PUBLIC_ORIGIN", PUBLIC)
    monkeypatch.setenv("GOOGLE_CLIENT_ID", CLIENT_ID)
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "test-secret")
    if web:
        monkeypatch.setenv("AGENTOS_LOGIN_GOOGLE_CLIENT_ID", WEB_CLIENT)
        monkeypatch.setenv("AGENTOS_LOGIN_GOOGLE_CLIENT_SECRET", "web-secret")

    async def owner() -> str | None:
        return OWNER

    app = FastAPI()

    @app.get("/missions")
    def missions() -> list[str]:
        return []

    callback = f"{PUBLIC}/login/google/callback"
    google = GoogleLogin(owner_lookup=owner, transport=fake_google(OWNER, WEB_CLIENT, callback))
    install_login(app, Auth(tmp_path / "auth.json"), google=google, server=True)
    return TestClient(app, base_url="http://agentos.example.com", follow_redirects=False)


def test_a_public_address_signs_in_with_its_own_web_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = public_app(tmp_path, monkeypatch, web=True)
    assert "Continue with Google" in api.get("/login").text
    query = parse_qs(urlsplit(api.get("/login/google").headers["location"]).query)
    # The web client, not the mail and calendar one; the https callback, not the tunnel's http.
    assert query["client_id"] == [WEB_CLIENT]
    assert query["redirect_uri"] == [f"{PUBLIC}/login/google/callback"]
    back = api.get(
        "/login/google/callback", params={"state": query["state"][0], "code": "the-code"}
    )
    assert back.status_code == 200 and "agentos_session=" in back.headers["set-cookie"]


def test_a_public_address_has_no_google_button_without_a_web_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = public_app(tmp_path, monkeypatch, web=False)
    assert "Continue with Google" not in api.get("/login").text
    assert api.get("/login/google").status_code == 404
