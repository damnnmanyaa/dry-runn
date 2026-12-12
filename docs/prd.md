 **Historical document — superseded**

 This PRD documents the initial product direction of Any Repo Preview.

 The product has since evolved and is now called Dry-runn.

 The current product requirements, architecture, scope, and implementation direction are defined in [`spec.md`](./spec.md).

The implementation roadmap is maintained in [`backlog.md`](./backlog.md).

This document is retained for historical context and must not override the current specification.




# Product requirements: Any Repo Preview

**Status:** Product direction agreed; proposed safeguards and scope require review.  
**Working name:** Any Repo Preview  
**Primary product:** MCP for an agent in the user's existing tool  
**Initial client:** Webpage backed by the same API and result model

## 1. Product summary

Any Repo Preview helps a user understand and inspect a public GitHub repository before deciding whether to set it up locally. It clones the selected default-branch commit into a hosted, disposable sandbox, detects and tries supported setup commands, and returns a useful report. Interactive preview is a later phase, after report generation and RAM estimation work reliably.

The main product goal is an MCP server an agent can call from the user's existing harness. The initial webpage is a thin client of the same API, job lifecycle, and result model, not a separate setup implementation.

## 2. Problem

Exploring multiple repositories locally requires installing toolchains, resolving dependencies, configuring services, and running project-specific commands before users can judge whether a repository is useful. This consumes time and local resources. A failed setup can leave the user without a clear picture of what the project does.

The product moves repository setup into a remote sandbox and returns project context, setup results, and an estimate of local RAM needs so users can decide whether to continue locally.

## 3. Goals

- Start setup for a public GitHub repository from an agent or webpage with minimal user configuration.
- Execute repository code away from the user's machine in a disposable sandbox.
- Automatically detect supported projects and run dependency installation and build commands; try run commands when applicable.
- Return a useful repository description and setup report even when setup fails or a preview is unavailable.
- Estimate local setup RAM from measured whole-container peak use, and report runtime RAM separately.
- Build a repeatable benchmark and report success rates honestly.
- Keep webpage and MCP adapters thin over the same API and result model.
- Add interactive browser previews after the report and RAM workflow is reliable.

## 4. Non-goals for v1

- Private repository access or GitHub credential management.
- Branch or commit selection; use the default branch and record the resolved commit SHA.
- Running the repository's test suite. Users can run tests after local setup.
- Provisioning databases, docker-compose services, secret-backed integrations, or values from `.env`; report what is needed instead.
- Guaranteeing successful setup for every public repository.
- Keeping a hosted development environment alive for continued coding.
- Live preview in the first delivery phase; it follows report and RAM estimation.

## 5. Users and use cases

### Primary user

A developer using an agent or harness who wants to inspect a repository before spending time setting it up locally.

### Use cases

1. Submit a public GitHub URL to an MCP-enabled agent and ask it to inspect the repo.
2. Submit the same URL in the first webpage and receive the same backend result.
3. Review the repo description, commit SHA, detected commands, outcome, logs, and setup RAM estimate.
4. Open an interactive preview in the later preview phase when a supported web app launches.
5. Use failure details to decide whether local setup is worthwhile and then run tests locally if desired.

## 6. Product phases

### Phase 1: Report and RAM estimate

- Build the shared API and job model, webpage, and MCP surface.
- Support the initial ecosystem matrix below.
- Produce a repository description, commands, status/outcome, bounded logs, setup RAM estimate, and runtime RAM when available.
- Establish authentication, quotas, network policy, sandbox provider interface, cleanup, and benchmark CI before exposing arbitrary repo execution to real users.
- Do not expose a live browser preview yet.

### Phase 2: Interactive preview

- Add `exposePort` to the sandbox workflow for supported web apps.
- Serve preview on a separate domain using a random unguessable URL.
- Show an “Untrusted preview” banner and expire the preview after approximately 25–30 minutes.
- Verify the chosen production sandbox provides adequate isolation for hostile code before enabling this phase.

## 7. Repository scope and automatic setup

### Input

- Accept public GitHub repository URLs.
- Resolve and use the default branch; record the commit SHA in every result.
- Use a shallow clone and enforce a repository-size cap. Exact cap is not yet chosen.
- Define explicit behavior for Git submodules and Git LFS; do not imply support until implemented.
- Private repositories, branch selection, and commit pinning are outside v1.

