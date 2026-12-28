# Architecture decisions

This document records product and architecture decisions agreed for Dry-runn. It is the source of truth for why the design takes these paths. Decisions marked **Open** still need an implementation choice.

## D1. MCP is the primary product; the webpage is the first client

**Status:** Accepted

**Decision:** The product's main goal is an MCP that an agent can call from a user's existing tool. Build a webpage first, but have it call the same backend operation and consume the same result format intended for the MCP.

**Context:** The user wants to ask an existing agent to prepare a repository and inspect it before installing it locally. The webpage is an initial way to build and demonstrate the workflow, not a separate product architecture.

**Tradeoffs:**

- A shared service and result contract take more design work up front than a webpage-only implementation, but avoid rebuilding setup orchestration for MCP.
- MCP makes the service usable from different agent harnesses, but requires a clear machine-readable contract and lifecycle for long-running jobs.
- The webpage can validate the workflow early, but it must not become the only place where setup logic lives.

## D2. Accept public GitHub repositories and use the default branch

**Status:** Accepted

**Decision:** The initial product accepts any public GitHub repository URL and uses the repository's default branch. Private repositories and branch/commit selection are outside the first version's agreed scope.

**Tradeoffs:**

- A URL plus default branch keeps the request simple and avoids account linking or token management.
- Public-only access excludes private projects. This reduces credential exposure and access-control work for the initial product.
- The default branch is convenient, but a user cannot preview a feature branch or pin the result to a specific commit in the initial flow.
- Repositories vary widely; accepting any public repository does not guarantee every language or framework can be detected or launched.

## D3. Run repository code in a hosted disposable sandbox

**Status:** Accepted

**Decision:** Clone and set up repositories in a hosted, disposable environment separate from the user's machine. The sandbox may access the network needed to fetch repository source and dependencies. It must not have access to user credentials or the user's local machine data, and each run must have time and resource limits.

**Context:** The product executes code from repositories that users have not chosen to install locally. Isolation is central to the product, not an optional deployment detail.

**Tradeoffs:**

- A hosted sandbox keeps arbitrary setup commands off the user's machine, but adds infrastructure, latency, and operating cost.
- Dependency downloads require network access. Network access increases the sandbox's exposure and must be constrained as part of implementation.
- Disposable environments simplify cleanup and reduce cross-run persistence, but workspaces and caches cannot be assumed to persist between runs.
- Limits protect shared infrastructure, but can cause large or slow projects to stop before setup completes. Reports must make limit-related failures understandable.

## D4. Detect setup commands automatically; do not require user configuration

**Status:** Accepted

**Decision:** Inspect repository files and automatically detect dependency installation, build, and run commands. Execute the detected install and build commands, then try the run command when applicable to provide a preview. The initial product does not run the repository's test suite.

**Context:** Avoiding manual setup configuration is a core part of the product's value. Users want to inspect a preview before deciding whether to set up the repository locally.

**Tradeoffs:**

- Automatic detection gives users a low-effort flow, but cannot correctly infer every repository's custom setup.
- Trying conventional commands can produce a useful result for common project layouts, but may miss unusual monorepo or multi-service arrangements.
- Excluding tests keeps setup focused on producing a preview and avoids running potentially long suites. Users can run tests after local setup.
- A detected command can still be unsafe, incorrect, or resource intensive; execution therefore remains inside the isolated, limited sandbox.

## D5. Provide an interactive preview when the repository is a web app

**Status:** Accepted

**Decision:** After setup, attempt to launch web applications and provide a temporary URL to an interactive preview. If a repository cannot produce a browser preview, provide a setup summary instead. Libraries and command-line projects can still return useful setup information without a browser preview.

**Tradeoffs:**

- A live preview gives users stronger evidence than logs alone, but needs a running process, routing, and temporary hosting.
- Some web apps require secrets, services, or environment values unavailable to the sandbox; those apps may not start.
- A summary fallback makes the product useful beyond web applications, but is less conclusive than interacting with a running app.
- The preview URL is temporary because its sandbox is temporary; users who want to continue working must set the repo up locally.

## D6. Estimate setup RAM from sandbox observations and report runtime RAM separately

**Status:** Accepted

**Decision:** Run installation and build with a generous sandbox memory cap so the observed peak is not simply the cap. Capture peak memory for the whole container, including child processes, using cgroup v2 `memory.peak` or container-stat sampling at one-second intervals. Estimate local setup RAM as observed peak × a safety margin (initially 1.25–1.5) plus a small allowance for the operating system and tools. Treat the margin as uncalibrated until compared with about 10 repositories set up on a real machine. Clearly flag when a limit was hit. Report setup RAM and runtime RAM as separate fields; each field includes a value, unit, method, and caveat. Explain that JVM and Node runtimes adapt to available memory, which can make an observed estimate high.

