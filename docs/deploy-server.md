# Run AgentOS on a server

AgentOS needs one long-running process: the scheduler, the Telegram bot and the cart browser
keep running between requests, and its database lives on disk. Serverless hosts (Vercel,
Netlify functions) cannot run it. Use a host that runs a Docker container with a persistent
volume: Railway, Render, Fly.io, or any VPS.

On a server AgentOS always runs in **server mode**: nothing is served until you sign in.
(Sign-in is on for local runs too; see *Sign in and Accounts* in docs/mission-control.md.)
On a server the password must come from `AGENTOS_ADMIN_PASSWORD`; it cannot be created from
the web page. "Continue with Google" needs a Google *web* client with
`https://<your address>/login/google/callback` registered, then
`AGENTOS_GOOGLE_LOGIN_ON_SERVER=1`; without it, use the password.

## 1. Settings on the host (never commit these)

| Variable | Value |
| --- | --- |
| `AGENTOS_PUBLIC_ORIGIN` | Your HTTPS address, e.g. `https://agentos.example.com` (no path) |
| `AGENTOS_ADMIN_PASSWORD` | 12+ characters. Used once, to create the sign-in; kept only as a hash |
| `AGENTOS_APP_URL` | Same as the public origin (links in phone messages) |
| `TELEGRAM_BOT_TOKEN` | Optional: approve from your phone (see Integrations) |
| Model and Google settings | The same names as in your local `.env` |

Mount a persistent volume at `/data`. Missions, approvals, the sign-in, the Telegram link and
store sign-ins live there and survive redeploys.

The container refuses to start without `AGENTOS_PUBLIC_ORIGIN` and a password, so it can
never come up open to the internet by mistake.

## 2. Build and run

```sh
docker build -t agentos .
docker run -p 8000:8000 -v agentos-data:/data --env-file server.env agentos
```

The host's HTTPS proxy forwards to port 8000 (or `$PORT`). Open your address and sign in.

## Render (blueprint)

The repository has a `render.yaml`. In Render: **New → Blueprint**, pick this repository, and
type the values it asks for (the password, and your model and Google settings). It creates a
Starter web service with a 1 GB disk at `/data`. The free plan cannot run AgentOS: it sleeps
when idle and has no disk.

- The address defaults to `https://<service>.onrender.com` (Render's `RENDER_EXTERNAL_URL`).
  Set `AGENTOS_PUBLIC_ORIGIN` only for your own domain.
- The live model needs an allowance on the server: open the service's **Shell** and run
  `python -m agentos cloud-model --spend-control "..."` as you do locally, then restart.
  It is kept on the disk.

## 3. After the first sign-in

- You may remove `AGENTOS_ADMIN_PASSWORD` from the host; the hashed sign-in is stored.
  To reset it, delete `/data/auth.json` and set the variable again.
- Google: the Testing-mode Google token expires after 7 days. Re-run
  `python -m agentos google-auth --allow-send --save` locally and update the host's settings.
- Link your phone under Integrations → Approve from your phone.

## Limits on a server

- **Store carts** need you to sign in to Blinkit and Amazon in the bot's browser window. A
  server has no screen, so fill carts from AgentOS on your PC; everything else (planning,
  calendar, email, phone approvals, schedules) works on the server.
- Five wrong passwords from one address lock it out for ten minutes.
