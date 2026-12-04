"""Which Google account AgentOS is linked to (the one it reads mail and adds events with)."""

import os
from dataclasses import dataclass

import httpx

TOKEN_URL = "https://oauth2.googleapis.com/token"
PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile"
_SHORT = "https://www.googleapis.com/auth/"


@dataclass(frozen=True)
class GoogleIdentity:
    email: str | None
    scopes: tuple[str, ...]
    error: str | None  # why the saved sign-in did not work, in plain words


def google_configured() -> bool:
    return all(
        os.environ.get(name, "").strip()
        for name in ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN")
    )


async def linked_google_account(
    transport: httpx.AsyncBaseTransport | None = None,
) -> GoogleIdentity:
    """Refresh the saved Google sign-in and ask Gmail whose mailbox it is."""
    if not google_configured():
        return GoogleIdentity(None, (), "Google is not linked (no GOOGLE_* settings in .env)")
    async with httpx.AsyncClient(timeout=15, transport=transport) as client:
        try:
            token = await client.post(
                TOKEN_URL,
                data={
                    "client_id": os.environ["GOOGLE_CLIENT_ID"].strip(),
                    "client_secret": os.environ["GOOGLE_CLIENT_SECRET"].strip(),
                    "refresh_token": os.environ["GOOGLE_REFRESH_TOKEN"].strip(),
                    "grant_type": "refresh_token",
                },
            )
            data = token.json()
            if token.status_code != 200 or "access_token" not in data:
                if data.get("error") == "invalid_grant":
                    return GoogleIdentity(
                        None,
                        (),
                        "The saved Google sign-in expired or was revoked: link Google again",
                    )
                return GoogleIdentity(None, (), f"Google refused the sign-in ({token.status_code})")
            scopes = tuple(s.removeprefix(_SHORT) for s in str(data.get("scope", "")).split() if s)
            profile = await client.get(
                PROFILE_URL, headers={"Authorization": f"Bearer {data['access_token']}"}
            )
        except (httpx.HTTPError, ValueError):
            return GoogleIdentity(None, (), "Google could not be reached")
    if profile.status_code != 200:
        return GoogleIdentity(None, scopes, "Signed in, but Gmail did not say whose account it is")
    email = str(profile.json().get("emailAddress", "")).lower() or None
    return GoogleIdentity(email, scopes, None)
