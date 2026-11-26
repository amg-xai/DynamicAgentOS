# Cross-role missions (role `assistant`)

A cross-role mission is still **one normal mission on the existing engine**: no second
orchestrator, no parent/child mission runner. A coordinating role (`assistant`) owns a
deterministic contract whose agents reuse other roles' tested building blocks.

## Exam prep (contract `exam_prep_v1`)

"Exam in 20 days": timetable + calendar + reminders + email follow-ups.

```
schedule -> calendar, reminders, followups -> review (human review) -> apply (explicit)
```

| Agent | Reuses | Output |
| --- | --- | --- |
| `xr_schedule` | Student Study Scheduler (CP-SAT + verifier) | Timetable and verification |
| `xr_calendar` | Google Calendar (`calendar_create_events`, approval) | Up to 60 events from the sessions |
| `xr_reminders` | AgentOS reminders (internal) | One-week and day-before exam reminders, a morning plan per study day |
| `xr_followups` | Gmail (`gmail_send`, approval) | Link-free drafts to the contacts **you** listed (study partner, teacher) |
| `xr_review` | | Recomputes all of the above; confirms nothing was sent or scheduled |

Request: `subjects` and `settings` (as for the Study Scheduler), `reminder_time`
(default 08:00), `contacts` (up to 5: name, email, purpose, optional subject).

### Apply

After you approve the plan, `POST /workflows/exam-prep/{id}/apply` with
`{"reminders": true, "calendar": true, "emails": ["partner@example.com"]}`:

1. Validates everything first; any problem rejects the whole request and changes nothing.
2. Stages **one** calendar batch action (one approval for the exact event list) and one
   email action per chosen contact. Each runs once after its own digest-bound approval.
3. Schedules future reminders in AgentOS (no external effect). The standing-mission loop
   posts each to the inbox when due, exactly once. `GET /reminders`, `DELETE /reminders/{id}`.

Recipients come only from your contacts; drafts carry no links. Applying twice is
refused. Offline, calendar and email actions are simulated and say so.

## Adding another cross-role template

Add a contract (plan compiler + validation by recompilation + evidence) to the `assistant`
role, reusing existing services and tools. Keep external effects behind approval-tier
tools and an explicit apply step.
