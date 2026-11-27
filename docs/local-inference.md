# Local inference preparation

The current project budget is ₹0. Generation stays disabled: no API usage,
runner installation, model download, credential change or real-model acceptance
has been authorized. This adapter is preparation, not evidence that a real model
has executed an AgentOS mission. Offline scripted demo mode remains a separate,
explicit mode; normal mode never substitutes demo outputs after provider failure.

## Shared provider contract

The optional `ollama` selection implements the existing structured generator
interface and reuses common provider dispatch controls. Developer, Creator and
Student planners/executors receive their existing instructions, original inputs
and registered output schemas. No workflow engine, role manifest, saved plan,
permission, result approval or patch revision contract changes.

`AGENTOS_MODEL_PROVIDER` defaults to `responses` for compatibility. The optional
`ollama` value selects native `/api/chat`, with a default endpoint of
`http://127.0.0.1:11434`. It accepts only HTTP literal loopback roots (`127.0.0.1`
or `::1`), explicit lowercase `name:tag` identifiers without `cloud`, and no API
key. Inherited API-key environment variables are not read for Ollama. Unknown
selections and invalid local settings fail rather than choosing another provider.
No active configuration is changed by adding the adapter.

Local authorization uses `AGENTOS_ALLOW_LOCAL_MODELS`, default `0`; the old
`AGENTOS_ALLOW_LIVE_MODELS` flag alone cannot authorize Ollama. Cloud/Responses
dispatch continues to use only the latter flag, which remains `0` for this project.
Enabling the local flag cannot authorize cloud calls. This is code support only:
neither flag, credentials, policy nor active provider configuration was changed.

The provider-specific disabled-generation gate applies before any provider HTTP request,
including availability checks. Production dispatch additionally requires the
existing unexpired endpoint/model-bound policy and durable request ledger; these
are never provisioned automatically. Reservations precede HTTP requests, count
failed attempts and are never refunded. Role/total allowances, input bytes,
output tokens, response bytes and the whole-request deadline remain enforced.
The existing spending-control attestation is preserved, not silently waived for
local inference. It does not independently verify billing or make a remote
service safe under a zero budget. See [dispatch limits](live-acceptance-limits.md).

## Local-only preflight and output validation

If execution is separately authorized in future, each bounded attempt must:

1. Read `/api/status` and receive literal boolean `cloud.disabled: true`.
2. Find the exact installed tag in `/api/tags`, with a positive integer size
   and valid digest. Missing models never trigger a pull/download.
3. Inspect `/api/show`, reject remote model/host references, and require local
   completion capability and model metadata.
4. Submit `/api/chat` with the registered JSON Schema, streaming and thinking
   disabled, no model tools, bounded `num_predict` and `num_ctx`, `truncate: false`,
   `shift: false`, and `keep_alive: 0` to request unloading after completion.
5. Accept only a completed, correctly named local assistant result with stop
   reason `stop`; parse JSON and validate the actual output schema locally.

