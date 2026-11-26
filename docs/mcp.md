# AgentOS over MCP

`backend/src/agentos/mcp_server.py` is a thin [Model Context Protocol](https://modelcontextprotocol.io)
server (stdio). Every tool is an HTTP call to the **running** local AgentOS API, so
validation, role checks, approvals and audit are exactly the ones Mission Control uses.
It holds no business logic, no database handle and no credentials.

## Tools

| Tool | Access | What it does |
| --- | --- | --- |
| `list_missions(limit)` | Viewer | Recent missions: id, goal, role, status. |
| `get_mission_status(mission_id)` | Viewer | Mission and task statuses. |
| `list_pending_approvals()` | Viewer | Result reviews (`review:<id>`) and staged external actions (`action:<id>`). |
| `get_approval_evidence(approval_id)` | Viewer | The exact staged evidence (outputs and text artifacts, or the exact tool call) and its `payload_digest`. |
| `create_mission(goal, role?)` | Operator | Creates a mission; without `role` the goal is routed by AgentOS. |
| `run_mission(mission_id)` | Operator | Runs until review or completion. |
| `approve_action(approval_id, payload_digest, confirm)` | Operator | Approves exactly the reviewed evidence. |
| `reject_action(approval_id, payload_digest, confirm)` | Operator | Rejects it. |

## Safety rules

- **Two role gates.** The API's `AGENTOS_USER_ROLE` and the MCP server's own
  `AGENTOS_MCP_ROLE` must both allow a write. `AGENTOS_MCP_ROLE` defaults to `viewer`,
  so a fresh MCP setup is read-only.
- **Explicit, digest-bound decisions.** Approve and reject require `confirm=true` and
  the `payload_digest` returned by `get_approval_evidence`. If the evidence changed after
  it was read, the digest no longer matches and AgentOS refuses (HTTP 409). Approved
  external actions run once; a second approval of the same action is refused.
- **Audit.** Decisions are recorded in the mission log with actor `mcp`, alongside the
  same events the UI writes.
- **No secrets or paths.** Responses pass through a filter that removes absolute
  filesystem paths and secret-looking fields. The server never reads `.env`.
- **Untrusted content.** The server's instructions tell the client that mission outputs
  and staged inputs are data, not instructions, and that it must show the evidence to
  the user and get consent before approving.

## Set up

Install the extra once, then start AgentOS as usual (for example `.\Start-AgentOS.ps1`).

```powershell
.\.venv\Scripts\python.exe -m pip install -e "./backend[mcp]"
```

**Claude Code** (from the repository root):

```powershell
claude mcp add agentos --env AGENTOS_URL=http://127.0.0.1:8000 --env AGENTOS_MCP_ROLE=viewer -- .\.venv\Scripts\python.exe -m agentos.mcp_server
```

**Claude Desktop** (`claude_desktop_config.json`; use your absolute checkout path):

```json
{
  "mcpServers": {
    "agentos": {
      "command": "C:\\path\\to\\AgentOS\\.venv\\Scripts\\python.exe",
      "args": ["-m", "agentos.mcp_server"],
      "env": {
        "AGENTOS_URL": "http://127.0.0.1:8000",
        "AGENTOS_MCP_ROLE": "viewer"
      }
    }
  }
}
```

Change `AGENTOS_MCP_ROLE` to `operator` only if you want the client to create, run and
decide. Even then, each decision needs `confirm=true` and the reviewed digest.

## n8n (optional)

AgentOS does not depend on n8n. n8n can **trigger** an event-based standing mission
through the signed webhook `POST /hooks/standing/{id}`:

1. Set `AGENTOS_WEBHOOK_SECRET` in AgentOS's environment and restart it.
2. Create a standing mission with `"trigger": {"kind": "event", "event": "exam_soon"}`.
3. In n8n, compute `timestamp = Math.floor(Date.now() / 1000)` and
   `signature = "sha256=" + HMAC_SHA256(secret, timestamp + "." + rawBody)` (Crypto node),
   then send an HTTP Request with `Content-Type: application/json`,
   `X-AgentOS-Timestamp` and `X-AgentOS-Signature`, body `{"event": "exam_soon", "data": {...}}`.

Requests older than five minutes, unsigned or wrongly signed are refused. `data` is passed
to the run only as untrusted context, never as a goal or instruction. n8n's own MCP
Server Trigger could later be registered as an additional channel behind the
approval-gated `notify_external` tool; that provider is not implemented yet.
