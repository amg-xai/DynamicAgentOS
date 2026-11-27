"""Local-only Ollama wire adapter; inherits the disabled gate and durable limits."""

import json
import re
from typing import Any

import httpx

from agentos.adapters.provider import (
    ModelSettings,
    ProviderAuthenticationFailure,
    ProviderFailure,
    ProviderRateLimitFailure,
    ResponsesExecutor,
)
from agentos.domain.agents import AgentDefinition
from agentos.services.live_text import HUB, TARGET

MAX_STREAM_BYTES = 2_000_000

# Small local models follow the decoding grammar but not every schema keyword (Ollama does not
# enforce maxLength), and they reason inside the first free-text field until the token budget
# runs out. These hints change only what is asked; every result is still validated against the
# agent's registered schema and, for plans, the role's graph and IO contract.
OUTPUT_RULES = (
    "Output rules: reply with the JSON object only. Keep every string within its maxLength. "
    "Do not think aloud or draft inside any field; keep 'rationale' to a few sentences."
)
PLAN_RULES = (
    "Plan rules: 'dependencies' lists only ids of earlier tasks in this plan, and must be "
    "exactly the task_ids used in that task's bindings. Each binding fills one input of THIS "
    "task: input_key is that input's name, task_id is an EARLIER task and output_key is a key "
    "that earlier task's agent outputs. Bind only inputs listed in that agent's input_schema "
    "properties. Never bind a task to itself. The original goal, "
    "objective and constraints are supplied automatically: never bind them or depend on "
    "'goal'. Set review_required true only on the single final task; that task is the last "
    "working step itself, never an extra review-only task. Include only the tasks "
    "the goal needs; leave out optional capabilities unless the request asks for them."
)
LAST = "rationale"


def decoding_schema(schema: Any) -> Any:
    """The registered schema with every free-text 'rationale' moved after the structured
    fields, so a model that rambles there has already written what matters. Validation still
    uses the registered schema unchanged."""
    if isinstance(schema, list):
        return [decoding_schema(item) for item in schema]
    if not isinstance(schema, dict):
        return schema
    out = {key: decoding_schema(value) for key, value in schema.items()}
    props = schema.get("properties")
    if isinstance(props, dict) and LAST in props:
        ordered = [key for key in props if key != LAST] + [LAST]
        out["properties"] = {key: decoding_schema(props[key]) for key in ordered}
    return out


def is_plan(schema: dict[str, Any]) -> bool:
    """A mission plan: some defined task type has both dependencies and input bindings."""
    defs = schema.get("$defs", {})
    return isinstance(defs, dict) and any(
        isinstance(d, dict) and {"dependencies", "bindings"} <= set(d.get("properties", {}))
        for d in defs.values()
    )


