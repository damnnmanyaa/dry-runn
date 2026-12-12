# DRY-RUNN BACKLOG

Epic = roadmap phase. Feature = one bullet, one PR. Every Feature references its relevant specification section.

The product specification in `docs/SPEC.md` defines what Dry-runn should become. This backlog organizes the work required to get there.

**Important:** This backlog is a roadmap, not a declaration that every listed capability is missing. The existing Prototype v0 already implements some functionality. The initial codebase audit must establish what is already implemented, partially implemented, or missing. Subsequent Features must build on existing working functionality rather than unnecessarily rebuilding it.

## Implementation Dependencies

- E1 establishes the foundation, audits the existing implementation, and defines shared contracts and architecture boundaries.
- E3 builds deterministic repository intelligence.
- E4 improves setup and build execution.
- E5 adds runtime inspection.
- E6 integrates deterministic findings, sandbox observations, resource measurements, and AI explanations into the final report.
- E2 integrates the frontend with real API responses, execution progress, and report data.
- E7 prepares and implements hosted sandbox infrastructure and production security.
- E8 productizes MCP using the shared Core Analysis Engine and report schema.

Frontend design tokens and reusable UI foundations may be prepared earlier. However, frontend screens must not rely on fabricated data or be considered functional until connected to real application behaviour.

Features may have technical dependencies across Epics. The user must approve the active Epic, and only one Epic may be active at a time.

---

## E1 Product Foundation

- F1.1 Audit existing codebase and document what works, what is partial, and what is missing [3.3]
- F1.2 Define structured, versioned report schema [10.5]
- F1.3 Define new API requirements while preserving existing contracts [11.2]
- F1.4 Establish frontend design system tokens [9.2]
- F1.5 Rename "Any Repo Preview" to "Dry-runn" everywhere, including UI, README, package metadata, and MCP server name [9.1]
- F1.6 Establish reusable Core Analysis Engine boundaries and orchestration, reusing existing implementations wherever practical [11.1, 11.5]

## E2 Terminal Frontend

- F2.1 Landing page with status indicators [9.3]
- F2.2 Repository submission with URL validation and error handling [4.1]
- F2.3 Execution screen with live logs and progress [9.4]
- F2.4 Structured report screen with section navigation [9.5]
- F2.5 Copy buttons, expandable and searchable logs [9.5, 7.9]
- F2.6 Responsive layout [9.6]
- F2.7 Accessibility [9.7]

## E3 Repository Intelligence

- F3.1 README and documentation analysis [5.5]
- F3.2 Technology stack detection with evidence files [5.2]
- F3.3 Directory tree and important-file analysis [5.3]
- F3.4 Entry points, routes, and modules detection [5.3]
- F3.5 Environment variable detection without exposing secret values [7.7]
- F3.6 Local setup command extraction [7.6]
- F3.7 Contribution information detection, including CONTRIBUTING, LICENSE, templates, and workflows [7.8]
- F3.8 Evidence-backed architecture explanation [5.4]

## E4 Setup and Build Execution

- F4.1 Improved repository and package-manager detection [6.5]
- F4.2 Command outcome model: SUCCESS, FAILED, SKIPPED, TIMED_OUT, NOT_SUPPORTED [6.2]
- F4.3 Improved dependency installation and build validation [6.2]
- F4.4 Resource measurement improvements, distinguishing measured from estimated values [8.1, 8.2]
- F4.5 Documented RAM estimation methodology [8.2]
- F4.6 Add support for the next ecosystem identified during the codebase audit. Each additional ecosystem must have its own Feature issue and PR, and must only be claimed as supported after testing [6.5]

## E5 Runtime Inspection

- F5.1 Startup command detection [6.3]
- F5.2 Start application in sandbox and capture runtime logs [6.3]
- F5.3 Listening port detection and sandbox accessibility checks [6.4]
- F5.4 Runtime RAM and CPU measurement [8.3]
- F5.5 Safe shutdown and cleanup [6.6]

## E6 Intelligence Report

- F6.1 Merge deterministic repository findings into the report model [10.1]
- F6.2 Merge sandbox observations and resource data into the report model [10.2]
- F6.3 AI explanations with evidence-grounding rules [10.3, 10.4]
- F6.4 Issues and warnings section [7.10]
- F6.5 Developer notes with AI-generated suggestions clearly labelled [7.11]
- F6.6 Evidence references throughout the report [10.5]

## E7 Hosted Sandbox Preparation

- F7.1 Evaluate remote execution providers and document the decision [11.4]
- F7.2 Production-grade sandbox isolation [12.1]
- F7.3 Network policy and restrictions [12.3]
- F7.4 CPU, memory, and execution time limits [12.1]
- F7.5 Persistent job storage [11.3]
- F7.6 Authentication, quotas, and rate limiting [3.2]
- F7.7 Secret redaction in logs and reports [12.2]
- F7.8 Security boundary validation [12]
- F7.9 Secure hosted application preview [6.4, 12.4]

## E8 MCP Productization

- F8.1 Review and document the existing MCP prototype [13]
- F8.2 Expose start-analysis, job-status, report, and results tools [13]
- F8.3 Reuse the Core Analysis Engine and shared report schema; do not introduce parallel analysis logic [13]
- F8.4 Validate MCP tool behaviour and integration [13]

---

## Cross-cutting Requirements

Every Feature PR must:

- Include tests required by specification section 15.
- Run lint, typecheck, tests, and production build.
- Preserve existing working behaviour and API contracts unless a change is explicitly required.
- Keep all checks passing, or explicitly document pre-existing failures and demonstrate that they are unrelated to the change.
- Never hide, skip, weaken, or remove tests simply to make checks pass.
- Include relevant documentation updates.
- Report known limitations and unsupported cases honestly.
- Avoid unrelated refactoring and unnecessary dependency additions.

## Implementation and Completion Rules

- Only one Epic may be active at a time.
- The user must approve which Epic becomes active.
- Work on one Feature at a time.
- Each Feature should result in one focused PR.
- Do not merge PRs; wait for user review.
- An Epic is complete only after all its Feature PRs are reviewed and merged and its acceptance criteria are satisfied.
- After completing an Epic, summarize the results and ask the user before opening the next Epic's Feature issues.
- Do not automatically begin the next Epic.

**Guiding principle:** Audit first, reuse what works, implement what is missing, verify everything, and never confuse a planned capability with an implemented one.