# Email & Task Manager (role `mail`, contract `mail_triage_v1`)

Reads recent email **read-only**, flags injected instructions, and produces a reviewed
digest: priorities, tasks with deadlines, calendar suggestions, follow-ups and draft
replies. Nothing is sent, archived or scheduled during the mission.

```
summarize -> priority -> (tasks, followup) -> draft + verification (human review)
```

| Agent | Tools / permissions | Does |
| --- | --- | --- |
| `mail_summarize` | `gmail_read` / READ | Fetch, sanitise, flag injection, summarise |
| `mail_priority` | none / READ | urgent, high, normal, low (VIPs from preference `mail.vip_senders`) |
| `mail_tasks` | `calendar_create_event` / READ, EXECUTE* | Tasks with deadlines; events only when a date and time are given |
| `mail_followup` | none / READ | Emails that ask you something, with reply-by dates |
| `mail_draft` | `gmail_send`, `gmail_archive` / READ, EXECUTE* | Link-free drafts, archive suggestions, verification |

\* EXECUTE is held only so approved items can later be **staged**; the tool registry
never runs approval-tier tools inside a mission.

## Untrusted email

- HTML, scripts, invisible and control characters are removed; bodies are bounded.
- Injection patterns (overriding instructions, addressing the AI, requests to forward
  data, credential or payment requests, role-play markup, hidden characters) flag an
  email. Flagged email is shown in the digest but produces no tasks, events,
  follow-ups, drafts or archiving, and is never sent to a model.
- Recipients, thread ids and Message-IDs for replies come from Gmail metadata, never
  from model output. Drafts have links removed.
- With a configured model, only summary text and draft wording may change; the same
  guards re-run on model output, and the digest states whether rules or a model wrote it.

## After you approve a digest

`POST /workflows/mail/{mission_id}/stage` with `{"kind": "send_draft" | "archive" |
"calendar_event", "email_id": ...}` stages one item from the approved outputs. Each
staged item appears in the action inbox (`/actions`) and runs once only after you approve
its exact digest with `confirm=true`. In offline mode it is simulated and says so.

## Connecting your Gmail (optional)

1. Create a Google Cloud **Desktop app** OAuth client (no billing needed) and put its
   values in `.env` yourself:
   `GOOGLE_CLIENT_ID=...` and `GOOGLE_CLIENT_SECRET=...`. Never paste them into chats.
2. Run `.\.venv-runtime\Scripts\python.exe -m agentos google-auth` and sign in.
   Read-only scopes are requested by default; add `--allow-send` and/or
   `--allow-archive` only if you want those actions available.
3. Put the printed `GOOGLE_REFRESH_TOKEN=...` in `.env`, then set
   `AGENTOS_GMAIL_MODE=live` and `AGENTOS_GOOGLE_CALENDAR_MODE=live` and restart.
4. Optional check (read-only, one message):
   `$env:AGENTOS_LIVE_GOOGLE_TEST=1; .\.venv-runtime\Scripts\python.exe -m pytest backend/tests/test_google_live.py`

In Google's *Testing* mode the refresh token expires after 7 days; re-run step 2.
If Gmail is unreachable, the digest falls back to a labelled cached or sample inbox.

Status: offline behaviour is tested; live Gmail/Calendar calls and real-model quality
are not yet validated.
