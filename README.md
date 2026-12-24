# Dry-runn

Dry-runn helps you understand a public GitHub repository before you spend time setting it up locally. You give it a repository URL. The intended service clones the default branch into a hosted, disposable sandbox, detects and tries the setup commands, and returns a report: what the repository is, what was attempted, and an estimate of the RAM a local setup needs.

The main product will be an MCP server that an agent can call from your existing tool. The website is a thin client of the same API and result model.

Interactive preview of web apps is planned as a second phase, after the report and the RAM estimate work reliably.

## Status

This project is in its first phase. It runs the selected repository in a local Docker container, installs and builds it, and returns the result with an estimate of the RAM a local setup needs. An MCP server exposes the same job API to an agent, and a web app started in the sandbox can be opened as a temporary preview. Runtime RAM and CPU are measured over a brief startup window after the application starts, separately from setup RAM.

| Area | State |
| --- | --- |
| TypeScript project, lint, typecheck, tests, build | Working |
| Job model: lifecycle, outcome and report types | Defined |
| Persistent job storage | Working: SQLite via Node 24 built-in `node:sqlite` (default `.dry-runn/jobs.sqlite`, `DRY_RUNN_DB_PATH` override) behind the `JobStore` interface; `DRY_RUNN_STORE=memory` keeps the non-persistent test/local fallback. Jobs, reports, AI results, ownership and kill-switch state survive restart; interrupted active jobs are marked failed and stale previews expire on startup; retention is 3 days after completion (`DRY_RUNN_REPORT_RETENTION_DAYS`); owners can `DELETE` finished jobs |
| Sandbox provider interface | Defined and implemented for Docker |
| Sandbox execution | Development only: one Docker container per job on the local machine; not a production isolation boundary. F7.1 provider evaluation recommends Modal Sandboxes VM runtime (proposed D23) with E2B Cloud as fallback; no production provider is implemented yet — see [hosted sandbox provider evaluation](docs/provider-evaluation.md) |
| HTTP API | Working against the Docker sandbox; `GET /status` reports sandbox availability and `GET /jobs/:id/events` streams status and logs |
| Website | Working against the API |
| Report model | Versioned v1 report at `GET /jobs/:id/report` merges deterministic repository findings with setup/runtime observations, resources and preview state; available after `DONE`/`EXPIRED` (including failed runs). Web report and MCP `get_job_result` consume it; legacy `/jobs/:id/result` remains DONE-only. Issues and warnings are derived deterministically with stable codes, confirmed vs unconfirmed states and evidence. Evidence references are audited across all sections and shown per section in the report UI. Optional AI explanations (schema 1.2.0) give a validated, evidence-grounded overview, architecture and failure/partial-run explanation with a dedicated AI section; disabled by default, and unavailable reasons are recorded without fabricated text. Developer notes combine deterministic evidence-backed facts (files to inspect, recorded commands, setup/environment/contribution guidance, unverified assumptions, validation outcome) with clearly labelled AI suggestions under `Suggestions (never executed)`; suggestions are never run automatically |
| Repository detection | Working for npm, Yarn, pnpm, static sites and Python |
| Python repositories | Setup only: installs from `requirements.txt` or `pyproject.toml` in a `.venv` inside the sandbox. No Python build step is attempted, and Python runtime/preview is not supported yet |
| Runtime startup | Working: launched in the sandbox after setup; startup outcome, duration, bounded runtime logs, detected listening port and a separate accessibility result (`accessible`, `not_accessible`, `not_exposed`, `not_attempted`) are reported; previews stay loopback-only with 25-minute expiry |
| Setup RAM estimate | Working from the measured container peak; measured peak and local estimate are reported separately. The margin is not calibrated against local machines yet — see [RAM estimation methodology](docs/ram-methodology.md) |
| Runtime RAM & CPU | Working: measured over a bounded 1 s / 2-sample startup window after startup (peak current memory; Docker CPU counters when available), separate from setup RAM, with limit flags and honest unavailable reasons. No local runtime requirement is estimated |
| MCP server | Working over stdio: `start_repo_preview`, `get_job_status`, `get_job_result` |
| Secret redaction | Working: shared best-effort patterns replace credentials in logs, errors, reports, evidence details, AI prompts/results, SSE and MCP outputs with `[redacted]`; credential-bearing repo URLs are rejected; `.env` values are never read. Not a general secret scanner — see [report schema redaction notes](docs/report-schema.md) |
| Authentication, quotas and kill switch | Working: Bearer API keys from `DRY_RUNN_API_KEYS` protect `/jobs*` with per-key ownership; defaults per key 2 concurrent jobs / 20 job starts/hour / 60 requests/min and global cap 5 concurrent jobs (env-configurable); web prompts for a key in tab session storage; MCP sends `DRY_RUNN_API_KEY`; admin token endpoint `/admin/kill-switch` blocks new jobs while active jobs drain |
| Local preview | Local only: static sites and apps listening on ports 3000, 4173, 5000, 5173, 8000, 8080, 8081 or 4321, reachable at `127.0.0.1`, expires after 25 minutes, marked untrusted. Ports outside that published list are reported as not exposed, never published |
| Sign-in, quotas and rate limits | API-key Bearer auth, per-key quotas/rate limits, ownership and drain-mode admin kill switch are working (above); account sign-in UI, persistent key registry and hosted edge limits are not built |
| Benchmark and success-rate reporting | Not built |