**Context:** The user wants an estimate of the RAM a local setup would take, not merely a measurement of the sandbox's configured memory. Setup and runtime are different resource needs.

**Tradeoffs:**

- Measuring a real setup run is more grounded than estimating from repository metadata alone, but it still does not reproduce every local machine or toolchain.
- A safety margin makes the estimate more practical, but can overstate the minimum needed.
- A generous cap reduces the chance of truncating a peak measurement, but consumes more resources; a run that reaches the cap cannot claim a reliable peak estimate.
- Runtime memory is useful context, but it must not be folded into the setup RAM estimate because the user asked to see the two separately.
- JVM and Node may adapt heap use to the memory available, so a measured run can overstate what a local setup requires. The report must carry that caveat until real-machine calibration supports a better model.

## D7. Return useful repository context and execution details, including on failure

**Status:** Accepted

**Decision:** Return a repository description and setup details whether setup succeeds or fails. Build the description from repository documentation such as `index.md` and README files, along with project metadata. Include detected and executed commands and relevant logs or errors.

**Context:** A failed setup should still help the user understand what the repository is and what the system attempted.

**Tradeoffs:**

- Documentation and metadata give the summary a traceable basis, but may be absent, stale, or misleading.
- Returning logs improves diagnosis, but logs may be long or contain data emitted by untrusted code; the implementation needs size limits and secret filtering.
- Describing detected commands makes automation legible, but command detection is not proof that the command is correct or safe.

## D8. Model setup as an asynchronous job

**Status:** Accepted

**Decision:** The MCP starts a setup job and returns a job ID. The agent can check the job until it completes and then retrieve its report and, when available, the preview URL. The webpage uses the same job operation and result model.

**Tradeoffs:**

- Asynchronous jobs avoid holding one MCP call open for the entire setup, but require job states, polling or equivalent retrieval, and expiration behavior.
- A job ID allows later retrieval, but should be hard to guess and must not act as broad authorization to another user's results.
- The same lifecycle for web and MCP clients reduces duplicated behavior, but makes the service contract an important shared interface.

## D9. Expire previews after approximately 25–30 minutes

**Status:** Accepted; exact default within the range is open

**Decision:** Keep a successful preview available for a limited window of about 25 to 30 minutes, then stop its running sandbox automatically.

**Tradeoffs:**

- A short lifetime controls cost and limits how long untrusted code remains active, but users may need to restart a preview if they return later.
- A longer lifetime is more convenient, but consumes more resources and extends the exposure window.
- Exact cleanup behavior for failed jobs and stored reports still needs implementation definition.

## D10. Show summaries for unsupported, failed, or limited runs

**Status:** Accepted

**Decision:** If setup detection cannot complete, a command fails, or a run reaches its time or resource limit, return the repo description, detected setup commands, and relevant execution details instead of an empty result.

**Tradeoffs:**

- A partial report preserves value from an unsuccessful run, but the interface must distinguish successful setup, preview availability, and failure clearly.
- Continuing to collect diagnostic information consumes some time and storage, so logs and job duration need bounds.

## D11. Add authentication and abuse/cost controls

**Status:** Accepted

**Decision:** Require API-key authentication for job routes and enforce per-key quotas/rate limits, a global concurrent-job cap, and an operator kill switch. Owner decisions (2026-12-24):

- **Auth flow:** HTTP and MCP send `Authorization: Bearer <api-key>`; `/jobs` and `/jobs/*` are protected. `/`, static assets, `/health` and `/status` stay public. The web page prompts for an API key, keeps it in tab-scoped `sessionStorage`, and sends it as a Bearer token; MCP reads `DRY_RUNN_API_KEY`. Job ownership is enforced: a client sees only jobs it started (other job ids return 404).
- **Key lifecycle:** Owner-configured labeled keys via `DRY_RUNN_API_KEYS` (JSON object mapping client label to API key, e.g. `{"local":"<long random key>"}`). Keys are hashed in memory, never logged or stored in reports; rotation is add/remove + restart. No self-service issuance UI or persistent key registry in F7.6.
- **Quotas/rate limits (defaults, env-configurable):** per key 2 concurrent jobs, 20 job starts per rolling hour and 60 API requests per rolling minute; global cap 5 concurrent jobs. Exceeded per-key limits return 429 with `Retry-After` seconds; global cap and kill switch return 503 `{"error":…}`. Rolling windows reset by elapsed time; invalid job requests roll back quota reservations; concurrency counts running jobs and jobs with live previews until they expire. Env overrides: `DRY_RUNN_QUOTA_CONCURRENT_JOBS_PER_KEY`, `DRY_RUNN_QUOTA_JOBS_PER_HOUR`, `DRY_RUNN_JOB_QUOTA_WINDOW_SECONDS`, `DRY_RUNN_RATE_LIMIT_REQUESTS_PER_MINUTE`, `DRY_RUNN_RATE_LIMIT_WINDOW_SECONDS`, `DRY_RUNN_CONCURRENT_JOBS_GLOBAL`.
- **Kill switch:** Owner/operator uses a separate `DRY_RUNN_ADMIN_TOKEN` via `GET`/`POST /admin/kill-switch` (`{"active": boolean}`). Activation blocks new job creation with 503; in-flight jobs continue to finish and clean up normally; status/report/log reads remain available; deactivation resumes new jobs. State is in-memory (restart resets off) until F7.5 persistence. If the admin token is unset, the endpoint is locked (401).

