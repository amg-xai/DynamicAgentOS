# Home Manager (role `home`, contract `home_v1`)

Chore reminders, an appliance maintenance schedule, energy estimates and device
proposals for **allowlisted** Home Assistant entities. Nothing changes during a mission.

```
devices, tasks, maintenance (independent) -> energy + proposals + verification (review)
```

| Agent | Tool | Does |
| --- | --- | --- |
| `home_devices` | `ha_states` (READ) | Reads allowlisted entities; never locks, alarms, cameras, sirens, covers |
| `home_tasks` | none | Chores (`name`, `every_days`, `last_done`) to dated, overdue-flagged reminders |
| `home_maintenance` | none | Typical intervals per appliance type (AC, RO, geyser, fridge, chimney, washer, smoke detector, car) |
| `home_energy` | `ha_call_service` (EXECUTE*) | kWh/cost estimate, findings (high draw, AC below 24 °C), routine proposals, verification |

\* Held only so proposals can later be staged; the mission itself changes nothing.

## Just type it

The goal itself fills in what the form leaves empty:

- A repair ("my kitchen tap is leaking", "the fan is not working") becomes a one-off job
  for today: `Fix: kitchen tap is leaking`.
- Named chores ("do laundry and water the plants") are added with usual intervals.
- "Chores" or "home tasks" with no saved list gives a usual weekly set, one new chore a day.
- "Service the AC", "clean the chimney filter" add those appliances to the maintenance plan.

Approving the plan adds the tasks to your Google Calendar from 09:00, one after another.
A scheduled run puts the same calendar events in the action inbox for your approval.

## Safety layers

1. **Allowlist** = the `home.allowed_entities` preference (visible, deletable). Proposals
   only target allowlisted entities, and the device tool re-checks the allowlist at
   execution time: removing an entity after approval blocks the action.
2. **Domains**: only `light`, `switch`, `fan`, `media_player`, `climate`, and only
   `turn_on` / `turn_off`. Locks, alarms, cameras, sirens and covers are never read,
   proposed or callable; if allowlisted they are shown as "Excluded for safety".
3. **Approval**: `POST /workflows/home/{mission}/stage` stages one proposal from an
   approved plan; it runs once after its own digest-bound approval.
4. **Dry run by default**: approved actions are simulated unless `AGENTOS_HOME_DRY_RUN=0`
   and Home Assistant is configured.

## Routines and standing missions

`routine`: `none` (only high-draw switches), `bedtime` (lights, media, high-draw
switches), `leaving_home` (everything on). A `home` standing mission (for example daily
at 22:30, goal containing "bedtime") runs without a plan review and stages its proposals
straight into the action inbox, one notification each. Chores and appliances can be
saved as the `home.chores` and `home.appliances` preferences.

## Connecting Home Assistant (optional)

Create a long-lived access token in your Home Assistant profile, then in `.env`:
`AGENTOS_HA_URL=http://homeassistant.local:8123`, `HA_TOKEN=...`,
`AGENTOS_HOME_ASSISTANT_MODE=live`. Keep `AGENTOS_HOME_DRY_RUN=1` until you have reviewed
a few dry runs. Without it, everything runs against a simulated home.

Energy figures are estimates from current power draw x typical daily hours per device
type; the 24 °C note follows India's Bureau of Energy Efficiency default.
Status: tested against the simulated home and a mocked Home Assistant API; no real
Home Assistant has been connected.
