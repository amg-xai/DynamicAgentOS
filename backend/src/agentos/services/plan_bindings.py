"""Turn a model-written task's bindings into engine input bindings.

Models sometimes add bindings that can never carry data: a task wired to its own output
(e.g. ``notes1.goal <- notes1.goal``) or a binding for an input the compiler already supplies
(``goal``, ``objective``, ...). Those are dropped instead of rejecting the whole plan.
Everything else stays strict: duplicates still fail, and the compiled mission is validated
against the registered agents' IO contracts as before.
"""

from collections.abc import Iterable
from typing import Protocol

from agentos.domain.missions import InputBinding, StateConflict


class _Binding(Protocol):
    input_key: str
    task_id: str
    output_key: str


def compile_bindings(
    task_id: str, bindings: Iterable[_Binding], explicit: Iterable[str], label: str
) -> dict[str, InputBinding]:
    supplied = set(explicit)
    kept = [b for b in bindings if b.task_id != task_id and b.input_key not in supplied]
    compiled = {b.input_key: InputBinding(task_id=b.task_id, output_key=b.output_key) for b in kept}
    if len(compiled) != len(kept):
        raise StateConflict(f"{label} plan bindings must be unique")
    return compiled