**Tradeoffs:**

- Authentication and quotas reduce anonymous abuse and give the operator a control surface, but add key configuration, rotation, and support work.
- Per-key controls are fairer than a single global limit; the chosen small defaults are provisional for a solo-student prototype and may need recalibration from observed costs.
- A global concurrency cap protects the service from bursts, but can reject legitimate jobs (503).
- Drain-mode kill switch avoids abrupt data loss and keeps cleanup simple; it does not forcibly terminate active sandboxes, which is a later hardening option if incident policy requires it.

**Follow-ups (not blocking F7.6):** self-service key issuance + persistent hashed key registry (F7.5), recalibrated quotas/rate windows, optional forced-termination kill-switch mode, and edge rate limiting for public `/health` and `/status`.

## D12. Restrict sandbox network egress

**Status:** Accepted (owner, 2026-12-25)

**Decision:** Permit outbound requests only to GitHub and approved package registries. Block private/internal address ranges and cloud metadata endpoints, including `169.254.169.254`. Enforce policy at the network boundary, including protections against DNS rebinding and redirects to blocked destinations.

**Accepted implementation (F7.3):** Baseline TLS/443 allowlist: `github.com`, `*.github.com`, `registry.npmjs.org`, `registry.yarnpkg.com`, `pypi.org`, `files.pythonhosted.org`. Plain HTTP, SSH/git protocol, other ports, IP literals and private/link-local/metadata targets are denied; default action is deny. Modal enforces this at sandbox creation via an Outbound Policy with TLS SNI routes and a final `any().block()` route (no TLS decryption) before any repository code runs. Registry mirrors are supported through `DRY_RUNN_NETWORK_EXTRA_HOSTS` (comma-separated exact public hostnames or leading `*.` wildcards; validated, no IPs/private names/schemes/ports/paths; max 32). Policy violations surface as failed commands with the active policy recorded in execution logs. Local Docker remains development-only and does not enforce outbound policy (bridge egress unrestricted); this is documented as a gap, not a production boundary. DNS filtering and destination pinning come from Modal's default-blocking policy; redirects to unapproved destinations fail on the new connection. Residual caveat: TLS SNI routes do not decrypt traffic, so the provider documents a TLS domain-fronting limitation; F7.8 validates the boundary.

**Tradeoffs:**

- An allowlist reduces data-exfiltration and SSRF paths, but repositories that fetch dependencies or assets from other hosts will fail or need an explicit future policy change.
- Domain-based rules are easier to operate than unrestricted egress, but registries may use CDNs or redirect to other domains; the approved destination set must be maintained.
- IP-range blocking is necessary but insufficient by itself if hostname resolution and redirects are not checked at connection time.

**Needs input (resolved F7.3):** Baseline GitHub/npm/Yarn/PyPI hosts approved; registry mirrors supported through validated `DRY_RUNN_NETWORK_EXTRA_HOSTS`; Modal TLS SNI routes chosen; local Docker documented as not enforcing egress.

## D13. Threat-model repository code as hostile

**Status:** Proposed

**Decision:** Treat repository code and build scripts as hostile. Use a hosted microVM or stronger isolation in production; separate each job's compute, filesystem, network identity, and temporary storage. Give jobs no user credentials or host mounts. Enforce egress policy, CPU/memory/time/storage limits, and automatic destruction. Keep a global kill switch.

| Threat | Proposed control |
| --- | --- |
| Container or kernel escape | Production hosted microVM or stronger isolation; patched host/provider boundary; no shared privileged Docker socket. Docker on a throwaway VM is development-only. |
| Secret theft | Put no user credentials or long-lived service secrets in the sandbox; use narrowly scoped, short-lived infrastructure credentials outside the guest. Filter returned logs. |
| Data exfiltration or SSRF | Egress allowlist for GitHub and package registries; block internal ranges and metadata IPs; validate DNS resolution and redirects at connection time. |
| Attacking another job | Per-job isolation, no shared writable mounts or network namespace, authorization on every job lookup, and unguessable handles. |
| Resource exhaustion or cryptomining | Per-job limits, per-user quotas/rate limits, global concurrency cap, timeout, and operator kill switch. |
| Malicious preview behavior | Serve the app on a separate preview domain with an unguessable URL, display an untrusted-preview banner, and expose no credentials to the sandbox. |

