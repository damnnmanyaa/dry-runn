# Report schema v1

**Feature:** F1.2 (issue #44), Parent epic: #35 E1
**Module:** `src/report/schema.ts` (`REPORT_SCHEMA_VERSION = "1.0.0"`)
**Spec:** §10.5 (structured output), §11.3 (shared report schema), sections 7.1-7.11

This document defines the versioned report contract that the web app and the MCP server share. F6.1 builds a deterministic base during detection and F6.2 merges sandbox observations/resources into it; both read surfaces consume `GET /jobs/:id/report`. The legacy `/jobs/:id/result` route still returns `JobReport` unchanged for compatibility.

## Why a separate model

The current `JobReport` (`src/jobs/types.ts`) is a working contract and stays untouched. It was built incrementally and has no schema version, no way to mark a value as estimated rather than measured, and no place for evidence. v1 adds those, keeps every existing field mappable, and imports nothing from the web app, HTTP API or MCP layers (`src/report/schema.ts` has no external imports).

Both interfaces must consume this same model. A consumer that does not understand a version must refuse it rather than guess.

## Core building blocks

### Four statuses, per field

Every value is wrapped in `Reported<T>`:

```ts
interface Reported<T> {
  value: T | null;
  status: "verified" | "estimated" | "inferred" | "unavailable";
  evidence: Evidence[];
  note: string | null;
}
```

- `verified` — read from a file, manifest field or a command outcome that actually happened.
- `estimated` — computed from a measurement, with `method` and `caveat` explaining how (RAM is the main case).
- `inferred` — a judgement from context, not a direct observation.
- `unavailable` — not measured or not analysed. `value` must be `null`; the report says so instead of inventing a value.

Constructors enforce the pairing: `verified(value, evidence)`, `estimated`, `inferred`, `unavailable(note)`.

### Evidence

```ts
interface Evidence {
  kind: "file" | "manifest" | "command" | "observation" | "documentation" | "metadata";
  path: string | null;
  detail: string | null;
}
```

Examples: `evidence("manifest", "package.json", "devDependencies.typescript")`, `evidence("command", null, "npm ci")`, `evidence("observation", null, "port 3000 accepted a connection")`.

### Resource values

Spec §8 requires measured and estimated resources to be distinguishable, so resources use:

```ts
interface ResourceValue {
  value: number | null;
  unit: string;
  kind: "measured" | "estimated" | "unavailable";
  method: string;
  caveat: string;
  limitHit?: boolean;   // F4.4: sandbox hit its memory limit
  reliable?: boolean;   // F4.4: false when limitHit (cap, not a reliable peak)
  evidence?: Evidence[]; // F6.6: measurement evidence (required when kind !== "unavailable")
}

interface PhaseResourceValue extends ResourceValue {
  phase: "installing" | "building";
}
```

Execution steps also carry optional `evidence?: Evidence[]` (F6.6), populated with command evidence for executed steps and observation evidence for skipped/not-supported entries.

Setup RAM keeps its two halves apart: `setupRam.measuredPeak` (measured, with the measurement method and limit flags) and `setupRam.localEstimate` (estimated). `setupRam.phases` (optional) carries per-phase measured peaks. Runtime RAM, runtime CPU and disk are separate fields.

## Sections

| Field | Spec | Contents |
| --- | --- | --- |
| `header` | 7.1 | repository owner/name/url, default branch, commit SHA, analysis timestamp, overall/installation/build/runtime status |
| `overview` | 7.2 | purpose, primary functionality, audience, components |
| `stack` | 7.3 | technology entries per category with version, purpose and evidence |
| `architecture` | 7.4 | directory tree, important files, entry points, module summaries, boundaries, execution flow, optional diagram |
| `requirements` | 7.5 | setup RAM measured and estimated, runtime RAM/CPU, disk, runtimes, external services, platform constraints |
| `setup` | 7.6 | ordered copyable steps with command, explanation, required flag and evidence |
| `environment` | 7.7 | env files, variable names with required/purpose, missing requirements. Values are never part of the schema |
| `contribution` | 7.8 | contribution, licence, template and workflow files with presence and purpose; guidance |
| `execution` | 7.9 | per-command phase/status/exit code/duration, startup, accessibility, duration, logs |
| `issues` | 7.10 | code, severity, `confirmed` flag, message, evidence |
| `developerNotes` | 7.11 | notes marked `fact` or `suggestion` |
| `aiExplanations` | 10.3 | text per section, labelled `ai_explanation`, with the evidence it was grounded in (F6.3) |
| `aiStatus` | 10.3 | optional `Reported<"available" \| "unavailable">`: whether AI explanation generation succeeded, or why it was unavailable (F6.3) |
| `preview` | — | preview URL and expiry as `Reported`, since availability varies |
| `completeness` | 11.3 | `complete` or `partial` |
| `schemaVersion` | 11.3 | `1.2.0` |

Runtime vocabulary for execution and header statuses: `success`, `failed`, `skipped`, `timed_out`, `not_supported`. Overall status: `success`, `partial`, `failed`.

Since F4.2 the API exposes command outcomes in upper case (`SUCCESS`, `FAILED`, `SKIPPED`, `TIMED_OUT`, `NOT_SUPPORTED`); the v1 schema keeps its lower-case runtime statuses. Mapping is 1:1 on lowercase: `SUCCESS` → `success`, `FAILED` → `failed`, `SKIPPED` → `skipped`, `TIMED_OUT` → `timed_out`, `NOT_SUPPORTED` → `not_supported`. The v1 writer lowercases the value; the v1 reader maps `not_supported`/`skipped` to the same command outcome names for display.

## Bounds

`REPORT_LIMITS` fixes the caps that keep a report usable:

- logs: 200 lines, 2,000 characters per line; upstream of this, the provider retains at most 256 KiB per command and the runner passes only the last 40 lines per command, clipped to 500 characters (F4.3); runtime logs use the same 40-line / 500-character tail in `JobReport.runtime.logs` (F5.2) and map into the combined v1 log list;
- AI explanations: 20 entries, 4,000 characters each in the schema; the F6.3 generator emits at most 3 (one per target) and caps each text at 1,500 characters, with at most 10 cited evidence entries per explanation, a 20,000-character prompt bound, 800 output tokens, a 20 s request timeout, and a 20-line × 300-character redacted log tail;
- developer notes: 20 entries, 500 characters each; deterministic facts are capped at 17 and AI suggestions at 3 per job (one bounded `notes` call), leaving room for both within the 20-note bound;
- evidence: 10 references per field;
- any other list: 200 items (schema-level guidance; enforced by producers).

`validateReport(report)` checks the version, the status/value pairing, log/AI/developer-note bounds, and the evidence cap. Producers must treat a non-empty result as a bug.

## Partial and failed reports

`createEmptyReport(header)` returns a valid `partial` report with every section present and `unavailable`. A failed run uses it, fills `execution.steps`, `issues` and `header`, and remains valid. Unsupported stages stay `unavailable` rather than being omitted, so consumers never have to distinguish "missing field" from "not analysed".

## Versioning policy

- Semantic version, `MAJOR.MINOR.PATCH`.
- Additive, backward-compatible fields bump `MINOR`; consumers must tolerate unknown fields. F6.6 bumped the schema from `1.0.0` to `1.1.0` for the optional `evidence` fields on resource values and execution steps. F6.3 bumps it to `1.2.0` for the optional `aiStatus` field.
- Removing or changing the meaning of a field bumps `MAJOR`; consumers must reject a major version they do not implement.
- The version lives in the payload (`schemaVersion`), not only in the repository, so stored reports remain self-describing.
- A change to `REPORT_SCHEMA_VERSION` requires updating this document and the tests.

## Deterministic producer (F6.1)

`buildDeterministicReport` (`src/engine/report/deterministic.ts`) runs during `DETECTING` after clone/detection and before install/build, so it reads the checked-out repository rather than post-install artifacts. It returns a valid partial `RepositoryReportV1` stored in the job store as the deterministic base.

`mergeRepositoryReportV1` (`src/engine/report/merge.ts`) merges that base with the current legacy `JobReport` at read time for `GET /jobs/:id/report` when the job is `DONE` or `EXPIRED`. It is pure over the stored job, so preview expiry and runtime cleanup become visible automatically without mutating the deterministic base. If no deterministic base exists (for example a clone failure), an empty base is created from job metadata and execution observations are merged into a valid partial failed report.

**Bounded file reader (`src/engine/report/files.ts`):**

- default limits: `REPOSITORY_READ_LIMITS` = 80 files, 64 KiB per file, 512 KiB total; each file is read with `head -c <maxFileBytes+1> -- <quoted path>` so oversized files are detected and skipped without transferring unbounded data;
- selected files: root manifests/config (`package.json`, `.nvmrc`, `.python-version`, Dockerfile/compose, `.env.example|sample|template|dist`), README/contribution/licence files, `.github` markdown/YAML, docs markdown, and JS/TS/Vue/Svelte source files needed by the E3 analyses; required/root files are prioritised;
- skipped: ignored directories (`node_modules`, `.git`, `dist`, `build`, `out`, `coverage`, `.next`, `.turbo`, `.cache`, `vendor`), binary content (NUL byte), files over the per-file or total cap, unsafe relative paths and missing files;
- secret safety: actual `.env*` files (other than the root example variants), `.envrc`, `.npmrc`, `.netrc`, `.git-credentials`, SSH keys and private-key files are never read. Environment variable **names** come only from example files and source references, never values.

**Section mapping (deterministic):**

| v1 field | Source |
| --- | --- |
| `header.repository`, `analyzedAt` | deterministic repository metadata/analysis time; `header.overall`, `installation`, `build`, `runtime` are merged from the job outcome and executed/runtime results (F6.2) |
| `overview.purpose` | documentation `description` (README/index/metadata) with source basis noted; `primaryFunctionality` and `audience` are `unavailable` |
| `overview.components` | architecture `components` |
| `stack` | E3 technology stack detection (versions, purposes, evidence) |
| `architecture.tree`, `importantFiles` | E3 structure analysis |
| `architecture.entryPoints`, `modules` | E3 entry-point/route/module detection (routes are not in v1) |
| `architecture.boundaries`, `executionFlow` | E3 architecture area claims (`verified` only if every claim is verified, otherwise `inferred`); `diagram` unavailable |
| `setup` | E3 setup extraction: ordered steps, commands, explanations, required flags, notes |
| `environment` | E3 environment analysis: example files, variable names/required/purpose, missing requirements (never values) |
| `contribution` | E3 contribution artefacts (`present`, `purpose`) and guidance items mapped to strings |
| `requirements.runtimes` | runtime technologies from stack (`Node.js`, `Python`, `Java`, `Go`, `Rust`, `Ruby`, `PHP`, `.NET`), `inferred`; unavailable if none |
| `requirements.externalServices` | setup missing requirements filtered to external servers (package dependency/docker-compose evidence); note when none |
| `requirements.platformConstraints` | "Set up the runtime" step explanations (engine/runtime pins) when present |
| `requirements.setupRam`, `runtimeRam`, `runtimeCpu`, `disk` | merged in F6.2 from `setupRam` (peak/estimate/phases, lower-case phase names, limit flags) and `runtime.ram`/`runtime.cpu`; `disk` stays unavailable |
| `execution` | merged in F6.2: command steps (lower-case statuses, exit codes, `durationMs: null` until recorded), startup outcome/reason, accessibility (`accessible` → verified true; `not_accessible` → verified false; `not_exposed` → inferred false with reason; `not_attempted` → unavailable), runtime duration and combined setup+runtime logs capped at 200 lines / 2,000 chars with truncation/omission counts |
| `preview` | verified `{url, expiresAt}` when a preview exists; `unavailable` with reason when preview failed/not attempted, or `preview expired and its sandbox was destroyed` after `EXPIRED` |
| `completeness` | `complete` only when the deterministic base exists, job outcome is `SUCCESS`, all command statuses are `success`/`skipped`, and runtime startup + accessibility succeeded; otherwise `partial` |
| `issues` | merged in F6.4 by deterministic derivation (see below); `developerNotes` combines deterministic fact notes and stored AI suggestions in F6.5; `aiExplanations`/`aiStatus` are generated once at finish by F6.3 when an LLM provider is configured, or record `unavailable` with the reason |

**Issues and warnings (F6.4):** `deriveReportIssues` (`src/engine/report/issues.ts`) derives `issues[]` deterministically at read time from the merged execution, runtime, resource, preview, unsupported-detection and repository-requirement evidence. No AI is involved. Stable codes use `severity` (`error`/`warning`/`info`) and an honest `confirmed` flag (`true` only when directly observed):

- Confirmed errors (`confirmed: true`): `clone_failed`, `install_failed`, `build_failed`, `command_timed_out` (exit 124 on setup steps), `command_limit_hit` (exit 137 / job `LIMIT_REACHED`), `repo_size_limit` (repository checkout over `DRY_RUNN_LIMIT_REPO_CHECKOUT_MIB`), `runtime_startup_failed`, `runtime_startup_timed_out`, `accessibility_failed`, `cleanup_failed`, `setup_error` (legacy setup exceptions).
- Confirmed warnings/info (`confirmed: true`): `setup_ram_limit_hit`, `runtime_ram_limit_hit`, `preview_port_not_published` (`not_exposed`), `install_not_attempted`, `build_not_attempted`, `runtime_not_supported`, `preview_expired` (info after expiry).
- Untested/requirement conditions (`confirmed: false`): `missing_configuration` (env missing requirements), `external_service_required`, `manual_setup_required` (setup step has no automatic command), `unsupported_ecosystem` (detection reported an unsupported project), `validation_incomplete` (partial/failed runs list the unvalidated or skipped stages).
- Evidence: command issues cite `command` evidence; runtime/accessibility/cleanup/validation cite `observation`; requirement issues cite manifest/file/documentation evidence from E3; evidence is deduped and capped at 10 per issue.
- Bounding: severity ordering (`error` → `warning` → `info`), deterministic stable order, capped at `MAX_REPORT_ISSUES = 50`; if more issues exist, the last entry is `issues_truncated` (info, confirmed) with the omitted count.

Evidence arrays are capped to `REPORT_LIMITS.evidencePerField`; the builder and merge result are validated with `validateReport`.

**Evidence audit (F6.6):** `auditReportEvidence(report)` in `src/report/schema.ts` checks provenance beyond schema shape:

- every `Reported<T>` field whose status is `verified` or `estimated` has at least one and at most 10 evidence entries; an `inferred` field has evidence or a non-empty explanatory note; an `unavailable` field has a non-empty note explaining absence;
- execution steps, non-unavailable `ResourceValue` measurements (setup peak/estimate/phases, runtime RAM/CPU, disk), stack technologies, setup steps, environment variables, issues, developer notes and AI explanations each carry at least one evidence entry, capped at 10;
- evidence kinds are limited to `file`, `manifest`, `command`, `observation`, `documentation`, `metadata`; paths must be repository-relative (`EVIDENCE_LIMITS.pathChars = 300`, no leading `/`, no `..`, no NUL, no secret-like `.env`/credential paths); details are capped at `EVIDENCE_LIMITS.detailChars = 500`;
- producers fill gaps instead of inventing evidence: deterministic setup notes and other E3 fields without evidence receive observation evidence (or an explicit unavailable note), execution steps carry command/observation evidence, resource measurements carry observation evidence, and issues carry command/observation/manifest evidence;
- tests assert `auditReportEvidence(...)` is empty for deterministic, merged, failed, expired, unsupported and real-Docker reports; the report UI exposes a per-section `Evidence (N)` disclosure with kind/path/detail text. The deterministic base is stored separately from `JobReport` (not in `GET /jobs/:id`). `/jobs/:id/report` returns `200 RepositoryReportV1` for `DONE` and `EXPIRED`, `404 {"error":"report not ready"}` for other lifecycles or when no legacy report exists, and `404 {"error":"job not found"}` for an unknown job. The legacy `/jobs/:id/result` still requires `DONE` and returns `404 {"error":"result not ready"}` after `EXPIRED`.

## Mapping from the current `JobReport`

`JobReport` remains the response of the legacy `/jobs/:id/result` route while `/jobs/:id/report` returns the merged v1 report (implemented in `src/engine/report/merge.ts`). Mapping:

| Current field | v1 location |
| --- | --- |
| `repository.url/defaultBranch/commitSha` | `header.repository` |
| `repository.projectType` | `stack` entry (inferred) plus `header` note |
| `description` (currently `null`) | `overview.purpose` |
| `detectedCommands` | `setup.steps` (commands not run) and `execution.steps` |
| `executedCommands[].phase/command/exitCode` | `execution.steps` |
| `executedCommands[].outcome` (`SUCCESS`/`FAILED`/`SKIPPED`/`TIMED_OUT`/`NOT_SUPPORTED`, added by F4.2) | `execution.steps[].status` (lower-case `success`/`failed`/`skipped`/`timed_out`/`not_supported`) |
| Non-executed entries (`exitCode: null`, descriptive `command` such as `(no build script detected)`) | `execution.steps` with `skipped` / `not_supported` status |
| `setupRam.measuredPeak` (F4.4) | `requirements.setupRam.measuredPeak` (`kind: "measured"`, `limitHit`/`reliable` carried) |
| `setupRam.localEstimate` (F4.4; was the old `setupRam.value`) | `requirements.setupRam.localEstimate` (`kind: "estimated"`) |
| `setupRam.phases[]` (F4.4) | `requirements.setupRam.phases[]` (optional, lower-case phases, `kind: "measured"`) |
| `runtime.command` / `runtime.reason` (F5.2) | not carried verbatim; startup reason becomes `execution.startup.note`, command is evidence |
| `runtime.startup` (F5.2) | `execution.startup` (lower-case `success`/`failed`/`timed_out`/`not_supported`) |
| `runtime.durationMs` (F5.2) | `execution.durationMs` (launch to ready/failure; unavailable when no runtime attempt) |
| `runtime.logs` (F5.2) | appended after setup logs in `execution.logs.lines`, with truncation counters; kept separate in the API and UI |
| `runtime.accessibility` (F5.3) | `execution.accessibility` (`accessible` → `true`; `not_accessible`/`not_exposed`/`not_attempted` → `false` or unavailable with the reason in `note`; port/url are evidence) |
| `runtime.ram` (F5.4) | `requirements.runtimeRam` (`kind: "measured"`, MB, `method: "sampling_1s"`, `limitHit`/`reliable` carried) |
| `runtime.cpu` (F5.4) | `requirements.runtimeCpu` (`kind: "measured"` %, or `unavailable` with reason) |
| `runtime.cleanup` (F5.5) | no v1 field; `stopped`/`destroyed`/`reason` recorded in `execution.logs` cleanup notes and derived notes |
| `runtimeRam` (legacy, always `null`; use `runtime.ram`) | not used for measured runtime RAM |
| `preview` | `preview` |
| `logs` | setup logs in `execution.logs.lines` with `truncated`/`omittedLineCount` |
| `errors[]` | `issues[]` as `setup_error` (`severity: "error"`, `confirmed: true`) alongside the deterministically derived issues (F6.4) |
| `summary` | not carried; MCP derives a concise summary from `header.overall` and `overview.purpose`; legacy `JobReport.summary` remains on `/result` |

**AI explanations (F6.3):** `src/engine/ai/` adds an optional, read-only explanation layer on top of the deterministic report. It is disabled by default when `DRY_RUNN_LLM_API_KEY` is unset; the server reads `DRY_RUNN_LLM_API_KEY`, `DRY_RUNN_LLM_MODEL` (default `gpt-4o-mini`) and `DRY_RUNN_LLM_BASE_URL` (default `https://api.openai.com/v1`) only on the host. The sandbox never receives provider credentials and has no route to the provider.

- Targets: at most one bounded call each for `overview` (grounded in E3 overview findings / bounded README description), `architecture` (grounded in E3 structure, entry points, modules, boundaries and execution flow) and `failure` (partial-run/failure explanation grounded in recorded outcomes, issues and a bounded, secret-redacted log tail) assigned to `aiExplanations[].section` as `overview`, `architecture` and `execution`.
- Untrusted data: repository findings and log tails are wrapped in `<<<UNTRUSTED_REPOSITORY_DATA>>>` delimiters and treated as data, never instructions; prompts and raw model responses are never stored or returned.
- Validation: each response must be strict JSON `{text, evidence}` within the text/evidence caps; cited evidence must match a bounded, safe evidence entry already present in the report; every backticked command-looking token must be a recorded command, every `process.env.*` or backticked uppercase env var must be a recorded variable, test-result claims are rejected, install/build/startup/preview/exit-code claims must agree with recorded execution results, and MB/% numbers must appear in the report. Invalid output is dropped; a rejected target logs only the reason.
- Graceful degradation: missing credentials, provider errors/timeouts, malformed JSON or rejected output leave the deterministic report intact. `aiStatus` is `unavailable` with a bounded note (and an `ai:` log line), with no fabricated explanation text. When at least one target succeeds, valid explanations are returned and `aiStatus` is `verified("available", ...)`; invalid targets are dropped individually.
- UI: the report screen has a separate **AI explanations** section that shows each explanation under a report-style subheading (`Project overview`, `Architecture`, `Execution results`) with its own per-section `Evidence (N)` disclosure; developer notes are a separate section built in F6.5.
- Tests: fake provider and protocol client tests cover valid grounding, prompt injection, invented commands/env vars/evidence/measurements, fabricated execution results, oversized output, malformed output, provider failure and missing credentials. A live provider test is gated behind `LLM_LIVE_TEST=1` plus credentials.

**Developer notes (F6.5):** `report.developerNotes[]` combines deterministic fact notes with optional AI suggestions, each carrying bounded evidence and clearly separating `kind: "fact"` from `kind: "suggestion"`.

- Deterministic facts (`deriveDeveloperNotes` in `src/engine/report/notes.ts`, computed at merge time): validation outcome/stopped stage from recorded execution steps (or partial-run note), top important files to inspect first, recorded entry points, useful recorded setup commands (install/build, falling back to recorded executed setup commands), setup considerations from setup notes, environment variable names + example files/external service requirements, contributor guidance (or present contributor documentation), and unverified assumptions from `inferred`/`estimated` runtime requirements, architecture boundaries and execution flow. Facts are deduplicated, capped at 17 notes / 500 characters / 10 evidence entries each, and fall back to observation evidence rather than inventing provenance.
- AI suggestions (`generateAiDeveloperSuggestions` in `src/engine/ai/suggestions.ts`): one optional bounded `notes` call at finish, only when a provider is configured and repository findings exist. The prompt supplies bounded deterministic findings, recorded commands/env vars, existing facts (to avoid duplication), untrusted-delimited text and at most 12 exact evidence candidates. Responses must be strict JSON `{suggestions: [{text, evidence}]}` with 1–3 suggestions, each text ≤500 characters and citing 1–10 evidence entries present in the report; every cited evidence entry, command/env var, measurement and execution claim is validated with the same F6.3 rules, and claims of automatic execution are rejected. Invalid suggestions are dropped individually (reason in `ai:` logs); malformed/over-limit responses are dropped whole. Suggestions are validated/stored only; no suggestion is ever executed and there is no repair loop.
- Merge/UI: `mergeRepositoryReportV1` appends stored suggestions after deterministic facts, capped to 20 notes. A missing key or provider failure keeps deterministic facts; no suggestions are fabricated. The **Developer notes** section renders separate `Facts` and `Suggestions (never executed)` subheadings with section evidence, and shows unavailable when no notes exist.

**Redaction and secrets (F7.7):** `src/security/redaction.ts` is the single shared redaction layer for captured logs, errors, report values and AI text. It runs before persistence and again at output boundaries:

- Store: `store.create` redacts a credential-bearing `repoUrl`; `store.update` deep-redacts the legacy `JobReport`; `store.appendLog` redacts before length-bounding; `store.setReportV1` and `store.setAiResult` redact stored report/AI data. `boundedLogTail` redacts every captured setup/runtime line before truncation so a secret cut at a length boundary cannot leak.
- Reports and AI: the deterministic report builder and `mergeRepositoryReportV1` deep-redact all report strings (including evidence details/notes, commands, reasons, summaries and logs); the F6.3/F6.5 AI generators redact the report before building prompts (so findings, facts and log tails sent to the provider use the same rules), validate against the redacted evidence index and redact model text before storing it. Prompts and raw responses remain unstored.
- Outputs: API JSON responses and SSE events deep-redact payloads/errors; MCP `JobApiClient` redacts responses and error messages as defence in depth. Submitted `repoUrl` values containing URL credentials are rejected with HTTP 400 rather than echoed; secrets in malformed-request error text are redacted.
- Rules: `[redacted]` replaces URL userinfo (`https://user:pass@host` → `https://[redacted]@host`, and scheme URLs with `user:pass@`), `Authorization`/`Cookie` header values, standalone `Bearer` tokens, credential key/value assignments (`TOKEN=`, `API_KEY=`, `password:`, quoted JSON/YAML forms, query parameters), known token shapes (`sk-`, `ghp_`/`github_pat_`, `AKIA…`, JWT, Slack, Google API keys), and PEM private-key blocks. Key matching requires a bounded credential name so normal words such as `tokenizer`, `token_count`, `password reset`, `NODE_ENV`, `PORT` and ordinary GitHub URLs remain unchanged. `.env` contents are still never read; `.env.example` filenames remain visible while any credential-like assignment text is redacted; secret-like evidence paths remain rejected by `auditReportEvidence`.
- Fail-safe and limits: the redactor catches errors, cycles and excessive nesting and returns `[redacted]` instead of raw text. It is a best-effort pattern guard, **not a general secret scanner**: arbitrary high-entropy secrets without a recognizable key, token prefix or URL form cannot be identified; PEM blocks are fully redacted in one string but split log lines only lose their marker line; standalone `Basic` credentials are covered inside `Authorization` headers, not as arbitrary prose. False positives are possible for secret-shaped text; redaction never removes evidence entries or changes statuses, and audits/tests verify the resulting report remains valid.

Status mapping: `SUCCESS` → `header.overall.success`; `PARTIAL` → `partial`; `FAILED`/`TIMED_OUT`/`LIMIT_REACHED` → `failed` plus an `issues` entry with the specific cause. Since F4.2, a preview that fails to start yields job outcome `PARTIAL` (not `SUCCESS`), and each command row carries the spec §6.2 outcome in `executedCommands[].outcome`. Since F4.3, a per-step timeout is command `TIMED_OUT` with exit 124, and a missing build script or workspace root without a build script maps to a `skipped` step rather than an issue. Since F4.4, setup RAM keeps measured and estimated values separate, records the measurement method per run, carries `limitHit`/`reliable` flags, and migrates the previous combined `setupRam.value` into `setupRam.localEstimate.value`. Since F5.2, runtime startup, duration and bounded runtime logs live in `JobReport.runtime`, separate from setup logs and from the build result; the v1 writer maps them to `execution.startup`, `execution.durationMs` and `execution.logs.lines`. Since F5.3, listening ports are read from `/proc/net/tcp*`, only published loopback preview ports are probed, and accessibility is reported separately from startup (`accessible`, `not_accessible`, `not_exposed`, `not_attempted`) with the port and reason carried to `execution.accessibility`. Since F5.4, measured runtime RAM and CPU live in `runtime.ram` / `runtime.cpu` (startup-window sampled current memory and Docker CPU counters, unavailable when not measurable), separate from `setupRam` and mapped to `requirements.runtimeRam` / `requirements.runtimeCpu`; `runtime.durationMs` maps to `execution.durationMs`. Since F5.5, shutdown records `runtime.cleanup` (`stopped`, `destroyed`, `reason`) on expiry and runtime cleanup paths; expiry preserves runtime logs/metrics, sets `preview: null` and lifecycle `EXPIRED`, and adds a bounded cleanup note; the local development expiry lifecycle is not the final production policy (§6.6). Since F6.2, `/jobs/:id/report` returns the deterministic base merged with current job observations/resources/preview (`complete` or `partial`), stays available after `EXPIRED` with `preview` unavailable and the cleanup note in logs, and serves failed runs including clone failures as valid partial reports; the web report screen and MCP `get_job_result` consume `/jobs/:id/report`, while `/result` remains the DONE-only legacy route. Since F6.4, `issues[]` is populated deterministically with confirmed vs untested conditions, evidence and a 50-issue bound; the issues UI renders severity, confirmed state and code as text. Since F6.6 (schema 1.1.0), execution steps and resource values carry evidence, `auditReportEvidence` enforces evidence presence/bounds/safe paths across all sections, and the report UI exposes per-section evidence disclosures. Since F6.3 (schema 1.2.0), `aiStatus` records whether validated AI explanations were generated or why they were unavailable, AI explanations are stored separately from the deterministic base and merged at read time, and the report UI shows a dedicated AI explanations section with evidence (unavailable when no provider is configured). Since F6.5, `developerNotes[]` carries deterministic evidence-backed facts plus validated, clearly labelled AI suggestions (capped, never executed), with the UI splitting facts and suggestions into labelled subheadings. Since F7.7, logs, errors, report strings, evidence details and AI prompts/outputs pass through the shared `src/security/redaction.ts` rules before persistence/output; credential-bearing repo URLs are rejected and `.env` values remain unread. Since F7.9, hosted Modal previews store only the safe base preview URL in persisted jobs/reports; the owner-authenticated API overlays the ephemeral Connect Token access URL at read time and offers `GET /jobs/:id/preview-access` (`Cache-Control: no-store`). Connect Tokens are never persisted or logged and are not passed into the sandbox. Schema version is unchanged. Since F7.4, limit-hit outcomes remain honest: step timeout is `TIMED_OUT` + `command_timed_out`; OOM/exit 137 is `LIMIT_REACHED` + `command_limit_hit` with limit-hit RAM marked unreliable; an oversized repository checkout is `LIMIT_REACHED` + `repo_size_limit` (not `command_limit_hit`/`setup_error`), with the reason in evidence and no install/build steps recorded. Configurable CPU/memory/time/checkout limits do not change the report schema version.

## Out of scope in F1.2

Populating sections (E3-E6), rendering them (E2), exposing them through MCP (E8), and changing `JobReport` or any running code.
