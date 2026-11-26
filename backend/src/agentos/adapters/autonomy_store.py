"""SQLite storage for staged actions, standing missions, notifications and integration audit.

Shares the mission database (tables created by SQLiteMissionRepository migration v3).
Every action state change is an atomic compare-and-set, so an approval cannot be
executed twice and a pending action cannot skip review.
"""

import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from agentos.domain.autonomy import (
    ActionApproval,
    ActionStatus,
    IntegrationCallEvent,
    Notification,
    ScheduledReminder,
    StandingMission,
)
from agentos.domain.missions import MissionNotFound, NewEvent, StateConflict
from agentos.domain.tools import ToolCallEvent


class SQLiteAutonomyStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        with closing(self._connect()) as connection:
            version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version < 4:
            raise RuntimeError("Mission database must be migrated to v4 before autonomy storage")

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=5)
        connection.execute("PRAGMA foreign_keys = ON")
        return connection

    # ------------------------------------------------------------------ action ledger

    def stage(self, action: ActionApproval) -> ActionApproval:
        if action.status != ActionStatus.PENDING or not action.digest_matches():
            raise StateConflict("Only a pending action with matching evidence can be staged")
        with closing(self._connect()) as connection, connection:
            try:
                connection.execute(
                    "INSERT INTO action_approvals(id, mission_id, status, created_at, payload) "
                    "VALUES (?, ?, ?, ?, ?)",
                    (
                        action.id,
                        action.mission_id,
                        action.status,
                        action.created_at.isoformat(),
                        action.model_dump_json(),
                    ),
                )
            except sqlite3.IntegrityError:
                raise StateConflict("Staged action must belong to an existing mission") from None
            self._mission_event(
                connection,
                action.mission_id,
                "action_staged",
                action.task_id,
                {
                    "action_id": action.id,
                    "tool_id": action.tool_id,
                    "payload_digest": action.payload_digest,
                    "provider_mode": action.provider_mode,
                },
            )
        return action

    @staticmethod
    def _get(connection: sqlite3.Connection, action_id: str) -> ActionApproval:
        row = connection.execute(
            "SELECT payload FROM action_approvals WHERE id = ?", (action_id,)
        ).fetchone()
        if row is None:
            raise MissionNotFound(f"Action {action_id} not found")
        return ActionApproval.model_validate_json(row[0])

    def _transition(
        self,
        connection: sqlite3.Connection,
        action: ActionApproval,
        expected: ActionStatus,
        update: dict[str, Any],
    ) -> ActionApproval:
        changed = action.model_copy(update=update)
        cursor = connection.execute(
            "UPDATE action_approvals SET status = ?, payload = ? WHERE id = ? AND status = ?",
            (changed.status, changed.model_dump_json(), action.id, expected),
        )
        if cursor.rowcount != 1:
            raise StateConflict("Action changed concurrently; reload it")
        return changed

    def action(self, action_id: str) -> ActionApproval:
        with closing(self._connect()) as connection:
            return self._get(connection, action_id)

    def actions(
        self, status: ActionStatus | None = None, mission_id: str | None = None, limit: int = 100
    ) -> list[ActionApproval]:
        clauses, args = [], []
        if status is not None:
            clauses.append("status = ?")
            args.append(status.value)
        if mission_id is not None:
            clauses.append("mission_id = ?")
            args.append(mission_id)
        where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
        with closing(self._connect()) as connection:
            rows = connection.execute(
                f"SELECT payload FROM action_approvals{where} ORDER BY created_at DESC LIMIT ?",
                (*args, max(1, min(limit, 500))),
            ).fetchall()
        return [ActionApproval.model_validate_json(row[0]) for row in rows]

    def decide(
        self, action_id: str, payload_digest: str, approve: bool, actor: str
    ) -> ActionApproval:
        with closing(self._connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            action = self._get(connection, action_id)
            if (
                action.status != ActionStatus.PENDING
                or action.payload_digest != payload_digest
                or not action.digest_matches()
            ):
                raise StateConflict("Action is already decided or its evidence digest differs")
            decided = self._transition(
                connection,
                action,
                ActionStatus.PENDING,
                {
                    "status": ActionStatus.APPROVED if approve else ActionStatus.DENIED,
                    "decided_at": datetime.now(UTC),
                    "decided_by": actor,
                },
            )
            self._mission_event(
                connection,
                action.mission_id,
                "action_decided",
                action.task_id,
                {
                    "action_id": action.id,
                    "decision": "approve" if approve else "deny",
                    "payload_digest": action.payload_digest,
                },
                actor=actor,
            )
        return decided

    def claim_for_execution(self, action_id: str, payload_digest: str) -> ActionApproval:
        with closing(self._connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            action = self._get(connection, action_id)
            if action.status != ActionStatus.APPROVED or action.payload_digest != payload_digest:
                raise StateConflict("Only an approved action with the same digest can execute")
            return self._transition(
                connection, action, ActionStatus.APPROVED, {"status": ActionStatus.EXECUTING}
            )

    def finish(
        self, action_id: str, *, result: dict[str, Any] | None, error: str | None
    ) -> ActionApproval:
        with closing(self._connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            action = self._get(connection, action_id)
            done = self._transition(
                connection,
                action,
                ActionStatus.EXECUTING,
                {
                    "status": ActionStatus.FAILED if error else ActionStatus.EXECUTED,
                    "executed_at": datetime.now(UTC),
                    "result": result,
                    "error": error,
                },
            )
            self._mission_event(
                connection,
                action.mission_id,
                "action_failed" if error else "action_executed",
                action.task_id,
                {"action_id": action.id, "tool_id": action.tool_id}
                | ({"error": error} if error else {}),
            )
        return done

    # ------------------------------------------------------------------ audit helpers

    @staticmethod
    def _mission_event(
        connection: sqlite3.Connection,
        mission_id: str,
        action: str,
        task_id: str | None,
        details: dict[str, Any],
        actor: str = "local",
    ) -> None:
        event = NewEvent(
            timestamp=datetime.now(UTC),
            actor=actor,
            action=action,
            task_id=task_id,
            details=details,
        )
        connection.execute(
            "INSERT INTO mission_events(mission_id, payload) VALUES (?, ?)",
            (mission_id, event.model_dump_json()),
        )

    def record_mission_event(self, mission_id: str, event: NewEvent) -> None:
        with closing(self._connect()) as connection, connection:
            connection.execute(
                "INSERT INTO mission_events(mission_id, payload) VALUES (?, ?)",
                (mission_id, event.model_dump_json()),
            )

    def record_action_event(self, event: ToolCallEvent) -> None:
        """Audit for approved actions, which run after the mission's run claim is released."""
        with closing(self._connect()) as connection, connection:
            self._mission_event(
                connection,
                event.context.mission_id,
                f"tool_{event.outcome}",
                event.context.task_id,
                {"tool_id": event.tool_id, "role": event.role}
                | event.model_dump(
                    mode="json",
                    include={"tier", "provider_mode", "latency_ms", "error_category"},
                    exclude_none=True,
                ),
            )

    # ------------------------------------------------------------------ standing missions

    def save_standing(self, standing: StandingMission) -> StandingMission:
        with closing(self._connect()) as connection, connection:
            connection.execute(
                "INSERT OR REPLACE INTO standing_missions(id, payload) VALUES (?, ?)",
                (standing.id, standing.model_dump_json()),
            )
        return standing

    def standing(self, standing_id: str) -> StandingMission:
        with closing(self._connect()) as connection:
            row = connection.execute(
                "SELECT payload FROM standing_missions WHERE id = ?", (standing_id,)
            ).fetchone()
        if row is None:
            raise MissionNotFound(f"Standing mission {standing_id} not found")
        return StandingMission.model_validate_json(row[0])

    def standings(self) -> list[StandingMission]:
        with closing(self._connect()) as connection:
            rows = connection.execute("SELECT payload FROM standing_missions").fetchall()
        items = [StandingMission.model_validate_json(row[0]) for row in rows]
        return sorted(items, key=lambda item: item.created_at)

    def delete_standing(self, standing_id: str) -> None:
        with closing(self._connect()) as connection, connection:
            cursor = connection.execute(
                "DELETE FROM standing_missions WHERE id = ?", (standing_id,)
            )
        if cursor.rowcount != 1:
            raise MissionNotFound(f"Standing mission {standing_id} not found")

    # ------------------------------------------------------------------ notifications

    def notify(
        self,
        title: str,
        body: str,
        *,
        level: str = "info",
        mission_id: str | None = None,
        action_id: str | None = None,
    ) -> Notification:
        note = Notification(
            id=str(uuid4()),
            created_at=datetime.now(UTC),
            title=title[:160],
            body=body[:2000],
            level=level,  # type: ignore[arg-type]
            mission_id=mission_id,
            action_id=action_id,
        )
        with closing(self._connect()) as connection, connection:
            connection.execute(
                "INSERT INTO notifications(id, created_at, payload) VALUES (?, ?, ?)",
                (note.id, note.created_at.isoformat(), note.model_dump_json()),
            )
            # Keep the inbox bounded.
            connection.execute(
                "DELETE FROM notifications WHERE id NOT IN "
                "(SELECT id FROM notifications ORDER BY created_at DESC LIMIT 500)"
            )
        return note

    def notifications(self, unread_only: bool = False, limit: int = 50) -> list[Notification]:
        query = "SELECT payload, read FROM notifications"
        if unread_only:
            query += " WHERE read = 0"
        query += " ORDER BY created_at DESC LIMIT ?"
        with closing(self._connect()) as connection:
            rows = connection.execute(query, (max(1, min(limit, 200)),)).fetchall()
        return [
            Notification.model_validate_json(row[0]).model_copy(update={"read": bool(row[1])})
            for row in rows
        ]

    def mark_read(self, notification_id: str) -> None:
        with closing(self._connect()) as connection, connection:
            connection.execute("UPDATE notifications SET read = 1 WHERE id = ?", (notification_id,))

    # ------------------------------------------------------------------ reminders

    def add_reminders(self, reminders: list[ScheduledReminder]) -> list[ScheduledReminder]:
        with closing(self._connect()) as connection, connection:
            for reminder in reminders:
                connection.execute(
                    "INSERT INTO reminders(id, mission_id, due_at, payload) VALUES (?, ?, ?, ?)",
                    (
                        reminder.id,
                        reminder.mission_id,
                        reminder.due_at.astimezone(UTC).isoformat(),
                        reminder.model_dump_json(),
                    ),
                )
        return reminders

    def reminders(
        self, mission_id: str | None = None, pending_only: bool = False
    ) -> list[ScheduledReminder]:
        clauses, args = [], []
        if mission_id is not None:
            clauses.append("mission_id = ?")
            args.append(mission_id)
        if pending_only:
            clauses.append("delivered = 0")
        where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
        with closing(self._connect()) as connection:
            rows = connection.execute(
                f"SELECT payload, delivered FROM reminders{where} ORDER BY due_at LIMIT 500", args
            ).fetchall()
        return [
            ScheduledReminder.model_validate_json(row[0]).model_copy(
                update={"delivered": bool(row[1])}
            )
            for row in rows
        ]

    def delete_reminder(self, reminder_id: str) -> None:
        with closing(self._connect()) as connection, connection:
            cursor = connection.execute("DELETE FROM reminders WHERE id = ?", (reminder_id,))
        if cursor.rowcount != 1:
            raise MissionNotFound(f"Reminder {reminder_id} not found")

    def deliver_due_reminders(self, now: datetime) -> int:
        """Post due reminders to the inbox exactly once."""
        with closing(self._connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            rows = connection.execute(
                "SELECT id, payload FROM reminders WHERE delivered = 0 AND due_at <= ? "
                "ORDER BY due_at LIMIT 100",
                (now.astimezone(UTC).isoformat(),),
            ).fetchall()
            for reminder_id, payload in rows:
                reminder = ScheduledReminder.model_validate_json(payload)
                connection.execute(
                    "UPDATE reminders SET delivered = 1 WHERE id = ?", (reminder_id,)
                )
                note = Notification(
                    id=str(uuid4()),
                    created_at=now,
                    title=reminder.title[:160],
                    body=reminder.body[:2000],
                    level="info",
                    mission_id=reminder.mission_id,
                )
                connection.execute(
                    "INSERT INTO notifications(id, created_at, payload) VALUES (?, ?, ?)",
                    (note.id, note.created_at.isoformat(), note.model_dump_json()),
                )
        return len(rows)

    # ------------------------------------------------------------------ integration audit

    def record_integration(self, event: IntegrationCallEvent) -> None:
        with closing(self._connect()) as connection, connection:
            connection.execute(
                "INSERT INTO integration_events(payload) VALUES (?)", (event.model_dump_json(),)
            )
            connection.execute(
                "DELETE FROM integration_events WHERE sequence <= "
                "(SELECT MAX(sequence) FROM integration_events) - 2000"
            )

    def integration_events(self, limit: int = 100) -> list[IntegrationCallEvent]:
        with closing(self._connect()) as connection:
            rows = connection.execute(
                "SELECT payload FROM integration_events ORDER BY sequence DESC LIMIT ?",
                (max(1, min(limit, 500)),),
            ).fetchall()
        return [IntegrationCallEvent.model_validate_json(row[0]) for row in rows]
