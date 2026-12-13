# Prototype v0 codebase audit

**Feature:** F1.1 — Audit existing codebase (Parent epic: #35 E1)
**Audited commit:** `6b51126` (`origin/main`, squash merge of #34, includes Prototype v0 through #33)
**Audit branch:** `feat/F1.1-codebase-audit`
**Date:** 2026-12-10
**Method:** Read every source, test, page and Docker file; re-verified each claim below against the code and by running lint, typecheck, tests, production build and the gated Docker integration test. This document changes no code.

Status vocabulary: **Implemented** (works and is exercised), **Partial** (exists but limited or incomplete against the spec), **Missing** (absent), **Problematic** (works in the narrow path but has a defect or risk that later Features must address).

---

## 1. Verdict against spec §3.1

| Capability (spec 3.1) | Status | Evidence |
| --- | --- | --- |
| TypeScript project | Implemented | `package.json:9-33`, `tsconfig.json`, `tsconfig.build.json`, `biome.json` |
| HTTP API | Implemented | `src/api/app.ts:27-108` (routes below) |
| Job lifecycle and result model | Implemented | `src/jobs/lifecycle.ts:1-24`, `src/jobs/types.ts:1-66` |
| In-memory job storage | Implemented, Problematic | `src/jobs/store.ts:22-74`; unbounded `Map`, `expiresAt` never set (`store.ts:34`) |
| Sandbox provider interface | Implemented | `src/sandbox/provider.ts:1-32`; also `src/sandbox/stub.ts` |
| Docker sandbox implementation | Implemented, development only | `src/sandbox/docker.ts:85-201`; limits at `docker.ts:103-110` |
| Repository detection: npm, Yarn, pnpm, static | Partial | `src/detect/detect.ts:21-56`; fixture tests `tests/detect/detect.test.ts`; root-level only, no monorepo/subdirectory support |
| Setup RAM estimation from measured container peak | Implemented, uncalibrated | `src/jobs/ram.ts:3-44`; sampling in `src/api/jobs.ts:70-82`, `172-185`; `SETUP_RAM.calibrated: false` (`ram.ts:8`) |
| MCP server over stdio | Implemented | `src/mcp/index.ts:1-6`, `src/mcp/server.ts:15-96`, `src/mcp/api-client.ts`; three tools, no cancel |
| Web application | Partial | `web/index.html`, `web/app.js`, `web/style.css`; submit/poll/report work, preview never renders (finding P1) |
| Local application preview | Implemented, Problematic | `src/jobs/preview.ts:5-96`; loopback binding `src/sandbox/docker.ts:24`, `87-90`; fixed port list `preview.ts:5` |
| Unit tests, lint, typecheck, build | Implemented; lint currently failing | 11 test files, 63 passing + 1 skipped; lint findings listed in §8 |

## 2. Preserved contracts (must not break)

### HTTP routes (`src/api/app.ts`)

| Method and path | Status/body | Source |
| --- | --- | --- |
| `GET /`, `/style.css`, `/app.js` | 200, static file from `web/` (whitelist only) | `app.ts:20-24`, `38-43` |
| `GET /health` | 200 `{"status":"ok"}` | `app.ts:45-47` |
| `POST /jobs` `{repoUrl}` | 202 `Job`; 400 invalid URL or body | `app.ts:48-62`, `jobs.ts:60-65` |
| `GET /jobs/:id` | 200 `Job`; 404 unknown | `app.ts:63-69` |
| `GET /jobs/:id/result` | 200 `JobReport` only when `lifecycle === "DONE"`; 404 "result not ready" otherwise; 404 unknown | `app.ts:70-79` |
| anything else | 404 `{"error":"not found"}`; failures mapped at `app.ts:82-86` | `app.ts:81` |

`repoUrl` must be `https://github.com/OWNER/REPO` with owner/repo matching `[A-Za-z0-9_.-]+` (`jobs.ts:36-59`).

### Domain vocabulary

- Lifecycle: `QUEUED, CLONING, DETECTING, INSTALLING, BUILDING, RUNNING, DONE, EXPIRED` (`lifecycle.ts:1-10`).
- Outcome: `SUCCESS, PARTIAL, FAILED, TIMED_OUT, LIMIT_REACHED` (`lifecycle.ts:12-19`).
- Step status: `succeeded, failed, skipped` (`types.ts:19-25`); `skipped` is defined but never produced.
- `Job`: `id, repoUrl, lifecycle, outcome, createdAt, updatedAt, expiresAt, report` (`types.ts:56-66`).
- `JobReport`: `repository, description, detectedCommands, executedCommands, setupRam, runtimeRam, preview, summary, logs, errors` (`types.ts:37-52`).
- Log bounds: 200 lines of 2,000 chars (`store.ts:5-6`, `48-65`); each step logs the last 40 lines (`jobs.ts:31`, `325-331`).
- Error codes used for outcomes: 124 → `TIMED_OUT`, 137 → `LIMIT_REACHED`, other non-zero → `FAILED` (`jobs.ts:26-27`, `312-316`).

### Tests that encode these contracts

`tests/api/app.test.ts` (33 cases incl. success, failed install, timeout, OOM, clone failure, unsupported, static, preview, expiry), `tests/jobs/{lifecycle,store,ram}.test.ts`, `tests/detect/detect.test.ts`, `tests/sandbox/{stub,docker-stream,docker-provider,docker.integration}.test.ts`, `tests/mcp/{api-client,server}.test.ts`.

## 3. Spec §3.2 limitations — verified

| Limitation | Confirmed | Evidence |
| --- | --- | --- |
| Jobs lost after restart | Yes | `InMemoryJobStore` uses a `Map` (`store.ts:23`); no persistence |
| Sandbox uses local Docker | Yes | `src/server.ts:9-12`; Docker Desktop socket discovery `docker.ts:202-214` |
| Docker is not a production isolation boundary | Yes | Bridge network, root in container, no seccomp profile, no pids/disk caps (`docker.ts:100-111`); no egress policy |
| Runtime RAM not implemented | Yes | `runtimeRam` is always `null` (`jobs.ts:347`) |
| RAM margin uncalibrated | Yes | `calibrated: false` (`ram.ts:8`) |
| Authentication absent | Yes | No auth handling in `app.ts`; no headers checked |
| Quotas and rate limiting absent | Yes | No counters or limits in `app.ts` |
| Benchmark/success rate absent | Yes | No benchmark fixtures or CI |
| Preview local only | Yes | Loopback binding and `PREVIEW_HOST` (`docker.ts:24`, `87-90`) |
| No public preview domain/service | Yes | Documented in README "Preview policy" |

## 4. Implemented

1. **End-to-end setup run.** `src/api/jobs.ts:67-250` clones (`jobs.ts:130-138`), reads branch and commit (`jobs.ts:139-150`), lists files and `package.json` (`jobs.ts:253-272`), detects (`155`), installs and builds (`157-192`), estimates RAM (`89-127`), tries a preview (`196-228`) and always destroys the sandbox (`243-249`, `finish` at `89-108`).
2. **Docker provider.** One container per job, `sleep infinity`, no privileged mode, no mounts, no environment (`docker.ts:85-115`); 4 GB / 2 CPUs / 10 min from settings (`docker.ts:13-19`); exec with timeout and multiplexed-stream decoding (`docker.ts:117-142`, `docker-stream.ts`); cgroup peak via `max_usage` (`docker.ts:144-152`); published-port lookup (`154-168`); startup sweep `destroyAll` (`170-186`).
3. **Detection.** Lockfile precedence, `packageManager` field, npm default marked ambiguous; install/build/run selection (`detect.ts:21-141`).
4. **MCP.** Three tools over the HTTP API with zod schemas and structured content (`src/mcp/server.ts:15-96`); stdio entry (`index.ts`).
5. **Web UI.** Submit, poll every 500 ms, render job status and report fields (`web/app.js:1-80`), untrusted-preview banner markup (`web/index.html:33-37`).
6. **Preview.** Detached start, port probe loop, expiry timer destroying the sandbox and setting `EXPIRED` (`preview.ts:38-96`); static sites served by `docker/static-server.mjs` copied into the image (`docker/sandbox.Dockerfile:9`).
7. **Tooling.** Scripts `dev, build, start, typecheck, test, lint, sandbox:image, mcp` (`package.json:10-20`); fixtures under `tests/fixtures/`.

## 5. Partially implemented (against the spec)

1. **Report model vs spec §7.1-7.11.** Present: repository info, commands, RAM, preview, summary, logs, errors. Absent: analysis status header fields, project overview, technology stack with versions, directory tree, architecture, system requirements beyond RAM, local setup instructions, environment/configuration, contribution information, issues/warnings section, developer notes, evidence references.
2. **Description generation (§5.5, §7.2).** `description` is always `null` (`jobs.ts:347`); no README or metadata analysis.
3. **Outcome model (§6.2).** Spec lists `SUCCESS, FAILED, SKIPPED, TIMED_OUT, NOT_SUPPORTED`; code has `SUCCESS, PARTIAL, FAILED, TIMED_OUT, LIMIT_REACHED` and step status `skipped` is never emitted. Mapping needs a decision in F1.2/F1.3.
4. **Runtime validation (§6.3-6.4).** A preview is attempted, but startup/accessibility are not separate results, the run command is not an executed command, and no runtime RAM/CPU/duration is recorded.
5. **Detection coverage (§6.5).** Root-level only; monorepos, subdirectory apps and Dockerfile/Spring Boot are unsupported (the last two are explicitly out of the described v1 scope, but monorepos are not addressed).
6. **MCP (§13).** Three tools; no `cancel_job`; `get_job_result` output schema is `z.any()` (`server.ts:82-85`); SDK/client matrix and Tasks support remain open.
7. **Preview (§9.4-9.5 UI).** Fixed port list only; no searchable/expandable logs, no copy buttons, no section navigation.

## 6. Missing

- Persistent storage, retention policy, job expiry other than preview expiry (`expiresAt` never written).
- Authentication, quotas, rate limits, global concurrency cap, kill switch.
- CPU/disk measurement, runtime RAM, runtime duration.
- Repository size cap (spec 7.7 / D20); shallow clone only.
- Secret redaction from logs and reports.
- README/technology-stack/tree/entry-point/contribution analysis; AI explanations.
- Benchmark set (D19) and CI.
- Public/hosted sandbox provider and preview domain.
- Job cancellation.
- `docs/SPEC.md` and `docs/BACKLOG.md` links referenced by AGENTS.md do not resolve; the files are `docs/spec.md` and `docs/backlog.md` (case differs, and GitHub paths are case-sensitive).

## 7. Problematic (defects and risks)

**P1 — Preview never reaches the UI.** `renderPreview` is defined at `web/app.js:82` and never called; `renderReport` runs `54-80` and ends at `show(resultSection)` (`79`). The preview section stays hidden even when `report.preview` exists. Also fails lint (`noUnusedVariables`).

**P2 — Contradictory summary text.** `successSummary` always appends "The run command … was detected but not started; serving and preview come later" for Node projects (`jobs.ts:307-319`), while the runner does start it through `openPreview` (`jobs.ts:202-205`). On success the summary reads "…not started… Preview available at …".

**P3 — Started preview is not recorded.** The run command is executed (`preview.ts:41-43`) but `executedCommands` only contains clone/install/build (`jobs.ts:263-270`). Spec §6.2 requires every attempted command to be recorded.

**P4 — Runtime outcome conflated.** If the preview does not start, the job still reports `SUCCESS` with only a sentence in the summary (`jobs.ts:207-215`). Spec §6.4 requires separate install, build, startup and accessibility results.

**P5 — Report unavailable after expiry.** `GET /jobs/:id/result` requires `lifecycle === "DONE"` (`app.ts:71-77`); once the preview expires the job is `EXPIRED`, so its retained report returns 404.

**P6 — Invalid JSON returns 500.** `JSON.parse` in `readJson` (`app.ts:97`, read at `90-101`) throws inside the outer catch (`app.ts:82-86`), producing 500 instead of a 400 for malformed bodies. Request bodies are also unbounded.

**P7 — Job store grows without bound.** No eviction, retention or `expiresAt` handling (`store.ts:23`, `34`); a long-running server keeps every job and its logs.

**P8 — Static server containment uses a prefix check.** `path.startsWith(root)` (`docker/static-server.mjs:22`) accepts a sibling such as `/workspace-evil` for root `/workspace`, and dotfiles are served. Exploitation requires such a path to exist in the container; still a real weakness.

**P9 — Development isolation must not be over-read.** Bridge network with unrestricted egress, root user inside the container, no pids/disk caps, no read-only rootfs, default seccomp (`docker.ts:100-111`). Matches the documented limitation, but any report text must keep saying so.

**P10 — Fixed preview ports.** Only 3000, 5173, 8080 and 4321 are published (`preview.ts:5`); apps on other ports report "preview did not start".

**P11 — Accessibility.** Empty anchor text until JavaScript fills it (`web/index.html:35`); also fails `lint/a11y/useAnchorContent`.

**P12 — Pre-existing lint failures unrelated to this audit** (details in §8).

## 8. Checks executed on this branch

| Check | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | **exit 1**, pre-existing: `.github/issue_template/{config,epic,feature}.yml` and `.github/labels.yml` formatting; `web/app.js:82` unused `renderPreview`; `web/index.html:35` anchor content |
| Typecheck | `npm run typecheck` | exit 0 |
| Unit tests | `npm run test` | 63 passed, 1 skipped (the Docker integration test is opt-in) |
| Docker integration | `DOCKER_INTEGRATION=1 npx vitest run tests/sandbox/docker.integration.test.ts` | 1 passed; container created, command ran, peak memory read, container destroyed; 0 containers left |
| Production build | `npm run build` | exit 0 |
| Local image | `docker images` | `dry-runn-sandbox:dev` (image renamed in F1.5; the audited image tag was the previous product name) present |

The lint failures exist at `6b51126` before this branch; this Feature adds documentation only.

## 9. Reusable pieces for the Core Analysis Engine (input to F1.6)

| Module | Responsibility today | Reuse |
| --- | --- | --- |
| `src/jobs/{lifecycle,types,store}.ts` | Job and report model, in-memory store | Shared contract; extend, do not fork |
| `src/api/jobs.ts` `runJob` | Orchestrates clone → detect → install → build → RAM → preview | Becomes the engine entry point; split orchestration from transport |
| `src/detect/*` | Deterministic setup plan | Reused as-is inside the engine |
| `src/sandbox/*` | Provider boundary + Docker implementation + stream decoding | Reused behind the engine |
| `src/jobs/ram.ts`, `preview.ts` | Measurement and preview policies | Reused by the engine |
| `src/api/app.ts` | HTTP adapter | Keep thin; must not own analysis logic |
| `src/mcp/*` | MCP adapter over the API | Keep thin; later point directly at the engine |
| `web/*` | Presentation | Keep free of analysis logic |
| `tests/helpers/*` | Fake provider and test server | Reuse for engine tests |

## 10. Divergences to resolve in later E1 Features

- Report schema (§7, §11.3) has no version and lacks most sections — F1.2.
- API requirements must define runtime/accessibility result fields, error codes (400 vs 500) and result availability after expiry — F1.3.
- Naming: package, page title, MCP server name and logs used the previous product name — resolved by F1.5 (see the F1.5 PR).
- Engine boundaries: orchestration currently lives in the HTTP layer (`src/api/jobs.ts`) — F1.6.

## Out of scope for F1.1

No code changes, no fixes, no architectural decisions. Findings above are recorded for F1.2-F1.6 and Epics E2-E8.