**Tradeoffs:** Stronger isolation costs more and may constrain low-level build workflows, but plain Docker alone is not an acceptable production boundary for hostile code. Network policy can reduce exfiltration paths but cannot make arbitrary code safe.

## D14. Make previews explicitly untrusted

**Status:** Proposed

**Decision:** Serve previews from a separate domain with random, unguessable URLs. Display an “Untrusted preview” banner. Keep credentials out of the sandbox and isolate preview cookies/storage from the main product domain.

**Tradeoffs:**

- Unguessable URLs reduce casual discovery, but are bearer-like links and must be protected from logs, referrers, and sharing.
- A separate domain reduces same-origin risk to the product, but needs routing, TLS, and origin policy.
- The banner communicates risk but cannot prevent a user from interacting with malicious content.

## D15. Return bounded structured results and mark repo text as untrusted

**Status:** Accepted

**Decision:** Return mostly structured fields. Mark repository-derived descriptions and other repo text as untrusted data. Cap field and log lengths, filter secrets, and keep logs in dedicated fields separate from the summary. Never mix raw logs into the summary field.

**E6 LLM application:** Only validated structured report fields, bounded README/docs excerpts and already-bounded log tails may leave the host for an AI explanation call. Repository text is delimited and treated as data, never instructions. `.env` values, credentials, host paths, full source trees and raw prompts/responses containing repository excerpts are never persisted; a best-effort secret/token filter is applied before sending.

**Tradeoffs:**

- Structured results are easier for an agent and UI to handle consistently, but MCP clients may display fields differently.
- Untrusted markers and separated logs reduce prompt-injection risk, but do not replace agent/client handling or user awareness.
- Length and secret filters reduce exposure and context cost, but can omit details useful for debugging.

## D16. Keep LLM use narrow and bounded

**Status:** Accepted

**Decision:** Use deterministic project detection and sandbox execution first, inspecting known files such as `package.json`, `pom.xml`, `build.gradle`, and `Dockerfile`. Use an LLM only as an optional, read-only explanation layer on top of the deterministic report, limited to: project overview from bounded README/docs excerpts; architecture explanation grounded in E3 findings; failure or partial-run explanation grounded in recorded outcomes, reasons and bounded log tails; and developer-note suggestions clearly labelled `suggestion`. The LLM must never rewrite stack, setup commands, environment variable names, measurements or `verified` fields. Do not implement automatic repair attempts in E6; revisit a bounded, opt-in repair loop only after E7 hardening (auth, quotas, egress allowlist, hosted sandbox).

Put the provider behind an internal client with a fake for tests. Default to an OpenAI-compatible endpoint with configurable base URL, model and API key; use a small/fast model class. Credentials come only from server-side environment variables, AI stays disabled by default when unconfigured, each explanation target gets one bounded call with timeout and output caps, output is strictly validated and grounded in evidence, and any failure or missing key degrades gracefully to the deterministic report with no fabricated text. The sandbox never receives model credentials or a route to the provider.

**Context:** E6 owner decision narrows the earlier proposed LLM wording and resolves the difference between spec §10.3 (explanations across sections) and the earlier narrow D16 draft. E6 will deliver read-only explanations and labelled suggestions; executing model-suggested commands is deferred.

**Tradeoffs:**

- Deterministic detection is predictable and auditable, but has lower coverage for unusual layouts.
- LLM summaries and explanations can make the repository easier to understand, but repository text is untrusted and must be treated as data, not instruction; provider calls add cost and egress.
- Keeping AI read-only avoids executing model-suggested commands against hostile repositories, but failures are not repaired automatically.
- A provider-neutral adapter and strict output validation add code, but allow deterministic-only operation and future provider swaps without changing the report contract.
- Raw prompts/responses are not persisted and repo excerpts are bounded, which reduces accidental exposure at the cost of debugging visibility into model calls.

## D17. Limit v1 ecosystem support and report external requirements

**Status:** Proposed

**Decision:** Prioritize Node projects using npm, Yarn, or pnpm; static sites; and repositories with a Dockerfile. Add Spring Boot after this first group. For docker-compose, database, and `.env` requirements, report what is needed rather than attempting to provision or solve it.

**Tradeoffs:**

- A focused support matrix is achievable for a solo student project, but does not meet the broad literal meaning of “any public repo” in v1.
- Static sites and Dockerfile-based repos broaden useful preview coverage, but Dockerfile execution must still fit the selected sandbox provider's isolation model.
- Deferring external databases and secrets avoids credential and service provisioning complexity, but some apps will only receive a partial result.
- Spring Boot support follows the initial ecosystems, which delays Java projects.

