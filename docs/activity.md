# Agent activity, site hand-offs and the live canvas

Mission Control shows which agent is doing what, where, while a mission runs. Every
line of that comes from the mission's event log; nothing is animated that was not
recorded.

## Activity events

`domain/activity.py` defines `Activity {agent_id, verb, icon, site?, subject?, count?,
url?, mode?}`:

- **verbs**: `think read search compare select draft handoff wait_approval schedule`;
- **icons**: a fixed allowlist of lucide names; unknown verbs, icons or sites are rejected;
- **subject**: untrusted text, normalised, stripped of control and bidi characters,
  capped at 120 characters;
- **url**: only for hand-offs, `https` on the site's own domain, never with credentials.

They are written two ways, always by code:

1. **Tool calls.** A read-only tool declares a `ToolActivitySpec` (e.g. `places_search`:
   search, map-pin, subject = destination, count = attractions). `ToolRegistry` derives
   the activity from the call's real inputs and outputs and attaches it to
   `tool_started` / `tool_completed`. A malformed activity is dropped; it never breaks
   the call.
2. **Agent steps.** `ToolRegistry.record_activity` logs an `agent_activity` event. An
   agent may only speak for itself, and only while it owns a RUNNING task under the live
   run claim (fail closed, like tool audits).

## Live stream

`GET /missions/{id}/stream` is a Server-Sent Events feed of the event log (same origin,
`connect-src 'self'`). It resumes from `Last-Event-ID` or `?after=`, sends a keepalive,
and ends with an `end` event once the mission is at rest (completed, failed, cancelled,
waiting for approval or blocked, with no run holding its claim), after 120 s idle or
15 minutes. It carries nothing `GET /missions/{id}/events` does not.

## Site Registry

`packages/sites.json` lists the places agents hand you off to:

| Category | Sites |
| --- | --- |
| grocery | Blinkit, Zepto, BigBasket (search links), Swiggy Instamart (home page only) |
| shopping | Amazon.in, Flipkart (search links) |
| travel | Booking.com (search link), MakeMyTrip, Goibibo, IRCTC (home page only) |

Every `search_url` was opened by hand and showed real results on the date in
`verified`; a template must be `https`, stay on its own domain and contain exactly one
`{query}`. Sites without a confirmed search link are `open_only`. Queries are URL-encoded
and refused if they contain an email address or phone number.

Choose your site per category on **Integrations → Destination sites**
(`PUT /sites/preferred/{category}`); it is stored with your other preferences.
`GET /sites/{id}/handoff?q=` previews the exact link.

**Hand-offs.** Food hands each missing item to your grocery site; Trip hands the
destination to your travel site; Shopping hands the search to your shopping site. Trip
and Shopping report this as activity only, so their contracts and stored missions are
unchanged. Nothing is booked, bought or ordered.

## Assisted browsing

The design allowed an opt-in mode that drives your own, signed-in browser to fill a
cart, stopping before checkout. It is allowed only where a site's terms and robots.txt
permit automation. Checked on 2026-11-26, none of the stores do:

| Site | Evidence |
| --- | --- |
| Blinkit | Terms of Use prohibit "data mining, robots, or similar data gathering and extraction tools" |
| Zepto | robots.txt disallows `/search` and `/cart/` |
| BigBasket | robots.txt disallows `/ps/` (search) |
| Swiggy Instamart | robots.txt disallows `/cart` and `/checkout` |
| Amazon.in | robots.txt disallows `/gp/cart` |
| Flipkart | robots.txt disallows `/viewcart` |

Each site records `automation` (`allowed | forbidden | unknown`) with evidence and a
check date. `services/assisted.py` allows assisted browsing only when
`AGENTOS_ASSISTED_BROWSING=1` **and** the site says `allowed`; your flag cannot override
a site's terms. No automation backend ships. `GET /sites/{id}/assisted` explains each
decision, and the Food panel shows it on a disabled "Build cart in your browser".

## The canvas

The mission view's **Workflow** tab (`frontend/control/src/components/WorkflowCanvas.tsx`):

- nodes show the agent's icon, a spinning ring while it works and a status badge;
- tool chips name what was searched (`product_search · tomato (2)`);
- site nodes appear under the agent that handed off; an avatar travels down to them and
  items fill in as they are logged (✓ match, ○ no match, ↗ link only). Links become
  clickable after you approve the result;
- an activity ticker lists every line, newest first, with the offline/sample label;
- Run opens the stream first and plays events live; Replay re-plays the last run;
  0.5× / 1× / 2× speed, Skip; steps are announced to screen readers; Performance mode
  turns off the travel motion.
