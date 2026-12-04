"""Sign-in for server mode: AgentOS on a public HTTPS address is never open without a password.

Server mode is on when AGENTOS_PUBLIC_ORIGIN is set (e.g. https://agentos.example.com). Then
every request except /health and the sign-in page needs a signed session cookie. Locally
(no public origin) nothing changes: AgentOS answers only on localhost, as before.

- One owner account. The password is set from AGENTOS_ADMIN_PASSWORD the first time and kept
  only as a scrypt hash in auth.json beside the mission store; changing that variable later
  does not reset it (delete auth.json on the server to reset).
- Sessions are HMAC-signed, HttpOnly, Secure, SameSite=Strict cookies valid for 7 days.
- Five wrong passwords from one address in ten minutes lock that address for ten minutes.
"""

import base64
import contextlib
import hashlib
import hmac
import html
import json
import os
import secrets
import time
from collections.abc import Awaitable, Callable
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI, Request, Response
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

COOKIE = "agentos_session"
SESSION_SECONDS = 7 * 24 * 3600
_OPEN_PATHS = ("/health", "/login", "/logout")
_WINDOW, _LIMIT = 600, 5


def public_origin() -> str | None:
    """The validated public HTTPS origin, or None for local mode."""
    # Render sets RENDER_EXTERNAL_URL (https://<service>.onrender.com) for every web service.
    raw = (
        (os.environ.get("AGENTOS_PUBLIC_ORIGIN") or os.environ.get("RENDER_EXTERNAL_URL") or "")
        .strip()
        .rstrip("/")
    )
    if not raw:
        return None
    parts = urlsplit(raw)
    if parts.scheme != "https" or not parts.hostname or parts.path or parts.query:
        raise ValueError(
            "AGENTOS_PUBLIC_ORIGIN must be an https origin like https://agentos.example.com"
        )
    return f"https://{parts.netloc}"


def _hash(password: str, salt: bytes) -> str:
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return base64.b64encode(salt + digest).decode("ascii")


def _matches(password: str, stored: str) -> bool:
    raw = base64.b64decode(stored)
    return hmac.compare_digest(_hash(password, raw[:16]), stored)


class Auth:
    def __init__(self, path: Path) -> None:
        self.path = path
        data: dict[str, str] = {}
        if path.exists():
            with contextlib.suppress(ValueError, OSError):
                data = json.loads(path.read_text(encoding="utf-8"))
        self.secret = data.get("secret") or secrets.token_hex(32)
        self.password = data.get("password")
        if not self.password:
            initial = os.environ.get("AGENTOS_ADMIN_PASSWORD", "")
            if len(initial) >= 12:
                self.password = _hash(initial, secrets.token_bytes(16))
        self._save()
        self.failures: dict[str, list[float]] = {}

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {"secret": self.secret, "password": self.password}
        self.path.write_text(json.dumps(payload), encoding="utf-8")
        with contextlib.suppress(OSError):
            os.chmod(self.path, 0o600)

    @property
    def ready(self) -> bool:
        return bool(self.password)

    def check(self, password: str) -> bool:
        return bool(self.password) and _matches(password, str(self.password))

    def locked(self, address: str) -> bool:
        now = time.monotonic()
        recent = [t for t in self.failures.get(address, []) if now - t < _WINDOW]
        self.failures[address] = recent
        return len(recent) >= _LIMIT

    def failed(self, address: str) -> None:
        self.failures.setdefault(address, []).append(time.monotonic())

    def issue(self) -> str:
        expires = str(int(time.time()) + SESSION_SECONDS)
        nonce = secrets.token_hex(8)
        body = f"{expires}.{nonce}"
        sig = hmac.new(self.secret.encode(), body.encode(), hashlib.sha256).hexdigest()
        return f"{body}.{sig}"

    def valid(self, cookie: str | None) -> bool:
        if not cookie or cookie.count(".") != 2:
            return False
        expires, nonce, sig = cookie.split(".")
        body = f"{expires}.{nonce}"
        good = hmac.new(self.secret.encode(), body.encode(), hashlib.sha256).hexdigest()
        return hmac.compare_digest(good, sig) and expires.isdigit() and int(expires) > time.time()


_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>AgentOS sign in</title>
<style>body{{background:#05060d;color:#e2e8f0;font-family:system-ui,sans-serif;display:grid;
place-items:center;min-height:100vh;margin:0}}form{{background:#0f1222;padding:32px;border-radius:16px;
width:min(340px,90vw);box-shadow:0 0 60px -20px #22d3ee}}h1{{margin:0 0 16px;font-size:20px}}
input,button{{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;
border:1px solid #334155;background:#020617;color:#e2e8f0;font-size:16px;margin-top:8px}}
button{{background:#22d3ee;color:#020617;
font-weight:700;border:0;cursor:pointer}}p{{color:#f87171;font-size:14px}}</style></head><body>
<form method="post" action="/login"><h1>AgentOS</h1>{message}
<input type="password" name="password" placeholder="Password"
 autocomplete="current-password" required autofocus>
<button type="submit">Sign in</button></form></body></html>"""


def install_login(app: FastAPI, auth: Auth) -> None:
    """Require a signed session for everything but /health and the sign-in page."""

    def page(message: str = "", status: int = 200) -> HTMLResponse:
        note = f"<p>{html.escape(message)}</p>" if message else ""
        return HTMLResponse(_PAGE.format(message=note), status_code=status)

    @app.get("/login", include_in_schema=False)
    def login_page() -> HTMLResponse:
        if not auth.ready:
            return page(
                "Set AGENTOS_ADMIN_PASSWORD (12+ characters) on the server and restart.", 503
            )
        return page()

    @app.post("/login", include_in_schema=False)
    async def login(request: Request) -> Response:
        address = request.client.host if request.client else "?"
        if auth.locked(address):
            return page("Too many tries. Wait ten minutes.", 429)
        form = (await request.body()).decode("utf-8", "replace")
        fields = parse_qs(form, max_num_fields=5)
        password = (fields.get("password") or [""])[0]
        if not auth.check(password):
            auth.failed(address)
            return page("Wrong password.", 401)
        response = RedirectResponse("/app/control/", status_code=303)
        response.set_cookie(
            COOKIE,
            auth.issue(),
            max_age=SESSION_SECONDS,
            httponly=True,
            secure=True,
            samesite="strict",
        )
        return response

    @app.get("/logout", include_in_schema=False)
    def logout() -> Response:
        response = RedirectResponse("/login", status_code=303)
        response.delete_cookie(COOKIE)
        return response

    @app.middleware("http")
    async def require_login(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        path = request.url.path
        if path in _OPEN_PATHS or auth.valid(request.cookies.get(COOKIE)):
            return await call_next(request)
        if request.method == "GET" and "text/html" in request.headers.get("accept", ""):
            return RedirectResponse("/login", status_code=303)
        return JSONResponse({"detail": "Sign in first"}, status_code=401)
