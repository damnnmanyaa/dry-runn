# RAM estimation methodology

**Feature:** F4.5 (issue #89), Parent epic: #38 E4
**Spec:** §8.1 (setup RAM), §8.2 (estimated local setup RAM); decision D6
**Code:** `src/jobs/ram.ts`, `src/engine/engine.ts`, `src/sandbox/docker.ts`, `src/sandbox/provider.ts`

This document explains how Dry-runn measures setup memory in the sandbox and turns it into an estimated local setup RAM requirement. The constants are **uncalibrated** (see [Constants](#constants-and-code-references) and [Calibration plan](#calibration-plan)): no local machine comparison has been run yet, and nothing here claims an exact local RAM requirement.

## Scope

- Covers **setup RAM**: cloning, dependency installation and build.
- Runtime RAM and runtime CPU are separate measured fields (F5.4, over a bounded startup window after the app becomes ready); runtime memory is never folded into setup RAM, and no local runtime requirement is estimated.
- Applies to the development Docker provider (`DockerSandboxProvider`, one container per job). Production sandbox measurement is separate work.

## Measured versus estimated

The report keeps the two values apart instead of presenting one combined number:

| Value | Meaning | `kind` | Where it comes from |
| --- | --- | --- | --- |
| Measured sandbox peak (`measuredPeak`) | Peak container memory observed while setup ran in the sandbox, in MB | `measured` | cgroup v2 `memory.peak`, or one-second container-stat sampling |
| Local setup estimate (`localEstimate`) | Heuristic estimate of RAM a developer's local machine needs, in MB | `estimated` | Formula in [Formula](#formula) applied to the measured peak |
| Per-phase peaks (`phases[]`) | Peak observed during `INSTALLING` and `BUILDING`, each with its own method | `measured` | Sampled current memory when available, otherwise the peak observed during that phase |
| No measurement (`null` in the API; `unavailable` in report schema v1) | Setup did not produce a usable peak | `unavailable` | No sampled value (for example the provider reported no peak) |

Measured values are observations of the sandbox. Estimated values are computed from a measured value with a method and a caveat. Neither is a guarantee for any specific laptop. If a value is unavailable, the report says so rather than inventing one.

## Measurement methods

`method` is recorded per run on `measuredPeak` and per phase on `phases[]` using two identifiers.

### 1. `cgroup_v2_memory_peak` (preferred)

When Docker runs with cgroup v2, the provider reads `/sys/fs/cgroup/memory.peak` inside the container. That value is the kernel's high-water mark for the container cgroup, includes child processes and page cache charged to the cgroup, and is monotonic for the container's lifetime. The provider reports it with `method: "cgroup_v2_memory_peak"`.

`memory.peak` is cumulative across the container, so it cannot attribute memory to one phase on its own. Per-phase peaks therefore use the sampled current usage described below.

### 2. `sampling_1s` (fallback)

If cgroup v2 `memory.peak` is unavailable or unreadable, the Docker provider falls back to Docker's container statistics (`memory_stats.max_usage`, otherwise `memory_stats.usage`). The engine polls `provider.stats()`:

- every `SETUP_RAM.sampleIntervalMs` = **1,000 ms** for the whole setup;
- during each install and build command and immediately after it;
- once more before the sandbox is destroyed on failures.

The highest observed value is the peak. Because this is a sampling fallback, a spike shorter than the interval can be missed, and the method is labelled `sampling_1s` so consumers know the measurement is periodic rather than a kernel high-water mark.

### Sampling window

Setup sampling starts after the sandbox is created and stops (is frozen) **before** the `RUNNING` / preview phase, so preview startup memory cannot contaminate setup RAM. The frozen snapshot is what the report uses even if the preview later runs or expires.

### Per-phase peaks

While `INSTALLING` or `BUILDING` is running, the engine records the highest observed:

- `currentMemoryBytes` (Docker `memory_stats.usage`) sampled at the same 1,000 ms interval, recorded with `method: "sampling_1s"`; or
- `peakMemoryBytes` from the provider when current usage is not exposed, recorded with the provider's `method`.

The overall `measuredPeak` remains the highest peak from the whole setup window, using the provider's method. Phases that were skipped (`SKIPPED`, such as no build script) or not supported (`NOT_SUPPORTED`) do not have a phase measurement.

## Formula

For a measured peak in bytes:

```text
measuredPeak MB   = round(peakBytes / 1,048,576)
localEstimate MB  = round((peakBytes / 1,048,576) × 1.25) + 512
```

The local estimate rounds the product using the unrounded MB value, matching `analyzeSetupRam` in `src/jobs/ram.ts`. 1 MB here is 1,048,576 bytes (binary mebibytes).

Example: a peak of exactly 203 MB gives `round(203 × 1.25) + 512 = 254 + 512 = 766 MB` as the local estimate.

The formula is a heuristic, not a model of a specific operating system or package manager: the margin covers concurrent processes and tooling overhead, and the allowance stands in for OS and developer-tool memory that the sandbox image does not carry.

## Limit-hit handling

A measurement that reached the container's memory cap is **not** a reliable peak. A run is flagged as a limit hit when either condition holds:

- the measured peak is at or above the configured memory limit (`memoryLimitBytes`); or
- any setup command exited with code **137**, which reports an out-of-memory kill even if the sampled peak was below the cap.

When flagged:

- `measuredPeak.limitHit` is `true` and `measuredPeak.reliable` is `false`;
- the caveat states the value is the cap (or the run was stopped by the limit), not a reliable peak;
- `localEstimate.limitHit` is `true` and its caveat says the estimate is a lower bound based on a capped peak;
- a phase whose own peak reached the limit is also flagged `limitHit: true`, `reliable: false`;
- the report UI warns "not reliable — memory limit hit".

In the development sandbox the limit is the Docker container cap: `DEVELOPMENT_SANDBOX.memoryBytes` = 4 × 1024³ bytes (4,096 MB), with 2 CPUs. A job that exits 137 is reported with job outcome `LIMIT_REACHED`; the command row itself records `FAILED` (F4.2). A peak that reaches the cap without an exit 137 is still flagged as unreliable, while the job may otherwise complete. Final production limit values are an open decision.

## Constants and code references

Exact values in the code today:

| Constant | Value | Code |
| --- | --- | --- |
| Safety margin | **1.25** | `SETUP_RAM.margin` in `src/jobs/ram.ts` |
| OS/tools allowance | **512 MB** | `SETUP_RAM.osAllowanceMb` in `src/jobs/ram.ts` |
| Sampling interval | **1,000 ms** | `SETUP_RAM.sampleIntervalMs` in `src/jobs/ram.ts` (used by `src/engine/engine.ts`) |
| Calibration flag | `false` | `SETUP_RAM.calibrated` in `src/jobs/ram.ts` |
| MB definition | 1,048,576 bytes | `BYTES_PER_MB` in `src/jobs/ram.ts` |
| Development memory cap | 4 × 1024³ bytes (4,096 MB) | `DEVELOPMENT_SANDBOX.memoryBytes` in `src/sandbox/docker.ts` |
| Measurement method values | `cgroup_v2_memory_peak`, `sampling_1s` | `MemoryMeasurementMethod` in `src/sandbox/provider.ts` |
| Phase step timeouts (context) | clone 5 min, install 10 min, build 10 min | `STEP_TIMEOUT_MS` in `src/engine/engine.ts` |

All of these are development constants. `SETUP_RAM.calibrated` is `false` and must stay `false` until the calibration plan below has been carried out and recorded here.

### How the constants map to report fields

`JobReport.setupRam` (HTTP API, `docs/api.md` §1.4–§1.5):

```text
setupRam: null
        | {
            measuredPeak:  { value, unit: "MB", kind: "measured", method, caveat, limitHit, reliable }
            localEstimate: { value, unit: "MB", kind: "estimated", method, caveat, limitHit }
            phases:        [{ phase: "INSTALLING" | "BUILDING", value, unit: "MB", kind: "measured", method, caveat, limitHit, reliable }]
          }
```

In report schema v1 (`docs/report-schema.md`) this maps to `requirements.setupRam.measuredPeak`, `requirements.setupRam.localEstimate` and optional `requirements.setupRam.phases`. Runtime RAM remains its own field.

## Runtime RAM and CPU (F5.4)

Runtime measurement is separate from this setup estimate and only runs after application startup succeeds (`runtime.startup: "SUCCESS"`). The runner samples `provider.stats()` for a bounded startup window using the uncalibrated constant `RUNTIME_SAMPLING`:

| Constant | Value | Code |
| --- | --- | --- |
| Runtime sampling interval | **1,000 ms** | `RUNTIME_SAMPLING.intervalMs` in `src/jobs/runtime-metrics.ts` |
| Runtime samples | **2** (minimum two) | `RUNTIME_SAMPLING.samples` in `src/jobs/runtime-metrics.ts` |
| Runtime calibration flag | `false` | `RUNTIME_SAMPLING.calibrated` in `src/jobs/runtime-metrics.ts` |

- **Runtime RAM** is the peak of sampled **current** container memory (`memory_stats.usage`) during that window, reported as a measured `ResourceValue` in MB with `method: "sampling_1s"`. It never uses the cumulative cgroup `memory.peak` (which includes setup) and is never merged with `setupRam` or the local setup estimate. The caveat limits it to the startup window, sandbox only, and includes page cache. If the sampled peak reaches the sandbox memory limit, `limitHit: true` and `reliable: false`.
- **Runtime CPU** is derived from Docker CPU counters when both samples expose `total_usage` and an online CPU count: `(Δcpu_usage_ns / (Δwall_ms × 1,000,000) / online_cpus) × 100`, expressed as percent of total available CPU capacity (`%`, `method: "sampling_1s"`). Missing counters, fewer than two usable samples, a counter reset or an invalid window/CPU count produce `unavailable` with a reason, never a fabricated value.
- **Not measured:** the full 25-minute preview lifetime, runtime local requirements, and disk. When no runtime was attempted or startup failed/timed out, runtime RAM and CPU are `unavailable`.

## Caveats and limitations

- **Uncalibrated.** The 1.25 margin and 512 MB allowance are initial values from D6. They have not been compared against real local setups, so the estimate must not be read as the minimum or exact RAM a laptop needs.
- **Sandbox is not the local machine.** The sandbox is a fresh `node:24-slim` container with git and corepack, 2 CPUs and a 4 GB cap. Local machines have different OS overhead, package caches, pre-installed tools, other applications and background processes. The 512 MB allowance is a placeholder for that difference, not a measurement of it.
- **Runtimes adapt to available memory.** Node/V8 and the JVM size heaps relative to available memory, so running with a generous 4 GB container cap can make the observed peak higher than what a smaller local setup would use. This is why the estimate carries the JVM/Node caveat.
- **Page cache and child processes are included.** cgroup `memory.peak` is a cgroup high-water mark; it includes child processes and cached file pages charged to the container, which may not all be resident pressure on a local machine.
- **Sub-second spikes.** The `sampling_1s` fallback can miss short spikes between samples; `cgroup_v2_memory_peak` avoids that for the overall peak where the kernel supports it.
- **Per-phase precision.** Per-phase peaks use sampled current usage when exposed, so they share the sampling limitation; when reusing cumulative `memory.peak`, they reflect the peak observed during that phase rather than an isolated phase high-water mark.
- **Setup vs runtime.** This estimate covers setup only. Runtime memory and CPU are measured separately by the F5.4 startup-window sampling below and are never folded into setup RAM or the local setup estimate. Disk remains unavailable. Runtime RAM is a sandbox observation, not a calibrated local runtime requirement.
- **Root-level setup.** Workspace repositories run root install/build commands; nested package setup is not measured.
- **Small sample.** Only a few repositories have been run while building the setup path; no success rate or accuracy claim is made.

## Calibration plan

The goal is to replace the provisional margin and allowance with values supported by observations on real developer machines, as required by D6. This plan has **not** been executed yet.

1. **Select about 10 repositories** covering the supported workflows: npm with a lockfile, npm without one, Yarn and pnpm lockfiles, a repository with a build step, a repository without a build step, a small and a larger dependency tree. Record repository URL, commit SHA, detected package manager, and the exact install/build commands.
2. **Run each in the sandbox** and record `measuredPeak` (value and method, `cgroup_v2_memory_peak` or `sampling_1s`), `phases[]`, whether `limitHit` was set, and the job outcome.
3. **Set each up locally** on a real machine with the same commands, starting from a comparable clean state. Record the local peak memory during setup using OS-level tooling (for example peak resident memory of the process tree, sampled at a finer interval than 1,000 ms) and note OS, runtime versions, CPU count and RAM. Note whether the sandbox and local peak include caches removed by a clean install.
4. **Compare** the local peak against the sandbox `measuredPeak` per repository: ratio `localPeak / sandboxPeak`, and absolute error after applying the current formula. Exclude or annotate limit-hit runs, since their measured peak is a cap rather than a reliable value.
5. **Review candidate constants** in the documented initial range (margin 1.25–1.5, with an allowance for OS/tools). Choose values by an explicit coverage target agreed with the project owner and record the trade-off between over- and under-estimating; do not treat the sandbox peak as the local requirement.
6. **Update the code and this document together**: change `SETUP_RAM.margin` / `SETUP_RAM.osAllowanceMb` only when the evidence is recorded, set `SETUP_RAM.calibrated` to `true` only after the comparison is complete, and add the raw table, selected values, date and remaining caveats here. Until then the caveats in the report stay as they are and the estimate remains explicitly uncalibrated.

## Related documents

- `docs/spec.md` §8.1–§8.2 — requirements.
- `docs/decisions.md` D6 — accepted decision for measuring setup RAM and reporting runtime RAM separately.
- `docs/api.md` §1.4–§1.5 — `JobReport.setupRam` and `runtime.ram` / `runtime.cpu` fields and migration notes.
- `docs/report-schema.md` — resource value contract (`kind`, `method`, `caveat`, `limitHit`, `reliable`, `phases`).
