"""One-time Google OAuth (installed-app loopback flow with PKCE).

Prints a refresh token for you to put in `.env` as GOOGLE_REFRESH_TOKEN. Nothing is
written to disk by AgentOS. Scopes are least-privilege: read-only Gmail and calendar
events by default; sending and archiving are separate opt-ins.
"""

import base64
import hashlib
import http.server
import secrets
import threading
import webbrowser
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx

from agentos.integrations.base import secret
from agentos.integrations.google import (
    AUTH_URL,
    MODIFY_SCOPE,
    READ_SCOPES,
    SEND_SCOPE,
    TOKEN_URL,
)


def scopes(allow_send: bool, allow_archive: bool) -> list[str]:
    chosen = list(READ_SCOPES)
    if allow_send:
        chosen.append(SEND_SCOPE)
    if allow_archive:
        chosen.append(MODIFY_SCOPE)
    return chosen


def save_to_env(path: Path, values: dict[str, str]) -> None:
    """Replace or append KEY=value lines in your .env; every other line is preserved."""
    lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
    remaining = dict(values)
    for index, line in enumerate(lines):
        key = line.split("=", 1)[0].strip()
        if key in remaining:
            lines[index] = f"{key}={remaining.pop(key)}"
    lines += [f"{key}={value}" for key, value in remaining.items()]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def authorize(
    allow_send: bool = False,
    allow_archive: bool = False,
    timeout: float = 300,
    save_env: Path | None = None,
) -> int:
    client_id, client_secret = secret("GOOGLE_CLIENT_ID"), secret("GOOGLE_CLIENT_SECRET")
    if not client_id or not client_secret:
        print("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env first (see docs/mail.md).")
        return 2
    verifier = secrets.token_urlsafe(64)
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    )
    state = secrets.token_urlsafe(24)
    result: dict[str, str] = {}
    done = threading.Event()

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802 (http.server API)
            query = parse_qs(urlsplit(self.path).query)
            if query.get("state", [""])[0] == state:
                result.update({key: values[0] for key, values in query.items()})
                done.set()
            body = b"AgentOS: authorization received. You can close this tab."
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args: object) -> None:  # keep codes out of the terminal
            return

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    redirect = f"http://127.0.0.1:{server.server_address[1]}/"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    url = (
        AUTH_URL
        + "?"
        + urlencode(
            {
                "client_id": client_id,
                "redirect_uri": redirect,
                "response_type": "code",
                "scope": " ".join(scopes(allow_send, allow_archive)),
                "access_type": "offline",
                "prompt": "consent",
                "state": state,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
            }
        )
    )
    print("Opening your browser to sign in to Google. If it does not open, visit:\n" + url)
    print("Google may warn the app is unverified (it is your own test app): Advanced -> Continue.")
    webbrowser.open(url)
    try:
        if not done.wait(timeout):
            print("Timed out waiting for Google sign-in.")
            return 1
    finally:
        server.shutdown()
    if "code" not in result:
        print(f"Google did not grant access ({result.get('error', 'unknown error')}).")
        return 1
    response = httpx.post(
        TOKEN_URL,
        data={
            "code": result["code"],
            "client_id": client_id,
            "client_secret": client_secret,
            "redirect_uri": redirect,
            "grant_type": "authorization_code",
            "code_verifier": verifier,
        },
        timeout=30,
    )
    token = response.json().get("refresh_token") if response.status_code == 200 else None
    if not token:
        print(f"Token exchange failed (HTTP {response.status_code}). Try again.")
        return 1
    if save_env is not None:
        save_to_env(
            save_env,
            {
                "GOOGLE_REFRESH_TOKEN": token,
                "AGENTOS_GMAIL_MODE": "live",
                "AGENTOS_GOOGLE_CALENDAR_MODE": "live",
            },
        )
        print(f"\nSaved GOOGLE_REFRESH_TOKEN (value not shown) and live modes to {save_env.name}.")
        print("Restart AgentOS to use your Gmail. In Testing mode the token lasts 7 days.")
        return 0
    print("\nAdd this line to your .env (keep it private; it is not saved anywhere else):\n")
    print(f"GOOGLE_REFRESH_TOKEN={token}\n")
    print("Then set AGENTOS_GMAIL_MODE=live and AGENTOS_GOOGLE_CALENDAR_MODE=live, and restart.")
    print("In Google's Testing mode this token expires after 7 days; re-run this command then.")
    return 0
