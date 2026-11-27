# Agent Command Deck

The Deck (`/app/control/#/deck`, shortcut **d**) is a live 3D view of AgentOS. Every
fact it shows is also on the page as text, real buttons and a polite live region.
The 3D stage is decoration on top of the same data.

![The Deck with a trip mission waiting for approval](images/screens/deck-trip.jpg)

## What you see

| Element | What drives it |
| --- | --- |
| **Mission engine core** | `idle` breathing, `thinking` (faster rings), `error` (red flicker), `done` (flash), from mission states. While you start a goal it "charges". |
| **Agents** | One instanced creature per registered agent, grouped by role, with a role prop (globe, cart, house, envelopes, calendar ring…). States come from the mission event log: queued, thinking, using a tool, waiting for you, done, failed. |
| **Tool stations** | Search, Maps, Calendar, Gmail, Home Assistant, Files, Calc/OR-Tools. A beam is drawn **only for a logged tool call** (`tool_started`), plus the scheduler's logged CP-SAT solve. Badges show OFFLINE / FREE / LIVE / LOCAL from provider health. |
| **Task graph** | The focused mission's tasks as nodes above their agents; finished edges solid, pending ones dashed, packets on hand-offs. |
| **Approval card** | "Review here" dims the deck, the camera dollies to the agent, and the card shows the exact evidence and digest. Approve is hold-to-confirm; Reject only denies; Esc closes without deciding. Nothing is ever approved automatically. |
| **Timeline** | Gantt bars from real start/finish times, a live `ETA 00:42` countdown while running, ranges with confidence. Time waiting for you is never estimated (see below). |
| **Role showcase** | Scheduler, Mail, Shopping, Trip and Home panels built from the mission's real task outputs, filled in as each task finishes. |
| **Live activity** | One line per meaningful event, newest first, with filters (status, tools, steps, approvals). Click an agent id to open it. |
| **Agent drawer** | Click an agent (3D or in a list): capability, tools, permissions, and for the mission on the deck its task inputs, outputs, evidence count and logged tool calls. |
| **Standing missions** | Next run time, last result, tool calls used against the budget, Pause/Resume and Kill. |

![Timeline](images/screens/timeline.jpg)

## Honest time estimates

`GET /missions/{id}/progress` estimates each step from the **median duration of earlier
runs of the same capability** (and provider mode, falling back to the capability in any
mode, then to a default of 30 s with tools / 5 s without). It walks the dependency
**critical path** for the ETA. Confidence comes from the sample count (low < 3,
medium ≥ 3, high ≥ 8). Durations are machine time only: `RUNNING` until `COMPLETED`
or `WAITING_APPROVAL`.

Approval waits are **never** part of an estimate. While a mission waits for you the
headline reads "Waiting for you · Not counted in any estimate", and work that can only
start after your decision is listed apart, with its own range "after you approve".

## Showcases

| Scheduler | Mail |
| --- | --- |
| ![Scheduler](images/screens/showcase-scheduler.jpg) | ![Mail](images/screens/showcase-mail.jpg) |
| **Shopping** | **Home** |
| ![Shopping](images/screens/showcase-shopping.jpg) | ![Home](images/screens/showcase-home.jpg) |

![Trip](images/screens/showcase-trip.jpg)

- Nothing appears before its task finishes, and nothing is invented to fill a gap:
  Shopping says "No price history yet", and Trip says "No budget given" unless you set one.
- Mail never promotes flagged (suspicious) mail to Urgent; subjects render as plain text.
- Home shows each device's real state; a plan's change stays "proposed" until you stage
  and approve it. Nothing is bought, booked, sent or switched from these panels.

## Demo mode

**Play demo mission** replays six real offline runs recorded by
`frontend/control/scripts/record_demo.py` (fixtures, no keys), paced for viewing and
labelled **DEMO · REPLAY OF RECORDED OFFLINE RUNS · NOT LIVE**. The showcases have a
DEMO tab bar during the replay.

![Demo replay](images/screens/deck-demo.jpg)

## Performance and accessibility

- Quality tiers (low / medium / high: pixel ratio, particle count, bloom) adapt to the
  frame rate. A hidden tab stops rendering; reduced motion shows a still view.
- **Switch to 2D** (remembered) or a missing WebGL context shows an animated 2D deck,
  never a blank stage. Performance mode also uses the 2D deck.
- `?debug=1` shows fps, draw calls and triangles.
- Sound is optional and **off by default** (synthesised, no files); it is only started
  from your click.
- All controls are buttons or form fields with labels; dialogs take and return focus
  and close on Esc; status changes are announced in a polite live region.

## Screenshots

The images in `docs/images/screens/` are captures of the **offline demo only**:

```powershell
.\.venv-runtime\Scripts\python.exe -m agentos serve --demo --port 8011
node frontend\control\scripts\capture.mjs http://127.0.0.1:8011
```

The script refuses to run against a server that is not in demo mode, seeds a few
offline missions, never approves or rejects anything, and writes JPEGs.