No success rate is claimed: only a few repositories have been run while building the setup path.

## RAM estimate

Setup RAM is reported as two separate values: the measured peak memory observed in the sandbox and an estimated local requirement computed from it. Memory-limit hits are flagged and not presented as reliable peaks. The formula, measurement methods, constants, caveats and the (not yet executed) calibration plan are documented in the [RAM estimation methodology](docs/ram-methodology.md). The current constants are uncalibrated and no exact local RAM requirement is claimed.

## Run it locally

Requires Node 24 or newer and Docker Desktop running.

```sh
npm install
npm run sandbox:image
DRY_RUNN_API_KEYS='{"local":"replace-with-a-long-random-key"}' npm run dev
```

Job routes require an API key; without `DRY_RUNN_API_KEYS` they reject all requests. Open the page, paste the key into **API access**, and save it for the tab. To use the operator kill switch, also set a separate `DRY_RUNN_ADMIN_TOKEN`. By default the server persists jobs/reports to `.dry-runn/jobs.sqlite` (ignored by git); set `DRY_RUNN_DB_PATH` to move it or `DRY_RUNN_STORE=memory` for a non-persistent local run.

`npm run sandbox:image` builds the `node:24-slim` image with git and Python 3 (with venv and pip) that each job runs in. Rebuild it when the Dockerfile or `docker/static-server.mjs` changes — for example after pulling the Python support or static runtime log change, the image must be rebuilt before those paths work.

Open http://localhost:3000, enter a public GitHub repository URL and press **Preview repo**. The page starts a job, shows its progress and then shows a result marked as a stub.

| Script | What it does |
| --- | --- |
| `npm run dev` | Starts the server with reload on change |
| `npm run build` | Compiles TypeScript to `dist/` |
| `npm run start` | Runs the compiled server |
| `npm run typecheck` | Type-checks without emitting |
| `npm run test` | Runs the unit tests |
| `npm run lint` | Lints and checks formatting |
| `npm run mcp` | Starts the MCP server over stdio (point it at the API with `DRY_RUNN_API` and authenticate with `DRY_RUNN_API_KEY`) |

## Authentication, quotas and kill switch

`/jobs` and `/jobs/*` require `Authorization: Bearer <api-key>`. Configure labelled keys for the server via `DRY_RUNN_API_KEYS` as a JSON object mapping client labels to whitespace-free secrets (keys are hashed in memory and never logged or stored in reports; rotation is add/remove + restart):

```sh
DRY_RUNN_API_KEYS='{"local":"replace-with-a-long-random-key"}' npm run dev
```

