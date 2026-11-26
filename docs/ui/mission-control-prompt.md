# Prompt: AgentOS Mission Control (3D, React Bits)

Paste everything below the line into an AI code editor (Cursor, Claude Code, Lovable,
Bolt). It is written for an existing backend: every screen must call the real AgentOS
API listed here. Nothing may be faked except where it says "demo".

---

Build **AgentOS Mission Control**: a cinematic, 3D, dark "command deck" web app for a
local multi-agent system. It must feel overwhelming in the best way, with depth, light,
motion and physics, while staying fast, keyboard-friendly and *never ambiguous about
approvals*. Treat it as the cockpit of a spacecraft whose crew are AI agents.

## Stack (exact)

- React 19 + TypeScript + Vite, Tailwind CSS v4, `motion` (Framer Motion), `gsap`.
- 3D: `three`, `@react-three/fiber`, `@react-three/drei`, `@react-three/postprocessing`
  (Bloom, ChromaticAberration, Vignette), `ogl` where React Bits needs it.
- React Bits components installed as source via
  `npx shadcn@latest add @react-bits/<Name>-TS-TW` (configure the `@react-bits`
  registry in components.json). Use at least: **Galaxy** or **Hyperspeed** (hero
  background), **Silk** or **Aurora** (calm background for work views), **Infinite Menu**
  (roles on a draggable 3D sphere), **Magic Bento** (role cards with spotlight +
  particles), **Dock** (main navigation), **Orb** (system core / health), **Spotlight
  Card** and **Electric Border** (pending approvals), **Decrypted Text** and **Shiny
  Text** (headings), **Count Up** (stats), **Animated List** (live activity), **Stepper**
  (mission progress), **Click Spark** (global), **Glass Surface** (panels), **Lanyard**
  (3D physics badge showing the current user role: viewer/operator/admin).
- Served by the backend under `/app/control/` (Vite `base: "/app/control/"`), same
  origin, so no CORS. Every POST/PUT/PATCH/DELETE must send
  `Content-Type: application/json` (the API rejects anything else with 415), even when
  the body is `{}`.

## Visual direction

