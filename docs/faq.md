# Frequently asked questions

The same questions are in Mission Control under **Help & FAQ** (`#/help`, shortcut `g h`).
This file is generated from `frontend/control/src/help/faq.ts`; edit that file, then run
`$env:FAQ_WRITE=1; npm --prefix frontend/control test -- faq` to refresh it.

- [Getting started](#start)
- [Approvals and safety](#approvals)
- [Sites and hand-offs](#sites)
- [Food and groceries](#food)
- [Study plans and Google Calendar](#calendar)
- [AI models and allowances](#models)
- [Troubleshooting](#trouble)

<a id="start"></a>

## Getting started

<a id="what"></a>

### What is AgentOS, and what are the 9 roles for?

AgentOS is a local multi-agent workspace: you give a goal, a role plans it as a mission of small tasks, agents do the work, and you approve the result before anything leaves your computer.

Developer fixes code and proves it with tests. Creator writes outlines and video scripts. Student makes notes, quizzes and study timetables. Personal Assistant plans exam prep across roles. Email & Task Manager triages your inbox. Shopping Assistant compares products. Trip Planner builds itineraries. Home Manager plans chores, maintenance and devices. Food & Groceries turns what you have into a meal and a grocery list.

<a id="modes"></a>

### What is the difference between offline demo mode and live mode, and how do I switch?

Offline demo mode uses scripted data and makes no model calls and no real outside actions: emails, calendar events and searches are simulated. Its history is kept apart in `.agentos/demo/`.

Live mode uses your configured AI model and your real integrations (Google Calendar, Gmail, product search).

Start the demo with `.\Start-AgentOS.ps1 -Demo` and live mode with `.\Start-AgentOS.ps1`. The top bar shows which one is running.

<a id="fixed-demo"></a>

### Why do Developer, Creator and Student only accept one fixed task in demo mode?

Those three roles need an AI model to plan and write. Demo mode has no model, so each ships one scripted scenario (the Calculator fix, an AgentOS video script, a stacks and queues study brief). Any other goal needs live mode with a model configured.

The Student study timetable, Food, Trip, Shopping, Email, Home and Personal Assistant are computed by code and accept any input in both modes.

<a id="assistant"></a>

### Can I just ask a question instead of searching the FAQ?

Yes: press Ask AgentOS at the bottom right of any screen, or open Help & FAQ → Ask AgentOS. The assistant answers from AgentOS's own documentation and shows its sources; ask by typing or by voice (microphone button), and it can read answers aloud.

It says how each answer was made (from the FAQ, an AI answer from the docs, or straight from the docs) and never guesses: if the docs don't cover a question, it says so.

<a id="cost"></a>

### Does AgentOS cost money?

Only the model-driven roles (Developer, Creator, Student notes and quizzes) call a paid or free AI model, through Groq, OpenRouter or a local Ollama model. Each is capped by a request allowance you set.

Food, Trip, Shopping, Home, Email triage and study timetables use no model. Free product and place search modes cost nothing.

<a id="approvals"></a>

## Approvals and safety

<a id="hold"></a>

### Why does nothing happen when I click Approve?

Approve is a hold button so nothing is approved by accident: press and hold it for 1.5 seconds until the bar fills. Holding Space or Enter on the button works too. A normal click does nothing.

<a id="two-approvals"></a>

### Why are there two approvals for some missions?

The first approves the result: the plan, the draft, the list. Anything that changes something outside AgentOS (adding events to your calendar, sending an email, controlling a device) is then staged as a separate action with the exact inputs it will send, and needs its own approval.

For a study plan, approving the plan stages "Add N study sessions to your calendar"; approving that writes the events.

<a id="never"></a>

### What does AgentOS never do on its own?

It never orders, pays, books, sends or posts without your approval, and some things it never does at all: it has no cart, order or payment tool, and it never books travel.

Every outside action waits in Approvals with its exact inputs, and every decision is recorded in the mission's events.

<a id="live-badge"></a>

### What do "LIVE: real effect" and "offline: simulated" mean on an action?

LIVE means approving runs the action against the real service, such as your Google Calendar or Gmail; the button then reads "Hold to execute for real".

offline: simulated means the integration is in demo or offline mode: the action runs against scripted data and nothing real is created or sent.

<a id="sites"></a>

## Sites and hand-offs

<a id="where"></a>

### Where does each role take me after approval?

Developer: a filled-in GitHub issue on your workspace repository (the diff is copied).

Creator: YouTube Studio (the script is copied). Student notes: a new Google Doc (the notes are copied).

Study plans: Google Calendar on your first study day, once the sessions are added.

Email: a Gmail draft reply. Shopping: the top pick's store page, or an Amazon search. Trip: Booking.com with city, dates and guests. Home: a filled-in Google Calendar event. Food: your grocery store searched for each item.

Nothing is submitted for you: every site waits for you to press its own button.

<a id="not-opening"></a>

### Why does a site not open, or open in my normal browser instead?

Browsers allow a new tab only from a click, so AgentOS opens it the moment you approve and fills it in once the approval is recorded. If your browser still blocks it, AgentOS opens the site once more after approval; allow pop-ups for AgentOS if needed.

The desktop app never opens websites inside itself: allowed sites open in your default browser, and anything not on its list is blocked.

<a id="food"></a>

## Food and groceries

<a id="cart"></a>

### Why can't AgentOS add items to my Blinkit or Zepto cart?

Every supported grocery store forbids automated search or cart access: Blinkit in its Terms of Use, and Zepto, BigBasket and Swiggy Instamart in their robots.txt. None offers an add-to-cart link or public API.

The shopping run is the fastest allowed way: one button opens the store already searched for each item, shows the best pick and copies its name; you tap Add and press the button for the next item.

<a id="best-pick"></a>

### How is the best pick for each item chosen?

Code scores each listing that names the item: value for the amount the recipe needs (45%), freshness (20%), how little is left over (15%), rating (12%) and number of reviews (8%).

Listings for another product (tomato ketchup for tomatoes) or that only mention the item are ignored. A signal a listing does not state is left out and named, never guessed. Demo listings have no ratings, so demo picks come down to value and fit.

<a id="dish"></a>

### Why did it suggest a dish I did not expect?

Dishes are ranked by how many of your ingredients they use, then by how few you need to buy. Check the "What you have" list (ingredients named in your goal are filled in for you) and the Diet setting: eggs count as non-veg, so egg dishes appear only with non_veg.

<a id="calendar"></a>

## Study plans and Google Calendar

<a id="missing"></a>

### Why are my study sessions not on my calendar?

Demo mode: nothing reaches Google; the app says so. Use live mode, or import `timetable.ics` from the mission's evidence.

The calendar step is not approved yet: approving the plan stages "Add N study sessions to your calendar" in Approvals, which needs its own hold-to-approve.

A different Google account: the events go to the account AgentOS is connected to, which the success message names. Switch to that account in Google Calendar to see them.

<a id="account"></a>

### Which Google account does AgentOS write to, and how do I change it?

The account you signed in with when connecting Google; its sign-in is stored as `GOOGLE_REFRESH_TOKEN` in `.env`. After a calendar step runs, the message names the account.

To use another account, run `python -m agentos google-auth --save` from the AgentOS folder, sign in with that account, then restart AgentOS.

<a id="topics"></a>

### How do I write topics so each session is labelled?

Name each subject (the form fills it in from your goal when it can), and list its topics in the topics box, comma separated or one per line: `LSTM, GRU, CNN`. Sessions are then titled like "Study: Deep learning — LSTM".

<a id="remove"></a>

### How do I remove sessions AgentOS added?

AgentOS has no delete tool for your calendar, so remove them in Google Calendar. Deleted events stay in Google Calendar's Bin for 30 days if you need them back.

<a id="models"></a>

## AI models and allowances

<a id="allowance"></a>

### What is the request allowance, and why does a role say it is used up?

Live model calls are capped by an allowance you approve: 26 requests over 30 days, split Developer 9, Creator 8 and Student 9. A Developer run uses about 4. When a role's share is used, its new missions fail (often as "Provider planning failed") until you reset it.

<a id="reset"></a>

### How do I reset the allowance?

Stop AgentOS, then from the `AgentOS-main` folder run `.venv-runtime\Scripts\python.exe -m agentos cloud-model --days 30 --spend-control "how spending is capped on your provider"`, and start AgentOS again.

The quoted text is recorded as your own confirmation of the spending cap, so write what is true for your account. A successful run prints "Cloud model policy for ...".

<a id="providers"></a>

### Which providers work, and what about free plans and rate limits?

Groq, OpenRouter and a local Ollama model, set by `AGENTOS_MODEL_PROVIDER` and `AGENTOS_MODEL` in `.env`. Groq's free plan works but is rate limited (about 8,000 tokens a minute): when it says to wait a few seconds, AgentOS waits and retries. Paid OpenRouter models need credit on the account.

<a id="trouble"></a>

## Troubleshooting

<a id="old-version"></a>

### The app shows old behaviour after an update. What do I do?

Reload the page (Ctrl+R). If the server code changed too, restart AgentOS. The app also tells you when the server is older than the page.

<a id="failed"></a>

### A mission says "Provider planning failed" or a step failed. What now?

Usually the model's allowance is used up, the provider is rate limited, or no model is configured. Check Integrations for the provider status, reset the allowance if needed, then retry the failed step from the mission page.

<a id="data"></a>

### Where are my data and history stored, and how do I clear them?

Everything stays on your computer in the `.agentos` folder: missions and approvals in `agentos.sqlite3`, evidence files in `artifacts`, and demo history apart in `.agentos/demo`. Saved notes and preferences are on the Memory screen.

To start fresh, stop AgentOS and delete `.agentos/demo` (demo history) or the files in `.agentos` (everything). Keys stay in `.env`.

<a id="tests"></a>

### How do I run the tests?

Backend: `.venv-runtime\Scripts\python.exe -m pytest backend/tests`. Mission Control: `npm --prefix frontend/control test`. Desktop: `npm --prefix desktop test`. None of them calls a real model or service.
