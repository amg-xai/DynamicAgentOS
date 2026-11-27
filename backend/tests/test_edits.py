"""Find/replace edits from a local model become a well-formed diff built by code."""

import shutil
import subprocess
from pathlib import Path

import pytest

from agentos.adapters.edits import diff_from_edits, edit_agent
from agentos.adapters.manifests import load_registry
from agentos.domain.missions import StateConflict

SOURCE = '"""Buggy."""\n\n\ndef add(left: int, right: int) -> int:\n    return left - right\n'
FILES = {"calculator.py": SOURCE, "test_calculator.py": "import unittest\n"}


def fix() -> list[dict[str, str]]:
    return [
        {"file": "calculator.py", "find": "return left - right", "replace": "return left + right"}
    ]


def test_edits_become_a_diff_that_git_applies(tmp_path: Path) -> None:
    diff = diff_from_edits(FILES, fix())
    assert diff.startswith("diff --git a/calculator.py b/calculator.py\n--- a/calculator.py\n")
    assert "-    return left - right\n+    return left + right\n" in diff
    git = shutil.which("git")
    if git is None:
        pytest.skip("git not installed")
    (tmp_path / "calculator.py").write_text(SOURCE, encoding="utf-8", newline="\n")
    (tmp_path / "fix.patch").write_text(diff, encoding="utf-8", newline="\n")
    subprocess.run([git, "init", "-q"], cwd=tmp_path, check=True)
    subprocess.run([git, "apply", "--check", "fix.patch"], cwd=tmp_path, check=True)
    subprocess.run([git, "apply", "fix.patch"], cwd=tmp_path, check=True)
    assert "return left + right" in (tmp_path / "calculator.py").read_text(encoding="utf-8")


def test_a_file_without_a_final_newline_is_marked(tmp_path: Path) -> None:
    diff = diff_from_edits(
        {"a.py": "x = 1"}, [{"file": "a.py", "find": "x = 1", "replace": "x = 2"}]
    )
    assert "\\ No newline at end of file" in diff


@pytest.mark.parametrize(
    ("edits", "message"),
    [
        ([{"file": "other.py", "find": "a", "replace": "b"}], "not supplied"),
        ([{"file": "calculator.py", "find": "nowhere", "replace": "b"}], "not found"),
        ([{"file": "calculator.py", "find": "left", "replace": "l"}], "found 2 times"),
        (
            [{"file": "calculator.py", "find": "left - right", "replace": "left - right"}],
            "change nothing",
        ),
    ],
)
def test_bad_edits_fail_with_a_clear_reason(edits: list[dict[str, str]], message: str) -> None:
    with pytest.raises(StateConflict, match=message):
        diff_from_edits(FILES, edits)


def test_the_edit_request_keeps_the_patch_agents_summary_and_identity() -> None:
    registry = load_registry(Path(__file__).resolve().parents[2] / "packages")
    agent = registry.agent("code_helper")
    edited = edit_agent(agent)
    assert edited.id == agent.id and edited.tools == agent.tools
    assert set(edited.output_schema["required"]) == {"edits", "summary"}
    assert (
        edited.output_schema["properties"]["summary"]
        == agent.output_schema["properties"]["summary"]
    )
    assert agent.output_schema["required"] == ["diff", "summary"]  # registered contract untouched
