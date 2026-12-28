# Hosted sandbox provider evaluation (F7.1)

**Status:** [D23](./decisions.md#d23-use-modal-sandboxes-vm-runtime-as-the-primary-hosted-sandbox-provider) accepted by the owner on 2026-12-24; F7.2 implements the Modal VM runtime adapter. No live account exists yet, so pricing/quota/region claims remain unverified until the live gated tests run.
**Date of research:** 2026-12-03.
**Scope:** choose the production sandbox direction for E7 (spec §11.5, §12.1–12.4, D21). No accounts were created, no infrastructure was provisioned, no provider code was written, and no provider pricing or quotas were tested against a live account. All vendor claims below are from public primary documentation accessed on 2026-12-03; they remain **unverified** until confirmed in a real account during F7.2/F7.8.

## F7.2 implementation status

F7.2 implements `ModalSandboxProvider` behind `SandboxProvider` with `runtime: "vm"`, a registry image from `DRY_RUNN_MODAL_IMAGE`, provider-default region (no region pin), host-side `MODAL_TOKEN_ID`/`MODAL_TOKEN_SECRET`, encrypted tunnels for the published preview ports, managed tags for startup `destroyAll` cleanup, and no host mounts, secrets, env or OIDC identity token passed to the sandbox. F7.3 adds the Modal Outbound Policy baseline at creation: TLS SNI routes for the approved GitHub/npm/Yarn/PyPI hosts plus validated `DRY_RUNN_NETWORK_EXTRA_HOSTS`, ending in `any().block()`; no plain HTTP/SSH/IP/CIDR routes. Fake-client contract tests cover create/exec/stats/exposePort/destroy/cleanup and the policy descriptor/SDK policy; live provider and live network smoke tests are gated by `MODAL_LIVE_TEST=1` plus credentials and skipped without them. F7.4 makes resource/time limits configurable and enforced: 2 CPU cores, 4096 MiB, 5m/10m/10m step timeouts, 60-minute Modal sandbox lifetime and a 1 GiB repository checkout guard by default (all env-overridable); Docker hard memory includes no swap. No configurable sandbox disk quota is exposed by the Modal JS SDK or portable Docker, so that is documented as a gap. F7.9 uses Modal Connect Tokens on the default encrypted provider host (no custom domain, no raw preview tunnels) behind `DRY_RUNN_HOSTED_PREVIEW=1`, with owner-only ephemeral access URLs and 25-minute default expiry (env 25–30). This is an implemented adapter, not a production-isolation or hosted-preview claim. F7.8 adds the [security boundary validation](./security-boundary-validation.md) matrix and gated security suites, but Modal live/network/limit/security/preview-token checks were skipped without an account/credentials/image and local Docker checks are development-only; production validation remains blocked (D25/D26).

## Requirements used for the comparison

From spec §11.5 and §12.1–§12.4:

1. **Isolation:** run untrusted repository code in its own isolated execution environment; no host credentials or sensitive host mounts; prevent cross-job access.
2. **Resource and time limits:** apply CPU and memory limits and execution time limits; destroy environments after completion or expiry.
3. **Network:** controlled outbound access for cloning/package installation, arbitrary outbound denied by default; no internal infrastructure exposure; preview ingress isolated and expiring.
4. **Secrets:** provider/application credentials stay on the host; repository code never receives them.
5. **Operability:** a provider API/SDK suitable for a Node/TypeScript service, custom image/template support for Node 24 + Python 3.11, lifecycle cleanup, observability, and a realistic cost/plan path for a solo-student project.
6. **Fit for Dry-runn:** runs may take up to ~20 min of setup/build plus a ~25–30 min preview; the provider API must sit behind the existing `SandboxProvider` interface (`create`, `exec`, `stats`, `exposePort`, `destroy`, `health`).

## Candidates compared

- **Modal Sandboxes** — per-sandbox gVisor or hardware-virtualized microVM (`runtime: "vm"`), managed serverless platform.
- **E2B Cloud** — per-session Firecracker microVM sandbox platform built for AI-agent code execution.
- **Fly.io Machines** — low-level hardware-isolated VMs with a REST API.
- **AWS Fargate (ECS)** — container tasks with a per-task isolation boundary in AWS.

## Summary matrix

`Documented` = stated in primary vendor docs on 2026-12-03. `Unverified` = must be confirmed in an account or by testing before relying on it. Modal/E2B/Fly/Fargate all remain unverified for live behaviour, pricing and quota values in our account.

| Requirement | Modal Sandboxes | E2B Cloud | Fly.io Machines | AWS Fargate |
| --- | --- | --- | --- | --- |
| Isolation boundary | Documented: gVisor or hardware-virtualized microVM (KVM, own Linux kernel); `runtime: "vm"` recommended for strongest isolation and Docker-in-sandbox | Documented: one Firecracker microVM per session, own kernel; open-source Apache-2.0 runtime | Documented: hardware-isolated VMs, one Machine per VM | Documented: each task has its own isolation boundary; does not share kernel, CPU, memory or ENI with another task |
| No host credentials / mounts | Documented: remote image-based sandboxes; secrets/OIDC/volumes are opt-in; no host filesystem mount is part of the default API — we must not attach host paths or inject credentials | Documented: remote microVM from templates; secrets/volumes opt-in; credentials can resolve at egress outside the guest — we must not inject host credentials or volumes | Documented: remote VM with blank ephemeral storage on every start; volumes opt-in; no host mount by default — we must not inject credentials | Documented: task isolation boundary; no host mounts; IAM task roles are opt-in — we must not pass credentials/task roles |
| CPU / memory limits | Documented: CPU/memory request + upper limits (`cpu`, `cpuLimit`, `memoryMiB`, `memoryLimitMiB`); default request 0.125 core / 128 MiB; limits cap bursting | Documented: template config `cpuCount`/`memoryMB`; Hobby up to 8 vCPU / 8 GiB; Pro/Enterprise up to 32 vCPU / 32 GiB on request | Documented: Machine CPU/RAM presets and updates | Documented: task CPU/memory combinations from 0.25 vCPU / 0.5 GB up to 32 vCPU / large memory tiers |
| Execution time limits | Documented: default sandbox lifetime 5 min; configurable `timeout` up to 24 h; optional `idle_timeout`; termination reasons distinguish timeout/memory/platform | Documented: max continuous runtime 1 h Hobby, 24 h Pro, custom Enterprise; pause/kill/timeout; lifecycle webhooks | Documented: long-running VMs; no built-in Dry-runn-style per-job timeout; our engine would enforce | Documented: task-level execution; our engine + ECS controls would enforce; tasks can be stopped |
| Outbound network control | Documented: no inbound by default; outbound public allowed by default unless `block_network` or an Outbound Policy is set; Outbound Policies allow/block per domain/CIDR, filter DNS when default-blocking, and can be changed while running; private/link-local ranges dropped | Documented: `allowInternetAccess: false` or explicit `allowOut`/`denyOut` by IP/CIDR/domain; default is internet enabled; domain filtering only HTTP 80/TLS 443 SNI/Host (no UDP/QUIC); default DNS 8.8.8.8 is opened unless `dnsServers` is configured; private/link-local ranges blocked; BYOP SOCKS5 supported; max 1,500 outbound TCP connections | Documented: public services are default-deny until exposed; Fly Proxy/TLS routing; private WireGuard network; static egress IPs optional. **Not documented as a per-sandbox egress allow/deny policy** — we would need our own proxy/firewall. | Documented: VPC subnets/security groups/NACLs, IAM, task ENI; egress policy is configured in our AWS network. |
| Inbound preview / access control | Documented: no inbound by default; `encrypted_ports` + Sandbox Connect Tokens (Bearer/query/cookie); `inbound_cidr_allowlist` only on encrypted/H2 tunnels; custom domains on Team/Enterprise (manual NS delegation, beta) | Documented: public URL `https://<port>-<sandboxid>.e2b.app`; new projects (since 2026-10-30) default to private traffic; private URLs require `e2b-traffic-access-token` header (403 without); `allowPublicTraffic` per sandbox; localhost-only services reachable by URL unless `exposeLocalhostPorts: false`; custom domain requires self-managed proxy (GCP VM + Caddy + Cloudflare), not turnkey | Documented: public services via Fly Proxy/TLS/Anycast; default-deny until a service is exposed; TLS certificates; custom domains supported; we build preview auth/expiry/token logic | Documented: ALB/NLB/CloudFront + target groups; `awsvpc` ENI; security groups; preview auth/expiry/routing is ours |
| Cleanup / lifecycle | Documented: `terminate()`, timeouts, idle timeout, explicit termination reasons (`timeout`, `memory_limit`, `user_terminated`, etc.), readiness probes | Documented: `kill()`/pause/resume/timeout; paused sandboxes kept unless retention set; lifecycle events/webhooks; API list/delete | Documented: stop/start/delete Machine; stopped Machine keeps rootfs and costs $0.15/GB/month; delete releases resources | Documented: stop task/service; Fargate task lifecycle; we own orphan cleanup, logs and teardown |
| Custom image / toolchain | Documented: named Images from a container registry or Dockerfile commands; JS/Go/Python SDKs; `runtime: "vm"` supports Docker in sandbox | Documented: Templates built from Dockerfile/custom base image with CPU/RAM config; TypeScript/Python SDKs; CLI | Documented: OCI image via Fly registry/Docker Hub; Machines API/CLI | Documented: OCI image in ECR; task definition |
| Observability | Documented: sandbox status/exit code/termination reason, metrics tab, cost attribution; per-sandbox logs not deeply reviewed | Documented: sandbox logs/metrics APIs; OTLP telemetry export; lifecycle webhooks | Documented: Machine state/region; logs/metrics depend on app/platform tooling | Documented: CloudWatch metrics/logs; X-Ray/GuardDuty optional |
| Public pricing snapshot (unverified, dated) | Sandboxes: CPU $0.1419/core/h, memory $0.024/GiB/h, egress $0.04/GiB; default-sized sandbox average $0.0207/h; Starter $0 + $30/mo compute credits; Team $250/mo + $100/mo credits; custom domains included Team, not Starter; billed `max(request, actual)`; minimum 0.125 core / 128 MiB | Hobby $0 + $100 one-time credits, 1 h continuous / 10 concurrent / 8 vCPU / 8 GiB / 25 GiB disk; Pro $150/mo, 24 h / 100 concurrent / 8–32 vCPU / 8–32 GiB / 50 GiB; per-second vCPU rates e.g. 1 vCPU $0.000014/s, 2 vCPU $0.000028/s, 8 vCPU $0.000112/s; default base template 2 vCPU / 512 MiB; memory rate not visible on the captured pricing page | Machines billed by second while running: shared-cpu-1x 256 MB $2.19/30 days, 512 MB $3.69/30 days, 1 GB $6.70/30 days (Ashburn/Secaucus lowest regions); outbound $0.02/GB NA/EU, $0.04/GB APAC/Oceania/South America, $0.12/GB Africa/India; stopped rootfs $0.15/GB/mo; Free plan up to 3 Machines | Linux/x86 per-second rates in us-east-1 example: CPU $0.000011244/vCPU-s, memory $0.000001235/GB-s, ephemeral beyond 20 GB $0.0000000308/GB-s; **1-minute minimum billing**; extra CloudWatch/public IPv4/data-transfer costs; 20 GB ephemeral included |
| Plan / quota caveats (unverified) | Starter 250 containers, 3 seats, 1 TiB egress/mo; VM runtime and regions/pricing multipliers (1.15–1.75x) need account confirmation | Hobby 10 concurrent, 1 creation/s; Pro 100 concurrent (up to 1,100 addons), 5 creations/s; API GET limits 10–20 req/s per endpoint; memory rate and real-world latency need account confirmation | Free plan limits 3 Machines; outbound IPs not static by default; capacity placement is best-effort | Regional availability, vCPU quotas, NAT/ALB/CloudWatch costs, cold-start and task limits need account confirmation |
| Operational burden for Dry-runn | Medium: provider SDK + image + policy; we still implement job cleanup coordination, preview token/proxy, limits and tests | Low–medium: purpose-built sandbox SDK, template, URL/token model; custom domain requires our own proxy; Hobby 1 h cap is close to worst-case setup+preview | High: VM orchestration, egress firewall/proxy, preview auth/routing, cleanup, image delivery and quotas are ours | High: VPC, IAM, ECS service/task definitions, ALB/NLB, security groups, CloudWatch, NAT/egress design |

## Detailed observations

### Modal Sandboxes

**Strengths**

- Strong isolation choices are explicit: gVisor container runtime, or a hardware-virtualized VM (`runtime: "vm"`) with its own Linux kernel via KVM; docs recommend VM runtime for untrusted code needing the strongest isolation and for Docker-in-sandbox workloads.
- Security defaults and controls cover the §12 needs: no inbound by default; private/link-local outbound ranges dropped; `block_network` for total egress block; Outbound Policies for per-domain/CIDR allow/block with DNS filtering; encrypted ports with Sandbox Connect Tokens (Bearer, query parameter, or cookie) and optional inbound CIDR allowlists on encrypted ports.
- Resource limits are first-class (`cpu`/`cpuLimit`, `memoryMiB`/`memoryLimitMiB`), sandbox timeout defaults to 5 minutes and is configurable up to 24 hours, and status reports termination reasons (`timeout`, `memory_limit`, `security_policy`, `user_terminated`, etc.).
- Public pricing is comparatively transparent: per-second CPU, memory and egress rates are listed, plus plan/credit/custom-domain plan details.
- JavaScript/TypeScript SDK exists; sandboxes run images from a container registry or images defined with Dockerfile commands; readiness probes and cost-attribution metrics are documented.

**Risks / unverified**

- Custom domains are Team/Enterprise only and require manual NS delegation (beta); Starter does not include custom domains. If F7.9 wants a custom preview domain, owner must approve Team cost or we use provider tunnel URLs with connect tokens / our own proxy first.
- No account was created; actual VM runtime availability in the nearest region, limits, cold-start/latency, provider quotas, billing alignment (`max(request, actual)`, non-preemptible rates) and spend caps are unverified.
- Default outbound allows any public IP unless we set `block_network`/Outbound Policies; F7.3 must configure default-deny + explicit allowlist and F7.8 must validate it.
- Images must be built/published (registry or named image); we need to confirm how our `node:24-slim` + Python sandbox image fits the image build flow without changing local Docker development.
- Vendor compliance/pricing claims need review if the project later handles real user data.

### E2B Cloud

**Strengths**

- Purpose-built for agent/untrusted-code sandboxes: one Firecracker microVM per session with its own kernel; runtime Apache-2.0; docs describe BYOC/enterprise paths.
- Fine-grained network controls are documented: `allowInternetAccess`, `allowOut`/`denyOut` by IP/CIDR/domain, BYOP SOCKS5 proxy, updating network on a running sandbox; blocked private/link-local ranges enforced outside the guest.
- Public URLs and access control are built in: `https://<port>-<sandboxid>.e2b.app`, private traffic via `e2b-traffic-access-token`, per-sandbox public/private overrides, localhost-only service exposure toggle.
- Templates support custom images and CPU/memory configuration; TypeScript SDK and CLI; logs/metrics/OTLP export/lifecycle webhooks documented.
- Hobby has $100 one-time credit and 10 concurrent sandboxes; Pro supports 24 h sessions and higher resources/concurrency.

**Risks / unverified**

- Hobby's 1-hour max continuous runtime is close to worst-case setup (~20 min bounds) + 25–30 min preview; Pro at $150/month would be needed if runs exceed 1 h or concurrency >10.
- Domain-based egress filtering has material limitations: only HTTP port 80 / TLS port 443 SNI/Host inspection, no UDP/QUIC for domain rules, and DNS defaults to allowing all traffic to `8.8.8.8` unless `dnsServers` is configured. Blocked TCP connections can appear successfully connected inside the sandbox, so F7.8 network tests must check application-level responses.
- Memory usage rate was not visible in the captured pricing page; full usage cost must be confirmed in the console/calculator. Some accounts require a one-time $5 card verification.
- Custom domains require self-managed infrastructure (GCP VM with Caddy + Cloudflare DNS) per docs, which is extra scope for F7.9.
- Vendor security claims (SOC 2 Type II, penetration test report) are published by E2B; reports were not reviewed here.

### Fly.io Machines

- Platform provides hardware-isolated VMs, ephemeral storage on every start, low-level Machines REST API, fast start/stop, public services via Fly Proxy/TLS, private networking and optional static egress IPs.
- It is a general VM platform, not an untrusted-code sandbox abstraction: we would have to build the egress allowlist/proxy/firewall, preview access control, lifecycle/cleanup policy, job-specific resource limits and guardrails ourselves.
- Listed prices are concrete, but the security engineering and reverse-proxy work would move several F7.2–F7.4/F7.9 requirements into our codebase. Rejected for the E7 MVP; could be reassessed if we want a self-managed/BYOC path later.

### AWS Fargate (ECS)

- AWS documents a per-task isolation boundary (no shared kernel/CPU/memory/ENI), configurable task CPU/memory, encrypted 20 GB ephemeral storage, VPC networking, security groups, ALB/NLB options and CloudWatch/GuardDuty integration.
- Running repo jobs/previews would require ECS task definitions/services, ECR images, VPC/subnets, security groups/NACLs for egress allowlists, IAM, load balancer/ingress auth and task/log cleanup; billing has a 1-minute minimum and additional service costs.
- Strong AWS-native enterprise option later, but too much infrastructure/operational surface for this solo-student E7 MVP. Rejected for now.

## Recommendation (accepted D23)

**Adopt Modal Sandboxes with the hardware-virtualized VM runtime (`runtime: "vm"`) as the primary production sandbox provider for E7, implemented in F7.2 behind the existing `SandboxProvider` interface. Keep E2B Cloud as the documented fallback if owner review, account/billing, region availability, image flow, custom-domain cost or live validation rules Modal out. Keep the local Docker provider as development-only and do not present it as production isolation.**

Reasons:

1. **Isolation is explicit and selectable:** VM runtime gives each sandbox its own kernel via hardware virtualization; gVisor remains available if needed. Both are documented as sandboxes for untrusted code.
2. **Network controls map directly to §12.3:** no inbound by default, outbound policies with default-block/allow per domain or CIDR, DNS filtering, encrypted ports/tokens and inbound CIDR restrictions; F7.3/F7.8 can test these without building a custom firewall/proxy.
3. **Resource/time limits are native controls:** request/limit CPU/memory pairs, 5-minute default and up to 24-hour configurable lifetime, idle timeouts, and explicit termination reasons map cleanly to our job/issue reporting.
4. **Cost and plan path is clear enough to start:** per-second CPU/memory/egress rates and Starter credits are published; custom domains are a known Team/Enterprise decision for F7.9 rather than a hidden assumption.
5. **Less custom infrastructure than Fly/Fargate:** provider SDK/image/lifecycle and secure tunnels cover the core; we still own application auth/quotas (F7.6), persistence (F7.5), redaction (F7.7), policies and validation.

**Acceptance conditions (status after owner acceptance 2026-12-24):**

- Owner accepted D23 (Modal VM runtime) and chose fake-client tests until an account exists, a configurable registry image reference, and provider-default region. Test workspace/account ownership and spend cap remain to be created/confirmed without committing credentials.
- Still to confirm in the account before relying on live runs: VM runtime and region availability, pricing/billing alignment, image registry push/pull path for our Node 24 + Python 3.11 sandbox image, sandbox timeout/resource limits, egress policy behaviour, provider tunnel/preview flow, and service quota/rate limits.
- No account secrets committed; live provider tests stay gated/skipped until credentials exist.
- F7.3/F7.4/F7.8/F7.9 must validate the provider controls with gated tests; vendor claims are not accepted as proof.

## Unresolved product inputs

Record these with the owner before/while implementing E7:

1. **Provider acceptance:** Resolved — Modal VM runtime accepted; test account/workspace ownership, budget/spend cap and live credentials/image push access remain open before live runs.
2. **Regions/data residency:** Resolved for F7.2 — use the provider default region; confirm during live account validation whether a specific region/residency pin is needed.
3. **Network:** Resolved in D12/F7.3 — baseline TLS/443 allowlist plus validated extra public mirror hosts env; Modal TLS SNI routes, default deny; local Docker gap documented. Live network test execution still waits for an account.
4. **Limits:** Resolved in D24/F7.4 defaults adopted after owner declined prompts: 2 CPU/4096 MiB, 5m/10m/10m steps, 60m sandbox lifetime, 1 GiB checkout guard; sandbox disk quota unsupported/provider gap. Live Modal limit validation and spend cap remain open.
5. **Preview:** use provider tunnel/connect token URL first or pay for custom domain plan; exact lifetime inside 25–30 min, domain/DNS/TLS owner (F7.9).
6. **Retention:** persistent job/report retention and deletion SLA (F7.5).
7. **Abuse controls:** API-key lifecycle, quota/rate windows, kill-switch authority (F7.6).
8. **Fallback trigger:** what account/pricing/latency/control failure would cause switching from Modal to E2B before F7.8 validates the boundary.

## Sources (primary vendor documentation, accessed 2026-12-03)

### Modal

- [Sandboxes guide](https://modal.com/docs/guide/sandboxes) — untrusted-code sandboxes, gVisor/microVM, SDKs, images, tags, cleanup
- [Runtime & Platform](https://modal.com/docs/guide/runtime-and-platform) — gVisor vs VM runtime (`runtime: "vm"`), strongest isolation, Docker in sandbox
- [Sandbox lifecycle](https://modal.com/docs/guide/sandbox-lifecycle) — states, 5 min default/up to 24 h timeout, idle timeout, termination reasons
- [Sandbox resources and pricing](https://modal.com/docs/guide/sandbox-resources) — requests/limits, billing `max(request, actual)`, default minimums
- [Sandbox networking](https://modal.com/docs/guide/sandbox-networking) — no inbound default, `block_network`, Outbound Policies, encrypted ports/connect tokens, custom domains
- [Pricing](https://modal.com/pricing) — CPU/memory/egress rates, Starter/Team plans, credits, custom-domain plan availability

### E2B

- [E2B documentation](https://docs.e2b.dev/) — sandbox creation, SDKs, templates, persistence overview
- [Billing & limits](https://docs.e2b.dev/billing.md) — Hobby/Pro/Enterprise limits, concurrency, runtime, rate limits, per-second billing, spend limits
- [Internet access](https://docs.e2b.dev/network/internet-access.md) — allow/deny, domain/CIDR filtering, DNS caveats, BYOP, blocked-TCP behaviour, limits
- [Sandbox public URL](https://docs.e2b.dev/network/public-url.md) — public URLs, host masking, HTTPS ports
- [Restricting public access](https://docs.e2b.dev/network/restrict-public-access.md) — private traffic tokens, localhost exposure, firewall caveats
- [Custom domain](https://docs.e2b.dev/network/custom-domain.md) — self-managed GCP/Caddy/Cloudflare proxy setup
- [Enterprise/security overview](https://e2b.dev/enterprise) — Firecracker microVM per session, egress control, runtime licensing, deployment options
- [Pricing](https://e2b.dev/pricing) — Hobby/Pro/Enterprise plans and vCPU per-second rates

### Fly.io

- [Fly Machines](https://docs.fly.io/machines) — REST API/flyctl, lifecycle, resources, regions
- [Introduction to Machines](https://docs.fly.io/machines/overview) — VM concepts, start/stop/delete, ephemeral storage, static egress IPs
- [Public network services](https://docs.fly.io/networking/services) — Anycast/proxy/TLS, default-deny, outbound IP caveats
- [Resource pricing](https://docs.fly.io/about/pricing) — Machine, rootfs, egress and certificate prices
- [Security](https://fly.io/docs/security/) — hardware isolation, private networking, TLS termination

### AWS

- [Architect for AWS Fargate](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/AWS_Fargate.html) — per-task isolation boundary, networking/load balancer overview
- [Fargate security best practices](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/security-fargate.html) — encrypted ephemeral storage, GuardDuty, capabilities
- [AWS Fargate pricing](https://aws.amazon.com/fargate/pricing/) — per-second/1-minute minimum, task sizes, US East example rates, additional charges