- Public routes: `/`, static files, `/health`, `/status`. The web page prompts for a key, keeps it in tab-scoped `sessionStorage`, and sends it as a Bearer token (including authenticated SSE via fetch). MCP reads `DRY_RUNN_API_KEY`.
- Ownership: each job belongs to the key that started it; other keys get 404 for that job's routes.
- Defaults per key (env-configurable, rolling windows): 2 concurrent jobs, 20 job starts per hour, 60 API requests per minute; global cap 5 concurrent jobs. Env overrides: `DRY_RUNN_QUOTA_CONCURRENT_JOBS_PER_KEY`, `DRY_RUNN_QUOTA_JOBS_PER_HOUR`, `DRY_RUNN_JOB_QUOTA_WINDOW_SECONDS`, `DRY_RUNN_RATE_LIMIT_REQUESTS_PER_MINUTE`, `DRY_RUNN_RATE_LIMIT_WINDOW_SECONDS`, `DRY_RUNN_CONCURRENT_JOBS_GLOBAL`. Per-key limits return 429 with `Retry-After` seconds; the global cap and kill switch return 503. Invalid job requests do not consume job quota.
- Kill switch (drain mode): set a separate `DRY_RUNN_ADMIN_TOKEN`; the owner toggles via `GET /admin/kill-switch` or `POST /admin/kill-switch` with `{"active":true|false}` and `Authorization: Bearer <admin token>`. While active, new jobs return 503; in-flight jobs finish and clean up normally, and existing status/report reads remain available. Kill-switch state and job ownership persist across restart; API keys/admin token stay env-only and rolling quota counters reset on restart. If the admin token is unset, the endpoint is locked (401).
- Limits of this phase: no self-service key issuance UI or persistent key registry yet; `/health` and `/status` are unauthenticated and need edge rate limiting in hosted deployment (F7.8).

## Persistence, retention and deletion

The server stores jobs, legacy and v1 reports, AI results, completion time, client ownership labels and kill-switch state in SQLite using Node 24's built-in `node:sqlite` (no extra dependency). Default database path is `.dry-runn/jobs.sqlite` (gitignored); configure `DRY_RUNN_DB_PATH` or set `DRY_RUNN_STORE=memory` for a non-persistent run (the test suite uses the in-memory store). No API keys, admin tokens or `.env` values are persisted; report redaction runs before SQL writes.

- **Retention:** jobs and reports are kept **3 days after completion (`DONE`)**; preview expiry within the 25-minute window does not extend the clock. The default can be overridden per deployment with `DRY_RUNN_REPORT_RETENTION_DAYS`. Expired retained jobs are purged automatically at startup, every 60 seconds, and during restart reconciliation. A DONE job with a live preview is purged only after it becomes `EXPIRED`.
- **Deletion:** the owning client can call `DELETE /jobs/:id` for a finished job (`DONE` without a live preview, or `EXPIRED`); the API returns `204` and immediately removes the job, reports, AI result and ownership. Active jobs and DONE jobs with a live preview return `409` (no cancellation semantics; wait for completion/expiry). Subsequent reads return 404. There is no admin delete endpoint.
- **Restart recovery:** after the provider leftover-sandbox sweep on startup, jobs that were still active are marked `DONE`/`FAILED` with an explicit restart-failure report/error/log and cleanup record; DONE jobs with live previews become `EXPIRED` with `preview: null`, a cleanup record and log line. No preview is claimed live after restart; runtime logs/metrics are preserved for the retention window.
- **Scope limits (F7.5):** SQLite is single-process/single-host (WAL); a future PostgreSQL adapter can use the same `JobStore` interface/schema version. No commit-SHA cache (D20), active-job cancellation or persistent key registry yet. Rolling rate/job-quota counters remain in memory and reset on restart; ownership and kill-switch state persist.

## Optional AI explanations

AI explanations are off by default and never block the deterministic report. To enable them, start the server with an OpenAI-compatible provider key:

```sh
DRY_RUNN_LLM_API_KEY=... npm run dev
```