### Detection and command policy

- Prefer deterministic file-based detection before any LLM use. Inspect manifests and project files such as `package.json`, `pom.xml`, `build.gradle`, and `Dockerfile`.
- Use an LLM only to summarize the README and to suggest a repair after a setup step fails.
- Allow at most three LLM repair attempts per job. Run every suggested command inside the sandbox and record it.
- Treat README and all repository content as untrusted data, never as instructions to the service or agent.
- Install dependencies, try detected build commands, and try run commands when applicable.
- Do not run tests in the sandbox for v1.

### Initial ecosystem support

Prioritize:

- Node projects using npm, Yarn, or pnpm.
- Static sites.
- Repositories with a Dockerfile, subject to sandbox provider capabilities.
- Spring Boot after the first group.

For docker-compose, databases, and `.env` requirements, report the missing requirement (for example, “needs PostgreSQL” or “needs a `.env` file”) instead of attempting to provision it or invent values. The exact detection matrix for Spring Boot and Dockerfile-based projects remains to be defined.

## 8. Job lifecycle and outcomes

Lifecycle and outcome are separate fields.

**Lifecycle:** `QUEUED` → `CLONING` → `DETECTING` → `INSTALLING` → `BUILDING` → `RUNNING` → `DONE`; `EXPIRED` applies after a job/result reaches its expiry policy. A job may skip an inapplicable phase while preserving a clear progress report. Failures still transition to `DONE` after bounded log collection and cleanup.

**Outcome:**

- `SUCCESS` — requested setup completed; in the preview phase, the app also launched when applicable.
- `PARTIAL` — useful setup/report completed, but one or more expected steps or preview capabilities did not.
- `FAILED` — setup failed for a reason other than timeout or a resource limit.
- `TIMED_OUT` — the configured time limit was reached.
- `LIMIT_REACHED` — a memory, CPU, storage, repository-size, concurrency, or other configured limit stopped work.

After collecting and filtering bounded logs for a failed job, destroy its sandbox immediately. Successful preview sandboxes live only for the agreed 25–30 minute window. Proposed report retention is seven days, with user-requested deletion; this retention period and deletion SLA need approval. Keep job IDs hard to guess and authorize every status/result request against the authenticated user.

## 9. RAM reporting

### Setup RAM

- Run install and build with a generous memory cap intended to observe actual peak use rather than the cap.
- Capture peak memory for the whole container, including child processes, using cgroup v2 `memory.peak` or container statistics sampled every second.
- Estimate local setup RAM as observed peak × a safety margin, starting around 1.25–1.5, plus a small allowance for the operating system and tools.
- Treat the margin as uncalibrated until compared against about 10 repositories run on a real machine.
- Clearly say when a limit was hit; do not present a capped measurement as a reliable peak.
- Explain that JVM and Node can adapt to available memory, which may overstate local requirements.

### Runtime RAM

Report runtime RAM separately when the project is running. Setup RAM and runtime RAM each have a value, unit, method, and caveat. The exact allowance value and how the 1.25–1.5 starting margin is selected remain implementation choices.

## 10. Report and MCP output

Each result should provide structured fields for:

- Job ID, lifecycle, outcome, and timestamps/expiry.
- Repository URL, default branch, immutable commit SHA, and project type.
- Repository description and its source basis (README, `index.md`, metadata, or LLM summary).
- Detected commands, executed commands, and per-step outcomes.
- Setup RAM and runtime RAM as separate value/unit/method/caveat groups.
- Preview URL and expiry when available in Phase 2.
- Concise summary, bounded logs, and errors in separate fields.

Mark repo-derived text as untrusted. Cap field and log lengths, apply secret filtering before returning or retaining logs, and keep logs out of the summary field. Most MCP output should be structured data; do not rely on free-form text as the only source of status or outcome.

