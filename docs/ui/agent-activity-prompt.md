# Prompt: Live agent activity, site hand-offs and the Food → Blinkit flow

> **Status:** implemented in steps 1–6; see [docs/activity.md](../activity.md) and
> [docs/food.md](../food.md). Two deliberate differences: the dish is picked before
> planning (approvals carry no choice), and assisted browsing ships as a gate only,
> because every grocery and shopping site's terms or robots.txt forbid automation.

Paste everything below the line into an AI code editor (Claude Code, Cursor) opened on this
repository. It extends what already exists. It is written so the result is real, safe and
testable: nothing in the animation may be invented, and no agent may pay, book or order.

---

You are extending **AgentOS**, a local multi-agent system. Read `AGENTS.md`, `ARCHITECTURE.md`,
`docs/ui/mission-control-prompt.md` and `frontend/control/README.md` first, and follow their
rules (plan → review → small tested commits, no attribution trailers).

## What exists (do not rebuild it)

- **Backend** (`backend/src/agentos`, Python 3.11, FastAPI): one Mission Engine orchestrator
  runs missions made of dependency-linked tasks. Roles live in `packages/<role>/agents.json`
  (agents with JSON schemas, a capability, minimal permissions, tools that are a subset of the
  role's tools). Every external effect goes through `ToolRegistry.execute` with tiers
  `auto`, `auto_notify`, `approval`; approval-tier tools are only *staged* as digest-bound
  `ActionApproval`s (`services/tools.py`). Provider calls go through the
  `IntegrationGateway` with `offline | free | live` modes, offline by default
  (`integrations/`). Roles: developer, creator, student, mail, shopping, trip, home,
  assistant. A legacy, fenced `services/grocery_planner.py` exists: do not wire it in; build
  the food flow below on the shared engine instead.
- **Events**: each mission writes an ordered log (`GET /missions/{id}/events`, paged with
  `after`): `task_state_changed {from,to}`, `tool_started` / `tool_completed`
  `{tool_id, tier, provider_mode, latency_ms}`, `approval_requested`, `artifact_created`.
- **Frontend** (`frontend/control`, React 19 + Vite + Tailwind v4 + React Bits, served at
  `/app/control/` under a strict CSP: `default-src 'self'`, no CDN, no workers, no inline
  `<style>`). `src/components/WorkflowCanvas.tsx` is an n8n-style canvas that *replays* the
  event log: nodes spin while running, tool chips appear, pulses travel along edges.

## Goal

Make every workflow **show, in the animation itself, which agent is doing what, where, with
an icon**, live while it runs and as a replay afterwards. Example: *"I have paneer, onions and
rice. Suggest dinner."* → Chef agent proposes 3 dishes → you pick one → Pantry agent diffs
ingredients → Cart agent **goes to Blinkit** (or the store you chose), **searches** each
missing item, shows the matches it found and **builds a cart hand-off** → you open it and
check out yourself. The same pattern applies to travel (MakeMyTrip / the site you choose),
shopping, mail, home and study.

## 1. Activity events (backend, the single source of truth)

Add a typed, optional `activity` payload to the existing `tool_started` / `tool_completed`
events, and a new `agent_activity` event that agents can emit between tool calls. It is
**emitted by code from real inputs and outputs, never written by a model**:

```json
{
  "agent_id": "food_cart",
  "verb": "search",            // think | read | search | compare | select | draft | handoff | wait_approval | schedule
  "icon": "search",            // a lucide icon name from a fixed allowlist
  "site": "blinkit",           // id from the Site Registry (§2), or null
  "subject": "onions 1 kg",    // short, sanitized, ≤ 120 chars, untrusted text
  "count": 6,                  // results found, items selected, … (optional)
  "url": "https://blinkit.com/s/?q=onions",  // only for site hand-offs; built from the registry template
  "mode": "offline"            // offline | free | live, mirrors provider_mode
}
```

- Validate it with a Pydantic model; reject unknown `verb`, `icon` or `site`.
- Treat `subject` as untrusted data: strip control characters, cap length, never render as HTML.
- Add `GET /missions/{id}/stream` (Server-Sent Events, same origin, `connect-src 'self'` is
  enough) that pushes new events as they are written, so the canvas animates *live*. Keep the
  replay path for finished missions.
- Persist nothing extra beyond the event log. No secrets, tokens or full URLs with
  credentials ever appear in events.

## 2. Site Registry (where agents "go")

Create `packages/sites.json` and a loader. Each entry:

```json
{ "id": "blinkit", "name": "Blinkit", "category": "grocery", "domain": "blinkit.com",
  "search_url": "https://blinkit.com/s/?q={query}", "icon": "shopping-basket",
  "capabilities": ["search_handoff"], "verified": "YYYY-MM-DD" }
```

Seed: grocery (Blinkit, Zepto, Swiggy Instamart, BigBasket), travel (MakeMyTrip, Goibibo,
IRCTC, Booking.com), shopping (Amazon.in, Flipkart). Rules:

- **Open every `search_url` template in a browser yourself and record the date in `verified`.**
  Do not guess URL formats; if a site has no stable public search URL, use its home page and
  mark `capabilities: ["open_only"]`. Add a unit test that every template has exactly one
  `{query}` placeholder (or none for `open_only`), is `https`, and stays on its own `domain`.
- URL-encode queries; never put personal data (address, phone, email) in a URL.
- Show sites by **name and a generic lucide icon** (no scraped or hot-linked logos: the CSP
  blocks them and the trademarks are not ours).
- The user chooses the site in the form (default from a saved preference via
  `PUT /preferences/{role}/{key}`), e.g. "Grocery store: Blinkit", "Travel site: MakeMyTrip".

### How agents use sites (default: hand-off, not scraping)

- **Default: search hand-off.** The agent builds the search URL from the registry and the
  product query; the UI shows it as a destination node and an "Open on Blinkit" button. Prices
  and availability come only from providers we are allowed to call (`ProductSearch` via
  SerpAPI/Tavily in `free`/`live`, fixtures in `offline`) and are labelled with their source.
- **Optional, off by default: assisted browsing** (`AGENTOS_ASSISTED_BROWSING=1`). A visible,
  local Playwright browser that the *user* is signed into searches the site and adds items to
  the cart. It is an **approval-tier tool** (`browser_cart_build`): staged with the exact item
  list and digest, run only after a hold-to-confirm approval, and it **stops before checkout**:
  it never clicks pay/place-order, never enters payment or address data, never bypasses a
  CAPTCHA or login wall (it stops and tells the user). Respect each site's terms and
  `robots.txt`; if a site forbids automation, mark it `open_only`. Record every page action as
  an `agent_activity` event so the animation shows it.

## 3. New role: Food & Groceries (`packages/food/agents.json`)

Contract `food_v1`, deterministic plan, compiled like `shopping_planning.py`:

| Task | Agent (icon) | Does | Tools / tier |
| --- | --- | --- | --- |
| `pantry` | Pantry (`refrigerator`) | Normalise the ingredients you typed (name, qty, unit) | none |
| `recipes` | Chef (`chef-hat`) | Propose 3 dishes that use them, with what is missing; offline = curated fixture recipes | `web_research` (auto) |
| `choose` | — | **You pick a dish** (human review, `review_required`) | — |
| `cart` | Cart (`shopping-cart`) | For each missing item: search the chosen site, pick the best match by unit price and rules | `product_search` (auto), site hand-off |
| `review` | Checker (`list-checks`) | Recompute totals, flag substitutions, build the hand-off | none |

Inputs: `{goal, ingredients[], servings, diet (veg/non-veg/vegan/jain), budget_max?, site,
exclude[]}`. Evidence artifacts: `recipes.md`, `shopping-list.csv` (item, qty, query, match,
price, source), `handoff.json` (site, one search URL per item). The mission ends
**WAITING_APPROVAL**; after approval the UI shows "Open each item on Blinkit" (and, only with
assisted browsing on, "Build cart in your browser", which stages `browser_cart_build`).
Add routing keywords (`ingredients`, `recipe`, `what can I cook`, `blinkit`, `groceries`) and
tests: plan compiles; contract revalidation rejects a tampered plan; review recomputes totals;
no task can reach a tool outside its role; offline run is deterministic.

## 4. Apply the same pattern everywhere

| Role | Activity the canvas must show (agent → verb → site) |
| --- | --- |
| Trip | Research → `search` places (OSM) → Budget → `compare` options (Amadeus/fixtures) → Itinerary → `handoff` **MakeMyTrip / chosen site** with prefilled search; bookings are never made |
| Shopping | Requirements → `search` products (SerpAPI/Tavily) → Compare → Reviews → `handoff` Amazon/Flipkart search |
| Mail | Reader → `read` N emails (Gmail) → Triage → Drafter → `draft` replies → `wait_approval` |
| Home | Devices → `read` states (Home Assistant) → Energy → `select` proposals → `wait_approval` |
| Student / Exam prep | Material → Prioritiser → Scheduler → `schedule` sessions → Calendar → `wait_approval` |

## 5. The animation (frontend)

Extend `WorkflowCanvas.tsx`, do not replace it:

- **Agent avatar per node**: a round badge with the agent's lucide icon (`lucide-react`,
  tree-shaken) and its name; colour = role colour from `src/roles.ts`.