The contract follows the [native chat API](https://docs.ollama.com/api/chat) and
[structured output interface](https://docs.ollama.com/capabilities/structured-outputs).
Cloud status uses the current [server implementation](https://github.com/ollama/ollama/blob/main/server/routes.go)
and [response types](https://github.com/ollama/ollama/blob/main/api/types.go).
Older runners without this interface fail closed. No installed runner version
has been validated. A runner must honor context-preservation options; successful
metadata checks alone cannot prove this or model quality.

Ollama must use its documented cloud-disable setting and be restarted before
future acceptance; see [local-only settings](https://docs.ollama.com/faq).
AgentOS refuses redirects, ignores proxy environment variables, and does not
call pull, sign-in, web-research or cloud endpoints. This trusts the local runner
and its reported state; a malicious loopback proxy or concurrent runner
reconfiguration is outside that trust boundary. Keep cloud disabled for the whole
run; independent outbound blocking provides additional assurance if required.
The current disabled gate means no prompts are transmitted. A future authorized
local run would transmit instructions, goals, constraints, bounded source/test/
evidence inputs and schemas to the local runner.

### Everyday local use

1. Install Ollama, pull a model (`ollama pull qwen3:8b`, about 5.2 GB; fits a 6 GB GPU)
   and set the user environment variable `OLLAMA_NO_CLOUD=1`, then restart Ollama.
2. In `.env`: `AGENTOS_MODEL_PROVIDER=ollama`, `AGENTOS_MODEL=qwen3:8b`,
   `AGENTOS_MODEL_URL=http://127.0.0.1:11434`, `AGENTOS_ALLOW_LOCAL_MODELS=1`,
   `AGENTOS_LIVE_REQUEST_POLICY=.agentos/local-model/policy.json` and
   `AGENTOS_LIVE_REQUEST_LEDGER=.agentos/local-model/ledger.sqlite`. The research-site chat
   keeps Groq through `AGENTOS_GROQ_MODEL`.
3. Run `python -m agentos local-model --model qwen3:8b --days 30`. It writes a fresh policy
   (26 requests, up to 365 days) and ledger at those paths and keeps the previous pair with a
   timestamp. Run it again when the allowance is used up, then restart AgentOS.

Measured on an RTX 3050 6 GB laptop: `qwen3:4b` produced schema-valid plans but wired them
incorrectly; `qwen3:8b` planned and ran Creator, Student and Developer end to end. On the
bundled Calculator sample the Developer mission found the bug, wrote the issue, patched
`add` and the real tests passed, ending at your review. Quality is not validated beyond that.

Two things make Developer work with a small local model:

- **A worked example plan.** The Developer planner also receives `example_plan`: the contract's
  exact wiring (baseline, investigation, issue, patch, tested review) with the registered agent
  ids. The model copies the wiring and writes its own objectives; the plan is still validated
  in full, and a test proves the example itself passes the contract.
- **Edits instead of hand-written diffs.** Local models return find-and-replace edits for the
  patch (`file`, `find`, `replace`; the snippet must occur exactly once). AgentOS applies them
  to the supplied sources and builds the unified diff with difflib, so hunk headers are always
  right. The diff then goes through the same git scope check, protected-file rules and tests.
  Cloud models still write the diff directly.

### Decoding hints for small local models

Two request-side hints help small models finish structured output; neither loosens any check:

- **`rationale` is decoded last.** The `format` schema sent to Ollama is the registered schema
  with every free-text `rationale` property moved after the structured fields. Ollama's
  grammar does not enforce `maxLength`, and a 4B model was observed reasoning inside the
  first string field until the token budget ran out (`done_reason: length`).
- **Output and plan rules are appended to the system prompt.** All requests ask for the JSON
  object only, within each `maxLength`, without thinking aloud. Mission-plan schemas (a task
  type with `dependencies` and `bindings`) also get the shared plan rules: dependencies equal
  the bound task ids, bindings come from earlier tasks, `goal` is supplied automatically,
  only the final task is reviewed, and optional capabilities stay out unless asked.

Results are still validated against the registered schema and, for plans, the role's graph
and IO contract. `backend/tests/test_ollama.py` covers this with an in-memory transport.

Unavailable runner/model, unverifiable cloud state, malformed metadata, timeout,
excessive response, unsupported result, incomplete generation and schema failure
produce errors. There are no automatic retries, downloads, provider switches or
scripted fallback. Existing task recovery and human review remain responsible.

## Hardware feasibility and unvalidated candidate

The read-only Windows audit on 2026-10-10 found an Intel Core i5-12450HX (8 cores,
12 threads), 15.71 GiB RAM, NVIDIA RTX 3050 Laptop GPU with 6 GiB VRAM, and about
150 GiB free on D:. Only 2.64 GiB RAM was available at inspection; close
unnecessary applications yourself before future local acceptance. `nvidia-smi`
supplied VRAM because Windows CIM under-reported it. Ollama was not found on PATH.

A small quantized open-weight model is a plausible starting point. The official
[Qwen3 4B listing](https://ollama.com/library/qwen3:4b) reports about 2.5 GB download
size. Reserve at least 6 GiB disk **plus the runner installation**, and additional
RAM/VRAM for runtime overhead and context. AgentOS requests 8,192 context tokens
by default (programmatic bounds 4,096–32,768); model weights alone do not establish
whether a complete request fits. No download, throughput, schema reliability,
context preservation or mission quality has been validated on this computer.
This is a feasibility recommendation, not a promise of successful patches or
comprehensive role performance.

Download/setup approval must identify runner version, model tag/digest, download
sizes, storage path, cloud-disabled settings and expected runtime memory.
Inference requires separate authorization; downloading is not execution approval.
No paid or supposedly free cloud tier is the fallback.

## Free verification and roadmap continuity

Provider tests use in-memory HTTP transports, including the production branch
with a temporary policy/ledger. They cover selection, disabled operation, all
three profiles' schemas, availability, cloud/remote rejection, deadlines, malformed
results and retained limits without sockets or downloads. Existing continuous
UI/backend tests use injected output and real tools/tests; neither set of checks
demonstrates real AI execution.

This addresses PLAN.md's abstract model/provider configuration and prepares the
real-workflow requirement without changing its definition of done. Real-model
acceptance remains incomplete. Shared semantic search is implemented separately, with real embedding relevance
still unvalidated. The immediate product delivery goal is a genuine Developer
mission in an existing project, using independent protected verification. Broader role capabilities, optional integrations
and native desktop acceptance retain their original scope and approval rules;
no paid service is required to continue their local implementation.
