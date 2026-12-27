# Architecture boundaries

**Feature:** F1.6 (issue #48), Parent epic: #35 E1
**Spec:** §11.1 (architecture principles), §11.2 (core components), §11.5 (remote sandbox), §13 (MCP), D22

The Core Analysis Engine owns the analysis workflow. The HTTP API and the MCP server are adapters; the web page is presentation. This document records the boundary and how the code enforces it.

## Layers

```text
web page            browser: submit, poll, render       (no analysis)
      | HTTP
HTTP API            src/api/app.ts: routes, validation  (no analysis)
      |
Core Analysis Engine src/engine/engine.ts: orchestration (no transport)
      |
jobs model/store    src/jobs/*: lifecycle, report, memory store
      |
               detect / sandbox / RAM / preview / report schema
               src/detect, src/sandbox, src/jobs/{ram,preview}, src/report
```

The MCP server (`src/mcp/`) is a second adapter. It calls the HTTP API over `fetch` (D22), so it reaches the same engine operations without a second copy of the workflow.

## Modules and ownership

| Module | Owns | Must not |
| --- | --- | --- |
| `src/engine/engine.ts` | `createAnalysisEngine`, `startJob`, `getJob`, URL validation, clone → detect → install → build → measure → preview → report orchestration | import HTTP, MCP or web code |
| `src/jobs/` | `Job`/`JobReport` model, lifecycle/outcome values, `JobStore` interface, in-memory and SQLite stores (F7.5), startup recovery/retention and preview policy, shared resource/time limits config (F7.4) | know about HTTP or MCP |
| `src/jobs/limits.ts` | env-validated CPU/memory/step-time/sandbox-lifetime/repository-checkout limits defaults and Docker option mapping (F7.4) | execute commands, read secrets or claim a provider disk quota exists |
| `src/detect/` | deterministic setup plan from repository files | call a sandbox or an API |
| `src/sandbox/` | provider interface, Docker development provider, Modal VM runtime provider and selection (F7.2), network policy baseline/parser/matcher and Modal outbound-policy construction (F7.3), stream decoding; Docker stays development-only | know about jobs, reports or transport |
| `src/sandbox/network-policy.ts` | baseline TLS/443 allowlist, validated `DRY_RUNN_NETWORK_EXTRA_HOSTS`, Modal Outbound Policy descriptor, destination checks for diagnostics/tests and the Docker gap description (F7.3) | intercept runtime traffic, allow HTTP/SSH/IP/CIDR egress, read secrets or claim to be a general firewall |
| `docs/provider-evaluation.md` | F7.1 provider evaluation, requirements matrix, recommendation and dated primary sources | claim live pricing/limits without account verification |
| `docs/security-boundary-validation.md` | F7.8 threat model, spec §12 requirement-to-check matrix, executed local/Docker results, skipped live checks, residual risks and production-validation gate; updated with F7.9 preview-access checks | claim production validation from skipped Modal checks or local Docker development results |
| `src/jobs/preview-config.ts` | F7.9 preview opt-in gate (`DRY_RUNN_HOSTED_PREVIEW`), 25–30 minute lifetime env parsing and preview-port gating | enable hosted previews without explicit opt-in or allow preview lifetime outside 25–30 minutes |
| `src/jobs/ram.ts`, `src/jobs/preview.ts` | measurement and preview policy | import adapters |
| `src/report/schema.ts` | versioned report contract (F1.2) and evidence audit (F6.6) | import anything |
| `src/engine/report/` | bounded sandbox file reader, deterministic `RepositoryReportV1` base (F6.1), read-time merge with job observations (F6.2), deterministic issue derivation (F6.4), deterministic developer-note facts (F6.5) and evidence population (F6.6) | import adapters, call the LLM, read secrets |
| `src/engine/ai/` | provider-neutral `LlmClient`, OpenAI-compatible HTTP client (F6.3), bounded prompt assembly, strict grounding/claim validation, developer-note suggestions (F6.5), graceful unavailable status | run sandbox commands, execute suggestions, mutate deterministic report facts, persist raw prompts/responses, send secrets or `.env` values |
| `src/security/redaction.ts` | shared best-effort secret redaction (`redactText`, `redactValue`, `[redacted]` marker) for logs, errors, store/report/AI data and API/MCP outputs (F7.7) | read `.env` values, perform network/auth, or claim to be a general secret scanner |
| `src/security/auth.ts`, `src/security/access-control.ts` | env API-key/admin-token parsing (hashed, timing-safe), Bearer authentication, rolling request/job limits, per-key/global concurrency, job ownership and drain-mode operator kill switch (F7.6); ownership/kill-switch state delegated to the job store for persistence (F7.5) | import HTTP/web/MCP, persist API key secrets or expose secret values |
| `src/api/app.ts` | routing, body parsing, status codes, static files | orchestrate or analyse |
| `src/mcp/` | tool definitions, API client | analyse repositories, run sandboxes, or read engine internals |
| `web/` | presentation | contain server logic |

## Data flow for one run

```text
POST /jobs {repoUrl}
  api: parse body
  engine.startJob(repoUrl)
    parseGitHubRepoUrl          reject non-GitHub or unsafe characters
    store.create                QUEUED job
    runJob (background)
      provider.create           one container per job
      git clone --depth 1       CLONING
      git rev-parse             branch + commit SHA
      list files + package.json
      detectSetup               DETECTING
      deterministic v1 report   bounded file read + E3 analyses -> store reportV1 (F6.1)
      install / build commands  INSTALLING, BUILDING (exit codes and statuses recorded)
      sample memory             setup RAM estimate
      openPreview               RUNNING (ports probed; sandbox kept for the preview lifetime)
      finish                    destroy sandbox (unless a preview is live); derive deterministic facts; if LLM configured, generate + validate overview/architecture/failure explanations (F6.3) and developer-note suggestions (F6.5) on the host; DONE + outcome
```

Retrieval is read-only: `GET /jobs/:id`, `GET /jobs/:id/result` and `GET /jobs/:id/report` all go through the engine, which delegates to the store. `/jobs/:id/report` (F6.2) merges the stored deterministic base with the current legacy `JobReport` at read time, so `DONE`/`EXPIRED` reports (including preview expiry cleanup) reflect current observations, and derives deterministic issues/warnings with confirmed vs untested states (F6.4); every Reported field, step, measurement, issue and note carries bounded, repo-relative evidence or an explicit unavailable/inferred note, checked by `auditReportEvidence` (F6.6). The web report screen exposes per-section evidence disclosures and MCP `get_job_result` reads the same report. `/result` remains the legacy `JobReport` and is DONE-only. F7.7 centralises secret redaction in `src/security/redaction.ts`: captured logs and errors are redacted before store persistence (`boundedLogTail`, `appendLog`, `update`), deterministic/merged report strings and evidence details are deep-redacted, AI prompts/results use the same rules before provider egress/storage, and API/MCP outputs and error messages redact defensively. Submitted repository URLs with credentials are rejected; `.env` values are never read; secret-like evidence paths stay rejected. F7.6 adds `src/security/auth.ts` + `access-control.ts`: `/jobs*` requires Bearer API keys configured via `DRY_RUNN_API_KEYS` (hashed in memory), jobs are owner-scoped, rolling per-key request/job quotas and per-key/global concurrent caps apply, and a separate admin token controls the drain-mode kill switch (`/admin/kill-switch`); static assets, `/health` and `/status` remain public. F7.5 puts job storage behind the `JobStore` interface with a SQLite implementation (`src/jobs/sqlite-store.ts`, built-in `node:sqlite`) as the server default and `InMemoryJobStore` for tests/`DRY_RUNN_STORE=memory`; jobs, legacy/v1 reports, AI results, completion time, ownership and kill-switch state persist across restarts, startup reconciliation marks interrupted active jobs failed and expires stale previews with cleanup records, retention purges terminal jobs 3 days after `DONE`, and the owner can `DELETE /jobs/:id` for finished jobs. Server startup runs the leftover-sandbox sweep before reconciliation so no stale live preview is advertised. F6.3 runs optional AI explanations once at finish, host-side, on the provisional merged report; F6.5 runs one bounded `notes` call for developer-note suggestions with the same grounding validation (transport failure skips suggestions). Only validated explanation/suggestion text and report evidence references are stored in the job store's AI result, not prompts or raw responses. `GET /report` merges that stored AI result with deterministic developer-note facts (or its unavailable status/reason) at read time; suggestions are never executed. The sandbox has no credentials or route to the LLM provider, and the deterministic base/report modules never call the LLM.

## Hosted sandbox direction and providers (F7.1/F7.2, accepted D23)

The local Docker provider remains **development-only** and is not a production isolation boundary. F7.1 evaluated Modal Sandboxes, E2B Cloud, Fly.io Machines and AWS Fargate against spec §11.5 and §12.1–§12.4; the full matrix and primary sources are in [`docs/provider-evaluation.md`](./provider-evaluation.md).

Accepted [D23](./decisions.md) selects **Modal Sandboxes with the hardware-virtualized VM runtime** (`runtime: "vm"`) behind the existing `SandboxProvider` interface, with **E2B Cloud** as the documented fallback if live account validation rules Modal out. Fly Machines and AWS Fargate were rejected for the E7 MVP because they require us to build egress firewalling/proxying, preview auth/routing, cleanup and resource guardrails; they may be revisited for a later self-managed/enterprise path.

F7.1 was the evaluation only; D23 is now accepted and F7.2 implements the provider selection and Modal adapter. `DRY_RUNN_SANDBOX_PROVIDER` selects `docker` (default, local development only) or `modal`. Modal mode requires host-env `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET` and a prebuilt registry image reference in `DRY_RUNN_MODAL_IMAGE`; `DRY_RUNN_MODAL_APP` optionally overrides the app name (default `dry-runn-sandbox`). No region is pinned or overridden — Modal's default region is used. The provider creates a `runtime: "vm"` sandbox with CPU/memory request+limit pairs (F7.4 configurable defaults: 2 cores / 4096 MiB), a bounded lifetime (F7.4 configurable default: 60 minutes), `/workspace` workdir, and a `dry-runn-managed=true` tag. F7.9 supersedes raw encrypted preview tunnels with Modal Connect Tokens: no `encryptedPorts` are created; `exposePort` issues a per-preview Connect Token only for enabled published ports, returns a safe base URL plus a tokenized access URL, and stores the token only in process memory for owner-only API/SSE overlay and `GET /jobs/:id/preview-access`; hosted Modal previews are off unless `DRY_RUNN_HOSTED_PREVIEW=1`, and local Docker previews stay loopback-only. Preview lifetime defaults to 25 minutes and is env-configurable within 25–30 minutes; expiry stops the runtime, destroys the sandbox and keeps cleanup logs. It passes no host credentials, secrets, env vars, volumes, host mounts, OIDC identity token or repository URL into the sandbox, and no host environment is inherited. Commands run through the SDK with bounded output (256 KiB) and timeout mapping to exit 124; stats read cgroup v2 files inside the VM (falling back to tracked sampled current memory or honest unavailable values). Sandboxes terminate on success, failure, timeout and preview expiry; readiness failures terminate the new sandbox, cleanup failures are surfaced (setup/non-runtime destroy failures append redacted `errors[]` and log lines; runtime cleanup records carry `destroyed:false` with the reason; startup sweep failures are logged without credentials), and startup `destroyAll` terminates tagged leftovers. The adapter is implemented and fake-client tested, but no live Modal account exists yet, so the live gated test is skipped until credentials/image exist. F7.4 implements configurable resource/time limits (accepted D24, defaults adopted after owner declined variant prompts): 2 CPU cores, 4096 MiB memory, 5m/10m/10m clone/install/build step timeouts, 60m Modal sandbox lifetime, and a 1024 MiB repository checkout guard; all env-overridable. Modal receives CPU/memory request+hard limits and lifetime at creation; Docker receives `Memory`, `MemorySwap=Memory` (no swap) and `NanoCpus`; step timeouts flow from engine `exec`; checkout size is checked with `du -sk .` after clone and before install/build, with oversized repositories ending `LIMIT_REACHED` and a `repo_size_limit` issue. OOM (exit 137), timeout (exit 124), and repo-limit paths destroy the sandbox and surface cleanup failures; existing RAM limit flags keep limit-hit measurements unreliable. Neither provider exposes a configurable sandbox disk quota (documented gap), and local Docker has no autonomous sandbox wall-clock lifetime beyond step and preview expiry. F7.3 implements the network policy: the Modal provider passes an Outbound Policy at sandbox creation (before any repository command) with a TLS SNI allowlist of `github.com`, `*.github.com`, `registry.npmjs.org`, `registry.yarnpkg.com`, `pypi.org` and `files.pythonhosted.org`, validated extra public hosts from `DRY_RUNN_NETWORK_EXTRA_HOSTS`, and a final `any().block()` route; no HTTP/SSH/IP/CIDR routes are configured, TLS is not decrypted, and default-block filters DNS/private/link-local/metadata/IP-literal destinations. The active policy is written to job logs as `network policy: ...`; denied traffic fails the command with its stderr/outcome and the policy summary logged. The local Docker provider explicitly reports `enforced: false` and keeps bridge egress unrestricted as a documented development-only gap. F7.6 env-key auth/quotas/kill switch and F7.7 shared redaction are implemented; F7.8 still has to validate the security boundary before F7.9 enables hosted previews. Provider credentials stay host-side, and no repository code may receive them. No production-isolation claim is made yet.

## Enforcement

`tests/engine/boundaries.test.ts` fails if:

- any file in `src/engine` imports `../api/`, `../mcp/`, `web/`, `node:http`, `express` or `hono`;
- any file in `src/mcp` imports the engine, detection, sandbox, RAM/preview or store implementation;
- any file in `src/api` imports detection, sandbox or RAM/preview;
- any file in `src/report` has imports at all (the schema must stay standalone);
- any file under `web/` imports something that is not a `node:` builtin.

These are static import checks, so a violation fails the suite rather than being caught in review.

## What F1.6 changed

- Orchestration moved from `src/api/jobs.ts` to `src/engine/engine.ts` unchanged in behaviour; the old module no longer exists.
- `createAnalysisEngine` exposes `startJob(repoUrl)` and `getJob(id)`.
- `createApp` now takes `{ engine }` instead of a store and provider.
- `src/server.ts` builds the engine from the store and provider.
- The test helpers and the URL-parsing test import from the engine module.
- Existing routes, payloads, lifecycle values, report fields and outcomes are unchanged; every previous API test still passes.

## Rules for later Epics

- New analysis capabilities (E3, E5, E6) are added inside the engine and its helper modules, never in `src/api` or `src/mcp`.
- New endpoints (E2, E6, E7) are thin handlers over engine or store calls.
- MCP tools keep calling the API; if a future decision moves MCP in-process, it must still call the same engine methods.
- The web app keeps consuming the API; it never imports server modules.
- The report contract stays in `src/report/schema.ts` and must not be forked per adapter.
- AI remains an optional, read-only, evidence-grounded explanation and suggestion layer in `src/engine/ai/`: it never rewrites deterministic facts, commands, env var names, measurements or verified status; credentials stay host-side; validation failures degrade to the deterministic report with `aiStatus` unavailable; developer-note suggestions are labelled `suggestion` and never executed automatically.

## Known limitations

- The engine is still a single file; E3/E5/E6 may split it into inspection, execution and reporting modules behind the same entry point.
- The MCP adapter depends on the HTTP API being reachable; that is deliberate for process isolation (D22) and is why it takes a base URL.
- Job state persists in SQLite by default (F7.5) with an in-memory fallback; SQLite is single-process/single-host and does not support multi-instance hosting (future PostgreSQL adapter follows the Store interface). Startup recovery marks interrupted jobs failed and expires previews; it does not resume in-flight work.
- Per-step timeouts (5/10/10 min) and the 256 KiB per-command output cap are uncalibrated development constants (F4.3); they are not production-validated limits.
- F7.8 adds the threat-model/checklist and gated security suites, and F7.9 adds secure preview access behind an opt-in gate, but **production security validation is NOT passed**: the gated Modal security/live and hosted-preview checks are skipped without an account/credentials/image, and local Docker checks are development-only evidence. Production claims and hosted preview validation remain blocked (D25/D26); see [`docs/security-boundary-validation.md`](./security-boundary-validation.md) for the requirement matrix, executed results and residual risks. Connect-token access URLs are bearer capabilities visible to the URL holder until expiry; no custom domain or preview login is implemented.
- F7.2–F7.4 add the Modal VM runtime provider, provider selection, Outbound Policy allowlist and configurable resource/time limits, but no live account has been validated: live smoke/cleanup/network tests skip without `MODAL_LIVE_TEST=1` and credentials, pricing/quotas/regions and live Modal OOM/lifetime behaviour are unverified. Local Docker remains development-only, does not enforce outbound policy (bridge egress unrestricted), and has no autonomous sandbox wall-clock lifetime beyond step timeouts and preview expiry; neither provider is claimed as a validated production isolation boundary until F7.8. Sandbox disk quotas are unsupported by the Modal JS SDK and portable Docker; only the application-level repository checkout guard is enforced (dependency/build disk is not capped). The registry image must be built/pushed externally; private-registry auth, custom domains and hosted preview remain open (F7.9). TLS SNI routes do not decrypt traffic, so the provider's documented TLS domain-fronting caveat remains for F7.8; DNS filtering, private/reserved IP blocking and redirect handling rely on Modal's Outbound Policy semantics and are live-unverified.
- Redaction is pattern-based and best-effort (F7.7): unknown high-entropy secrets without a recognizable key/prefix/URL form, standalone `Basic` prose credentials and split multiline PEM lines are not guaranteed; see `docs/report-schema.md`.
- F7.5 persistence limits: retention is 3 days after completion; SQLite is single-process (WAL) and not a multi-instance database; deletion is owner-only for finished jobs (active jobs return 409, no cancellation); commit-SHA caching and PostgreSQL remain future work. Startup reconciliation cannot recover in-flight work: interrupted active jobs become failed and preview-active jobs become expired without a live preview.
- F7.6 auth/quotas limits: API keys and admin token load from env at startup (rotation needs restart); job ownership and kill-switch state persist via F7.5, but rolling rate/job-quota counters reset on restart; the kill switch is drain-mode (does not forcibly terminate active sandboxes). There is no self-service key issuance or persistent key registry yet; public `/health` and `/status` are unauthenticated and need edge controls in hosted deployments.

## Out of scope in F1.6

New analysis capabilities, new endpoints, persistence, hosted sandbox work, and any change to the report model.