class OllamaExecutor(ResponsesExecutor):
    provider_name = "ollama"
    request_path = "/api/chat"
    prefers_edits = True  # Developer patches: find/replace edits, diff built in code

    async def preflight(self, client: httpx.AsyncClient) -> None:
        await self.local_model_preflight(client, "completion")

    async def local_model_preflight(self, client: httpx.AsyncClient, capability: str) -> None:
        status = await self.request_json(client, "GET", "/api/status")
        if not isinstance(status.get("cloud"), dict) or status["cloud"].get("disabled") is not True:
            raise ProviderFailure(
                "Ollama cloud must be disabled and verifiable before local inference"
            )
        tags = await self.request_json(client, "GET", "/api/tags")
        matches = [m for m in tags.get("models", []) if m.get("name") == self.settings.model]
        if len(matches) != 1:
            raise ProviderFailure(
                "Selected local model is not uniquely installed; no automatic download"
            )
        model = matches[0]
        if (
            type(model.get("size")) is not int
            or model["size"] <= 0
            or not isinstance(model.get("digest"), str)
            or not re.fullmatch(r"[a-f0-9]{64}", model["digest"])
        ):
            raise ProviderFailure("Local model metadata is invalid")
        details = await self.request_json(
            client, "POST", "/api/show", json={"model": self.settings.model}
        )
        capabilities = details.get("capabilities")
        if (
            any(details.get(k) not in (None, "") for k in ("remote_host", "remote_model"))
            or not isinstance(capabilities, list)
            or capability not in capabilities
            or not isinstance(details.get("model_info"), dict)
            or not details["model_info"]
        ):
            raise ProviderFailure(
                f"Local {capability} model required; remote or unsupported model rejected"
            )

    def request_body(
        self, agent: AgentDefinition, inputs: dict[str, Any], max_tokens: int
    ) -> dict[str, Any]:
        rules = [OUTPUT_RULES] + ([PLAN_RULES] if is_plan(agent.output_schema) else [])
        return {
            "model": self.settings.model,
            "messages": [
                {"role": "system", "content": "\n\n".join([agent.instructions, *rules])},
                {
                    "role": "user",
                    "content": json.dumps(inputs, ensure_ascii=False, allow_nan=False),
                },
            ],
            "format": decoding_schema(agent.output_schema),
            "stream": TARGET.get() is not None,
            "think": False,
            "truncate": False,
            "shift": False,
            "keep_alive": 0,
            "options": {
                "temperature": 0,
                "num_predict": max_tokens,
                "num_ctx": self.settings.local_context_tokens,
            },
        }

    async def request_json(
        self, client: httpx.AsyncClient, method: str, path: str, **kwargs: Any
    ) -> dict[str, Any]:
        target = TARGET.get()
        if path != self.request_path or target is None:
            return await super().request_json(client, method, path, **kwargs)
        mission_id, task_id, agent_id = target
        content, last, received = [], None, 0
        buffer = b""
        async with client.stream(method, self.settings.base_url + path, **kwargs) as response:
            if response.status_code in {401, 403}:
                raise ProviderAuthenticationFailure("Provider authentication failed")
            if response.status_code == 429:
                raise ProviderRateLimitFailure("Provider rate limit reached")
            if response.status_code != 200:
                raise ProviderFailure("Provider request failed")
            async for chunk in response.aiter_bytes():
                received += len(chunk)
                if received > MAX_STREAM_BYTES:
                    raise ProviderFailure("Provider response exceeds the response limit")
                buffer += chunk
                *lines, buffer = buffer.split(b"\n")
                for line in lines:
                    last = self._stream_line(line, content, mission_id, task_id, agent_id) or last
        if buffer.strip():
            last = self._stream_line(buffer, content, mission_id, task_id, agent_id) or last
        if last is None:
            raise ProviderFailure("Ollama returned no completed local structured result")
        # The same envelope a non-streaming reply has, so every result check still applies.
        message = dict(last.get("message") or {})
        message["content"] = "".join(content)
        return {**last, "message": message}

    def _stream_line(
        self, line: bytes, content: list[str], mission_id: str, task_id: str, agent_id: str
    ) -> dict[str, Any] | None:
        if not line.strip():
            return None
        item = json.loads(line, parse_constant=self._reject_constant)
        if not isinstance(item, dict):
            raise ProviderFailure("Provider returned a non-object envelope")
        if item.get("error"):
            raise ProviderFailure("Ollama returned no completed local structured result")
        message = item.get("message")
        piece = message.get("content") if isinstance(message, dict) else None
        if isinstance(piece, str) and piece:
            content.append(piece)
            HUB.append(mission_id, task_id, piece, agent_id)
        return item if item.get("done") is True else None

    def result_text(self, result: dict[str, Any]) -> str:
        message = result.get("message", {})
        if (
            result.get("done") is not True
            or result.get("done_reason") != "stop"
            or result.get("model") != self.settings.model
            or result.get("error")
            or any(result.get(k) not in (None, "") for k in ("remote_host", "remote_model"))
            or not isinstance(message, dict)
            or message.get("role") != "assistant"
            or message.get("tool_calls")
            or not isinstance(message.get("content"), str)
        ):
            raise ProviderFailure("Ollama returned no completed local structured result")
        return str(message["content"])


def create_model_executor(
    settings: ModelSettings, *, transport: httpx.AsyncBaseTransport | None = None
) -> ResponsesExecutor:
    """Explicit selection; availability failure never changes the provider or execution mode."""
    executor = OllamaExecutor if settings.provider == "ollama" else ResponsesExecutor
    return executor(settings, transport=transport)
