"""Home Manager executor. Reads allowlisted states; proposes, never changes, devices."""

from datetime import date
from typing import Any

from agentos.domain.agents import AgentDefinition, AgentResult, ExecutionContext
from agentos.domain.artifacts import ArtifactDraft
from agentos.domain.governance import UserRole
from agentos.domain.home import BLOCKED_DOMAINS, Appliance, Chore, Device
from agentos.services import home
from agentos.services.home_planning import home_kind
from agentos.services.tools import ToolRegistry


class HomeExecutor:
    def __init__(self, tools: ToolRegistry, role: UserRole) -> None:
        self.tools = tools
        self.role = role

    async def execute(
        self, agent: AgentDefinition, inputs: dict[str, Any], context: ExecutionContext
    ) -> AgentResult:
        kind = home_kind(agent)
        if kind == "home_devices":
            wanted = list(inputs["allowed_entities"])
            raw = await self.tools.execute(
                "ha_states", agent, self.role, {"entity_ids": wanted}, context
            )
            read = [Device.model_validate(d) for d in raw["devices"]]
            found = {d.entity_id for d in read}
            provenance = raw["provenance"]
            return AgentResult(
                outputs={
                    "devices": [d.model_dump(mode="json") for d in read],
                    "missing": [
                        e
                        for e in wanted
                        if e not in found and e.split(".", 1)[0] not in BLOCKED_DOMAINS
                    ],
                    "source": provenance["source"],
                    "source_notice": (provenance.get("notice") or "")[:300],
                }
            )
        today = date.fromisoformat(inputs["today"])
        if kind == "home_tasks":
            chores = tuple(Chore.model_validate(c) for c in inputs["chores"])
            return AgentResult(outputs=home.reminders(chores, today).model_dump(mode="json"))
        if kind == "home_maintenance":
            appliances = tuple(Appliance.model_validate(a) for a in inputs["appliances"])
            return AgentResult(outputs=home.maintenance(appliances, today).model_dump(mode="json"))
        devices = tuple(Device.model_validate(d) for d in inputs["devices"])
        output = home.energy(
            devices,
            tuple(inputs["allowed_entities"]),
            inputs["routine"],
            float(inputs["tariff_per_kwh"]),
            inputs["currency"],
        )
        outputs = output.model_dump(mode="json")
        return AgentResult(
            outputs=outputs,
            artifacts=tuple(
                ArtifactDraft(
                    name=name,
                    media_type="text/markdown" if name.endswith(".md") else "text/plain",
                    content=content,
                )
                for name, content in home.home_evidence(inputs, outputs).items()
            ),
        )
