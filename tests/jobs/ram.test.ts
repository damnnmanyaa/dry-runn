import { describe, expect, it } from "vitest";
import { analyzeSetupRam, peakFrom, SETUP_RAM } from "../../src/jobs/ram.js";

const MB = 1024 * 1024;

describe("analyzeSetupRam", () => {
	it("returns null without a measurement", () => {
		expect(analyzeSetupRam({ peakBytes: null, method: null })).toBeNull();
		expect(analyzeSetupRam({ peakBytes: 0, method: "sampling_1s" })).toBeNull();
	});

	it("keeps the measured peak and local estimate separate", () => {
		const report = analyzeSetupRam({
			peakBytes: 100 * MB,
			method: "cgroup_v2_memory_peak",
		});
		expect(report).not.toBeNull();
		expect(report?.measuredPeak).toMatchObject({
			value: 100,
			unit: "MB",
			kind: "measured",
			method: "cgroup_v2_memory_peak",
			limitHit: false,
			reliable: true,
		});
		expect(report?.measuredPeak.caveat).toMatch(/cgroup v2 memory\.peak/);
		expect(report?.localEstimate).toMatchObject({
			value: Math.round(100 * SETUP_RAM.margin) + SETUP_RAM.osAllowanceMb,
			unit: "MB",
			kind: "estimated",
		});
		expect(report?.localEstimate.method).toContain(String(SETUP_RAM.margin));
		expect(report?.localEstimate.caveat).toMatch(/Uncalibrated/);
	});

	it("records the sampling fallback method per run", () => {
		const report = analyzeSetupRam({
			peakBytes: 50 * MB,
			method: "sampling_1s",
		});
		expect(report?.measuredPeak.method).toBe("sampling_1s");
		expect(report?.measuredPeak.caveat).toMatch(/one-second sampling/);
	});

	it("flags a peak that reached the memory cap as unreliable", () => {
		const report = analyzeSetupRam({
			peakBytes: 4096 * MB,
			method: "cgroup_v2_memory_peak",
			memoryLimitBytes: 4096 * MB,
		});
		expect(report?.measuredPeak.limitHit).toBe(true);
		expect(report?.measuredPeak.reliable).toBe(false);
		expect(report?.measuredPeak.caveat).toMatch(/memory limit/);
		expect(report?.measuredPeak.caveat).toMatch(
			/not a reliable peak|cap rather/,
		);
		expect(report?.localEstimate.limitHit).toBe(true);
		expect(report?.localEstimate.caveat).toMatch(/lower-bound/);
	});

	it("flags a limit hit from an out-of-memory exit below the cap", () => {
		const report = analyzeSetupRam({
			peakBytes: 800 * MB,
			method: "cgroup_v2_memory_peak",
			memoryLimitBytes: 4096 * MB,
			oomHit: true,
		});
		expect(report?.measuredPeak.limitHit).toBe(true);
		expect(report?.measuredPeak.reliable).toBe(false);
	});

	it("does not flag a peak below the cap", () => {
		const report = analyzeSetupRam({
			peakBytes: 100 * MB,
			method: "cgroup_v2_memory_peak",
			memoryLimitBytes: 4096 * MB,
		});
		expect(report?.measuredPeak.limitHit).toBe(false);
		expect(report?.measuredPeak.reliable).toBe(true);
		expect(report?.measuredPeak.caveat).not.toMatch(/memory limit/);
	});

	it("records per-phase peaks with their method", () => {
		const report = analyzeSetupRam({
			peakBytes: 300 * MB,
			method: "cgroup_v2_memory_peak",
			memoryLimitBytes: 4096 * MB,
			phases: [
				{ phase: "INSTALLING", peakBytes: 120 * MB, method: "sampling_1s" },
				{
					phase: "BUILDING",
					peakBytes: 300 * MB,
					method: "sampling_1s",
				},
			],
		});
		expect(report?.phases.map((phase) => phase.phase)).toEqual([
			"INSTALLING",
			"BUILDING",
		]);
		expect(report?.phases[0]).toMatchObject({
			value: 120,
			unit: "MB",
			kind: "measured",
			method: "sampling_1s",
			limitHit: false,
			reliable: true,
		});
		expect(report?.phases[1]).toMatchObject({
			value: 300,
			method: "sampling_1s",
		});
	});
});

describe("peakFrom", () => {
	it("keeps the larger of the two values", () => {
		expect(peakFrom(10, null)).toBe(10);
		expect(peakFrom(null, 10)).toBe(10);
		expect(peakFrom(10, 20)).toBe(20);
		expect(peakFrom(20, 10)).toBe(20);
		expect(peakFrom(null, null)).toBeNull();
	});
});
