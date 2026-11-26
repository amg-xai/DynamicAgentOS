# AgentOS Mission Control (3D)

A React 19 + Vite + Tailwind v4 command deck for the AgentOS API, served by the backend at
**`/app/control/`** (same origin, no CORS). The original brief is in
[`docs/ui/mission-control-prompt.md`](../../docs/ui/mission-control-prompt.md).

## Run

```bash
npm --prefix frontend/control install
npm --prefix frontend/control run build      # -> frontend/dist/control
python -m agentos serve --port 8001          # from the repo root, then open
# http://127.0.0.1:8001/app/control/
```

`npm --prefix frontend run build:all` builds the legacy site and this app together
(`frontend/build.mjs` keeps `dist/control`). For hot reload, `npm --prefix frontend/control run dev`
proxies API calls to `AGENTOS_API` (default `http://127.0.0.1:8001`).

## Screens

| Screen | What it does | API |
| --- | --- | --- |
| Command | Health-reactive Orb, role satellites, prompt bar routed as you type | `POST /route`, `/status`, `/integrations/health` |
| Roles | 3D role sphere + a launch form per role; Food has an ingredient suggestion box and a pick-a-dish step | `POST /workflows/*`, `/workflows/food/ingredients`, `/workflows/food/suggest` |
| Missions | Live workflow canvas (agent icons, site hand-offs, activity ticker), 3D graph, evidence, timeline, follow-ups (e.g. "Open on Blinkit") | `/missions`, `/missions/{id}/run`, `/events`, `/stream`, `/artifacts` |
| Approvals | Result reviews and external actions; approve is hold-to-confirm with the digest shown | `/approvals/{id}/decision`, `/actions/{id}/decision` |
| Autopilot | Standing missions, run now, pause, kill, hold-to-confirm KILL ALL | `/standing-missions*` |
| Integrations | Provider status (env var names only), recent calls, and your destination site per category | `/integrations/*`, `/sites*` |
| Memory | Notifications, reminders, preferences | `/notifications`, `/reminders`, `/preferences` |

Keyboard: `/` focuses the prompt, `g` then `c r m a p i y` jumps to a screen.

## Behaviour guarantees

- Every action answers: success toasts, and the API's own `detail` on failure (inline + toast).
- Approvals are never one click and never automatic; the exact `payload_digest` is sent back.
- The workflow canvas animates only from the mission's recorded events (`task_state_changed`,
  `tool_started`/`tool_completed` with their activity, `agent_activity`); nothing is simulated.
  Runs stream live over SSE; see [docs/activity.md](../../docs/activity.md).
- Hand-off links open the real site in a new tab with no referrer; there is no order, cart
  or pay button anywhere. Assisted browsing stays disabled with each site's own reason.
- Performance mode swaps WebGL for static gradients (auto with reduced motion, no WebGL, or a
  sustained frame rate under 40 fps). The 3D graph is a lazy chunk.
- The backend CSP (`default-src 'self'`) holds: fonts are bundled (`@fontsource`), no CDN
  fonts, no workers, no inline `<style>`.

## React Bits

Components in `src/components/rb/` are copied from the [React Bits](https://reactbits.dev)
registry (`<Name>-TS-TW`): Galaxy, Aurora, Orb, Dock, SpotlightCard, ElectricBorder,
DecryptedText, ShinyText, CountUp, ClickSpark, InfiniteMenu. License: MIT + Commons Clause
(see `src/components/rb/LICENSE.md`): fine inside an application, but the components may not
be sold or redistributed on their own. Lanyard and Magic Bento were left out (extra physics
dependencies / inline `<style>` blocked by the CSP).
