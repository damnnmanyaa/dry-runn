# Security boundary validation (F7.8)

**Status (2026-12-27): validation harness, checks and F7.9 preview-access checks implemented; production boundary NOT validated.**
No Modal account, credentials or pushed image exist in this environment, so the gated Modal provider and security suites were **skipped, not passed**. Local Docker checks ran and passed separately, but Docker remains a development-only provider and is **not production security validation**. Production claims are withheld until the gated Modal suites run on a real account and pass; see [Running production validation](#running-production-validation).

This document is the F7.8 threat model and requirement-to-check checklist for spec §12 (12.1–12.4). It is linked from [README](../README.md), [architecture](./architecture.md), [API](./api.md) and [decisions](./decisions.md).

## Threat model

**Assets to protect**

- Host and operator credentials: API keys (`DRY_RUNN_API_KEYS`), admin token, LLM key, provider credentials (`MODAL_TOKEN_ID`/`MODAL_TOKEN_SECRET`), any host env/secrets.
- Host filesystem and local services, including the Docker socket and other local processes.
- Provider control plane, account resources and budget.
- Other jobs' files, processes, previews and reports.
- Internal infrastructure (private/link-local/metadata endpoints, Modal resources, SQLite store).
- Integrity/honesty of reports and previews; users viewing untrusted application content.

**Adversarial inputs and trust boundaries**

| Boundary | Untrusted input | Expected control |
| --- | --- | --- |
| Public API / web / MCP → jobs | Repository URL, API key, request bodies, report IDs | URL validation, auth/ownership, quotas/rate limits, kill switch, request size cap, redaction |
| Host service → sandbox provider | Repository URL and detected setup commands | Provider credentials stay host-side; no host env/mounts/secrets passed; per-job isolation; network/resource limits |
| Sandbox → network | Repository code, scripts, package lifecycle hooks | Default-deny TLS/443 allowlist; private/link-local/metadata and IP-literal blocking; DNS filtering |
| Sandbox → host/other jobs | Files, processes, local listeners, preview ports | Separate sandbox/VM; no shared mounts; preview isolation; no i6pn/private job networking |
| Sandbox/probe → reports/logs | Untrusted stdout/stderr, file contents, errors | Bounded capture, best-effort redaction, `.env` never read, secret-like evidence paths rejected, evidence audit |
| Preview client → untrusted app | Browser content from the repository | Untrusted label, expiry and destruction, limited published ports; secure hosted preview policy is F7.9 |

**Assumptions and trust limits**

- Modal VM runtime provider isolation is a vendor-documented claim, **not independently verified** here or by a penetration test. Local Docker shares a host daemon/kernel and is explicitly development-only.
- The host service and its env are trusted; repository code is hostile.
- Pattern-based redaction is best-effort, not a complete secret scanner.
- No compliance certification or external pen-test is in scope.

## Requirement-to-check matrix (spec §12)

Status legend: **PASS (automated)** = deterministic unit/API test passed; **PASS (local Docker only)** = gated Docker test passed and is NOT production validation; **SKIPPED (no Modal credentials)** = gated Modal live check was not run; **GAP** = documented limitation or unimplemented control.

### §12.1 Sandbox isolation

| Requirement | Control | Check / evidence | Status | Residual / note |
| --- | --- | --- | --- | --- |
| Run repository code in an isolated environment | Modal `runtime: "vm"` provider; Docker development provider kept separate | `tests/sandbox/modal-provider.test.ts` asserts VM runtime + provider contract; `tests/security/modal-security.integration.test.ts` (cross-job/env/mounts); `docs/architecture.md` | PASS (automated contract); **SKIPPED (no Modal credentials)** for live isolation; local Docker is development-only | Provider vendor isolation claim unverified without live run/F7.8 account |
| Do not expose host credentials | Provider create passes no env/secrets/OIDC token; credentials host-only | `tests/security/docker-security.integration.test.ts` checks seeded host env sentinel absent inside container; `tests/security/modal-security.integration.test.ts` checks sentinel + Modal/API secrets; `tests/sandbox/modal-provider.test.ts` create params exclude env/secrets; F7.7 tests | PASS (automated + local Docker only); **SKIPPED (no Modal credentials)** | Docker caveat: host env not passed by provider, but container runtime/daemon assumptions remain |
| Do not mount sensitive host directories | No volumes/host binds in Modal create params; Docker no `Binds`; local path checks | `tests/sandbox/modal-provider.test.ts`; `tests/sandbox/docker-provider.test.ts` asserts no `Binds`/`Env`; `tests/security/docker-security.integration.test.ts` `/proc/mounts` + host path absence; Modal live mounts check | PASS (automated + local Docker only); **SKIPPED (no Modal credentials)** | Provider/config changes must keep `volumes`/`binds`/`secrets` empty |
| Apply CPU and memory limits | Shared `DRY_RUNN_LIMIT_*`; Modal request+hard limits; Docker `Memory`/`MemorySwap=Memory`/`NanoCpus` | `tests/jobs/limits.test.ts`; `tests/sandbox/modal-provider.test.ts`; `tests/sandbox/docker-provider.test.ts`; gated Docker `tests/sandbox/docker.integration.test.ts` asserts `cpu.max`, `memory.max`, OOM exit 137; Modal live OOM check | PASS (automated config); PASS (local Docker only) for CPU/memory/OOM; **SKIPPED (no Modal credentials)** | No configurable sandbox disk quota; see §Gaps |
| Apply execution time limits | Step timeouts from limits; timeout exit 124; Modal hard sandbox lifetime; Docker per-step/preview expiry | `tests/engine/engine.test.ts` custom timeouts; `tests/api/app.test.ts` timeout outcome; gated Docker timeout test + `destroyAll()===0`; Modal live exec timeout check | PASS (automated); PASS (local Docker only); **SKIPPED (no Modal credentials)** | Local Docker has no autonomous sandbox wall-clock lifetime beyond step/preview timeouts |
| Restrict network access | F7.3 default-deny TLS/443 allowlist; blocked private/metadata/IP literals; DNS filtering; redirects | `tests/sandbox/network-policy.test.ts`; `tests/sandbox/modal-provider.test.ts` SDK policy; `tests/sandbox/modal.integration.test.ts` live GitHub allowed/blocked; `tests/security/modal-security.integration.test.ts` blocked egress; Docker gap documented | PASS (automated policy tests); **SKIPPED (no Modal credentials)** for live network/egress enforcement; **GAP local Docker** | TLS SNI routes do not decrypt traffic: residual domain-fronting caveat; ECH unsupported; local Docker egress unrestricted |
| Prevent unauthorized access between jobs | Separate Modal VM per job; Docker separate containers; no shared volumes; preview port isolation; no i6pn | `tests/sandbox/modal-provider.test.ts` distinct handles/no i6pn; `tests/security/docker-security.integration.test.ts` marker + preview isolation; Modal live marker/tunnel-isolation check | PASS (contract + local Docker only); **SKIPPED (no Modal credentials)** | Local Docker containers share a bridge; container-to-container IP traffic may be possible via Docker networking and is not production isolation. Modal live pair test pending |
| Destroy environments after completion or expiry | Engine `finish`/runtime cleanup destroys on success/failure/limit/timeout; preview expiry destroys; startup `destroyAll` sweeps | `tests/engine/engine.test.ts` cleanup failure + limit-hit cleanup; `tests/api/app.test.ts` preview expiry + delete; gated Docker OOM/timeout/security tests assert `destroyAll()===0`; Modal live destroy/destroyAll cleanup check | PASS (automated); PASS (local Docker only); **SKIPPED (no Modal credentials)** | Provider auto-termination/lifetime teardown on Modal unverified live; cleanup failures are surfaced but may leave external resources |

### §12.2 Secrets and environment variables

| Requirement | Control | Check / evidence | Status | Residual / note |
| --- | --- | --- | --- | --- |
| Never expose secrets in reports | Shared redaction on store/report/AI/API/MCP output; credential URLs rejected; `.env` unread; API keys stored hashed/host-only | `tests/security/redaction.test.ts`; `tests/security/store-redaction.test.ts`; `tests/security/mcp-redaction.test.ts`; F7.7 API tests in `tests/api/app.test.ts`; `tests/engine/report/*` evidence/issue tests | PASS (automated API/unit) | Best-effort patterns; unknown high-entropy values without a known shape may not be detected; no live Modal account check |
| Never expose credential values in logs | Redaction on log capture/append/bound; provider errors redacted; no secret logging in startup/provider config | `tests/security/redaction.test.ts`; `tests/security/store-redaction.test.ts`; F7.7 API/SSE tests; config tests assert no secret echo in errors; gated Docker env sentinel test | PASS (automated + local Docker sentinel) | Docker runtime/daemon not audited; Modal live env/log check skipped |
| Do not automatically supply user credentials to repository code | Provider create passes no env/secrets/OIDC/volumes; sandbox gets no LLM/API/provider credentials; `.env` values never read | `tests/sandbox/modal-provider.test.ts`; `tests/sandbox/docker-provider.test.ts`; `tests/security/docker-security.integration.test.ts`; Modal live env check | PASS (automated + local Docker only); **SKIPPED (no Modal credentials)** | Host service env remains outside contract; operator must not add secrets to image/commands |
| Redact sensitive information from captured output | Shared redaction before persistence/output | Same F7.7 suites (`tests/security/*redaction*.test.ts`, API redaction tests) | PASS (automated) | Best-effort boundary; see report-schema redaction limits |

### §12.3 Network security

| Requirement | Control | Check / evidence | Status | Residual / note |
| --- | --- | --- | --- | --- |
| Explicit network policy for hosted sandbox | Baseline TLS/443 allowlist + validated extra hosts, Modal Outbound Policy default deny | `tests/sandbox/network-policy.test.ts`; `tests/sandbox/modal-provider.test.ts`; `tests/sandbox/modal.integration.test.ts`; `docs/decisions.md` D12/F7.3 | PASS (automated policy/config); **SKIPPED (no Modal credentials)** for live enforcement | Local Docker provider reports `enforced:false` and does not enforce egress |
| Controlled network access for setup; arbitrary outbound denied by default | Only allowlisted TLS SNI destinations; plain HTTP/SSH/git protocol/other ports/IP literals denied; redirects fail on new connection | `tests/sandbox/network-policy.test.ts` destination/edge tests; `tests/sandbox/modal-provider.test.ts` SDK policy; Modal live allow/block suite; Docker gap documented | PASS (automated policy); **SKIPPED (no Modal credentials)** live; **GAP local Docker** | Repositories using third-party CDNs/raw hosts fail unless owner adds public host; live Modal DNS/redirect behaviour unverified |
| Block private/internal and metadata endpoints (including 169.254.169.254) | Default deny + no IP/CIDR routes; Modal private/link-local/reserved protections; policy validator rejects private/IP entries | `tests/sandbox/network-policy.test.ts`; `tests/sandbox/modal-provider.test.ts`; Modal live blocked metadata check | PASS (automated policy/config); **SKIPPED (no Modal credentials)** live | Live metadata/DNS behaviour relies on Modal Outbound Policy; unverified |
| DNS rebinding/redirect protections | Modal TLS SNI destination pinning; default-block DNS filtering; no wildcard-all; destination checker tests | `tests/sandbox/network-policy.test.ts`; `tests/sandbox/modal.integration.test.ts`; doc caveat | PASS (automated config/tests); **SKIPPED (no Modal credentials)** live | TLS routes do not decrypt; TLS SNI domain-fronting caveat; ECH unsupported; re-validate in live F7.8 pass |

### §12.4 Preview security

| Requirement | Control | Check / evidence | Status | Residual / note |
| --- | --- | --- | --- | --- |
| Treat preview applications as untrusted | Preview UI labels untrusted; sandbox has no credentials; isolated frame/presentation per existing policy | Manual/source check: `web/index.html` untrusted-preview banner; `docs/spec.md`; Docker security env test | PASS (automated/UI policy); local Docker only for provider env | Preview app remains adversary; UI label is not an auth control |
| Do not expose sandbox credentials | No credentials injected into sandbox; reports/logs redacted; previews served from sandbox without creds | Same §12.2 checks + Docker security env test; Modal live env check | PASS (automated + local Docker only); **SKIPPED (no Modal credentials)** | Operator must ensure sandbox image/app has no embedded secrets |
| Isolate preview access | Docker publishes preview on `127.0.0.1` only; Modal hosted previews disabled by default (`DRY_RUNN_HOSTED_PREVIEW=1` opt-in) and use per-preview Modal Connect Tokens only for published ports (no raw encrypted tunnels); owner-only API overlay/`/preview-access`, cross-job 404/401 | `tests/jobs/preview-config.test.ts`; `tests/sandbox/modal-provider.test.ts` Connect Token base/tokenized URLs, no encryptedPorts; `tests/api/app.test.ts` hosted preview access owner-only + cross-job 404 + unauth 401; gated Docker preview isolation; Modal live Connect Token cross-preview/base-URL checks | PASS (automated + local Docker only); **SKIPPED (no Modal credentials)** live | **Residual:** Connect Token URL is a bearer capability (URL holder can view until expiry), no app login/custom domain; safe base URL stored, tokens only in memory/owner responses; raw tunnels removed; production validation pending |
| Apply expiration policies | 25-minute engine expiry, SIGTERM→SIGKILL→destroy, cleanup record/log; runtime logs/metrics preserved | `tests/api/app.test.ts` preview expiry; `tests/jobs/shutdown.test.ts`, `tests/jobs/recovery.test.ts`, `tests/api/app.test.ts` preview-expiry tests; gated Docker timeout/cleanup tests | PASS (automated + local Docker only) | F7.9 final hosted lifetime/domain policy open; Docker lacks autonomous sandbox wall-clock lifetime |
| Avoid exposing internal infrastructure | No host mounts/env/Docker socket; Modal private/link-local/metadata blocking; no raw preview tunnels; Connect Token forwards only published app port | Docker security mounts/host-path checks; Modal provider no volumes/i6pn/encryptedPorts + Connect Token tests; F7.3 policy tests; Modal live mounts/network/preview check | PASS (automated + local Docker only); **SKIPPED (no Modal credentials)** live | Local Docker bridge/shared daemon caveats; live Modal verification pending |
| Ensure one job cannot access another job's preview | Preview access scoped to job owner: `/jobs/:id/preview-access`, job/result/report/SSE overlay require owner key; other key/unauthenticated 404/401; Docker loopback per job; Modal separate VM + Connect Token host blocked by outbound allowlist | `tests/api/app.test.ts` cross-job preview-access/report 404 + unauth 401; gated Docker preview isolation; Modal live cross-preview/base-URL checks | PASS (automated + local Docker only); **SKIPPED (no Modal credentials)** live | A leaked owner capability URL remains usable by whoever holds it until expiry; no app login; other jobs still blocked by policy/ownership |

## Validation runs actually executed (2026-12-27; F7.9 checks added)

### Deterministic/unit suites (no production claim)

- `npm run typecheck` — pass.
- `npm run build` — pass.
- `npm run test` — **402 passed / 21 skipped** (skipped = gated Docker integration/security files, Modal live/security suites and other gated tests). Existing F7.3–F7.7 suites plus F7.9 preview config/access/ownership/expiry tests remain green.
- Scoped Biome check on changed files — clean; repo-wide lint retains pre-existing `.github` YAML formatting errors and warnings in untouched report files.

### Local Docker gated checks (development provider only, NOT production validation)

- `DOCKER_INTEGRATION=1 npx vitest run tests/security/docker-security.integration.test.ts tests/sandbox/docker.integration.test.ts -t '^(?!.*runs setup validation against a real repository).*' --no-file-parallelism` — **15 passed / 1 skipped**; 0 leftover `dry-runn.repo` containers. (Run sequentially: parallel files share the app's tagged-container `destroyAll` sweep.)
  - Security suite (2): no host env sentinel/credential-like env in sandbox; no Docker socket/host path/mount; separate filesystem marker; cross-job preview listener not reachable via 127.0.0.1; failure cleanup.
  - Provider/limits suite (13): CPU/memory quotas, OOM 137, timeout 124, preview reachability/expiry, cleanup `destroyAll()===0`; network-dependent `is-odd` test excluded after prior external-network stalls.
  - CPU quota (`cpu.max=100000 100000`), memory hard cap (`memory.max=96 MiB`), OOM exit 137, timeout exit 124, cleanup `destroyAll()===0`; network-dependent `is-odd` setup test excluded because it stalled on external network in earlier runs.
- **Docker gaps confirmed:** no outbound network policy enforcement (reported `enforced:false`), shared bridge networking cannot provide production inter-job network isolation, no configurable disk quota, no autonomous sandbox wall-clock lifetime beyond step/preview timeouts.

### Modal live checks (production candidate) — NOT RUN

- `tests/sandbox/modal.integration.test.ts` — **2 skipped**.
- `tests/security/modal-security.integration.test.ts` (including Connect Token preview reachability/isolation and base-URL denial) — **2 skipped**.
- Reason: `DRY_RUNN_SANDBOX_PROVIDER=modal` live tests require `MODAL_LIVE_TEST=1`, `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET` and a pushed/pullable `DRY_RUNN_MODAL_IMAGE`; no account, credentials or image are configured in this environment. No results are fabricated or inferred from vendor docs.
- Therefore the Modal production security boundary is **UNVALIDATED**. Spec §12.1–12.4 controls remain **pending live proof**; F7.9 secure hosted preview and any public untrusted-execution claim are withheld.

## Running production validation

When the owner has created a Modal workspace with a spend cap, exported credentials into the server/test shell (never committed), and pushed `dry-runn-sandbox` from `docker/sandbox.Dockerfile`:

```sh
cd /Users/damnnmanyaa/dry-repo

MODAL_LIVE_TEST=1 \
MODAL_TOKEN_ID=... \
MODAL_TOKEN_SECRET=... \
DRY_RUNN_MODAL_IMAGE=ghcr.io/<owner>/dry-runn-sandbox:<tag> \
npx vitest run \
  tests/sandbox/modal.integration.test.ts \
  tests/security/modal-security.integration.test.ts
```

The gated live suites must prove, on the real account: VM runtime creation with no host env/mounts/secrets; two-job filesystem and preview isolation; blocked unapproved egress, metadata/IP literals and DNS/redirect edges; allowed GitHub setup; CPU/memory/time limits stop execution with cleanup (`destroyAll()===0`); failures clean up; no leftover app sandboxes/containers. Record the command, commit, provider region/limits, pass/fail counts and any skipped item here or in the PR. Any failure or unprovisioned step must be reported as **NOT VALIDATED**, never as a passing boundary.

Recommended separate local check (not production validation):

```sh
DOCKER_INTEGRATION=1 npx vitest run \
  tests/security/docker-security.integration.test.ts \
  tests/sandbox/docker.integration.test.ts
```

## Residual risks and limitations (no critical finding hidden)

1. **BLOCKING — Modal production boundary not validated live.** No Modal account/credentials/image; all Modal isolation, egress, limit, OOM, lifetime, tunnel and cleanup claims remain vendor-documented/unverified. No production execution or hosted public preview claim.
2. **Local Docker is not production-safe:** shared host daemon/kernel and bridge network; no egress policy enforcement; container-to-container IP reachability may exist; no sandbox disk quota; no autonomous sandbox wall-clock lifetime.
3. **Network policy caveats:** TLS SNI routes do not decrypt traffic; Modal documents a residual TLS domain-fronting risk; Encrypted Client Hello is unsupported; repositories need third-party CDNs/raw hosts added explicitly; live DNS/redirect/private-IP enforcement pending.
4. **Hosted preview token (F7.9, unvalidated live):** hosted Modal previews are disabled by default and require `DRY_RUNN_HOSTED_PREVIEW=1`; owner-only Connect Token URLs are bearer capabilities (URL holder can view until 25–30 min expiry), with no app login/custom domain. Tokens are never persisted/logged and raw tunnels are removed, but live Modal token reachability/base-URL denial/expiry are skipped until an account exists.
5. **Disk quotas unsupported:** Modal JS SDK and portable Docker expose no configurable build/install sandbox disk cap; only the 1 GiB source checkout guard is enforced.
6. **Secret redaction is pattern-based and best-effort:** unknown high-entropy secrets or unusual encodings may evade detection; `.env` values remain unread; live Modal logs/env not audited yet.
7. **Operational/auth gaps:** kill switch drains (does not force-terminate active sandboxes); API keys/admin token are env-only (restart rotation); rolling quota counters reset on restart; public `/health`/`/status` need edge rate limiting in hosting; SQLite is single-process/single-host.
8. **No independent assurance:** no penetration test, compliance certification or vendor audit; provider isolation relies on Modal claims until live checks and F7.8 validation pass.
