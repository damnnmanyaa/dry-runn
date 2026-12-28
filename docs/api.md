# API requirements

**Feature:** F1.3 (issue #45), Parent epic: #35 E1
**Spec:** §11.2 (core components and HTTP API), §11.3 (shared report schema), §4.1, §6.2-6.4, §7, §13
**Status:** Contract document. Nothing here is implemented by this Feature, and no current response changes.

This document is the contract between the Core Analysis Engine, the web app and the MCP server. The web app and the MCP server are adapters: they may format, poll and transport, but they must not contain repository analysis, detection, sandbox or reporting logic.

Two rules decide every question below:

1. **Preserve what exists.** Current routes, fields and status codes stay valid unless a later Epic explicitly migrates them.
2. **Add, do not move.** New needs are added as new routes or new optional fields. No path is renamed, no field is removed, no meaning of an existing field changes.

---

## 1. Existing contract (preserved)

Implemented in `src/api/app.ts`; tests in `tests/api/app.test.ts` encode these shapes.

### 1.1 Routes

| Method and path | Request | Success | Errors |
| --- | --- | --- | --- |
| `GET /` | — | 200 `text/html` (`web/index.html`) | — |
| `GET /style.css` | — | 200 `text/css` | — |
| `GET /app.js` | — | 200 `text/javascript` | — |
| `GET /health` | — | 200 `{"status":"ok"}` | — |
| `POST /jobs` | `{"repoUrl": string}` | 202 `Job` | 400 `{"error": string}`, 401, 429, 503 |
| `GET /jobs/:id` | — | 200 `Job` | 401, 404 `{"error":"job not found"}`, 500 |
| `DELETE /jobs/:id` | — | 204 no body (owner, terminal only) | 401, 404, 409 `{"error": string}` |
| `GET /jobs/:id/result` | — | 200 `JobReport` when `lifecycle === "DONE"` | 401, 404 `{"error":"result not ready"}`, 404 `{"error":"job not found"}`, 500 |
| `GET /jobs/:id/preview-access` | owner Bearer | 200 `{"url": string, "expiresAt": string}` live preview access URL (`Cache-Control: no-store`) | 401, 404 `{"error":"preview access not available"}` / `job not found`, 500 |
| `GET /admin/kill-switch` | admin Bearer | 200 `{"active": boolean}` | 401 |
| `POST /admin/kill-switch` | admin Bearer, `{"active": boolean}` | 200 `{"active": boolean}` | 400, 401 |
| any other path | — | — | 404 `{"error":"not found"}` |

The three page routes serve only the files listed above. `GET /index.html` is 404 by design. Static files, `/health` and `/status` are public; `/jobs` and `/jobs/*` require `Authorization: Bearer <api-key>`; `/admin/kill-switch` requires the separate admin token.

### 1.2 `repoUrl` validation (preserved)

- Must parse as a URL with scheme `https:` and host `github.com`.
- Path must be exactly `/OWNER/REPO`, with no extra segments; a trailing `.git` on the repo name is accepted.
- Owner and repo must match `[A-Za-z0-9_.-]+`. The value is interpolated into a shell command, so this validation is part of the security boundary and must not be loosened.

### 1.3 `Job`

```json
{
  "id": "uuid",
  "repoUrl": "https://github.com/OWNER/REPO",
  "lifecycle": "QUEUED",
  "outcome": null,
  "createdAt": "ISO-8601",
  "updatedAt": "ISO-8601",
  "expiresAt": null,
  "report": null
}
```

`report` becomes a `JobReport` once the job reaches `CLONING` and is final at `DONE`. `expiresAt` is reserved; it is currently always `null` and must not be relied on.

### 1.4 `JobReport`

```json
{
  "repository": { "url": "…", "defaultBranch": "…", "commitSha": "…", "projectType": "node" },
  "description": { "text": "…", "sourceBasis": "readme" } ,
  "detectedCommands": ["npm ci", "npm run build", "npm start"],
  "executedCommands": [{ "phase": "INSTALLING", "command": "npm ci", "outcome": "SUCCESS", "exitCode": 0 }],
  "setupRam": {
    "measuredPeak": { "value": 160, "unit": "MB", "kind": "measured", "method": "cgroup_v2_memory_peak", "caveat": "…", "limitHit": false, "reliable": true },
    "localEstimate": { "value": 712, "unit": "MB", "kind": "estimated", "method": "…", "caveat": "…", "limitHit": false },
    "phases": [{ "phase": "INSTALLING", "value": 160, "unit": "MB", "kind": "measured", "method": "sampling_1s", "caveat": "…", "limitHit": false, "reliable": true }]
  },
  "runtime": {
    "command": "npm start",
    "startup": "SUCCESS",
    "reason": null,
    "durationMs": 1234,
    "logs": ["bounded runtime lines"],
    "accessibility": { "port": 3000, "status": "accessible", "reason": null, "url": "http://127.0.0.1:49153" },
    "ram": { "value": 42, "unit": "MB", "kind": "measured", "method": "sampling_1s", "caveat": "…", "limitHit": false, "reliable": true },
    "cpu": { "value": 1.2, "unit": "%", "kind": "measured", "method": "sampling_1s", "caveat": "…" },
    "cleanup": { "stopped": true, "destroyed": true, "reason": null }
  },
  "runtimeRam": null,
  "preview": { "url": "http://127.0.0.1:49153", "expiresAt": "ISO-8601" },
  "summary": "…",
  "logs": ["bounded lines"],
  "errors": []
}
```

`description` may be `null`. `preview` is `null` unless a preview started. The legacy top-level `runtimeRam` field is always `null`; measured runtime values live in `runtime.ram` and `runtime.cpu` (F5.4). Setup logs are capped at 200 lines of 2,000 characters; the runner feeds the store only the last 40 lines per command, with each line clipped to 500 characters. Runtime logs are stored separately in `runtime.logs` with the same 40-line / 500-character tail bounds.

**Setup RAM (F4.4):** `setupRam` is `null` when no peak was measured. Otherwise it keeps measured and estimated values apart:

- `measuredPeak` — measured sandbox peak in MB, with `method` recorded per run (`cgroup_v2_memory_peak` when the provider read cgroup v2 `memory.peak`, otherwise `sampling_1s` from the one-second container-polling fallback). If the memory limit was hit (peak reached the limit or a command exited 137), `limitHit` is `true` and `reliable` is `false`; the caveat says it is the cap, not a reliable peak.
- `localEstimate` — estimated local setup RAM (`peak × 1.25 + 512 MB`, uncalibrated), `kind: "estimated"`, with its own caveat (a lower bound when the cap was hit).
- `phases` — measured peaks captured per `INSTALLING` / `BUILDING` phase, each with its own `method`. Per-phase peaks use sampled current memory (`sampling_1s`) when the provider exposes it, otherwise the provider peak reading observed during that phase.

Setup measurement is frozen before `RUNNING` so preview startup does not contaminate the setup RAM value. Docker prefers `/sys/fs/cgroup/memory.peak` and falls back to container-stat sampling.

**Migration note (F4.4):** before F4.4, `setupRam` was a single `{ value, unit, method, caveat }` whose `value` was the local estimate. That value now lives at `setupRam.localEstimate.value`; `measuredPeak` and `phases` are new fields.

### 1.5 Shared lifecycle and outcome

Both interfaces consume the same values; neither may invent new ones:

- Lifecycle: `QUEUED, CLONING, DETECTING, INSTALLING, BUILDING, RUNNING, DONE, EXPIRED`.
- Outcome: `SUCCESS, PARTIAL, FAILED, TIMED_OUT, LIMIT_REACHED`; `null` until the job reaches `DONE`.

**Command outcomes (F4.2):** every entry in `executedCommands` is `{ phase, command, outcome, exitCode }`. `outcome` is one of `SUCCESS, FAILED, SKIPPED, TIMED_OUT, NOT_SUPPORTED` (spec §6.2). The previous `status` field (`succeeded`/`failed`/`skipped`) was migrated in F4.2; see §7 for the migration note.

- `SUCCESS` / `FAILED` / `TIMED_OUT`: the phase's command ran; `exitCode` is the command exit code (124 maps to `TIMED_OUT`).
- `SKIPPED`: the phase applies but no command exists for this project, for example `(no build script detected)`, `(no Python build step detected)`, or a static site with no install/build step. `exitCode` is `null`.
- `NOT_SUPPORTED`: the phase cannot run for this project, for example `(no start or dev script detected)`, `(no Python start command detected)`, or `(not supported for this project)` on an unsupported repository. `exitCode` is `null`.

**Supported project types (F4.6):** `repository.projectType` is `"node"`, `"python"`, `"static"`, or `null` when unsupported. Python setup installs from `requirements.txt` (`python3 -m venv .venv && .venv/bin/pip install --no-cache-dir -r requirements.txt`) or, when only `pyproject.toml` with `[project]`/`[build-system]` is present, from the project itself in `.venv`. Python records `BUILDING` as `SKIPPED` (`(no Python build step detected)`) and `RUNNING` as `NOT_SUPPORTED` (`(no Python start command detected)`); Python runtime and preview are not supported yet. `setup.py`, `Pipfile` and `requirements-*.txt` alone remain unsupported with an explicit reason. Detection precedence is `package.json` > supported Python manifest > static index > unsupported markers.
- Non-executed entries carry a descriptive label in `command` and `exitCode: null`.

Mapping to the job outcome: install/build `FAILED` → job `FAILED`; install/build exit 124 → `TIMED_OUT`; exit 137 → job `LIMIT_REACHED` (the command row itself is `FAILED`); a preview that fails to start after setup → `PARTIAL`; unsupported detection → `PARTIAL`; `SKIPPED` and `NOT_SUPPORTED` never fail the job.

**Step timeouts and output bounds (F4.3):** each phase has its own timeout budget (`STEP_TIMEOUT_MS`: cloning 5 min, installing 10 min, building 10 min; uncalibrated development constants). The provider honours a per-call `timeoutMs` override; a timeout is recorded as command `TIMED_OUT` with exit code 124 and job `TIMED_OUT`. Installation is validated before the build starts: a failed or timed-out install never runs the build, and the failure summary names the phase, command, exit code and skipped later step (for example "Dependency installation failed: `npm ci` exited 1. Build was not attempted."). Each provider command captures at most 256 KiB (`MAX_COMMAND_OUTPUT_BYTES`); overflow is discarded and noted on stderr as a truncation line. Workspace repositories run the root install/build commands from F4.1 detection; nested package commands are never guessed.

**Runtime startup and logs (F5.2):** `runtime` is `null` unless setup succeeded — no runtime is attempted after a clone/install/build failure or for an unsupported repository. Once setup succeeds, `runtime` is:

- `command` — the detected startup command (F5.1), or `null` when no command was detected.
- `startup` — one of `SUCCESS`, `FAILED`, `TIMED_OUT`, `NOT_SUPPORTED` (spec §6.2 vocabulary). `SUCCESS` when the application became ready (accessibility and preview creation are reported separately; only `accessibility.status: "accessible"` creates a preview); `FAILED` when the process exited before becoming ready (`reason` includes the exit code, and the `RUNNING` command row records that exit code); `TIMED_OUT` when readiness did not arrive within `RUNTIME_READY_TIMEOUT_MS` (default 20,000 ms; `RUNNING` row has `exitCode: null`); `NOT_SUPPORTED` when no start command exists (setup outcome remains `SUCCESS`).
- `reason` — `null` on success, otherwise an explicit explanation.
- `durationMs` — launch to ready/failure, not preview lifetime; `null` when runtime was not attempted (`NOT_SUPPORTED` / no runtime).
- `logs` — bounded tail (last 40 lines, each clipped to 500 characters) captured from the sandbox runtime log, separate from setup `logs`. The runtime log content is not mixed into setup logs.
- `accessibility` — F5.3 listening-port and HTTP accessibility result (see below).
- `ram` and `cpu` — F5.4 measured runtime resources (see below).
- `cleanup` — F5.5 runtime shutdown result (see below); omitted while a preview is still active or when no runtime process was started.

Existing preview behaviour is preserved: a ready app returns the `preview` URL (loopback-only for Docker; for Modal, hosted previews require `DRY_RUNN_HOSTED_PREVIEW=1` and use a Modal Connect Token — §3.11) with a default 25-minute expiry (`DRY_RUNN_PREVIEW_LIFETIME_MINUTES` 25–30); a startup `FAILED` or `TIMED_OUT` leaves `preview: null` and gives the job outcome `PARTIAL`; a setup that cannot start any runtime records `runtime.startup: "NOT_SUPPORTED"` without failing the job. The `RUNNING` command row mirrors the runtime startup outcome.

**Listening ports and accessibility (F5.3):** before probing, the runner reads `/proc/net/tcp` and `/proc/net/tcp6` inside the sandbox and probes only listening ports that are in the published preview port list (`PREVIEW_PORTS`: 3000, 4173, 5000, 5173, 8000, 8080, 8081, 4321; the Docker development provider publishes them on `127.0.0.1` only; the Modal provider uses per-preview Connect Tokens only when hosted previews are explicitly enabled — §3.11; when disabled no preview ports are published). `runtime.accessibility` is `{ port, status, reason, url }`:

- `accessible` — an HTTP probe succeeded; `port` and `url` are set and the preview is created on that port.
- `not_accessible` — published port(s) are listening but no HTTP response arrived before the readiness timeout; startup is `SUCCESS`, `preview` is `null`, job outcome is `PARTIAL`, and `reason` names the port(s).
- `not_exposed` — the application is listening, but none of its ports is in the published preview list; startup is `SUCCESS`, `preview` is `null`, job outcome is `PARTIAL`, and `reason` names the listeners and published list. Arbitrary ports are never published.
- `not_attempted` — no runtime was started, the process exited before readiness, no listening port appeared before the timeout, or port detection was unavailable with no reachable configured preview port; `reason` explains which.

Startup and accessibility are separate results: `startup: "SUCCESS"` can coexist with `accessibility.status: "not_accessible"` or `"not_exposed"`, and only `"accessible"` produces a preview URL. If `/proc/net/*` cannot be read (non-Linux or stub provider), port detection is marked unavailable, the accessibility check falls back to the configured preview ports (the reason records the fallback), and startup times out if none responds. A readable `/proc/net` with valid headers but no listeners is a valid empty detection, not an unavailable one.

**Runtime RAM and CPU (F5.4):** only after runtime startup succeeds (`runtime.startup: "SUCCESS"`), the runner samples `provider.stats()` for a bounded startup window using `RUNTIME_SAMPLING`: **1,000 ms interval, 2 samples** (minimum two), `calibrated: false` (uncalibrated development constants). The window is measured after the app became ready and does not cover the preview lifetime.

- `runtime.ram` — a measured `ResourceValue` (MB, `kind: "measured"`, `method: "sampling_1s"`) from the **peak current container memory** (`memory_stats.usage`) across the window. It never uses the cumulative cgroup `memory.peak`, which includes setup; setup RAM stays in `setupRam` and is never merged with runtime RAM. The caveat says the value is the startup window only, sandbox-only and includes page cache. If the sampled peak reached the sandbox memory limit, `limitHit: true` and `reliable: false` with a cap caveat.
- `runtime.cpu` — a measured `ResourceValue` (unit `%`, `method: "sampling_1s"`) computed as `(Δcpu_total_usage / (Δwall_ms × 1,000,000) / online_cpus) × 100`, i.e. percentage of total available CPU capacity over the window. Missing CPU counters, fewer than two samples, a counter reset or an invalid window/CPU count produce `kind: "unavailable"` with a reason; no value is invented.
- If startup failed or timed out, `runtime.ram` and `runtime.cpu` are `unavailable` (`runtime did not become ready` / `runtime process exited before becoming ready`). If no runtime was started (`NOT_SUPPORTED`), both are `unavailable` (`no runtime was started`). `runtime` itself remains `null` when setup failed/unsupported.
- `durationMs` stays launch → ready/failure; the measurement window is separate and fixed by `RUNTIME_SAMPLING`. No local runtime requirement estimate is produced.

**Runtime shutdown and cleanup (F5.5):** when a runtime was started and its sandbox is shut down, `runtime.cleanup` records `{ stopped, destroyed, reason }`:

- Shutdown stops the runtime process group with `SIGTERM`, waits a bounded grace period (`RUNTIME_SHUTDOWN_GRACE_MS` = 5,000 ms; uncalibrated development constant, configurable for tests), escalates to `SIGKILL`, waits up to 500 ms, then destroys the sandbox. The launch uses `setsid` so the tracked PID is the process-group ID; liveness checks ignore zombies left under the container PID 1.
- `stopped` is `true` when no live runtime process remains (stopped, already stopped, no process recorded, or sandbox already destroyed) and `false` only when the process could not be stopped after `SIGTERM` and `SIGKILL`. `destroyed` is `true` when the provider destroy resolved and `false` with a reason when it failed. `reason` is `null` on a clean stop, or explains an informational/failure outcome. Shutdown is idempotent: repeating it after destruction returns `stopped: true, destroyed: true` with an "already destroyed/stopped" reason.
- Populated on preview expiry and on runtime cleanup paths where the sandbox is destroyed after a runtime attempt (startup `FAILED`/`TIMED_OUT`, accessibility failure/unexposed cleanup, measurement/internal errors). Omitted when no runtime process started (`NOT_SUPPORTED`), when setup failed (`runtime: null`), or while a preview is still live before expiry.
- Preview expiry sets `preview: null`, lifecycle `EXPIRED`, preserves `runtime` logs, RAM, CPU and accessibility, and appends a bounded cleanup line (`preview expired cleanup: …`). Runtime cleanup on failure paths appends `runtime cleanup: …`. Failures are recorded on the cleanup object and log line, never reported as success.
- This is the local development Docker lifecycle (`docs/spec.md` §6.6): it is not the final production expiry or hosted sandbox teardown policy. Orphan containers from an interrupted server run are still swept with the same force-destroy at next server start.

**Migration note (F5.2–F5.5):** `runtime` is additive on `JobReport` (previously absent); it is `null` where no runtime was attempted. `runtime.accessibility`, `runtime.ram`, `runtime.cpu` and `runtime.cleanup` were reserved in F5.2 and populated in F5.3, F5.4 and F5.5 respectively. The legacy top-level `runtimeRam` remains `null`; the measured value is `runtime.ram`. Consumers must tolerate `runtime: null` and omitted optional slots (`cleanup` before shutdown).

Allowed transitions:

```text
QUEUED → CLONING → DETECTING → INSTALLING → BUILDING → RUNNING → DONE
any non-terminal stage → DONE (on failure, timeout or limit)
DONE → EXPIRED (when a preview's lifetime ends)
```

A job never leaves `DONE` except to `EXPIRED`. `EXPIRED` is terminal. Failures still pass through `DONE`, so a client that polls until `DONE` always terminates; `EXPIRED` only follows a successful preview.

### 1.6 Error shape (preserved)

Every API error is `{"error": string}` with a JSON content type. Clients must tolerate an additional `code` field in future versions (see §5).

### 1.7 Known divergences from this contract

Recorded so they are fixed deliberately, not by accident (audit P5, P6):

| Behaviour | Current | Contract | Owner |
| --- | --- | --- | --- |
| Malformed JSON body | 500 | 400 with `{"error":…}` | F1.3 contract; implementation in E4 (setup/execution hardening) is the earliest sensible slot |
| `GET /jobs/:id/result` after `EXPIRED` | 404 "result not ready" | The v1 report route `/jobs/:id/report` stays retrievable after `EXPIRED` (F6.2 fixes audit P5); legacy `/result` stays DONE-only | Resolved by F6.2 (`/report`); `/result` unchanged |
| Outcome vocabulary | Step `status` (`succeeded`/`failed`/`skipped`) and preview failure still yielding `SUCCESS` | Resolved by F4.2: command `outcome` uses spec §6.2 values; job `outcome` values unchanged; preview failure yields `PARTIAL`; mapping in §1.5 | `docs/report-schema.md` mapping table |

---

## 2. Report v1 route

F1.2 defined `RepositoryReportV1` (`src/report/schema.ts`). Its transport route is:

| Method and path | Request | Success | Errors |
| --- | --- | --- | --- |
| `GET /jobs/:id/report` | — | 200 `RepositoryReportV1` (after `DONE` or `EXPIRED`) | 404 unknown job; 404 report not ready (before terminal state); 500 |

Rules:

- The response always carries `schemaVersion`. A client that does not understand the major version must stop, not guess.
- `completeness: "partial"` is a valid success; it means some stages were unsupported or failed.
- `Runtime` and `accessibility` fields may be `unavailable`; this is not an error.
- `/report` is the active report route for the web report screen and MCP `get_job_result` (F6.2); `/result` remains the legacy DONE-only `JobReport` route for compatibility, and both routes may return data.

## 3. Endpoints required by later Epics

Each entry names the Epic that needs it. `GET /status` is implemented in F2.1, `GET /jobs/:id/events` in F2.3 and `GET /jobs/:id/report` in F6.1/F6.2; the rest are not implemented yet.

### 3.1 `GET /status` — E2 (landing page status indicators) — implemented in F2.1

```json
{ "service": "ok", "sandbox": "available", "preview": "local_only", "version": "0.0.0" }
```

- `sandbox`: `available` or `unavailable`, based on a real check of the configured provider at request time.
- `preview`: `local_only` in the default local Docker mode (and when Modal hosted previews are disabled); `hosted` when `DRY_RUNN_SANDBOX_PROVIDER=modal` and `DRY_RUNN_HOSTED_PREVIEW=1` (development-gated; no production preview claim until F7.8 Modal live validation passes). `public` remains a future decision (D14), not a value to invent.
- 200 always; the body, not the status code, reports degraded availability.

### 3.2 `GET /jobs/:id/events` — E2 (execution screen, live logs) — implemented in F2.3

Server-Sent Events stream.

- Events: `status` with the current `Job`, and `log` with `{ "line": string }`.
- The stream ends after a terminal event (`DONE`, then optionally `EXPIRED`).
- 404 for an unknown job; 500 only for an internal failure.
- Reconnect support (`Last-Event-ID`) is desirable; if not implemented, the client falls back to polling `/jobs/:id` (the existing behaviour).

### 3.3 `GET /jobs/:id/report` — E6 (implemented in F6.1/F6.2/F6.4/F6.6/F6.3/F6.5)

Defined in §2. F6.1 added the deterministic base; F6.2 merges sandbox observations, resource measurements and preview state at read time. Returns `200 RepositoryReportV1` for `DONE` or `EXPIRED` (merged `complete`/`partial`; failed runs, including clone failures, are valid partial reports). After `EXPIRED`, `preview` is `unavailable` with the expiry reason and the cleanup note is in `execution.logs`; the report stays retrievable while the stored job exists (audit P5) — until the 3-day retention purge or an owner deletion after `DONE`/`EXPIRED`. Before a terminal state or when no legacy report exists, returns `404 {"error":"report not ready"}`; unknown job returns `404 {"error":"job not found"}`. `/jobs/:id/result` continues to return the legacy `JobReport` for `DONE` only (404 after `EXPIRED`). The web report screen and MCP `get_job_result` read `/report`. F6.4 populates `issues[]` deterministically (stable codes, severity, confirmed flag, evidence, 50-issue cap). F6.6 bumped the v1 schema to `1.1.0` with optional `evidence` on execution steps/resource values and enforces the evidence audit described in `docs/report-schema.md`. F6.3 bumps the schema to `1.2.0` with optional `aiStatus` (`Reported<"available" | "unavailable">`) and populates validated `aiExplanations[]` once at job finish when the server has an LLM provider configured; missing credentials or provider/validation failure leave the deterministic report intact and record `aiStatus` unavailable with the reason in `execution.logs`. AI configuration is server-side only (`DRY_RUNN_LLM_API_KEY`, optional `DRY_RUNN_LLM_MODEL`/`DRY_RUNN_LLM_BASE_URL`); no new endpoint or request field is added and the sandbox never sees provider credentials. See `docs/report-schema.md` for targets and validation rules. F6.5 adds deterministic evidence-backed `developerNotes[]` facts plus optional validated AI suggestions labelled `kind: "suggestion"` (same host-side provider only, one bounded `notes` call, never executed); without AI credentials or provider availability the deterministic facts remain and no suggestions are fabricated. The Developer notes UI separates `Facts` and `Suggestions (never executed)` with evidence. F7.7 adds shared redaction before persistence and at API/MCP output: logs, errors, summaries, report/evidence strings, AI prompts/results and SSE payloads replace credential-like values with `[redacted]`; `POST /jobs` rejects URLs containing credentials with 400; malformed-request errors are redacted. See "Redaction and secrets" in `docs/report-schema.md` for rules and limits.

### 3.4 `DELETE /jobs/:id` — E7 (implemented in F7.5 as terminal owner deletion)

Per accepted D18/F7.5, deletion applies only to finished jobs owned by the requesting client key:

- Request: no body; `Authorization: Bearer <api-key>` required; the job must belong to that client (non-owner/unknown → 404).
- Deletable: `lifecycle === "EXPIRED"`, or `lifecycle === "DONE"` with no live preview (`report.preview` absent). Active jobs (`QUEUED`…`RUNNING`) or a `DONE` job with a live preview return `409 {"error":"job is still active; only finished jobs can be deleted"}` or `409 {"error":"job has an active preview; wait for expiry before deleting"}`. No cancellation is performed; wait for completion/preview expiry.
- Success: `204 No Content`; removes job, legacy `JobReport`, v1 report, AI result and ownership immediately. Subsequent reads return 404. There is no admin deletion endpoint.
- `cancel_job` for active jobs remains undecided/out of scope (D22).

### 3.5 Authentication and abuse controls — E7 (implemented in F7.6)

Implemented per accepted D11:

- **Routes:** static files, `/health` and `/status` are public; `POST /jobs` and all `/jobs/*` routes require `Authorization: Bearer <api-key>` (missing/invalid → 401 and `WWW-Authenticate: Bearer`). `/admin/kill-switch` requires `Authorization: Bearer <DRY_RUNN_ADMIN_TOKEN>`.
- **Key config:** `DRY_RUNN_API_KEYS` is a JSON object mapping client labels to secrets, e.g. `{"local":"<long random key>","ci":"<another key>"}`. Keys are SHA-256 hashed in memory and compared with timing-safe equality; keys are never returned, logged or written to reports. Rotation is add/remove + restart. With no keys configured, all `/jobs` routes return 401. The admin token must differ from API keys.
- **Ownership:** each job is owned by the client key that started it; the owner label is persisted with the job (not the key secret), so ownership survives restart while the same key label remains configured. Other valid clients receive 404 `{"error":"job not found"}` for that job's status/result/report/events.
- **Quotas/rate limits:** defaults per key are 2 concurrent jobs, 20 job starts per rolling hour and 60 API requests per rolling minute; global default is 5 concurrent jobs. Env overrides: `DRY_RUNN_QUOTA_CONCURRENT_JOBS_PER_KEY`, `DRY_RUNN_QUOTA_JOBS_PER_HOUR`, `DRY_RUNN_JOB_QUOTA_WINDOW_SECONDS`, `DRY_RUNN_RATE_LIMIT_REQUESTS_PER_MINUTE`, `DRY_RUNN_RATE_LIMIT_WINDOW_SECONDS`, `DRY_RUNN_CONCURRENT_JOBS_GLOBAL` (positive integers). Per-key rate/quota/concurrency failures return 429 with `Retry-After` integer seconds (`1` for concurrent-slot guidance; time until the rolling window frees for rate/quota); global concurrency returns 503. Invalid job requests roll back a job-quota reservation. Concurrency counts running jobs and DONE jobs with live previews until they expire.
- **Kill switch (drain mode):** owner calls `GET /admin/kill-switch` to read state or `POST /admin/kill-switch` with `{"active":true|false}` using the admin Bearer token. While active, new `POST /jobs` returns 503 `{"error":"kill switch active"}`; in-flight jobs continue to completion/cleanup; existing status/report/log/event reads remain available for their owners; deactivation resumes new jobs. Since F7.5 kill-switch state and job ownership persist in the job store across restarts; API keys/admin token stay env-only and rolling quota counters reset on restart. If `DRY_RUNN_ADMIN_TOKEN` is unset the endpoint is locked (401).
- **Adapters:** the web page prompts for an API key, stores it in tab-scoped `sessionStorage`, sends Bearer headers on API/SSE calls, and keeps `/status` public. MCP `JobApiClient` sends `DRY_RUNN_API_KEY` as Bearer. Both receive 401/429/503 errors as `{"error": string}` (redacted errors per F7.7).

### 3.6 Persistent storage, recovery and retention — E7 (implemented in F7.5)

- **Backend:** default SQLite via Node 24's built-in `node:sqlite` (`src/jobs/sqlite-store.ts`), file path from `DRY_RUNN_DB_PATH` (default `.dry-runn/jobs.sqlite`, gitignored). `DRY_RUNN_STORE=memory` keeps the in-memory store for tests/local development. Both implement the shared `JobStore` interface; a future PostgreSQL adapter can follow the same schema/migration path (schema version stored in `state`; unknown versions fail startup).
- **Persisted data:** job lifecycle/outcome/reports/logs, legacy report + v1 report, AI result, timestamps, client ownership label, completion timestamp and kill-switch state. API keys/admin token remain env-only; rate-limit/job-quota rolling counters remain in memory and reset on restart. Redaction (F7.7) runs before every store write; no `.env` values or API keys are persisted.
- **Retention:** jobs and reports are retained for **3 days after completion (`DONE`)** (default; `DRY_RUNN_REPORT_RETENTION_DAYS` positive integer override for operations/tests). Preview expiry does not extend retention; retained jobs are purged at startup, periodically (60 s), and when reconciliation runs. A `DONE` job with a live preview is only purged after `EXPIRED`.
- **Owner deletion:** `DELETE /jobs/:id` for terminal owner jobs (see §3.4) removes all stored artefacts immediately.
- **Restart reconciliation:** on startup after the provider leftover-sandbox sweep, active (`QUEUED`…`RUNNING`) jobs are marked `DONE`/`FAILED` with an explicit restart-failure report/error/log and terminal cleanup record; `DONE` jobs with live previews become `EXPIRED` with `preview: null`, a runtime cleanup record (`stopped:false`, `destroyed:true`, restart reason) and a cleanup log line. No preview is advertised as live after restart; expired previews keep runtime logs/metrics for retention. Then retention purge runs.
- **Not built:** commit-SHA caching (D20), PostgreSQL, cancellation for active jobs, persistent key registry.

### 3.7 Request size limit — E4/E7

Maximum request body 64 KB. Over the limit → 413.

### 3.8 Sandbox provider and network policy configuration — E7 (F7.2/F7.3 implemented)

- `DRY_RUNN_SANDBOX_PROVIDER` selects `docker` (default, local development only) or `modal` (Modal Sandboxes VM runtime). No HTTP route or payload changes; `GET /status.sandbox` reports the selected provider's real `health()` result.
- Modal requires host-side `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET` and a prebuilt registry reference in `DRY_RUNN_MODAL_IMAGE`; optional `DRY_RUNN_MODAL_APP` (default `dry-runn-sandbox`). Provider-default region is used (no region pin). Missing modal config fails server startup with an error naming only the missing env var(s); credential values are not logged, returned in reports or passed to sandboxes.
- Sandboxes use `runtime: "vm"`, request+hard limits (default 2 CPU cores / 4096 MiB) and sandbox lifetime (default 60 minutes) configurable via §3.9, `/workspace`, no raw encrypted/unencrypted preview tunnels, Modal Connect Token preview access when `DRY_RUNN_HOSTED_PREVIEW=1` (§3.11; Docker previews stay loopback-only), and the `dry-runn-managed=true` tag. No host mounts, host env, secrets, volumes, OIDC token or repo URL are passed into the sandbox. Startup `destroyAll` sweeps tagged leftovers; create readiness failure terminates the new sandbox; destroy/cleanup failures are surfaced.
- **Outbound network policy (F7.3, accepted D12):** when Modal is selected, an Outbound Policy is attached at sandbox creation before any repository command: TLS on tcp/443 only to `github.com`, `*.github.com`, `registry.npmjs.org`, `registry.yarnpkg.com`, `pypi.org` and `files.pythonhosted.org`, plus validated public hostnames/wildcards from `DRY_RUNN_NETWORK_EXTRA_HOSTS`, followed by `any().block()`. No HTTP, SSH/git protocol, other-port, IP-literal or CIDR routes are configured; default deny blocks unapproved hosts and uses Modal's DNS filtering/private-link-local-metadata protections; redirects to unapproved destinations fail on the new connection; TLS is not decrypted (Modal TLS SNI routes; domain-fronting caveat documented). Invalid extra-host env fails Modal startup. A `network policy: ...` line is recorded in job execution logs; denied traffic fails the affected command and preserves its stderr/outcome. The local Docker development provider explicitly reports `enforced:false` and keeps bridge egress unrestricted (documented gap, not a production boundary). Live Modal network tests are gated and skipped without credentials. This is not yet a validated production isolation boundary (F7.8); hosted preview access is defined in §3.11 but remains unvalidated live and development-gated until F7.8 Modal validation passes.

### 3.9 Resource and time limits — E7 (implemented in F7.4)

- Shared env-configurable limits (invalid values fail startup naming only the env var): `DRY_RUNN_LIMIT_CPU_CORES` (default 2, 1–64), `DRY_RUNN_LIMIT_MEMORY_MIB` (default 4096, 64–65536), `DRY_RUNN_LIMIT_CLONE_SECONDS` (300), `DRY_RUNN_LIMIT_INSTALL_SECONDS` (600), `DRY_RUNN_LIMIT_BUILD_SECONDS` (600), `DRY_RUNN_LIMIT_SANDBOX_SECONDS` (3600, 1–86400), `DRY_RUNN_LIMIT_REPO_CHECKOUT_MIB` (1024). Server startup logs a non-secret limits summary.
- Enforcement: Modal creation gets CPU/memory request+hard limits and the sandbox lifetime; Docker gets `Memory`, `MemorySwap=Memory` (no swap) and `NanoCpus`; step commands receive configured `exec` timeouts. A repository checkout over the cap is detected with `du -sk .` after clone and before install/build.
- Limit outcomes: step timeout exit 124 → command `TIMED_OUT` and job `TIMED_OUT` (`command_timed_out` issue); memory OOM exit 137 → job `LIMIT_REACHED` (`command_limit_hit`; RAM peak `limitHit:true`, `reliable:false`); oversized checkout → job `LIMIT_REACHED`, `errors[]` reason, `repo_size_limit` issue, and no install/build. Limit-hit paths destroy the sandbox; cleanup failures appear in cleanup records/report errors. No new routes or payload fields; outcomes/issues are in existing job/report/schema fields.
- Gaps: no configurable sandbox build/install disk quota is exposed by the Modal JS SDK or portable Docker (only the repository checkout guard is enforced); local Docker has no autonomous sandbox wall-clock lifetime beyond step timeouts and the 25-minute preview expiry, while Modal enforces the hard sandbox lifetime. Live Modal limit-hit tests are gated and skipped without credentials; no production-isolation claim until F7.8.

### 3.10 Security boundary validation — E7 (F7.8 harness; production validation blocked)

- No HTTP route, request/response or schema changes. F7.8 adds `docs/security-boundary-validation.md` (threat model + spec §12.1–§12.4 requirement-to-check matrix), deterministic unit/API evidence, a gated local-Docker security suite (development-only, not production validation) and a gated Modal security suite.
- Current result (2026-12-26): local Docker security checks **2/2 passed** (0 leftovers) and gated Docker limits/cleanup **13/1 skipped** (network-dependent `is-odd` excluded); Modal live/security checks **4 skipped** (no account/credentials/image). **Production boundary NOT validated; production claims withheld** (accepted D25). Skipped checks are reported explicitly and never counted as passing.
- Residual risks/limitations and the exact live validation commands are recorded in `docs/security-boundary-validation.md`; F7.9 secure hosted preview claims remain gated on passing production validation.

### 3.11 Secure hosted preview — E7 (implemented in F7.9, production validation blocked)

- **Gate:** hosted Modal previews are disabled by default. `DRY_RUNN_HOSTED_PREVIEW=1` (or `true`) opts in; when unset/0/false, Modal gets no published preview ports and previews are reported `not_exposed` (local Docker previews remain loopback-only). `DRY_RUNN_PREVIEW_LIFETIME_MINUTES` defaults to 25 and accepts 25–30; invalid values fail startup. Gate is development opt-in, not F7.8 validation.
- **Access control:** Modal `exposePort` issues a per-preview **Modal Connect Token** on the default HTTPS provider host (no custom domain, no raw `encryptedPorts` tunnels) only for enabled published ports. Provider returns a safe base URL plus tokenized access URL (`_modal_connect_token`). Engine keeps the tokenized URL only in process memory (`getPreviewAccess`); job/report store only the safe base URL. Owner-authenticated `GET /jobs/:id`, `/result`, `/report`, SSE status and `GET /jobs/:id/preview-access` (`Cache-Control: no-store`) overlay the tokenized URL at response time; other keys/unauthenticated reads get 404/401. Tokens are never persisted, logged, included in `/report` storage, or sent to sandboxes/preview apps.
- **Expiry/cleanup:** default 25 minutes (env 25–30); expiry stops runtime, destroys sandbox, clears `preview` to `null`, moves job to `EXPIRED`, preserves cleanup logs and makes `/preview-access` 404 consistently with persisted jobs/restart recovery. No API schema version change; preview.url overlay is additive behavior for live preview responses.
- **Labels/residuals:** existing untrusted-preview banner remains; local Docker is clearly local/loopback; Connect Token URL is a bearer capability (anyone with URL can view until expiry) without app-level login/custom domain/TLS ownership; Modal live preview token/expiry behaviour is gated/skipped without account and **not production validated** (D25/D26).

## 4. Adapter responsibilities

| Operation | Web app | MCP tool | API call |
| --- | --- | --- | --- |
| Start a run | form submit | `start_repo_preview` | `POST /jobs` |
| Poll progress | execution screen | `get_job_status` | `GET /jobs/:id` |
| Read the report | report screen | `get_job_result` | `GET /jobs/:id/report` (merged v1, F6.2; legacy `GET /jobs/:id/result` remains DONE-only) |
| Delete finished job (MCP future) | not planned | `cancel_job` (optional/future) | `DELETE /jobs/:id` (terminal owner delete, F7.5) |
| System status | landing page | — | `GET /status` |

Rules:

- Adapters map 1:1 to these operations. They must not reimplement detection, execution, RAM estimation or report generation.
- Adapters must not weaken validation; only the API validates `repoUrl`.
- Job ids are the only handle. A client must not assume authorization from knowing an id (E7 adds real authorization).

## 5. Error and status code contract

| Code | Meaning | Where |
| --- | --- | --- |
| 200 | Success | GET routes |
| 202 | Job accepted | POST `/jobs` |
| 204 | Deleted with no body | DELETE `/jobs/:id` (F7.5) |
| 400 | Invalid request (bad URL, malformed JSON, empty body field) | POST `/jobs` |
| 401 | Missing or invalid credentials | E7, all routes |
| 404 | Unknown job, unknown route, result not ready, or non-owner job access (preserved) | GET routes, DELETE |
| 409 | Job still active or preview still live when deleting | DELETE `/jobs/:id` (F7.5) |
| 413 | Body too large | E4/E7 |
| 429 | Quota or rate limit | E7 |
| 500 | Unexpected internal failure | any |
| 503 | Sandbox unavailable, concurrency cap reached, or kill switch active | E7 |

Error body: `{"error": string}` always; an optional `code` may be added later for machine handling. Clients must ignore unknown fields.

## 6. Compatibility rules

- Additive only: new optional fields and new routes. No route renames, no removed fields, no changed meanings within a major API generation.
- The report carries its own `schemaVersion` (F1.2); the HTTP API itself is unversioned today and stays that way while the only consumers are in this repository. If an external consumer appears, add a versioned prefix rather than move existing routes.
- Deprecation: a route or field may be deprecated only with documentation here and one release of overlap.

## 7. Change schedule

| Change | Epic | Notes |
| --- | --- | --- |
| Command outcome model (`outcome` on `executedCommands`, SKIPPED / NOT_SUPPORTED phases, preview failure → `PARTIAL`) | F4.2 (implemented) | Migration from `status: succeeded/failed/skipped`; documented in §1.5 and `docs/report-schema.md` |
| Install/build validation (per-step timeouts, install-gated build, failure summaries, bounded output, root-only workspace commands) | F4.3 (implemented) | `STEP_TIMEOUT_MS`, `MAX_COMMAND_OUTPUT_BYTES`, 40-line/500-char log tail; documented in §1.5 |
| Setup RAM measurement model (`setupRam.measuredPeak` / `localEstimate` / `phases`, recorded method, limit-hit flags) | F4.4 (implemented) | Migrated from single `setupRam` estimate shown in §1.4; documented in §1.5 and `docs/report-schema.md` |
| Python ecosystem setup support (`projectType: "python"`, venv install, SKIPPED build, NOT_SUPPORTED runtime) | F4.6 (implemented) | Setup-only; runtime/preview and other ecosystems remain unsupported; documented in §1.5 |
| Runtime startup and logs (`runtime` object on `JobReport`: command, startup outcome, reason, duration, bounded logs) | F5.2 (implemented) | Additive field; separate startup result and runtime logs preserved; documented in §1.4–§1.5 and `docs/report-schema.md` |
| Listening port detection and accessibility (`runtime.accessibility`, `/proc/net` listener discovery, published-port only previews) | F5.3 (implemented) | Populates reserved slot; separate startup vs accessibility; documented in §1.5 and `docs/report-schema.md` |
| Runtime RAM and CPU measurement (`runtime.ram`, `runtime.cpu`, 1 s/2-sample window, current-memory peak, Docker CPU formula) | F5.4 (implemented) | Populates reserved slots; separate from setup RAM; documented in §1.5, `docs/report-schema.md` and `docs/ram-methodology.md` |
| Runtime shutdown and cleanup (`runtime.cleanup`, SIGTERM grace → SIGKILL → destroy, idempotent shutdown, expiry/failure cleanup records) | F5.5 (implemented) | Populates reserved slot; logs/metrics preserved on expiry; local dev lifecycle only; documented in §1.5 and `docs/report-schema.md` |
| Deterministic v1 report producer and `GET /jobs/:id/report` | F6.1 (implemented) | Partial report with deterministic sections; bounded repository file reader; execution/resources/issues/AI/UI migration in F6.2–F6.6; documented in `docs/report-schema.md` |
| Merge sandbox observations/resources/preview into v1 report; web report + MCP `get_job_result` use `/jobs/:id/report`; report retained after `EXPIRED` | F6.2 (implemented) | Completes the report migration; legacy `/result` stays DONE-only; issues/notes/AI remain F6.4–F6.6; documented in `docs/report-schema.md` |
| Deterministic issues and warnings (`issues[]`, confirmed vs untested, stable codes, evidence, 50-issue bound, issues UI) | F6.4 (implemented) | No AI-generated issues; documented in `docs/report-schema.md` |
| Evidence audit and provenance (`auditReportEvidence`, step/resource evidence, per-section evidence UI, schema 1.1.0) | F6.6 (implemented) | Evidence presence/bounds/safe paths enforced; documented in `docs/report-schema.md` |
| Optional evidence-grounded AI explanations (`aiExplanations[]`, `aiStatus`, host-side OpenAI-compatible `LlmClient`, grounding validation, graceful unavailable, dedicated AI UI section, schema 1.2.0) | F6.3 (implemented) | No repair loop, no raw prompts/responses stored, no AI rewriting of deterministic facts; documented in `docs/report-schema.md` |
| Developer notes (`developerNotes[]`: deterministic facts + validated labelled AI suggestions, Fact/Suggestion UI subheadings, bounded notes) | F6.5 (implemented) | Suggestions never executed; no repair loop; F6.3 grounding shared; documented in `docs/report-schema.md` |
| Secret redaction in logs and reports (`src/security/redaction.ts`, store/log/report/AI/API/MCP redaction, credential URL rejection, shared F6.3 rules) | F7.7 (implemented) | Pattern-based best-effort guard, not a general secret scanner; `.env` values still never read; documented in `docs/report-schema.md` |
| 400 on malformed JSON, 64 KB body cap, 413 | E4 (hardening) | Fixes audit P6 |
| `GET /status` | E2 | Landing page status |
| `GET /jobs/:id/events` | E2 | Live execution view |
| `GET /jobs/:id/report` (v1) | E6 | Report model migration |
| Report retained after `EXPIRED` | E6 | Fixes audit P5 |
| Persistent storage, 3-day retention, owner terminal DELETE (`204`/`409`), startup recovery, persisted ownership/kill switch (SQLite + memory fallback) | F7.5 (implemented) | Accepted D18 decisions implemented; SQLite single-process default; no cache/PostgreSQL/cancellation yet; documented in §3.4/§3.6 and `docs/architecture.md` |
| Auth, quotas, rate limits, ownership, admin kill switch (401/429/503, env-configured multi-key, drain mode, web key prompt, MCP Bearer) | F7.6 (implemented) | Accepted D11 decisions implemented; ownership/kill switch persisted by F7.5; keys env-only and quota counters reset on restart |
| Modal VM runtime provider + explicit provider selection (D23 accepted; VM runtime, registry image, encrypted preview tunnels, tagged cleanup, fake contract tests, gated live smoke) | F7.2 (implemented) | Local Docker remains development-only; no live account/live validation yet; preview boundary remains F7.8/F7.9; documented in §3.8 and `docs/architecture.md` |
| Network policy and restrictions (D12 accepted; TLS/443 baseline + validated extra-host env, Modal Outbound Policy default deny, policy log, destination/IP/reserved/DNS/redirect checks, Docker documented gap) | F7.3 (implemented) | Outbound enforcement is Modal-only; local Docker gap documented; TLS SNI domain-fronting caveat and live network tests pending F7.8/account; documented in §3.8 and `docs/architecture.md` |
| Configurable CPU, memory, step/sandbox time and repository-checkout limits (D24 accepted; hard CPU/memory/no-swap, env overrides, `LIMIT_REACHED`/`TIMED_OUT`/`repo_size_limit`, cleanup; gated Docker CPU/memory/time tests) | F7.4 (implemented) | Defaults adopted after owner declined variant prompts; provider disk quota unsupported/documented; local Docker no autonomous sandbox lifetime; live Modal limit tests skipped |
| Security boundary validation (threat model/spec §12 matrix, gated Docker security suite passed separately, gated Modal security suite skipped without account, no production claim) | F7.8 (harness/checklist implemented; production validation blocked) | D25 gate: production/untrusted-execution/F7.9 validation withheld until Modal live suite passes on a real account; documented in §3.10 and `docs/security-boundary-validation.md` |
| Secure hosted preview (D26 accepted; Modal Connect Tokens on default host, opt-in gate, owner-only ephemeral access URL, never persisted/logged, 25m default env 25–30, expiry/cleanup; local Docker loopback; unit/API tests) | F7.9 (implemented; production validation blocked) | Modal live token/expiry tests skipped (no account); bearer capability URL without app login/custom domain; no production preview claim until F7.8 Modal suite passes; documented in §3.11 |
| Public preview policy | E7 | Depends on D9/D14 decisions (provider-host Connect Token previews implemented behind gate; custom domain/auth deferred) |

## Out of scope

Implementing any endpoint, changing any response, authentication values, cancellation lifecycle semantics, and preview domain decisions.
