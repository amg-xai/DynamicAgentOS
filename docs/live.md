# Live agents

`/app/control/#/live` (shortcut **l**) shows every agent of the missions in play at once:
running missions, and missions planned or active in the last 20 minutes (up to five).

Each card is one task's agent:

- **Steps** are the logged activity events: what it searched, read or handed off, with the
  site, the provider mode (offline, free or live) and a link when there is one.
- **Live text** is what its model is writing right now, streamed token by token from the
  local Ollama model. It is held in memory only, never saved or audited, and never used as
  the result. The complete output still goes through the model, schema and plan checks;
  if it fails them, the text stays on the card struck through as **rejected**.
- **Result**: validated outputs and files, a "Review its result" button when it waits for
  you, or the error.

Planned missions have a **Run** button. The wall opens the mission's event stream first,
so nothing is missed, then runs it. Stats (agents working, waiting for you, tool calls,
words written) and the activity feed update from the same stream.

## How streaming works

`execute_agent` marks which mission and task an agent works for. If its executor calls the
local Ollama model, the adapter requests `stream: true`, sends each piece to an in-memory
hub, then rebuilds the same reply a non-streaming call returns, so every check is unchanged.
`GET /missions/{id}/stream` sends the pieces as `live_text` events (no id, beside the logged
`mission_event`s). A retry starts a fresh stream; text after an attempt ends is ignored.
Planning calls do not stream. Cloud models (Responses, Groq) do not stream yet.

Visuals: React Bits (`SpotlightCard`, `ElectricBorder` on the agent writing right now,
`CountUp`, `DecryptedText`, `ShinyText`) and in-house CSS (a light beam around working
agents, typing caret, result sweep), all off under reduced motion.
