"""Gmail and Google Calendar providers (free Google APIs, your own OAuth client).

Least privilege: reading needs `gmail.readonly` and `calendar.events`. Sending
(`gmail.send`) and archiving (`gmail.modify`) are separate, opt-in scopes, and the tools
that use them are approval-gated. Credentials come only from environment variables:
GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN. The short-lived access
token is held in memory only. Email content returned here is raw and untrusted; the
mail service sanitises and scans it before any agent sees it.
"""

import base64
import time
from collections.abc import Callable
from datetime import UTC, datetime
from email.message import EmailMessage
from email.utils import getaddresses
from typing import Any

from agentos.integrations.base import IntegrationFailure, secret
from agentos.integrations.http import IntegrationHttpClient

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me"
CALENDAR = "https://www.googleapis.com/calendar/v3/calendars/primary/events"
READ_SCOPES = (
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/calendar.events",
)
SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send"
MODIFY_SCOPE = "https://www.googleapis.com/auth/gmail.modify"
CREDENTIALS = ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN")


class GoogleAuth:
    """Refresh-token exchange with an in-memory access token."""

    def __init__(
        self, http: IntegrationHttpClient, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self.http = http
        self.clock = clock
        self._token: str | None = None
        self._expires = 0.0

    async def access_token(self) -> str:
        if self._token and self.clock() < self._expires - 60:
            return self._token
        values = {name: secret(name) for name in CREDENTIALS}
        if not all(values.values()):
            raise IntegrationFailure("missing_credentials")
        body = await self.http.request_json(
            "POST",
            TOKEN_URL,
            form={
                "client_id": values["GOOGLE_CLIENT_ID"] or "",
                "client_secret": values["GOOGLE_CLIENT_SECRET"] or "",
                "refresh_token": values["GOOGLE_REFRESH_TOKEN"] or "",
                "grant_type": "refresh_token",
            },
        )
        token = body.get("access_token") if isinstance(body, dict) else None
        if not isinstance(token, str):
            raise IntegrationFailure("auth")
        self._token = token
        self._expires = self.clock() + float(body.get("expires_in", 3600))
        return token

    async def headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {await self.access_token()}"}


def _decode(data: str) -> str:
    return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4)).decode("utf-8", "replace")


def message_body(payload: dict[str, Any]) -> str:
    """Prefer text/plain, then text/html, searching nested multipart parts."""
    found: dict[str, str] = {}

    def walk(part: dict[str, Any]) -> None:
        mime = part.get("mimeType", "")
        data = (part.get("body") or {}).get("data")
        if data and mime in ("text/plain", "text/html") and mime not in found:
            found[mime] = _decode(data)
        for child in part.get("parts") or []:
            walk(child)

    walk(payload)
    return found.get("text/plain") or found.get("text/html") or ""


def raw_record(message: dict[str, Any]) -> dict[str, Any]:
    headers = {
        h.get("name", "").lower(): h.get("value", "")
        for h in (message.get("payload") or {}).get("headers", [])
    }
    received = datetime.fromtimestamp(int(message.get("internalDate", "0")) / 1000, UTC)
    return {
        "id": message["id"],
        "thread_id": message.get("threadId", message["id"]),
        "from": headers.get("from", "")[:400],
        "to": headers.get("to", "")[:2000],
        "subject": headers.get("subject", "")[:1000],
        "date": received.isoformat(),
        "message_id": headers.get("message-id", "")[:400],
        "body": message_body(message.get("payload") or {})[:20000],
    }


class GmailProvider:
    id: str = "gmail"
    credential_env: tuple[str, ...] = CREDENTIALS
    free_without_credentials: bool = False

    def __init__(self, http: IntegrationHttpClient, auth: GoogleAuth) -> None:
        self.http = http
        self.auth = auth

    async def call(self, operation: str, params: dict[str, Any]) -> dict[str, Any]:
        headers = await self.auth.headers()
        if operation == "list":
            profile = await self.http.request_json("GET", f"{GMAIL}/profile", headers=headers)
            listing = await self.http.request_json(
                "GET",
                f"{GMAIL}/messages",
                params={"q": params["query"], "maxResults": params["max_results"]},
                headers=headers,
            )
            records = []
            for item in (listing.get("messages") or [])[: params["max_results"]]:
                message = await self.http.request_json(
                    "GET",
                    f"{GMAIL}/messages/{item['id']}",
                    params={"format": "full"},
                    headers=headers,
                )
                records.append(raw_record(message))
            return {"me": str(profile.get("emailAddress", "")), "messages": records}
        if operation == "send":
            mime = EmailMessage()
            mime["To"] = params["to"]
            mime["Subject"] = params["subject"]
            if params.get("in_reply_to"):
                mime["In-Reply-To"] = params["in_reply_to"]
                mime["References"] = params["in_reply_to"]
            mime.set_content(params["body"])
            raw = base64.urlsafe_b64encode(mime.as_bytes()).decode("ascii")
            sent = await self.http.request_json(
                "POST",
                f"{GMAIL}/messages/send",
                json_body={"raw": raw}
                | ({"threadId": params["thread_id"]} if params["thread_id"] else {}),
                headers=headers,
            )
            return {"sent": True, "message_id": str(sent.get("id", ""))}
        if operation == "archive":
            await self.http.request_json(
                "POST",
                f"{GMAIL}/messages/{params['message_id']}/modify",
                json_body={"removeLabelIds": ["INBOX"]},
                headers=headers,
            )
            return {"archived": True}
        raise IntegrationFailure("unsupported_operation")


class GoogleCalendarProvider:
    id: str = "google_calendar"
    credential_env: tuple[str, ...] = CREDENTIALS
    free_without_credentials: bool = False

    def __init__(self, http: IntegrationHttpClient, auth: GoogleAuth) -> None:
        self.http = http
        self.auth = auth

    async def call(self, operation: str, params: dict[str, Any]) -> dict[str, Any]:
        if operation == "create_events":
            headers = await self.auth.headers()
            ids = []
            account = ""
            for item in params["events"]:
                created = await self.http.request_json(
                    "POST",
                    CALENDAR,
                    json_body={
                        "summary": item["summary"],
                        "description": item["description"],
                        "start": {"dateTime": item["start"]},
                        "end": {"dateTime": item["end"]},
                    },
                    headers=headers,
                )
                ids.append(str(created.get("id", "")))
                # Whose calendar this is (the connected Google account), so the app can say so
                # and open Calendar as that account rather than whichever one the browser shows.
                owner = created.get("organizer") or created.get("creator") or {}
                account = account or str(owner.get("email", ""))[:254]
            result: dict[str, Any] = {"created": len(ids), "event_ids": ids}
            if account:
                result["calendar"] = account
            return result
        if operation != "create_event":
            raise IntegrationFailure("unsupported_operation")
        event = await self.http.request_json(
            "POST",
            CALENDAR,
            json_body={
                "summary": params["summary"],
                "description": params["description"],
                "start": {"dateTime": params["start"]},
                "end": {"dateTime": params["end"]},
            },
            headers=await self.auth.headers(),
        )
        return {"created": True, "event_id": str(event.get("id", ""))}


def sender_address(header: str) -> tuple[str, str]:
    """(display name, address) from a From header; empty address when unparseable."""
    pairs = getaddresses([header])
    if not pairs:
        return "", ""
    name, address = pairs[0]
    return name.strip()[:120], address.strip().lower()
