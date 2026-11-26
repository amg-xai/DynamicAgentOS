import json
from pathlib import Path

import pytest

from agentos.adapters.manifests import ManifestError, load_registry


def test_bundled_manifests_load(packages: Path) -> None:
    registry = load_registry(packages)
    roles = {role.id for role in registry.roles()}
    assert {"developer", "creator", "student"} <= roles
    for role in registry.roles():
        for agent in registry.role_agents(role.id):
            assert set(agent.tools) <= set(role.tools)


def _write(root: Path, agent_tools: list[str], role_tools: list[str]) -> None:
    root.mkdir()
    schema = {"type": "object", "additionalProperties": False, "properties": {}}
    agent = {
        "id": "a1",
        "name": "A",
        "description": "d",
        "role": "r1",
        "instructions": "i",
        "tools": agent_tools,
        "permissions": ["READ"],
        "input_schema": schema,
        "output_schema": schema,
    }
    role = {"id": "r1", "name": "R", "description": "d", "agents": ["a1"], "tools": role_tools}
    (root / "agents.json").write_text(
        json.dumps({"kind": "agents", "schema_version": 1, "agents": [agent]}), encoding="utf-8"
    )
    (root / "role.json").write_text(
        json.dumps({"kind": "role", "schema_version": 1, "role": role}), encoding="utf-8"
    )


def test_agent_tools_must_be_subset_of_role(tmp_path: Path) -> None:
    _write(tmp_path / "p", ["git"], ["filesystem"])
    with pytest.raises(ManifestError, match="tools exceed role"):
        load_registry(tmp_path / "p")


def test_unknown_role_tool_rejected(tmp_path: Path) -> None:
    _write(tmp_path / "p", [], ["teleport"])
    with pytest.raises(ManifestError, match="unknown tools"):
        load_registry(tmp_path / "p")
