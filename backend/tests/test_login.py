"""Server mode: on a public address nothing is served before you sign in."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agentos.api.app import create_app

ORIGIN = "https://agentos.example.com"
PASSWORD = "correct horse battery"


@pytest.fixture
def server(demo_root: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("AGENTOS_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("AGENTOS_ADMIN_PASSWORD", PASSWORD)
    return TestClient(create_app(demo_root=demo_root), base_url=ORIGIN, follow_redirects=False)


def test_everything_needs_a_sign_in(server: TestClient) -> None:
    assert server.get("/health").status_code == 200
    assert server.get("/missions").status_code == 401
    page = server.get("/app/control/", headers={"accept": "text/html"})
    assert page.status_code == 303 and page.headers["location"] == "/login"
    assert server.get("/login").status_code == 200


def test_signing_in_opens_the_app(server: TestClient) -> None:
    wrong = server.post("/login", data={"password": "nope"})
    assert wrong.status_code == 401
    right = server.post("/login", data={"password": PASSWORD})
    assert right.status_code == 303
    cookie = right.headers["set-cookie"]
    assert "HttpOnly" in cookie and "Secure" in cookie and "SameSite=strict" in cookie
    assert server.get("/missions").status_code == 200
    # Forged or tampered sessions are refused.
    server.cookies.set("agentos_session", "9999999999.abc.def")
    assert server.get("/missions").status_code == 401


def test_repeated_wrong_passwords_lock_the_address(server: TestClient) -> None:
    for _ in range(5):
        assert server.post("/login", data={"password": "nope"}).status_code == 401
    assert server.post("/login", data={"password": PASSWORD}).status_code == 429


def test_the_password_is_stored_only_as_a_hash(server: TestClient, demo_root: Path) -> None:
    stored = next(demo_root.rglob("auth.json")).read_text(encoding="utf-8")
    assert PASSWORD not in stored and '"password"' in stored


def test_the_offline_demo_has_no_sign_in(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root))
    assert api.get("/missions").status_code == 200
    other = TestClient(create_app(demo_root=demo_root), base_url=ORIGIN)
    assert other.get("/missions").status_code == 400  # unknown host: refused as before


def test_an_http_origin_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    from agentos.api.login import public_origin

    monkeypatch.setenv("AGENTOS_PUBLIC_ORIGIN", "http://agentos.example.com")
    with pytest.raises(ValueError, match="https"):
        public_origin()