## D18. Separate job lifecycle from job outcome; define retention

**Status:** Accepted

**Decision:** Track lifecycle and outcome as separate fields. Lifecycle values: `QUEUED`, `CLONING`, `DETECTING`, `INSTALLING`, `BUILDING`, `RUNNING`, `DONE`, `EXPIRED`. Outcome values: `SUCCESS`, `PARTIAL`, `FAILED`, `TIMED_OUT`, `LIMIT_REACHED`. After collecting and filtering logs for a failed job, destroy its sandbox immediately. Owner decisions (2026-12-24, implemented in F7.5):

- **Storage:** SQLite via Node 24's built-in `node:sqlite` behind the `JobStore` interface, default file `.dry-runn/jobs.sqlite` (override `DRY_RUNN_DB_PATH`); `DRY_RUNN_STORE=memory` retains the in-memory fallback for tests/local development. Future PostgreSQL adapter follows the same interface/schema version.
- **Retention:** retain job, legacy report, v1 report, AI result and ownership for **3 days after completion (`DONE`)**. Preview expiry within the 25–30 minute window and later `EXPIRED`/recovery transitions do not extend the 3-day clock; automatic purge runs at startup, periodically (60 s) and during reconciliation. Preview-bearing DONE jobs are purged only after they become `EXPIRED`.
- **Deletion:** owner-only `DELETE /jobs/:id` for finished jobs — `204` removes job, legacy/v1 reports, AI result and ownership immediately. Active jobs and DONE jobs with a live preview return `409` (no cancellation semantics; the owner waits for completion/preview expiry). There is no admin deletion endpoint.
- **Restart state:** persist jobs/reports/AI results, client ownership label and kill-switch state; API keys/admin token stay env-only; rolling rate/job-quota counters are in-memory and reset on restart. On startup, interrupted active jobs become `DONE`/`FAILED` with an explicit restart-failure report/log, DONE jobs with live previews become `EXPIRED` with `preview: null` and a cleanup record/log (startup sweep removes leftover sandboxes; no stale live-preview claims), and retained-expired jobs are purged. No secrets are persisted (store redaction runs before SQL writes).

**Tradeoffs:**

- Separate state and outcome make progress and result semantics clear, but clients must interpret both fields.
- Immediate failed-sandbox teardown saves resources and reduces exposure, but diagnostics not collected before teardown are lost.
- Three-day retention balances review time against repository-derived data exposure; auto purge plus owner deletion gives verifiable removal. Longer retention or commit-SHA caching remains a separate decision (D20).
- SQLite avoids a dependency/service for a solo prototype and survives process restarts, but is single-host/single-process; multi-instance hosting needs the future PostgreSQL adapter.
- Startup recovery marks interrupted work failed and expires previews rather than pretending they survived; previews are never resurrected.
- Owner-only terminal deletion avoids introducing cancellation lifecycle/outcome semantics in F7.5.

## D19. Measure reliability against a fixed benchmark set

**Status:** Proposed

**Decision:** Maintain about 20 public repositories with expected outcomes and run them in CI. Report the observed result honestly, for example, “worked on X of 20,” alongside the benchmark date and outcome definition.

**Tradeoffs:**

- A fixed set makes regressions visible and discourages unsupported success claims, but 20 repos cannot represent all public repositories.
- Repositories can change over time; pin expected commits or update expectations deliberately.
- CI setup exercises the real integration path, but may incur cost and needs sandbox test credentials and cleanup.

## D20. Bound repository retrieval and identify immutable inputs

**Status:** Proposed

**Decision:** Use shallow clones with a repository-size cap. Record the resolved commit SHA in every result. Define explicit handling for submodules and Git LFS. Cache results by commit SHA, while keeping job authorization user-scoped and preview instances isolated.

**Tradeoffs:**

- Shallow clones and size caps reduce time, storage, and abuse, but can exclude repos that rely on full history or large assets.
- Recording a commit SHA makes results reproducible, but it does not freeze dependencies or external services.
- Submodules and Git LFS improve compatibility when fetched, but add network and size complexity; unsupported cases need a clear partial result.
- SHA-based caching saves repeated work, but cache invalidation must include detector/toolchain versions and must not bypass user authorization or leak private data.

**Needs input:** Repository-size cap and cache retention/invalidation policy.

## D21. Abstract the sandbox provider and ship report/RAM before preview

**Status:** Proposed

**Decision:** Hide execution behind a provider interface with `create`, `exec`, `stats`, `exposePort`, and `destroy` operations. A throwaway VM running Docker with no credentials is for development only. Production use of hostile code requires a hosted microVM sandbox or stronger isolation. As a solo student project, ship the setup report and RAM estimate first; add interactive preview second.

**Tradeoffs:**