Deep space black (#05060a) with electric cyan (#3df5ff), ultraviolet (#8b5cf6) and
signal amber (#ffb020) for "needs a human". Glassmorphism panels (Glass Surface),
volumetric light, bloom on 3D only, subtle film grain. Typography: a geometric display
face for headings (Space Grotesk), a mono for IDs/digests (JetBrains Mono). Every number
counts up; every list staggers in; hovering a card tilts it in 3D with a spotlight.

## The 3D centrepieces

1. **Hero "Core"**: a WebGL Orb at the centre of a Galaxy/Hyperspeed starfield. The orb's
   hue and pulse reflect system health (`GET /integrations/health`): cyan = all good,
   amber = something degraded/offline, red = failures. Orbiting it: one glowing satellite
   per role (8 roles from `GET /roles`), sized by mission count. Click a satellite to open
   that role.
2. **Mission graph in 3D** (custom react-three-fiber scene): each task of a mission is a
   floating glass node; dependency bindings are light beams between nodes (`tasks[].
   dependencies`). Node colour = status (PENDING grey, READY cyan, RUNNING pulsing violet,
   WAITING_APPROVAL amber with an Electric Border halo, COMPLETED green, FAILED red).
   OrbitControls, auto-rotate when idle, camera flies to a node on click and shows its
   outputs. Bloom + depth of field. When a run is in progress, energy particles travel
   along the beams.
3. **Role sphere**: Infinite Menu with the 8 roles (developer, creator, student, mail,
   shopping, trip, home, assistant); drag to spin; the focused role shows its
   description and example goals (`role.examples`).
4. **Operator badge**: Lanyard physics badge in the corner showing the active user role.

Provide a **Performance mode** toggle (and auto-enable it when
`prefers-reduced-motion` is set or WebGL is unavailable): it swaps every WebGL
background for a static gradient and turns off particles, bloom and auto-rotate.

## Screens (all real data)

1. **Command** (home)
   - A giant prompt bar: "What should your agents do?". Debounce 400 ms, then
     `POST /route {goal}` and show the predicted role, its matched keywords, or the
     "Unsupported/Ambiguous" message (HTTP 422) inline.
   - "Launch" opens the matching role form (below), prefilled with the goal.
   - Stat tiles (Count Up): total missions, waiting for approval, standing missions,
     unread notifications.
2. **Roles**: Magic Bento grid with one card per role and a form per role:
   - `student` timetable: `POST /workflows/scheduler` with `{goal, settings:{start_date,
     daily_hours[7], session_minutes, break_minutes}, subjects:[{id,name,exam_date,
     difficulty 1-5, weight, material, target_hours?}]}`
   - `mail`: `POST /workflows/mail {goal, query?, max_results?}`
   - `shopping`: `POST /workflows/shopping {goal, budget_max?, must_have[], nice_to_have[],
     exclude[], candidates[]}`; price watch `POST /workflows/shopping/watch {name, request,
     target_price, every_minutes>=60}`
   - `trip`: `POST /workflows/trip {goal, destination, origin?, start_date, days 1-14,
     travellers, budget_max?, interests[], pace relaxed|normal|packed}`
   - `home`: `POST /workflows/home {goal, routine none|bedtime|leaving_home, chores[],
     appliances[]}`
   - `assistant` (exam prep): `POST /workflows/exam-prep {goal, subjects, settings,
     contacts[{name,email,purpose study_partner|teacher}]}`
   - `developer`, `creator`, `student` notes/quiz: `POST /workflows/{role} {goal}`
   Each create returns a Mission; jump straight into its Mission view.
3. **Missions**: searchable list (`GET /missions?limit=&query=&role_id=&status=`), and
   a Mission view with the 3D graph, a Stepper of tasks, **Run** (`POST /missions/{id}/
   run {expected_version}`), the event timeline (`GET /missions/{id}/events`) as an
   Animated List, and an artifact viewer (`GET /missions/{id}/artifacts`, content at
   `/artifacts/{id}/content`) that renders `.md` as rich Markdown, `.csv` as a table,
   `.json` pretty-printed, and `.ics` as a session list with a Download button.
4. **Approvals inbox** (the most important screen):
   - Result reviews: missions with status WAITING_APPROVAL → `GET /missions/{id}/
     approvals` → evidence = the artifacts above + `payload_digest`.
   - External actions: `GET /actions?status=PENDING` → show `tool_id`, `summary`, the
     exact `inputs` (pretty JSON), `provider_mode`, and the `payload_digest` in mono.
   - **Approve requires a 1.5 s press-and-hold button** (no single click), and the exact
     digest is sent back: result review `POST /approvals/{id}/decision {expected_version,
     decision:"approve"|"deny", payload_digest}`; action `POST /actions/{id}/decision
     {decision, payload_digest, confirm:true}`. Deny is a plain button. Show HTTP 409 as
     "This changed since you opened it; reload".
   - Pending cards glow with Electric Border; after a decision they explode into Click
     Sparks and leave the list.
5. **Autopilot** (standing missions): list `GET /standing-missions` (items with
   `running`, `last_outcome`, `run_count`), create (`POST /standing-missions {name,
   role_id, goal, trigger:{kind:"interval",every_minutes>=15} | {kind:"daily",
   at:"HH:MM", weekdays:[0-6]} | {kind:"event", event}, budget}`), enable/disable
   (`PATCH`), run now (`POST /standing-missions/{id}/trigger {}`), kill (`POST .../kill
   {}`), delete. A huge red **KILL ALL** button (`POST /standing-missions/kill-all {}`)
   behind a hold-to-confirm.
6. **Integrations**: one 3D-tilted card per provider from `GET /integrations/health`
   (status offline | ready | missing_credentials | degraded; never show secrets, only the
   env var *names* in `credentials`), plus the latest calls `GET /integrations/events`
   (provider, mode, source live/cache/fixture, outcome, latency).
7. **Memory**: preferences `GET /preferences` (delete with `DELETE /preferences/{role}/
   {key}` and body `{}`), reminders `GET /reminders` (delete), notifications `GET
   /notifications` (mark read `POST /notifications/{id}/read {}`). Show a live toast for
   new `action_required` notifications (poll every 10 s) that deep-links to Approvals.

## Non-negotiables

- Never invent data. Label sample/offline data exactly as the API's `provenance`,
  `source` or `data_source` says ("offline sample", "cached", "live").
- Approvals are never one click, never auto, never hidden behind animation; the
  digest is always visible before approving.
- Show the API's `detail` message on errors (403 viewer read-only, 409 conflict, 422
  validation).
- Keyboard: `/` focuses the prompt bar, `g a` opens Approvals, `Esc` closes overlays;
  visible focus rings; WCAG AA contrast; respects `prefers-reduced-motion`.
- Bundle-split the 3D scenes (lazy-load) so first paint is fast; 60 fps target, and drop
  effects automatically when the frame rate falls below 40 fps for 3 s.
- No secrets in the frontend; no external network calls except fonts.

## Deliver

A Vite app in `frontend/control/` that builds to `frontend/dist/control/`, a typed API
client (`src/api.ts`) covering every endpoint above, the seven screens, the four 3D
centrepieces, Performance mode, and a short README with run instructions.