- **Destination nodes**: when an activity has a `site`, draw a dashed "site" node to the right
  of the agent node (generic icon + site name + `mode` label: *offline sample* / *live*). An
  avatar copy **travels along the edge** to the site node (motion path), shows the verb
  ("Searching Blinkit for *onions 1 kg*…"), then returns carrying a result chip
  ("6 matches · ₹42 best"). Several searches fan out in parallel lanes.
- **Activity ticker** under the canvas: one line per activity, newest first, with icon, agent,
  verb, subject, site and time, exactly as in the event log.
- **Human steps** render as an amber "You" node with a hand icon; the canvas pauses there with
  a pulsing ring until you decide, then resumes.
- **Hand-off node** at the end: "Open on Blinkit" / "Open on MakeMyTrip" buttons (new tab,
  `rel="noopener noreferrer"`). Never an "Order" or "Pay" button.
- Live: subscribe to `/missions/{id}/stream` while a run is active; afterwards "Replay" uses
  the stored log. Speed control (0.5×, 1×, 2×) and "skip to end".
- Performance mode (already in the app) turns travelling avatars into instant state changes.
- Accessibility: every animated step is also announced in an `aria-live` region; keyboard
  focus can step through nodes.

## Non-negotiables

1. The animation shows **only** what the event log says happened. No fake progress, no
   invented prices, no "searching…" without a real tool call or hand-off behind it.
2. Agents never pay, book, order or place anything. Checkout is always the user's own click on
   the real site. Assisted browsing stops before checkout and never handles payment or
   address data, CAPTCHAs or logins.
3. Approval-tier actions keep the existing hold-to-confirm + exact digest flow.
4. Offline is the default and must demo the full animation with fixtures, labelled
   *offline sample*.
5. Secrets only from environment variables; never in events, URLs, logs or the frontend.
6. Everything passes: `ruff`, `mypy`, `pytest` (backend) and `npm run build` (strict `tsc`)
   in `frontend/control`; add tests for the activity model, site registry, food contract and
   the SSE stream.

## Deliver, in this order (stop for review after each)

1. Activity event model + SSE stream + tests.
2. Site Registry with verified templates + preference + tests.
3. Food & Groceries role (offline fixtures first, then `free`/`live` providers).
4. Canvas avatars, destination nodes, ticker, hand-off node; wire Trip/Shopping to sites.
5. Optional assisted browsing behind its flag and approval tier.
6. Docs: `docs/food.md`, update `frontend/control/README.md`, and a short demo script.
