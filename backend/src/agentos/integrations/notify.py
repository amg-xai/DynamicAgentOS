"""Outbound notifications: a generic webhook or a Telegram bot.

Leaving AgentOS is an external effect, so the tool that uses this provider is in the
approval tier. URLs and bot tokens are secrets read from the environment only.
"""

from typing import Any

from agentos.integrations.base import IntegrationFailure, secret
from agentos.integrations.http import IntegrationHttpClient


class NotifyWebhookProvider:
    id: str = "notify_webhook"
    credential_env: tuple[str, ...] = ("AGENTOS_NOTIFY_WEBHOOK_URL",)
    free_without_credentials: bool = False

    def __init__(self, http: IntegrationHttpClient) -> None:
        self.http = http

    async def call(self, operation: str, params: dict[str, Any]) -> dict[str, Any]:
        if operation != "send":
            raise IntegrationFailure("unsupported_operation")
        token, chat = secret("TELEGRAM_BOT_TOKEN"), secret("TELEGRAM_CHAT_ID")
        text = f"{params['title']}\n\n{params['body']}"[:3500]
        if token and chat:
            await self.http.request_json(
                "POST",
                f"https://api.telegram.org/bot{token}/sendMessage",
                json_body={"chat_id": chat, "text": text, "disable_web_page_preview": True},
            )
            return {"delivered": True, "channel": "telegram"}
        url = secret("AGENTOS_NOTIFY_WEBHOOK_URL")
        if url is None or not url.startswith("https://"):
            raise IntegrationFailure("missing_credentials")
        await self.http.request_json(
            "POST", url, json_body={"title": params["title"], "text": params["body"]}
        )
        return {"delivered": True, "channel": "webhook"}
