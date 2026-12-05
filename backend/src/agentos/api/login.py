"""Sign-in: AgentOS is never open without its owner signing in, on your PC or on a server.

- One owner. Sign in with Google (only the Google account AgentOS is linked to for mail and
  calendar is let in) or with a password kept only as a scrypt hash in auth.json beside the
  mission store.
- The password: on a server it comes from AGENTOS_ADMIN_PASSWORD the first time; on your PC
  you create it on the sign-in page the first time (only from this computer, only once).
  Changing the variable later does not reset it: delete auth.json to reset.
- Sessions are HMAC-signed, HttpOnly, SameSite=Strict cookies valid for 7 days (Secure on
  HTTPS). Five wrong passwords from one address in ten minutes lock it for ten minutes.
- The desktop app starts its own backend with a random session code and presents it; nothing
  else knows that code, so the desktop window needs no separate sign-in.
- Offline demo mode (scripted, no accounts) skips sign-in; AGENTOS_LOGIN=0 or 1 turns it off or
  on for a local run (the test suite uses both). A public server always requires it.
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
from typing import Any
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx
from fastapi import FastAPI, Request, Response
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

from agentos.api.login_page import render as render_page

COOKIE = "agentos_session"
DESKTOP_COOKIE = "agentos_desktop"
DESKTOP_HEADER = "x-agentos-desktop"
STATE_COOKIE = "agentos_google_state"
SESSION_SECONDS = 7 * 24 * 3600
_OPEN_PATHS = ("/health", "/login", "/login/google", "/login/google/callback", "/logout")
_WINDOW, _LIMIT = 600, 5
_LOOPBACK = ("127.0.0.1", "localhost", "::1", "[::1]")
MIN_PASSWORD = 12

GOOGLE_AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN = "https://oauth2.googleapis.com/token"
GOOGLE_TOKENINFO = "https://oauth2.googleapis.com/tokeninfo"
_ISSUERS = ("accounts.google.com", "https://accounts.google.com")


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


def login_enabled(origin: str | None, demo: bool) -> bool:
    """A public server always signs in; a local run does unless it is the offline demo or
    AGENTOS_LOGIN=0 (used by the test suite)."""
    if origin is not None:
        return True
    forced = os.environ.get("AGENTOS_LOGIN", "")
    if forced in ("0", "1"):
        return forced == "1"
    return not demo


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
        self.owner_email = data.get("owner_email")
        if not self.password:
            initial = os.environ.get("AGENTOS_ADMIN_PASSWORD", "")
            if len(initial) >= MIN_PASSWORD:
                self.password = _hash(initial, secrets.token_bytes(16))
        self._save()
        self.failures: dict[str, list[float]] = {}

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {"secret": self.secret, "password": self.password}
        if self.owner_email:
            payload["owner_email"] = self.owner_email
        self.path.write_text(json.dumps(payload), encoding="utf-8")
        with contextlib.suppress(OSError):
            os.chmod(self.path, 0o600)

    @property
    def ready(self) -> bool:
        return bool(self.password)

    def check(self, password: str) -> bool:
        return bool(self.password) and _matches(password, str(self.password))

    def set_password(self, password: str) -> None:
        """First-time password (the page only offers this on your own computer, once)."""
        if self.password:
            raise ValueError("A password is already set")
        if len(password) < MIN_PASSWORD:
            raise ValueError(f"Use at least {MIN_PASSWORD} characters")
        self.password = _hash(password, secrets.token_bytes(16))
        self._save()

    def remember_owner(self, email: str) -> None:
        email = email.strip().lower()
        if email and email != self.owner_email:
            self.owner_email = email
            self._save()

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


class LoginRefused(Exception):
    pass


class GoogleLogin:
    """ "Continue with Google" with the Google app AgentOS already uses for mail and calendar.

    Only the owner's address gets in: the account AgentOS is linked to (looked up once from
    the saved Google sign-in and remembered), or AGENTOS_OWNER_EMAIL when set.
    """

    def __init__(
        self,
        *,
        owner_lookup: Callable[[], Awaitable[str | None]],
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.owner_lookup = owner_lookup
        self.transport = transport

    def client_for(self, host: str) -> tuple[str, str] | None:
        """The Google client (id, secret) sign-in uses at this address, or None.

        On this computer: the installed-app client AgentOS uses for mail and calendar, which
        accepts any loopback address. At a public address: a web client registered with that
        address's callback (AGENTOS_LOGIN_GOOGLE_CLIENT_ID/SECRET), kept apart so the mail
        and calendar sign-in stays on its own client. AGENTOS_GOOGLE_LOGIN_ON_SERVER=1 uses
        the main client everywhere (when it is itself a web client).
        """
        main = ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET")
        web = ("AGENTOS_LOGIN_GOOGLE_CLIENT_ID", "AGENTOS_LOGIN_GOOGLE_CLIENT_SECRET")
        if host in _LOOPBACK:
            names = main
        elif os.environ.get(web[0], "").strip():
            names = web
        elif os.environ.get("AGENTOS_GOOGLE_LOGIN_ON_SERVER") == "1":
            names = main
        else:
            return None
        client_id, secret = (os.environ.get(n, "").strip() for n in names)
        return (client_id, secret) if client_id and secret else None

    def usable_at(self, host: str) -> bool:
        return self.client_for(host) is not None

    def start(self, client_id: str, redirect_uri: str, owner_hint: str | None) -> tuple[str, str]:
        """The Google address to send the browser to, and the state cookie to set."""
        state = secrets.token_urlsafe(24)
        verifier = secrets.token_urlsafe(48)
        challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .rstrip(b"=")
            .decode()
        )
        query = {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": "openid email",
            "state": state,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "prompt": "select_account",
        }
        if owner_hint:
            query["login_hint"] = owner_hint
        return f"{GOOGLE_AUTHORIZE}?{urlencode(query)}", f"{state}.{verifier}"

    async def owner(self, remembered: str | None) -> str | None:
        configured = os.environ.get("AGENTOS_OWNER_EMAIL", "").strip().lower()
        if configured:
            return configured
        if remembered:
            return remembered
        found = await self.owner_lookup()
        return found.strip().lower() if found else None

    async def finish(
        self, app_client: tuple[str, str], code: str, redirect_uri: str, verifier: str
    ) -> str:
        """The signed-in Google address, verified by Google."""
        async with httpx.AsyncClient(timeout=15, transport=self.transport) as client:
            token = await client.post(
                GOOGLE_TOKEN,
                data={
                    "code": code,
                    "client_id": app_client[0],
                    "client_secret": app_client[1],
                    "redirect_uri": redirect_uri,
                    "grant_type": "authorization_code",
                    "code_verifier": verifier,
                },
            )
            id_token = token.json().get("id_token") if token.status_code == 200 else None
            if not id_token:
                raise LoginRefused("Google did not confirm the sign-in. Try again.")
            # Google checks the token's signature and expiry; we check it is for AgentOS.
            info = await client.get(GOOGLE_TOKENINFO, params={"id_token": id_token})
        claims: dict[str, Any] = info.json() if info.status_code == 200 else {}
        if (
            claims.get("aud") != app_client[0]
            or claims.get("iss") not in _ISSUERS
            or str(claims.get("email_verified")).lower() != "true"
            or not claims.get("email")
        ):
            raise LoginRefused("Google did not confirm the sign-in. Try again.")
        return str(claims["email"]).lower()


_G_PATHS = (
    (
        "#FFC107",
        (
            "M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12"
            "s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 "
            "4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
        ),
    ),
    (
        "#FF3D00",
        (
            "M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C"
            "34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
        ),
    ),
    (
        "#4CAF50",
        (
            "M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9."
            "6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
        ),
    ),
    (
        "#1976D2",
        (
            "M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 "
            "34 44 24c0-1.3-.1-2.4-.4-3.5z"
        ),
    ),
)
_GOOGLE_BUTTON = (
    '<a class="google" href="/login/google"><svg width="18" height="18" viewBox="0 0 48 48"'
    ' aria-hidden="true">'
    + "".join(f'<path fill="{c}" d="{d}"/>' for c, d in _G_PATHS)
    + "</svg>Continue with Google</a>"
)


def _client_host(request: Request) -> str:
    return request.client.host if request.client else "?"


def install_login(
    app: FastAPI,
    auth: Auth,
    *,
    google: GoogleLogin | None = None,
    desktop_session: str | None = None,
    server: bool = False,
) -> None:
    """Require a signed session for everything but /health and the sign-in pages."""

    def host_of(request: Request) -> str:
        return (request.headers.get("host", "").rsplit(":", 1)[0] or "").lower()

    def local(request: Request) -> bool:
        return not server and _client_host(request) in _LOOPBACK

    def google_ok(request: Request) -> bool:
        return google is not None and google.usable_at(host_of(request))

    def page(
        request: Request, message: str = "", status: int = 200, info: bool = False
    ) -> HTMLResponse:
        setup = not auth.ready and local(request)
        if setup:
            title, subtitle = (
                "Set up your sign-in",
                "Create the password that protects AgentOS on this computer"
                + (", or continue with Google." if google_ok(request) else "."),
            )
            form = (
                '<form method="post" action="/login"><label for="p">New password '
                f"(at least {MIN_PASSWORD} characters)</label>"
                '<input id="p" type="password" name="password" autocomplete="new-password" '
                f'minlength="{MIN_PASSWORD}" required autofocus>'
                '<label for="c">Type it again</label>'
                '<input id="c" type="password" name="confirm" autocomplete="new-password" required>'
                '<button type="submit">Create password and sign in</button></form>'
            )
        elif auth.ready:
            title, subtitle = "Welcome back", "Sign in to your agents."
            form = (
                '<form method="post" action="/login"><label for="p">Password</label>'
                '<input id="p" type="password" name="password" autocomplete="current-password"'
                ' required autofocus><button type="submit">Sign in</button></form>'
            )
        else:
            title, subtitle = "Sign in", "No password is set on this server yet."
            form = (
                '<p class="msg info">Set AGENTOS_ADMIN_PASSWORD (12+ characters) on the server'
                " and restart"
                + (", or continue with Google." if google_ok(request) else ".")
                + "</p>"
            )
        button = _GOOGLE_BUTTON if google_ok(request) else ""
        if button and "<form" in form:
            button += '<div class="or">or use your password</div>'
        who = (
            f"Only {html.escape(auth.owner_email)} can continue with Google."
            if auth.owner_email and button
            else "One owner account. Five wrong tries lock sign-in for ten minutes."
        )
        note = (
            f'<p class="msg {"info" if info else "err"}">{html.escape(message)}</p>'
            if message
            else ""
        )
        body = render_page(
            title=title, subtitle=subtitle, message=note, google=button, form=form, who=who
        )
        return HTMLResponse(body, status_code=status, headers={"Cache-Control": "no-store"})

    def signed_in(request: Request, response: Response) -> Response:
        response.set_cookie(
            COOKIE,
            auth.issue(),
            max_age=SESSION_SECONDS,
            httponly=True,
            secure=request.url.scheme == "https",
            samesite="strict",
        )
        return response

    @app.get("/login", include_in_schema=False)
    def login_page(request: Request) -> Response:
        if auth.valid(request.cookies.get(COOKIE)):
            return RedirectResponse("/app/control/", status_code=303)
        if not auth.ready and not local(request) and not google_ok(request):
            return page(request, status=503)
        return page(request)

    @app.post("/login", include_in_schema=False)
    async def login(request: Request) -> Response:
        address = _client_host(request)
        if auth.locked(address):
            return page(request, "Too many tries. Wait ten minutes.", 429)
        form = (await request.body()).decode("utf-8", "replace")
        fields = parse_qs(form, max_num_fields=5)
        password = (fields.get("password") or [""])[0]
        if not auth.ready:
            if not local(request):
                return page(request, "Passwords are set on the server, not here.", 403)
            if password != (fields.get("confirm") or [""])[0]:
                return page(request, "The two passwords are different.", 400)
            try:
                auth.set_password(password)
            except ValueError as exc:
                return page(request, str(exc), 400)
        elif not auth.check(password):
            auth.failed(address)
            return page(request, "Wrong password.", 401)
        return signed_in(request, RedirectResponse("/app/control/", status_code=303))

    def callback_url(request: Request) -> str:
        # Behind a proxy or tunnel the backend sees plain http: use the public https address.
        origin = public_origin()
        if origin is not None and urlsplit(origin).hostname == host_of(request):
            return f"{origin}/login/google/callback"
        return f"{request.url.scheme}://{request.headers.get('host', '')}/login/google/callback"

    @app.get("/login/google", include_in_schema=False)
    async def google_start(request: Request) -> Response:
        if google is None or not google_ok(request):
            return page(request, "Google sign-in is not available here.", 404)
        owner = await google.owner(auth.owner_email)
        client = google.client_for(host_of(request))
        assert client is not None  # google_ok checked it
        url, state = google.start(client[0], callback_url(request), owner)
        response = RedirectResponse(url, status_code=303)
        # Lax: Google sends the browser back from its own site.
        response.set_cookie(
            STATE_COOKIE,
            state,
            max_age=600,
            httponly=True,
            secure=request.url.scheme == "https",
            samesite="lax",
            path="/login/google",
        )
        return response

    @app.get("/login/google/callback", include_in_schema=False)
    async def google_back(request: Request) -> Response:
        address = _client_host(request)
        if google is None or not google_ok(request):
            return page(request, "Google sign-in is not available here.", 404)
        if auth.locked(address):
            return page(request, "Too many tries. Wait ten minutes.", 429)
        saved = request.cookies.get(STATE_COOKIE, "")
        state, _, verifier = saved.partition(".")
        returned = request.query_params.get("state", "")
        code = request.query_params.get("code", "")
        if request.query_params.get("error"):
            return page(request, "Google sign-in was cancelled.", 400)
        if not (state and verifier and code and hmac.compare_digest(state, returned)):
            return page(request, "That sign-in link expired. Try again.", 400)
        try:
            client = google.client_for(host_of(request))
            assert client is not None  # google_ok checked it
            email = await google.finish(client, code, callback_url(request), verifier)
        except (LoginRefused, httpx.HTTPError, ValueError) as exc:
            message = str(exc) if isinstance(exc, LoginRefused) else "Google could not be reached."
            return page(request, message, 502)
        owner = await google.owner(auth.owner_email)
        if owner is None:
            return page(
                request,
                "AgentOS doesn't know its Google account yet. Use your password this time.",
                403,
            )
        if not hmac.compare_digest(email, owner):
            auth.failed(address)
            return page(request, f"{email} is not the account AgentOS belongs to.", 403)
        auth.remember_owner(owner)
        # A same-site hop, so the browser sends the Strict session cookie on the next page.
        landing = HTMLResponse(
            '<!doctype html><meta http-equiv="refresh" content="0;url=/app/control/">'
            '<a href="/app/control/">Continue</a>',
            headers={"Cache-Control": "no-store"},
        )
        landing.delete_cookie(STATE_COOKIE, path="/login/google")
        return signed_in(request, landing)

    @app.get("/logout", include_in_schema=False)
    def logout() -> Response:
        response = RedirectResponse("/login", status_code=303)
        response.delete_cookie(COOKIE)
        return response

    def desktop(request: Request) -> bool:
        if not desktop_session:
            return False
        offered = request.headers.get(DESKTOP_HEADER) or request.cookies.get(DESKTOP_COOKIE)
        return bool(offered) and hmac.compare_digest(offered or "", desktop_session)

    @app.middleware("http")
    async def require_login(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        path = request.url.path
        if path in _OPEN_PATHS or desktop(request) or auth.valid(request.cookies.get(COOKIE)):
            return await call_next(request)
        if request.method == "GET" and "text/html" in request.headers.get("accept", ""):
            return RedirectResponse("/login", status_code=303)
        return JSONResponse({"detail": "Sign in first"}, status_code=401)