- A provider interface keeps application logic portable and lets development use a simpler backend, but adds abstraction work.
- The development sandbox is easier to operate, but must not be mistaken for production isolation.
- Deferring live preview reduces early security and networking scope, but delays a major part of the eventual product experience.
- MicroVMs or stronger isolation improve the production boundary, but provider choice and pricing remain unverified.

## D22. Use thin webpage and MCP adapters over one API

**Status:** Proposed

**Decision:** Keep the webpage and MCP as thin layers over the same API, job lifecycle, authorization rules, and result model. The MCP should expose candidate tools `start_repo_preview`, `get_job_status`, `get_job_result`, and optionally `cancel_job`.

**Tradeoffs:**

- A shared API avoids duplicating setup and policy behavior, but requires a stable internal contract.
- Separate status and result tools make long-running work explicit, but add calls and client orchestration.
- Cancellation is useful for cost control, but its exact semantics need definition.

**MCP specification check:** The official MCP specification currently lists `2026-07-28` as the current version. Its Tasks capability is an optional Beta extension for long-running operations, requires opt-in/support from both client and server, and has graceful-degradation requirements. Therefore the proposed job-ID tools remain a portable fallback; use the Tasks extension only when the selected SDKs and clients support it. Tool output can use `structuredContent` with an output schema, with concise text content for compatibility. The proposed tool names fit the specification's character guidance. Recheck the spec and client support when implementation begins; do not freeze schemas in this decision record. Sources: [MCP specification](https://modelcontextprotocol.io/specification/2026-07-28), [MCP extensions overview](https://modelcontextprotocol.io/extensions/overview), [MCP tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools).

**Tradeoffs:**

- Tasks can represent asynchronous work natively for supporting clients, but support is optional and currently Beta.
- Application-level job tools work without that extension, but the service must implement polling and job authorization itself.
- Structured output supports reliable clients, but a textual fallback remains useful across varied hosts.

## D23. Use Modal Sandboxes (VM runtime) as the primary hosted sandbox provider

**Status:** Accepted (owner, 2026-12-24)

**Decision:** Adopt Modal Sandboxes with the hardware-virtualized VM runtime (`runtime: "vm"`) as the primary production sandbox provider for E7/F7.2, implemented behind the existing `SandboxProvider` interface. Keep E2B Cloud as the documented fallback if owner review, account/billing, region availability, image flow, custom-domain cost or live validation rules Modal out. The local Docker provider remains development-only and must not be described as production isolation.

**Accepted implementation inputs (owner, 2026-12-24):** Modal VM runtime is the provider; no account is created yet, so F7.2 ships the adapter plus fake-client contract/cleanup tests and gated live-provider tests that skip clearly until credentials exist; the sandbox image is a prebuilt registry reference from `DRY_RUNN_MODAL_IMAGE` (built/pushed from `docker/sandbox.Dockerfile`; no image publishing in F7.2); region is left to the provider default (no region pin or region override env). Owner must create the workspace, configure a spend cap and push/pullable image before any live run, and confirm live pricing/quotas/regions then. No provider credentials or accounts are committed.

The evaluation compared Modal, E2B Cloud, Fly.io Machines and AWS Fargate against spec §11.5/§12.1–12.4 using vendor documentation accessed 2026-12-03. Modal is recommended because it documents (1) a selectable hardware-virtualized VM runtime with its own kernel for untrusted code, (2) native CPU/memory request+limit controls and a 5-minute default / up to 24-hour configurable lifetime with termination reasons, (3) no inbound by default plus Outbound Policies with per-domain/CIDR allow/block, DNS filtering and encrypted-port/connect-token access, and (4) published per-second CPU/memory/egress rates. Fly Machines and Fargate were rejected for the E7 MVP because they shift egress firewalling, preview routing/auth, cleanup and resource guardrails onto us. Full matrix, caveats and sources: [Hosted sandbox provider evaluation](./provider-evaluation.md).

**Tradeoffs:**

- A managed sandbox platform reduces security engineering compared with raw VMs/Fargate, but adds provider lock-in, external egress/cost and reliance on vendor isolation claims that still need F7.8 validation.
- Modal's VM runtime and explicit outbound policies fit untrusted code, but custom preview domains require the Team/Enterprise plan and manual NS delegation (beta); the Starter plan includes no custom domains. F7.9 must decide whether to use provider tunnels/tokens first or pay for Team.
- E2B is a close fallback with Firecracker microVMs, first-class TypeScript SDK and built-in public URL/token controls, but its Hobby 1-hour continuous-runtime cap is close to worst-case setup+preview, domain filtering has protocol/DNS caveats, custom domains require a self-managed proxy, and the memory usage rate was not visible on the captured pricing page.
- Provider pricing, quotas, regions and latency are vendor-published claims from 2026-12-03, not live-account measurements; all remain unverified until checked in a test account.