Suggested MCP tools are `start_repo_preview`, `get_job_status`, `get_job_result`, and optionally `cancel_job`. Keep the schema open until the implementation selects an SDK and client matrix. The official MCP specification currently lists version `2026-07-28`; its Tasks capability is an optional Beta extension for long-running operations, so use it only where both sides support it and retain job-ID/status/result tools as a portable fallback. Recheck the specification and SDK/client support when implementation begins. See the [official MCP specification](https://modelcontextprotocol.io/specification/2026-07-28), [extensions overview](https://modelcontextprotocol.io/extensions/overview), and [tools specification](https://modelcontextprotocol.io/specification/2026-07-28/server/tools).

## 11. Security and abuse requirements

### Authentication and cost controls — proposed

- Require at least API-key authentication.
- Apply per-user quotas and rate limits.
- Cap global concurrent sandboxes.
- Provide an operator kill switch to stop new jobs and terminate active jobs.
- Choose exact quotas, rate windows, concurrency, and resource limits after implementation/provider evaluation; no provider pricing or limit values have been verified.

### Network policy — proposed

- Allow egress only to GitHub and approved package registries.
- Block internal/private ranges and cloud metadata addresses, including `169.254.169.254`.
- Enforce destination checks after DNS resolution and redirects to address DNS rebinding/SSRF paths.
- Decide the exact host allowlist and registry mirror policy before production.

### Threat model and proposed controls

| Threat from untrusted repository code | Proposed control |
| --- | --- |
| Container or kernel escape | Hosted microVM sandbox or stronger production isolation; Docker on a throwaway VM with no credentials is development-only. |
| Secret theft | Keep user credentials and long-lived service secrets out of the sandbox; filter secrets from logs and results. |
| Data exfiltration / SSRF | Egress allowlist; block internal ranges and metadata endpoints; validate resolved and redirected destinations. |
| Attack on another job | Per-job compute/filesystem/network isolation, no shared writable mounts, hard-to-guess IDs, and per-user authorization on reads/cancel. |
| Resource exhaustion | Per-job time/resource limits, user quotas, rate limits, global concurrency cap, and kill switch. |
| Malicious preview | Separate preview domain, random unguessable URL, untrusted-preview banner, no credentials in sandbox, and short preview lifetime. |
| Prompt injection in README/logs | Treat repo-derived text as untrusted; use deterministic detection; tightly limit LLM use; structured result fields and separated, bounded logs. |

These controls reduce risk; they do not make arbitrary code safe. The selected production provider and network implementation must be validated before enabling public execution.

## 12. Sandbox architecture

- Hide sandbox operations behind a provider interface with `create`, `exec`, `stats`, `exposePort`, and `destroy` operations.
- Use a throwaway VM with Docker and no credentials for development only.
- Use a hosted microVM sandbox or stronger isolation for real users because plain Docker is not a sufficient boundary for hostile code.
- Make the same backend job service serve both the webpage and MCP.
- Enforce job cleanup on success, failure, timeout, cancellation, expiry, and kill-switch activation.
- Provider selection, exact limits, pricing, and regional availability are open; none are asserted in this PRD.

## 13. Benchmark and success measures

Maintain a benchmark of about 20 public repositories with pinned or otherwise controlled expected outcomes and run it in CI. Report the result honestly in a form such as “worked on X of 20,” with the benchmark date and the definition of “worked.” Do not present the benchmark as representative of all public repositories.

Track:

- Benchmark pass count and regressions by ecosystem.
- Percentage of submitted repos producing a useful report.
- Setup and preview success rate by ecosystem and failure cause.
- Time from submission to result.
- RAM-estimate error against about 10 real-machine calibration runs, once available.
- Jobs stopped by each limit, cleanup success, and abuse-control events.
- User choice to proceed with local setup, when measured with consent.

## 14. Open decisions requiring user input or verification

### User input

- Confirm API-key lifecycle and initial per-user quotas/rate windows, or approve choosing them after operating-cost measurements.
- Confirm the proposed seven-day report retention and deletion SLA.
- Confirm the intended approved package-registry host list, especially whether registry mirrors are in scope.
- Confirm whether the benchmark's “worked” criterion should mean install/build success, report usefulness, or preview success by ecosystem.

### Implementation research / verification

- Select and validate a hosted microVM or stronger-isolation provider; verify current pricing, limits, and region availability before making claims.
- Choose CPU, memory, disk, repo-size, setup-time, and global concurrency caps through provider evaluation and measurement.
- Check MCP SDK and target harness support for the optional Tasks extension; preserve the portable job-tool fallback and then fix schemas.
- Define exact support and detection rules for Dockerfile projects and Spring Boot; specify submodule/Git LFS behavior.
- Choose preview domain and routing design, log secret-filtering approach, cache retention/invalidation, and API-key storage/rotation.
- Calibrate the RAM margin against about 10 local repository runs.
