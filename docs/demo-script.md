# Demo script: "dinner from what I have" (about 5 minutes)

Shows one mission end to end: an agent per step, the live canvas, a site hand-off and a
human approval. Everything runs offline with labelled sample prices; no keys needed.

## Before you start

```powershell
cd "<repo>"
npm --prefix frontend/control install
npm --prefix frontend/control run build
.\.venv-runtime\Scripts\python.exe -m agentos serve --port 8001
```

Open `http://127.0.0.1:8001/app/control/`. If a red banner says the server is older than
Mission Control, restart the server.

## 1. Pick your store (30 s)

**Integrations → Destination sites → Grocery store: Blinkit.**
Say: *"Agents never order. They hand me a search link on the store I choose. Every link
was checked by hand; stores that forbid automation say so."*

## 2. Say what you have (60 s)

**Command bar:** type `I have paneer, onions and rice. What can I cook?` → **Launch**.
It routes to **Food & Groceries**.

In **What you have**, show the suggestion box:
- type `200 g pan` → pick **paneer** (the quantity is kept);
- type `pyaz` → it offers **onion** ("pyaz" is a known alias);
- type `tam` → **tomato**; Backspace removes the last chip.

Click **1 · Suggest dishes**. Three cards appear, e.g. *Paneer bhurji: uses paneer,
onion, tomato · buy green chilli*. Pick one; set **Budget 300**.
Click **2 · Plan this dish and build grocery links**.

## 3. Watch the agents (90 s)

On the mission page press **Run mission** and stay on the **Workflow** canvas:

- the Pantry agent (fridge icon) reads your list;
- the Chef (chef's hat) chooses the dish; a chip shows its web search;
- the Cart agent (basket) searches each missing item; its avatar travels down to the
  **Blinkit** box and each item appears there (✓ match found);
- the Checker verifies the list, links, total and budget, then the canvas pauses on the
  amber hand: it is waiting for you.

Point at the **Agent activity** ticker: every line is from the event log, with
"offline sample" on sample prices. Try **Replay** at **2×**.

## 4. Approve and hand off (60 s)

**Approvals:** open the evidence (`recipe-plan.md`, `shopping-list.csv`), note the digest,
then **hold** the approve button for 1.5 s (never one click).

Back on the mission: **Get your groceries** lists "Open on Blinkit ↗" per item.
"Build cart in your browser" is disabled and says why: Blinkit's terms prohibit robots.
Open one link: it lands on Blinkit's search for that item. You check out yourself.

## Variations

- **Trip:** Roles → Trip Planner → Jaipur, 3 days → Run. The stays step hands off to
  **Booking.com** (or MakeMyTrip's home page if you picked it).
- **Shopping:** "best noise cancelling headphones under 10k" → hands off to Amazon.in or
  Flipkart.
- **Performance mode** (top bar) turns the 3D and travel animations off.

## What not to claim

Offline prices are samples, not real. Live prices need `SERPAPI_API_KEY`,
`FIRECRAWL_API_KEY` or `TAVILY_API_KEY`. Dish quality depends on the curated 17-dish catalogue.