**Needs input (remaining):** Create/confirm the test workspace ownership and budget/spend cap; confirm the registry image repository and push/pull access; run live account verification for pricing/quotas/regions/failover; decide the provider tunnel/custom-domain path for F7.9; resolve the open E7 inputs listed below. No provider credentials or accounts are committed.

## D24. Enforce configurable sandbox resource and time limits

**Status:** Accepted (2026-12-25; owner declined the limit-variant prompts, so the recommended defaults were adopted and remain env-overridable)

**Decision:** Enforce production CPU, memory, step/execution-time, sandbox-lifetime and repository-checkout limits independently of provider development constants, using explicit hard limits and honest limit-hit outcomes. Recommended defaults: **2 CPU cores**, **4096 MiB memory** (request + hard limit), **5 min clone / 10 min install / 10 min build** step timeouts, **60 min Modal sandbox lifetime**, and a **1024 MiB repository checkout cap** checked after clone and before install/build. All values are configurable through `DRY_RUNN_LIMIT_CPU_CORES`, `DRY_RUNN_LIMIT_MEMORY_MIB`, `DRY_RUNN_LIMIT_CLONE_SECONDS`, `DRY_RUNN_LIMIT_INSTALL_SECONDS`, `DRY_RUNN_LIMIT_BUILD_SECONDS`, `DRY_RUNN_LIMIT_SANDBOX_SECONDS` and `DRY_RUNN_LIMIT_REPO_CHECKOUT_MIB`; invalid values fail startup naming only the env var.

**Enforcement:** Modal creation passes CPU/memory request+hard limits, the sandbox lifetime and the network policy; Docker creation passes `Memory`, `MemorySwap` equal to `Memory` (no swap), and `NanoCpus`. Step timeouts flow from the engine to provider `exec`; timeouts return exit 124 → `TIMED_OUT`, memory-limit OOM (exit 137) → job `LIMIT_REACHED` with `command_limit_hit` and unreliable/limit-hit RAM flags. The checkout guard runs `du -sk .` after shallow clone; exceeding the cap records `LIMIT_REACHED`, a `repo_size_limit` issue, a reason in `errors[]`/logs, destroys the sandbox, and skips install/build. Limit-hit paths destroy the sandbox; setup/non-runtime cleanup failures are appended to report errors/logs, runtime cleanup records `destroyed:false`. Reports never label limit-hit memory measurements as reliable.

**Disk and local limits:** Neither Modal's JavaScript SDK nor portable Docker exposes a configurable sandbox disk quota, so build/install sandbox disk is not hard-capped in F7.4 (documented honestly); the application-level checkout guard bounds cloned source. Step timeouts and the 25-minute preview expiry apply to local Docker; Modal additionally enforces the hard sandbox lifetime. Local-development defaults remain compatible (same 2 cores / 4096 MiB / 5-10-10 step caps; new 1 GiB checkout guard). Live Modal limit-hit behaviour remains unverified until an account exists and F7.8 validates the boundary.

**Tradeoffs:** Hard limits protect shared infrastructure and bound cost, but large repositories/builds can hit limits and stop early; limit hits are reported as failed/limit outcomes rather than partial success. Repository checkout size does not bound dependency/build disk use, and provider disk quotas remain a future capability if supported.

## D25. Gate production execution claims on live security-boundary validation

**Status:** Accepted (2026-12-26)

**Decision:** Do not claim a production security boundary, public untrusted-code execution, or secure hosted preview until the F7.8 validation suite passes against the selected production provider (Modal VM runtime) on a real account. F7.8 delivers a threat model/checklist mapped to spec §12.1–§12.4, deterministic unit/API checks, a gated local-Docker security suite (development evidence only, never production validation), and a gated Modal security suite. When provider credentials/account/image are unavailable, gated checks are reported as **skipped/not validated** and production claims remain withheld; they are never inferred from vendor docs or local Docker. Any failed check or leftover resource is reported honestly and blocks the claim. F7.9 secure hosted preview cannot be presented as validated until this gate passes.

**Tradeoffs:** The honest skipped status can look less complete than a green suite, but prevents presenting unverified vendor isolation, egress, limits or cleanup as production security. The validation harness can be reviewed and run immediately once credentials/image exist; local Docker checks still catch regressions in secrets, mounts, isolation semantics and cleanup.

## D26. Secure hosted previews via Modal Connect Tokens behind an opt-in gate

**Status:** Accepted (2026-12-27; owner selected build-behind-gate, provider tunnel + Connect Token, and 25-minute env-configurable lifetime)

