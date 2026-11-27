"""Find-and-replace edits turned into a unified git diff by code.

Small local models write valid edits far more reliably than hand-counted diff hunks. The
model returns {file, find, replace} edits against the supplied source; AgentOS applies each
one (the snippet must occur exactly once) and builds the diff with difflib. The diff then
goes through the same git scope check and tests as any other patch.
"""

import difflib
from typing import Any

from agentos.domain.agents import AgentDefinition
from agentos.domain.missions import StateConflict

EDIT_RULES = (
    "Return edits, not a diff: AgentOS builds the diff. Each edit names one supplied file, "
    "'find' is an exact snippet copied from that file's current text (unique in the file; "
    "include whole lines and enough surrounding lines), and 'replace' is what it becomes. "
    "Edits to one file apply in order. Edit only supplied existing files, never protected "
    "verification files; fix code instead of weakening tests."
)


def edit_agent(agent: AgentDefinition) -> AgentDefinition:
    """The patch agent asked for edits plus its usual summary."""
    summary = agent.output_schema["properties"]["summary"]
    schema = {
        "type": "object",
        "additionalProperties": False,
        "required": ["edits", "summary"],
        "properties": {
            "edits": {
                "type": "array",
                "minItems": 1,
                "maxItems": 20,
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["file", "find", "replace"],
                    "properties": {
                        "file": {"type": "string", "minLength": 1, "maxLength": 300},
                        "find": {"type": "string", "minLength": 1, "maxLength": 20_000},
                        "replace": {"type": "string", "maxLength": 20_000},
                    },
                },
            },
            "summary": summary,
        },
    }
    return agent.model_copy(
        update={"output_schema": schema, "instructions": f"{agent.instructions} {EDIT_RULES}"}
    )


def _hunks(path: str, before: str, after: str) -> str:
    lines = difflib.unified_diff(
        before.splitlines(keepends=True),
        after.splitlines(keepends=True),
        fromfile=f"a/{path}",
        tofile=f"b/{path}",
    )
    out = [f"diff --git a/{path} b/{path}\n"]
    for line in lines:
        out.append(line if line.endswith("\n") else f"{line}\n\\ No newline at end of file\n")
    return "".join(out)


def diff_from_edits(files: dict[str, str], edits: list[dict[str, Any]]) -> str:
    """Apply edits to the supplied files and return a unified git diff of the result."""
    changed: dict[str, str] = {}
    for edit in edits:
        path, find, replace = edit["file"].strip().removeprefix("./"), edit["find"], edit["replace"]
        if path not in files:
            raise StateConflict(f"Edit targets a file that was not supplied: {path[:120]}")
        text = changed.get(path, files[path])
        count = text.count(find)
        if count != 1:
            where = "not found" if count == 0 else f"found {count} times"
            raise StateConflict(f"Edit snippet {where} in {path[:120]}; it must match exactly once")
        changed[path] = text.replace(find, replace, 1)
    diff = "".join(
        _hunks(path, files[path], text) for path, text in changed.items() if text != files[path]
    )
    if not diff:
        raise StateConflict("Edits change nothing")
    return diff
