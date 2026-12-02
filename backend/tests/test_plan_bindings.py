"""Model-written plans: meaningless bindings are dropped, real ones stay strict."""

from pathlib import Path

import pytest

from agentos.adapters.manifests import load_registry
from agentos.domain.missions import StateConflict
from agentos.domain.student_planning import StudentPlan
from agentos.domain.workspace import StudentMissionCreate
from agentos.services.execution import ExecutorRegistry
from agentos.services.student_planning import compile_student_plan

REGISTRY = load_registry(Path(__file__).resolve().parents[2] / "packages")


class Noop:
    async def execute(self, *args, **kwargs):  # pragma: no cover - never run here
        raise AssertionError


def executors() -> ExecutorRegistry:
    bound = ExecutorRegistry()
    for agent in REGISTRY.role_agents("student"):
        bound.register_agent(agent.id, Noop())
    return bound


def plan(extra_quiz_bindings: list[dict] | None = None) -> StudentPlan:
    # The shape gpt-4.1-mini returned live: each task also binds "goal" to itself.
    return StudentPlan.model_validate(
        {
            "rationale": "Notes first, then a quiz from them.",
            "constraints": [],
            "tasks": [
                {
                    "id": "notes1",
                    "title": "Notes",
                    "agent_id": "student_notes",
                    "objective": "Notes on photosynthesis",
                    "dependencies": [],
                    "bindings": [{"input_key": "goal", "task_id": "notes1", "output_key": "goal"}],
                    "review_required": False,
                },
                {
                    "id": "quiz1",
                    "title": "Quiz",
                    "agent_id": "student_quiz",
                    "objective": "Quiz from the notes",
                    "dependencies": ["notes1"],
                    "bindings": [
                        {"input_key": "goal", "task_id": "quiz1", "output_key": "goal"},
                        {"input_key": "notes", "task_id": "notes1", "output_key": "notes"},
                        *(extra_quiz_bindings or []),
                    ],
                    "review_required": True,
                },
            ],
        }
    )


def test_self_and_supplied_input_bindings_are_dropped() -> None:
    request = StudentMissionCreate(goal="Notes and a quiz on photosynthesis")
    mission = compile_student_plan(request, plan(), "student_planner", REGISTRY, executors())
    notes, quiz = mission.tasks
    assert notes.input_bindings == {}
    assert set(quiz.input_bindings) == {"notes"}
    assert quiz.input_bindings["notes"].task_id == "notes1"
    assert quiz.inputs["goal"] == request.goal


def test_real_bindings_stay_strict() -> None:
    request = StudentMissionCreate(goal="Notes and a quiz on photosynthesis")
    bad = plan([{"input_key": "notes", "task_id": "notes1", "output_key": "summary"}])
    with pytest.raises((StateConflict, ValueError)):
        compile_student_plan(request, bad, "student_planner", REGISTRY, executors())