**Decision:** F7.9 provides hosted previews for Modal sandboxes using a per-preview **Modal Connect Token** on Modal's default encrypted tunnel host over HTTPS (no custom domain). Modal create no longer exposes raw encrypted/unencrypted tunnel ports; `exposePort` issues a Connect Token only for enabled published preview ports and returns a safe base URL plus a tokenized access URL. The tokenized URL is kept only in process memory (`getPreviewAccess`), overlaid into owner-authenticated API job/result/report/SSE responses and exposed via `GET /jobs/:id/preview-access` (`Cache-Control: no-store`); it is never persisted in jobs/reports/logs and cross-job/unauthorized reads return 404/401. Hosted Modal previews are **disabled by default** and require explicit `DRY_RUNN_HOSTED_PREVIEW=1`; when disabled, Modal preview ports are not enabled or exposed. Local Docker previews remain loopback-only (`127.0.0.1`) and clearly labelled local. Preview content keeps the existing untrusted-preview banner and receives no sandbox credentials. Lifetime defaults to **25 minutes** and is env-configurable within **25–30 minutes** via `DRY_RUNN_PREVIEW_LIFETIME_MINUTES`; expiry keeps the existing stop-runtime → destroy-sandbox → cleanup-log flow consistent with persisted jobs. Production/public-preview claims remain gated by D25: F7.8 Modal live validation is still skipped without an account, so the opt-in gate is not a substitute for validation and no secure hosted production preview claim is made.

**Tradeoffs:** Connect Tokens avoid custom-domain/Team-plan requirements and raw tunnel exposure, but the access URL is a bearer capability (anyone with the URL can view that job's preview until expiry) and has no app-level user login; domain/TLS is provider-managed on the default host. Tokens intentionally appear in owner API responses/links, so redaction preservation is limited to the generated preview URL overlay only; stored/logged data remain redacted. Live Modal Connect Token behaviour and expiry remain unverified until an account exists and the gated validation suites pass.

## Open decisions requiring product input

- **Provider:** Resolved — accepted D23 (Modal Sandboxes VM runtime; E2B fallback if live validation rules it out). Remaining operations inputs: test account/workspace ownership, budget/spend cap and live pricing/quota/region verification before any live run.
- **Security boundary validation:** Harness/checklist implemented (F7.8), but production validation is **blocked on owner Modal account, credentials and pushed image**; local Docker evidence is development-only and production claims are withheld (D25). Live run must record outcomes before F7.9 production-preview validation.
- **Abuse controls:** Resolved in D11/F7.6 — env-configured labeled Bearer keys (`DRY_RUNN_API_KEYS`), per-key defaults (2 concurrent jobs, 20 job starts/hour, 60 requests/min), global cap 5, admin-token drain-mode kill switch (`DRY_RUNN_ADMIN_TOKEN` / `/admin/kill-switch`). Remaining follow-ups: self-service issuance/persistent key registry (F7.5), recalibration from observed costs, optional forced-termination kill-switch mode, edge limits for public `/health` and `/status`.
- **Network:** Resolved in accepted D12/F7.3 — baseline TLS/443 allowlist, validated `DRY_RUNN_NETWORK_EXTRA_HOSTS` for public mirrors, Modal TLS SNI routes with default deny, Docker development gap documented. Remaining follow-up: live Modal network validation once an account exists.
- **Limits:** Resolved in accepted D24/F7.4 — defaults chosen after owner declined variant prompts: 2 CPU cores, 4096 MiB, 5m/10m/10m step caps, 60m Modal sandbox lifetime, 1 GiB repository checkout guard; all env-overridable. Sandbox disk quota is unsupported by Modal JS SDK/portable Docker and documented as a gap. Live Modal limit-hit validation remains pending an account/F7.8.
- **Preview:** Resolved in accepted D26/F7.9 — provider default HTTPS tunnel host with Modal Connect Tokens (no custom domain); `DRY_RUNN_HOSTED_PREVIEW=1` opt-in (disabled by default); 25-minute default lifetime, env-configurable 25–30; owner-only API access with ephemeral tokens never persisted/logged; local Docker loopback-only. Remaining blocker: live Modal validation and production preview claim still require F7.8 Modal suite passing on a real account.
- **Retention:** Resolved in accepted D18/F7.5 — 3 days after `DONE`; owner-only terminal delete (immediate, 204) plus auto purge; persisted ownership/kill switch; quota counters reset on restart; no secrets persisted. Follow-ups: D20 cache retention, future PostgreSQL adapter, longer retention if needed.
- **Cache:** Retention and invalidation/version-key policy.
- **MCP:** Select SDK and target client matrix; confirm Tasks extension support and decide fallback behavior before fixing schemas.
- **Scope:** Define precise Spring Boot/Dockerfile behavior and treatment of submodules and Git LFS.
- **RAM:** Select the initial allowance value and measurement implementation; validate the 1.25–1.5 margin against about 10 local runs.
