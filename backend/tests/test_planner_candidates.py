"""Planners only offer capabilities the request can actually use."""

import asyncio
from pathlib import Path
from typing import Any

import pytest

from agentos.adapters.manifests import load_registry
from agentos.adapters.planning import StructuredCreatorPlanner, StructuredStudentPlanner
from agentos.domain.workspace import CreatorMissionCreate, StudentMissionCreate

REGISTRY = load_registry(Path(__file__).resolve().parents[2] / "packages")


class Captured(Exception):
    pass


class Recorder:
    def __init__(self) -> None:
        self.inputs: dict[str, Any] = {}

    async def generate(self, agent: Any, inputs: dict[str, Any]) -> dict[str, Any]:
        self.inputs = inputs
        raise Captured


def offered(planner: Any, request: Any, recorder: Recorder) -> set[str]:
    with pytest.raises(Captured):
        asyncio.run(planner.plan(request))
    return {a["capability"] for a in recorder.inputs["agents"]}


def test_student_focus_is_offered_only_with_time_settings() -> None:
    recorder = Recorder()
    planner = StructuredStudentPlanner(recorder, REGISTRY)
    plain = offered(planner, StudentMissionCreate(goal="Notes and a quiz on stacks"), recorder)
    assert plain == {"student_notes", "student_quiz"}
    timed = StudentMissionCreate.model_validate(
        {
            "goal": "Notes on stacks",
            "study_settings": {"total_minutes": 60, "max_session_minutes": 25},
        }
    )
    assert "student_focus" in offered(planner, timed, recorder)


def test_creator_research_is_offered_only_with_sources() -> None:
    recorder = Recorder()
    planner = StructuredCreatorPlanner(recorder, REGISTRY)
    plain = offered(planner, CreatorMissionCreate(goal="A script about water"), recorder)
    assert "creator_research" not in plain and {"creator_outline", "creator_script"} <= plain
    sourced = CreatorMissionCreate.model_validate(
        {
            "goal": "A script about water",
            "sources": [{"id": "s1", "label": "Notes", "body": "Water helps."}],
        }
    )
    assert "creator_research" in offered(planner, sourced, recorder)
