import { describe, expect, it } from "vitest";
import { estimateSetupRam, peakFrom, SETUP_RAM } from "../../src/jobs/ram.js";

const MB = 1024 * 1024;

describe("estimateSetupRam", () => {
	it("returns null without a measurement", () => {
		expect(estimateSetupRam(null)).toBeNull();
		expect(estimateSetupRam(0)).toBeNull();
	});

	it("applies the margin and allowance", () => {
		const estimate = estimateSetupRam(100 * MB);
		expect(estimate).not.toBeNull();
		expect(estimate?.value).toBe(
			Math.round(100 * SETUP_RAM.margin) + SETUP_RAM.osAllowanceMb,
		);
		expect(estimate?.unit).toBe("MB");
		expect(estimate?.method).toContain(String(SETUP_RAM.margin));
		expect(estimate?.caveat).toMatch(/Uncalibrated/);
	});

	it("flags a measurement that reached the memory cap", () => {
		const estimate = estimateSetupRam(4096 * MB, {
			memoryLimitBytes: 4096 * MB,
		});
		expect(estimate?.caveat).toMatch(/memory limit/);
		expect(estimate?.caveat).toMatch(/cap/);
	});

	it("does not flag a peak below the cap", () => {
		const estimate = estimateSetupRam(100 * MB, {
			memoryLimitBytes: 4096 * MB,
		});
		expect(estimate?.caveat).not.toMatch(/memory limit/);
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