Optional settings: `DRY_RUNN_LLM_MODEL` (default `gpt-4o-mini`) and `DRY_RUNN_LLM_BASE_URL` (default `https://api.openai.com/v1`). The host service alone calls the provider; the sandbox never receives the key or a route to it. Only bounded report findings and a redacted log tail are sent, responses are strictly validated against report evidence (unknown commands, env vars, evidence, measurements or execution claims are rejected and dropped), and prompts/raw responses are never stored. Missing credentials, provider errors or invalid output leave the deterministic report intact with `aiStatus` unavailable and a reason. When configured, one additional bounded call proposes 1–3 developer-note suggestions through the same grounding validator; they are labelled `suggestion` in the payload and shown under **Suggestions (never executed)** in the Developer notes section. Deterministic fact notes are always derived without AI. Live provider testing is gated behind `LLM_LIVE_TEST=1` with the same credentials. Suggestions are never executed; there is no repair loop in this phase.

## Hosted sandbox direction

No production sandbox provider is implemented yet. The local Docker container is development-only and must not be treated as production isolation. F7.1 compared Modal Sandboxes, E2B Cloud, Fly.io Machines and AWS Fargate against spec §11.5/§12 and proposes **Modal Sandboxes with the hardware-virtualized VM runtime** as the primary E7 provider, with **E2B Cloud** as fallback; this needs owner acceptance before F7.2 and live account limits/pricing still need verification. See the [provider evaluation](docs/provider-evaluation.md) and proposed D23 in `docs/decisions.md`.

## Preview policy

Previews are local only for now. Each preview is published on `127.0.0.1` and nothing else, so it is not reachable from your network or the internet. There is no preview domain, public URL or TLS yet; that work stays open and is tracked separately.

- One preview at a time per job, from one container.
- The page labels every preview as untrusted, and the sandbox gets no credentials.
- A preview expires after 25 minutes: the runtime process group receives `SIGTERM` (bounded 5 s grace, then `SIGKILL` if needed), the sandbox is destroyed, runtime logs/metrics are preserved and cleanup is recorded; the job moves to `EXPIRED`. This local development lifecycle is not the final production policy.
- Leftover sandbox containers from an interrupted run are removed (force-destroyed) the next time the server starts; orphan zombies inside a killed container are ignored by shutdown liveness checks and removed with the container.

## Use it from an MCP client

Run the API with `npm run dev`, then register this MCP server in your client:

```json
{
  "command": "npm",
  "args": ["run", "mcp"],
  "env": { "DRY_RUNN_API": "http://127.0.0.1:3000" }
}
```

The server offers `start_repo_preview` (GitHub URL in, job id out), `get_job_status` (lifecycle and outcome) and `get_job_result` (the versioned v1 report from `/jobs/:id/report`). It only calls the HTTP API; all setup work stays in the service.

## Layout

```text
src/
├── api/       HTTP routes and static file serving (adapter)
├── engine/    Core Analysis Engine: clone, detect, execute, measure, report
├── jobs/      lifecycle, result types, RAM and preview policy, in-memory store
├── mcp/       MCP server and API client (adapter)
├── report/    versioned report schema
├── sandbox/   the sandbox provider interface, Docker provider and stub
└── server.ts  entry point
web/           the one-page website
tests/         unit tests
```

## Security note

The service runs code from repositories you have not chosen to install, so that code must be treated as untrusted. Today repository code runs only in the local development Docker sandbox; that container is not a production isolation boundary. Production untrusted-code execution requires the hosted sandbox, network/resource limits, secret handling and boundary validation tracked in E7 (proposed D23 recommends Modal Sandboxes with the VM runtime, pending owner acceptance and live validation). Captured logs, errors and report/AI text pass through a shared best-effort redaction layer (`[redacted]`); `.env` values are never read, secret-like evidence paths are rejected, and submitted repository URLs containing credentials are refused. This is not a general secret scanner — see the redaction limits in `docs/report-schema.md`.
