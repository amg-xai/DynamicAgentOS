"""Role contracts: one extension point for new planned workflows.

A planned mission whose PlanningEvidence names a `contract` is validated, checked at
task completion and checked again at approval by that contract, instead of growing the
per-role branches in the orchestrator and approval service. Legacy Developer, Creator
and Student plans (contract None) keep their existing code paths unchanged.
"""

from typing import Any, Protocol

from agentos.domain.agents import AgentResult
from agentos.domain.missions import Mission, MissionCreate, StateConflict, Task, TaskSpec
from agentos.services.execution import ExecutorRegistry
from agentos.services.registry import AgentRegistry


class RoleContract(Protocol):
    id: str

    def validate(
        self, mission: Mission | MissionCreate, registry: AgentRegistry, executors: ExecutorRegistry
    ) -> None:
        """Reject any persisted plan that is not exactly what this contract compiles."""

    def check_result(
        self, mission: Mission, task: Task, result: AgentResult, registry: AgentRegistry
    ) -> None:
        """Validate a task's outputs and require exact evidence artifacts before staging."""

    def review_evidence(
        self, mission: Mission, task: Task, outputs: dict[str, Any]
    ) -> dict[str, str]:
        """The exact artifact bundle a human approves for a review task."""


_CONTRACTS: dict[str, RoleContract] = {}


def register_contract(contract: RoleContract) -> None:
    existing = _CONTRACTS.get(contract.id)
    if existing is not None and existing is not contract:
        raise ValueError(f"Duplicate role contract: {contract.id}")
    _CONTRACTS[contract.id] = contract


def _load_builtin_contracts() -> None:
    # Imported lazily: contract modules import this module to register themselves.
    import agentos.services.exam_prep_planning  # noqa: F401
    import agentos.services.home_planning  # noqa: F401
    import agentos.services.mail_planning  # noqa: F401
    import agentos.services.scheduler_planning  # noqa: F401
    import agentos.services.shopping_planning  # noqa: F401
    import agentos.services.trip_planning  # noqa: F401


def contract_for(mission: Mission | MissionCreate) -> RoleContract | None:
    if mission.planning is None or mission.planning.contract is None:
        return None
    _load_builtin_contracts()
    contract = _CONTRACTS.get(mission.planning.contract)
    if contract is None:
        raise StateConflict(f"Unknown planning contract {mission.planning.contract}")
    return contract


def resolved_inputs(mission: Mission, task: TaskSpec) -> dict[str, Any]:
    """Task inputs plus dependency-bound outputs, exactly as the orchestrator supplies them."""
    by_id = {item.id: item for item in mission.tasks}
    inputs = dict(task.inputs)
    for key, binding in task.input_bindings.items():
        source = by_id[binding.task_id]
        if source.outputs is None or binding.output_key not in source.outputs:
            raise StateConflict("Bound evidence is missing from a dependency")
        inputs[key] = source.outputs[binding.output_key]
    return inputs
