"""What a model is writing right now, so the UI can show agents working live.

Held in memory only: never persisted, audited or used as a result. The executor still
validates the complete output; a stream whose result fails validation is marked "rejected"
and the UI shows it that way. Thread-safe, because missions may run outside the event loop.
"""

import threading
import time
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Literal

State = Literal["streaming", "done", "rejected"]
MAX_CHARS = 24_000  # per task; older text is trimmed from the front
MAX_MISSIONS = 50


@dataclass
class LiveStream:
    task_id: str
    agent_id: str
    text: str = ""
    trimmed: int = 0  # characters dropped from the front
    state: State = "streaming"
    updated: float = field(default_factory=time.monotonic)

    @property
    def length(self) -> int:
        return self.trimmed + len(self.text)


class LiveText:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._missions: dict[str, dict[str, LiveStream]] = {}

    def open(self, mission_id: str, task_id: str, agent_id: str) -> None:
        with self._lock:
            self._open(mission_id, task_id, agent_id)

    def _open(self, mission_id: str, task_id: str, agent_id: str) -> None:
        streams = self._missions.pop(mission_id, {})
        streams[task_id] = LiveStream(task_id, agent_id)
        self._missions[mission_id] = streams  # most recent last
        while len(self._missions) > MAX_MISSIONS:
            self._missions.pop(next(iter(self._missions)))

    def append(self, mission_id: str, task_id: str, delta: str, agent_id: str = "") -> None:
        """Adds text; the first piece opens the stream, so agents without a model show none."""
        if not delta:
            return
        with self._lock:
            stream = self._missions.get(mission_id, {}).get(task_id)
            if stream is None:
                self._open(mission_id, task_id, agent_id)
                stream = self._missions[mission_id][task_id]
            elif stream.state != "streaming":
                return  # late text after the attempt ended is never shown
            stream.text += delta
            if len(stream.text) > MAX_CHARS:
                cut = len(stream.text) - MAX_CHARS
                stream.text, stream.trimmed = stream.text[cut:], stream.trimmed + cut
            stream.updated = time.monotonic()

    def discard(self, mission_id: str, task_id: str) -> None:
        """A new attempt of a task starts with no text (a retry replaces the old stream)."""
        with self._lock:
            self._missions.get(mission_id, {}).pop(task_id, None)

    def close(self, mission_id: str, task_id: str, ok: bool) -> None:
        with self._lock:
            stream = self._missions.get(mission_id, {}).get(task_id)
            if stream is not None and stream.state == "streaming":
                stream.state = "done" if ok else "rejected"
                stream.updated = time.monotonic()

    def snapshot(self, mission_id: str) -> list[LiveStream]:
        with self._lock:
            return [
                LiveStream(s.task_id, s.agent_id, s.text, s.trimmed, s.state, s.updated)
                for s in self._missions.get(mission_id, {}).values()
            ]

    def deltas(
        self, mission_id: str, seen: dict[str, tuple[int, State]]
    ) -> list[dict[str, object]]:
        """Changes since `seen` (task -> (length, state)), which it updates in place."""
        out: list[dict[str, object]] = []
        for stream in self.snapshot(mission_id):
            length, state = seen.get(stream.task_id, (0, "streaming"))
            if stream.length == length and stream.state == state and stream.task_id in seen:
                continue
            start = max(length, stream.trimmed)
            out.append(
                {
                    "task_id": stream.task_id,
                    "agent_id": stream.agent_id,
                    "offset": start,
                    "delta": stream.text[start - stream.trimmed :],
                    "state": stream.state,
                }
            )
            seen[stream.task_id] = (stream.length, stream.state)
        return out


HUB = LiveText()

# Which (mission, task, agent) the current model call writes for; unset for planning.
TARGET: ContextVar[tuple[str, str, str] | None] = ContextVar("live_text_target", default=None)
