# Dry-runn

Dry-runn helps you understand a public GitHub repository before you spend time setting it up locally. You give it a repository URL. The intended service clones the default branch into a hosted, disposable sandbox, detects and tries the setup commands, and returns a report: what the repository is, what was attempted, and an estimate of the RAM a local setup needs.

The main product will be an MCP server that an agent can call from your existing tool. The website is a thin client of the same API and result model.

Interactive preview of web apps is planned as a second phase, after the report and the RAM estimate work reliably.

## Status

This project is in its first phase. By default it runs the selected repository in a local Docker container (development-only), installs and builds it, and returns the result with an estimate of the RAM a local setup needs. A Modal Sandboxes VM runtime provider can be selected explicitly (F7.2; live account not yet validated and not a production-isolation claim until F7.8). An MCP server exposes the same job API to an agent, and a web app started in the sandbox can be opened as a temporary preview. Runtime RAM and CPU are measured over a brief startup window after the application starts, separately from setup RAM.

| Area | State |
| --- | --- |
| TypeScript project, lint, typecheck, tests, build | Working |
| Job model: lifecycle, outcome and report types | Defined |
| Persistent job storage | Working: SQLite via Node 24 built-in `node:sqlite` (default `.dry-runn/jobs.sqlite`, `DRY_RUNN_DB_PATH` override) behind the `JobStore` interface; `DRY_RUNN_STORE=memory` keeps the non-persistent test/local fallback. Jobs, reports, AI results, ownership and kill-switch state survive restart; interrupted active jobs are marked failed and stale previews expire on startup; retention is 3 days after completion (`DRY_RUNN_REPORT_RETENTION_DAYS`); owners can `DELETE` finished jobs |
| Sandbox provider interface | Defined and implemented for Docker (development) and Modal Sandboxes VM runtime (F7.2, accepted D23); E2B Cloud remains the documented fallback |
| Sandbox execution | Default: one local Docker container per job, development-only and not a production isolation boundary. Explicit `DRY_RUNN_SANDBOX_PROVIDER=modal` selects Modal Sandboxes (`runtime: "vm"`) from a prebuilt registry image with an outbound TLS/443 allowlist; adapter, network policy and fake-client contract tests are implemented, but no live account is configured yet and gated live tests skip until credentials exist. No production-isolation claim until F7.8 — see [provider configuration](#sandbox-provider-configuration-f72), [network policy](#network-policy-f73) and [provider evaluation](docs/provider-evaluation.md) |
| Network policy | Working for Modal (F7.3): TLS/443 baseline allowlist (`github.com`, `*.github.com`, npm/Yarn registries, PyPI) plus validated `DRY_RUNN_NETWORK_EXTRA_HOSTS` for public mirrors, default deny, DNS filtering, private/link-local/metadata and IP-literal blocking, redirect handling; active policy is logged and violations fail the command. Local Docker development provider does not enforce egress (documented gap) |
| Resource and time limits | Working (F7.4): env-configurable CPU/memory hard limits (Docker includes no swap), clone/install/build step timeouts, Modal sandbox lifetime, and a repository checkout size guard; limit hits end `TIMED_OUT`/`LIMIT_REACHED` with issues/evidence and sandbox cleanup, and limit-hit RAM is not reported as reliable. No provider sandbox disk quota; local Docker has no autonomous sandbox wall-clock lifetime — see [resource and time limits](#resource-and-time-limits-f74) |
| Security boundary validation | F7.8 harness/checklist implemented; local Docker security checks passed separately (development-only); **Modal production checks skipped without an account — production boundary NOT validated, no production claim**. See [security boundary validation](docs/security-boundary-validation.md) |
| HTTP API | Working against the selected sandbox provider (Docker default; Modal configurable); `GET /status` reports sandbox availability and `GET /jobs/:id/events` streams status and logs |
| Website | Working against the API |
| Report model | Versioned v1 report at `GET /jobs/:id/report` merges deterministic repository findings with setup/runtime observations, resources and preview state; available after `DONE`/`EXPIRED` (including failed runs). Web report and MCP `get_job_result` consume it; legacy `/jobs/:id/result` remains DONE-only. Issues and warnings are derived deterministically with stable codes, confirmed vs unconfirmed states and evidence. Evidence references are audited across all sections and shown per section in the report UI. Optional AI explanations (schema 1.2.0) give a validated, evidence-grounded overview, architecture and failure/partial-run explanation with a dedicated AI section; disabled by default, and unavailable reasons are recorded without fabricated text. Developer notes combine deterministic evidence-backed facts (files to inspect, recorded commands, setup/environment/contribution guidance, unverified assumptions, validation outcome) with clearly labelled AI suggestions under `Suggestions (never executed)`; suggestions are never run automatically |
| Repository detection | Working for npm, Yarn, pnpm, static sites and Python |
| Python repositories | Setup only: installs from `requirements.txt` or `pyproject.toml` in a `.venv` inside the sandbox. No Python build step is attempted, and Python runtime/preview is not supported yet |
| Runtime startup | Working: launched in the sandbox after setup; startup outcome, duration, bounded runtime logs, detected listening port and a separate accessibility result (`accessible`, `not_accessible`, `not_exposed`, `not_attempted`) are reported; Docker previews stay loopback-only; Modal hosted previews are opt-in and use Connect Token access (§ F7.9) |
| Setup RAM estimate | Working from the measured container peak; measured peak and local estimate are reported separately. The margin is not calibrated against local machines yet — see [RAM estimation methodology](docs/ram-methodology.md) |
| Runtime RAM & CPU | Working: measured over a bounded 1 s / 2-sample startup window after startup (peak current memory; Docker CPU counters when available), separate from setup RAM, with limit flags and honest unavailable reasons. No local runtime requirement is estimated |
| MCP server | Working over stdio: `start_repo_preview`, `get_job_status`, `get_job_result` |
| Secret redaction | Working: shared best-effort patterns replace credentials in logs, errors, reports, evidence details, AI prompts/results, SSE and MCP outputs with `[redacted]`; credential-bearing repo URLs are rejected; `.env` values are never read. Not a general secret scanner — see [report schema redaction notes](docs/report-schema.md) |
| Authentication, quotas and kill switch | Working: Bearer API keys from `DRY_RUNN_API_KEYS` protect `/jobs*` with per-key ownership; defaults per key 2 concurrent jobs / 20 job starts/hour / 60 requests/min and global cap 5 concurrent jobs (env-configurable); web prompts for a key in tab session storage; MCP sends `DRY_RUNN_API_KEY`; admin token endpoint `/admin/kill-switch` blocks new jobs while active jobs drain |
| Preview | Docker: local only — static sites and apps listening on ports 3000, 4173, 5000, 5173, 8000, 8080, 8081 or 4321 reachable at `127.0.0.1`. Modal: hosted previews disabled by default; `DRY_RUNN_HOSTED_PREVIEW=1` enables per-preview Modal Connect Token URLs on the default HTTPS provider host, delivered only through the owner-authenticated API, never persisted/logged. Default 25-minute expiry (`DRY_RUNN_PREVIEW_LIFETIME_MINUTES` 25–30), marked untrusted; unlisted ports never published. Production preview validation still blocked (F7.8 live / D26) |
| Secure hosted preview access | Working behind opt-in gate (F7.9): owner-only tokenized URL via `GET /jobs/:id/preview-access` and authenticated job/report responses (ephemeral in memory); cross-job/unauth 404/401; expiry/cleanup consistent; Modal live token validation skipped without account — no production preview claim |
| Sign-in, quotas and rate limits | API-key Bearer auth, per-key quotas/rate limits, ownership and drain-mode admin kill switch are working (above); account sign-in UI, persistent key registry and hosted edge limits are not built |
| Benchmark and success-rate reporting | Not built |

No success rate is claimed: only a few repositories have been run while building the setup path.

## RAM estimate

Setup RAM is reported as two separate values: the measured peak memory observed in the sandbox and an estimated local requirement computed from it. Memory-limit hits are flagged and not presented as reliable peaks. The formula, measurement methods, constants, caveats and the (not yet executed) calibration plan are documented in the [RAM estimation methodology](docs/ram-methodology.md). The current constants are uncalibrated and no exact local RAM requirement is claimed.

## Run it locally

Requires Node 24 or newer and Docker Desktop running for the default local development provider. Modal mode requires a built/pushed sandbox image and Modal credentials instead (below).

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

Accepted D23 selects **Modal Sandboxes with the hardware-virtualized VM runtime** (`runtime: "vm"`) as the primary E7 provider behind `SandboxProvider`, with E2B Cloud as the documented fallback. F7.2 implements the Modal adapter and explicit provider selection; the local Docker provider remains the default for development and must never be described as production isolation. No Modal account is configured yet, so live pricing/quota/region claims are unverified and the gated live test skips without credentials. F7.3 enforces the Modal outbound TLS/443 allowlist with default deny, F7.4 enforces configurable CPU, memory, step/sandbox-time and repository-checkout limits, and F7.9 implements secure hosted preview access using Modal Connect Tokens behind the opt-in `DRY_RUNN_HOSTED_PREVIEW=1` gate (disabled by default; local Docker remains loopback-only). F7.8 provides the threat model/checklist and gated security suites, but **production validation is not passed**: no live Modal account exists, so Modal security/hosted-preview checks were skipped and local Docker results are development-only. No production-isolation claim, public untrusted execution or secure hosted production preview claim can be made until the live F7.8 validation passes (D25/D26). See [provider configuration](#sandbox-provider-configuration-f72), [network policy](#network-policy-f73), [resource and time limits](#resource-and-time-limits-f74), [security boundary validation](#security-boundary-validation-f78), the [provider evaluation](docs/provider-evaluation.md), [validation matrix](docs/security-boundary-validation.md) and accepted D12/D23/D24/D25/D26 in `docs/decisions.md`.

## Sandbox provider configuration (F7.2)

`DRY_RUNN_SANDBOX_PROVIDER` selects the sandbox provider:

- `docker` (default) — local development only, one Docker container per job. Previews are published on `127.0.0.1` only.
- `modal` — Modal Sandboxes VM runtime. Requires host-side credentials and a prebuilt image:

```sh
# Build and push the sandbox image from docker/sandbox.Dockerfile (e.g. GHCR or Docker Hub).
docker build -f docker/sandbox.Dockerfile -t ghcr.io/<owner>/dry-runn-sandbox:<tag> .
docker push ghcr.io/<owner>/dry-runn-sandbox:<tag>

# Run the server with the Modal provider. Keep credentials in the server environment only.
DRY_RUNN_SANDBOX_PROVIDER=modal MODAL_TOKEN_ID=... MODAL_TOKEN_SECRET=... DRY_RUNN_MODAL_IMAGE=ghcr.io/<owner>/dry-runn-sandbox:<tag> DRY_RUNN_API_KEYS='{"local":"replace-with-a-long-random-key"}' npm run dev
```

- Dependency: Modal mode uses the official Modal JavaScript SDK (`modal`) because Modal's API is authenticated gRPC with streaming exec; the SDK is loaded only when Modal mode is selected (local Docker mode does not load it).
- Required env: `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET` (Modal SDK authentication) and `DRY_RUNN_MODAL_IMAGE` (a registry reference; private-registry auth is not wired yet, so the image must be pullable by Modal). Optional `DRY_RUNN_MODAL_APP` overrides the app name (default `dry-runn-sandbox`).
- Region: the provider default region is used; no region is pinned or overridden. Endpoint: Modal's default API endpoint. `MODAL_TOKEN_ID`/`MODAL_TOKEN_SECRET` stay on the host service and are never logged, returned in reports or passed to repository code.
- Sandbox settings: `runtime: "vm"`, request+hard limits of 2 CPU cores and 4096 MiB, `/workspace` workdir, and a 60-minute sandbox lifetime by default; all configurable via the F7.4 limit env vars (see [Resource and time limits](#resource-and-time-limits-f74)). No host mounts, host filesystem paths, host env, Modal secrets, volumes, OIDC identity token or repository URL are passed into the sandbox.
- Network: Modal sandboxes are created with the F7.3 outbound TLS/443 allowlist and default deny (see [Network policy](#network-policy-f73)); optional `DRY_RUNN_NETWORK_EXTRA_HOSTS` adds validated public registry-mirror hosts.
- Ports/previews: no raw encrypted preview tunnels are attached. Hosted Modal previews are disabled unless `DRY_RUNN_HOSTED_PREVIEW=1`; when enabled, `exposePort` issues a per-preview Modal Connect Token only for published preview ports (3000, 4173, 5000, 5173, 8000, 8080, 8081, 4321) on the default HTTPS provider host, and the owner-only access URL is overlaid at API response time (see [Preview policy](#preview-policy)). When disabled, Modal previews report `not_exposed`. Docker previews remain loopback-only.
- Lifecycle/cleanup: sandboxes are tagged `dry-runn-managed=true`; startup `destroyAll` terminates tagged leftovers in the app. Destroy runs on success, failure, timeout and preview expiry; cleanup failures are surfaced (destroy rejects, runtime cleanup records `destroyed:false`, setup/non-runtime destroy failures appear in report errors/logs, and startup sweep failures are logged) rather than hidden. Stats read cgroup v2 files in the VM when present and otherwise report tracked sampled memory or unavailable values honestly.
- Live tests: fake-client contract/cleanup, network-policy, limit and Connect Token access tests run always; live Modal smoke, network and security/preview tests are gated and skipped unless all of `MODAL_LIVE_TEST=1`, `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET` and `DRY_RUNN_MODAL_IMAGE` are set. No Modal account or credentials are committed. Until a live workspace/spend cap exists and F7.8 validation passes, do not describe this as production isolation or a validated hosted preview.

## Network policy (F7.3)

When `DRY_RUNN_SANDBOX_PROVIDER=modal`, the sandbox is created with a Modal Outbound Policy before any repository command runs:

- **Allowed destinations:** TLS on port 443 only to `github.com`, `*.github.com`, `registry.npmjs.org`, `registry.yarnpkg.com`, `pypi.org` and `files.pythonhosted.org`. `*.github.com` matches subdomains, not bare other suffixes.
- **Registry mirrors:** set `DRY_RUNN_NETWORK_EXTRA_HOSTS` to comma-separated public hostnames (exact or leading `*.` wildcard), e.g. `mirror.example.com,*.cdn.example.net`. Entries are validated: at most 32; no IPs/CIDRs, private/reserved names, schemes, ports, paths, credentials, or bare `*`. Invalid config fails Modal startup. The env applies only to the Modal provider.
- **Default deny:** plain HTTP, SSH/git protocol, non-443 ports, unapproved hosts, IP literals (IPv4/IPv6), private/link-local/metadata ranges (including `169.254.169.254`) and unapproved DNS names are blocked. No IP/CIDR allow routes are configured.
- **Enforcement point and edge cases:** Modal applies the TLS SNI routes and final `any().block()` at the network boundary. Destination resolution is pinned to the approved domain, DNS lookups are filtered under the default-block policy, and redirects to unapproved destinations fail when the new connection is attempted. TLS is not decrypted (SNI-only routes), so Modal documents a residual TLS domain-fronting caveat and no Encrypted Client Hello support; this must be validated in F7.8.
- **Failure recording:** the active policy is written to job logs as `network policy: ...`; a blocked download/clone fails that command with its recorded exit code/stderr/outcome.
- **Preview ingress:** Modal uses no i6pn/private networking and no raw preview tunnels; when `DRY_RUNN_HOSTED_PREVIEW=1`, preview access is only via a per-preview Connect Token for a published port, and other jobs' outbound policy blocks reaching that token URL. Local Docker remains loopback-only. Production validation of this remains pending F7.8 live checks.
- **Local Docker limitation:** the local Docker development provider does not enforce outbound policy (bridge egress is unrestricted) and reports `enforced:false`; it is development-only and not a production network boundary.
- **Enforcement vs diagnostics:** runtime enforcement is Modal's Outbound Policy at the network boundary; the TypeScript destination matcher/checker is configuration and test diagnostics only, not an in-process firewall. Repositories fetching assets from other hosts (for example `raw.githubusercontent.com` or third-party CDNs) fail unless the owner adds those public hosts to `DRY_RUNN_NETWORK_EXTRA_HOSTS`.
- **Tests:** parser/matcher/destination tests run unconditionally; live Modal tests that prove GitHub access and block unapproved/metadata destinations are gated behind `MODAL_LIVE_TEST=1` with credentials and skip without an account.

## Resource and time limits (F7.4)

Defaults were adopted after the owner declined the limit-variant prompts (accepted D24). All values are env-configurable; invalid values fail startup naming only the env var. Server startup logs a non-secret limits summary.

| Setting | Default | Env |
| --- | --- | --- |
| CPU request + hard limit | 2 cores | `DRY_RUNN_LIMIT_CPU_CORES` (1–64) |
| Memory request + hard limit | 4096 MiB | `DRY_RUNN_LIMIT_MEMORY_MIB` (64–65536) |
| Clone timeout | 5 min | `DRY_RUNN_LIMIT_CLONE_SECONDS` |
| Install timeout | 10 min | `DRY_RUNN_LIMIT_INSTALL_SECONDS` |
| Build timeout | 10 min | `DRY_RUNN_LIMIT_BUILD_SECONDS` |
| Sandbox lifetime | 60 min | `DRY_RUNN_LIMIT_SANDBOX_SECONDS` (1–86400) |
| Repository checkout cap | 1024 MiB | `DRY_RUNN_LIMIT_REPO_CHECKOUT_MIB` |

- **Provider enforcement:** Modal creation passes CPU/memory request+hard limits and the sandbox lifetime; Docker creation passes `Memory`, `MemorySwap=Memory` (no swap) and `NanoCpus`. Step commands receive configured execution timeouts from the engine (`exit 124` → `TIMED_OUT`).
- **Repository checkout guard:** after the shallow clone and before install/build, `du -sk .` measures `/workspace` (including `.git`; dependencies/build output not yet included). Exceeding the cap fails with job outcome `LIMIT_REACHED`, records the reason in `errors[]`/logs, adds a `repo_size_limit` issue, skips install/build and destroys the sandbox.
- **Limit failures and cleanup:** memory-limit OOM (`exit 137`) → `LIMIT_REACHED`, `command_limit_hit` and limit-hit RAM marked unreliable; step timeout → `TIMED_OUT`; checkout cap → `repo_size_limit`. All limit-hit paths destroy the sandbox; cleanup failures appear in runtime cleanup records or report errors/logs.
- **Known gaps:** neither Modal's JS SDK nor portable Docker exposes a configurable sandbox build/install disk quota, so only the source checkout is capped (documented honestly). Local Docker has no autonomous sandbox wall-clock lifetime beyond step timeouts and the 25-minute preview expiry; Modal enforces the hard sandbox lifetime. Local-development defaults stay at 2 cores / 4096 MiB / 5-10-10 step caps (plus the new 1 GiB checkout guard).
- **Tests:** unit config/engine/issue tests run always; gated Docker tests verify CPU quota (`cpu.max`), memory hard limit (`memory.max`), OOM exit 137, timeout exit 124 and cleanup with 0 leftovers. Live Modal limit-hit validation remains gated/skipped until an account exists.

## Security boundary validation (F7.8)

F7.8 maps spec §12.1–§12.4 and the threat model to automated/manual checks in [docs/security-boundary-validation.md](docs/security-boundary-validation.md), updated with F7.9 preview-access checks. Current status (2026-12-27):

- **Production Modal boundary: NOT VALIDATED.** The gated Modal live/security suites are skipped because no Modal account/credentials/image exist; vendor claims and local Docker results are not substituted. Production execution/public preview claims are withheld (D25).
- **Local Docker (development-only, not production validation):** `tests/security/docker-security.integration.test.ts` passed **2/2** (host secret/mount checks, cross-job filesystem and preview isolation, failure cleanup); gated Docker limits/timeout/CPU/memory checks passed **13/14** with the network-dependent `is-odd` test skipped; 0 leftover containers.
- **Deterministic checks:** unit/API suites cover auth/ownership, quotas/kill switch, redaction, limits, network policy config, preview access gating/lifetime, owner-only Connect Token overlay (no persistence/logging), cross-job 404, expiry/cleanup; see the validation doc for the exact test mapping. Modal live preview-token reachability/isolation/expiry remains **skipped** without account.
- **How to run production validation:** set `MODAL_LIVE_TEST=1` plus `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET` and a pushed `DRY_RUNN_MODAL_IMAGE`, then run `tests/sandbox/modal.integration.test.ts` and `tests/security/modal-security.integration.test.ts`. Record actual pass/fail results and any skipped check; any failure keeps the boundary unvalidated.

## Preview policy

- **Local Docker (default):** previews are local only — each preview is published on `127.0.0.1` and nothing else, so it is not reachable from your network or the internet. No hosted token or custom domain is used.
- **Hosted Modal (F7.9, opt-in):** disabled by default. Set `DRY_RUNN_HOSTED_PREVIEW=1` to enable Modal Connect Token previews; invalid/other values fail startup. When enabled, `exposePort` issues a per-preview Modal Connect Token only for published preview ports on the default HTTPS provider host (no custom domain, no raw encrypted tunnel, no i6pn/private job networking). The safe base URL is stored; the tokenized access URL is kept only in process memory, overlaid into owner-authenticated `/jobs/:id`, `/result`, `/report`, SSE status and `GET /jobs/:id/preview-access` (`Cache-Control: no-store`). Other keys/unauthenticated requests receive 404/401. Tokens are never persisted in jobs/reports or logs and never passed into the sandbox/preview app.
- **Lifetime:** default **25 minutes**, env-configurable within **25–30** via `DRY_RUNN_PREVIEW_LIFETIME_MINUTES`; invalid values fail startup. Expiry sends `SIGTERM` (bounded 5 s grace, then `SIGKILL` if needed), destroys the sandbox, clears `preview` to `null`, preserves runtime logs/metrics and cleanup logs, moves the job to `EXPIRED` and makes `/preview-access` return 404 consistently with persisted jobs/restart recovery.
- **Labels/security:** one preview at a time per job; the page retains the **Untrusted preview** banner; the sandbox gets no credentials. A Connect Token URL is a bearer capability (anyone holding it can view that job's preview until expiry) with no app-level login/custom domain; no production hosted-preview claim until F7.8 Modal live validation passes (D25/D26).
- Leftover sandbox containers/instances from an interrupted run are removed at startup; startup reconciliation expires stale previews without advertising them live.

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
├── sandbox/   the sandbox provider interface, Docker provider, Modal provider (F7.2), selection and stub
└── server.ts  entry point
web/           the one-page website
tests/         unit tests
```

## Security note

The service runs code from repositories you have not chosen to install, so that code must be treated as untrusted. By default repository code runs in the local development Docker sandbox; explicitly selecting Modal (F7.2) sends it to a Modal VM-runtime sandbox from a prebuilt image with the F7.3 outbound TLS/443 allowlist and F7.4 configurable CPU/memory/time/checkout limits. Neither is yet a validated production isolation boundary: F7.8 production boundary validation remains blocked, F7.9 hosted previews are implemented behind an opt-in development gate but remain unvalidated live, the local Docker provider is development-only (no egress enforcement or autonomous sandbox wall-clock lifetime), provider sandbox disk quotas are unsupported, and no live Modal account has been verified; see [security boundary validation](docs/security-boundary-validation.md). Captured logs, errors and report/AI text pass through a shared best-effort redaction layer (`[redacted]`); `.env` values are never read, secret-like evidence paths are rejected, and submitted repository URLs containing credentials are refused. This is not a general secret scanner — see the redaction limits in `docs/report-schema.md`.
