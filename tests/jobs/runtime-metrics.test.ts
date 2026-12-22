import { describe, expect, it } from "vitest";
import {
	computeRuntimeMetrics,
	RUNTIME_SAMPLING,
	type RuntimeMetricSample,
	sampleRuntimeMetrics,
} from "../../src/jobs/runtime-metrics.js";
import { FakeSandboxProvider } from "../helpers/fake-provider.js";

const MB = 1024 * 1024;

function sample(
	wallTimeMs: number,
	options: {
		currentMemoryBytes?: number | null;
		memoryLimitBytes?: number | null;
		cpuTotalUsageNanos?: number | null;
		onlineCpus?: number;
	} = {},
): RuntimeMetricSample {
	const cpuTotal =
		options.cpuTotalUsageNanos === undefined ? 0 : options.cpuTotalUsageNanos;
	return {
		wallTimeMs,
		currentMemoryBytes:
			options.currentMemoryBytes === undefined
				? 100 * MB
				: options.currentMemoryBytes,
		memoryLimitBytes:
			options.memoryLimitBytes === undefined
				? 4096 * MB
				: options.memoryLimitBytes,
		cpu:
			cpuTotal === null
				? null
				: {
						totalUsageNanos: cpuTotal,
						onlineCpus: options.onlineCpus ?? 2,
					},
	};
}

describe("runtime metrics", () => {
	it("uses the documented uncalibrated sampling defaults", () => {
		expect(RUNTIME_SAMPLING).toEqual({
			intervalMs: 1_000,
			samples: 2,
			calibrated: false,
		});
	});

	it("computes RAM peak and CPU percentage from two samples", () => {
		const metrics = computeRuntimeMetrics([
			sample(0, {
				currentMemoryBytes: 100 * MB,
				cpuTotalUsageNanos: 0,
				onlineCpus: 2,
			}),
			sample(1_000, {
				currentMemoryBytes: 140 * MB,
				cpuTotalUsageNanos: 1_000_000_000,
				onlineCpus: 2,
			}),
		]);
		expect(metrics.windowMs).toBe(1_000);
		expect(metrics.ram).toMatchObject({
			value: 140,
			unit: "MB",
			kind: "measured",
			method: "sampling_1s",
			limitHit: false,
			reliable: true,
		});
		expect(metrics.ram.caveat).toContain("startup window");
		expect(metrics.ram.caveat).toContain("page cache");
		expect(metrics.cpu).toMatchObject({
			value: 50,
			unit: "%",
			kind: "measured",
			method: "sampling_1s",
		});
		expect(metrics.cpu.caveat).toContain(
			"CPU delta / wall delta / 2 online CPUs",
		);
	});

	it("keeps the peak across all samples and uses first/last for CPU", () => {
		const metrics = computeRuntimeMetrics([
			sample(0, { currentMemoryBytes: 100 * MB, cpuTotalUsageNanos: 0 }),
			sample(500, {
				currentMemoryBytes: 180 * MB,
				cpuTotalUsageNanos: 1_000_000_000,
			}),
			sample(1_000, {
				currentMemoryBytes: 140 * MB,
				cpuTotalUsageNanos: 2_000_000_000,
			}),
		]);
		expect(metrics.ram.value).toBe(180);
		expect(metrics.cpu.value).toBe(100);
	});

	it("flags a runtime peak that reached the memory limit as unreliable", () => {
		const hit = computeRuntimeMetrics([
			sample(0, { currentMemoryBytes: 2000 * MB }),
			sample(1_000, { currentMemoryBytes: 4096 * MB }),
		]);
		expect(hit.ram).toMatchObject({
			value: 4096,
			limitHit: true,
			reliable: false,
			kind: "measured",
		});
		expect(hit.ram.caveat).toContain("memory limit");
		expect(hit.ram.caveat).toContain("not a reliable runtime peak");

		const below = computeRuntimeMetrics([
			sample(0, { currentMemoryBytes: 100 * MB }),
			sample(1_000, { currentMemoryBytes: 200 * MB }),
		]);
		expect(below.ram).toMatchObject({ limitHit: false, reliable: true });
	});

	it("marks RAM unavailable when current memory is not exposed", () => {
		const metrics = computeRuntimeMetrics([
			sample(0, { currentMemoryBytes: null }),
			sample(1_000, { currentMemoryBytes: null }),
		]);
		expect(metrics.ram).toEqual({
			value: null,
			unit: "",
			kind: "unavailable",
			method: "",
			caveat:
				"provider did not expose current memory usage during the runtime sampling window",
		});
		expect(metrics.cpu.kind).toBe("measured");
	});

	it("marks CPU unavailable when counters are missing, incomplete or invalid", () => {
		const missing = computeRuntimeMetrics([
			sample(0, { cpuTotalUsageNanos: null }),
			sample(1_000, { cpuTotalUsageNanos: null }),
		]);
		expect(missing.cpu).toMatchObject({
			value: null,
			unit: "",
			kind: "unavailable",
			method: "",
		});
		expect(missing.cpu.caveat).toContain(
			"Docker CPU counters were not available",
		);

		const oneSample = computeRuntimeMetrics([
			sample(0, { cpuTotalUsageNanos: 0 }),
			sample(1_000, { cpuTotalUsageNanos: null }),
		]);
		expect(oneSample.cpu.kind).toBe("unavailable");

		const reset = computeRuntimeMetrics([
			sample(0, { cpuTotalUsageNanos: 2_000_000_000 }),
			sample(1_000, { cpuTotalUsageNanos: 1_000_000_000 }),
		]);
		expect(reset.cpu.kind).toBe("unavailable");
		expect(reset.cpu.caveat).toContain("reset");

		const noTime = computeRuntimeMetrics([
			sample(0, { cpuTotalUsageNanos: 0 }),
			sample(0, { cpuTotalUsageNanos: 1_000_000_000 }),
		]);
		expect(noTime.cpu.kind).toBe("unavailable");
		expect(noTime.cpu.caveat).toContain("invalid");

		const noCpus = computeRuntimeMetrics([
			sample(0, { cpuTotalUsageNanos: 0, onlineCpus: 0 }),
			sample(1_000, { cpuTotalUsageNanos: 1_000_000_000, onlineCpus: 0 }),
		]);
		expect(noCpus.cpu.kind).toBe("unavailable");
	});

	it("samples the provider at the configured interval", async () => {
		const provider = new FakeSandboxProvider({
			currentMemoryBytes: 100 * MB,
			cpu: { totalUsageNanos: 0, onlineCpus: 2 },
		});
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		const metrics = await sampleRuntimeMetrics(provider, sandbox, {
			intervalMs: 10,
			samples: 2,
		});
		expect(metrics.ram).toMatchObject({
			value: 100,
			kind: "measured",
			method: "sampling_1s",
		});
		expect(metrics.cpu).toMatchObject({
			value: 0,
			unit: "%",
			kind: "measured",
		});
		expect(metrics.windowMs).toBeGreaterThanOrEqual(8);
	});
});
