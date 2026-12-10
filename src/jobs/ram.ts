import type { RamEstimate } from "./types.js";

export const SETUP_RAM = {
	margin: 1.25,
	osAllowanceMb: 512,
	sampleIntervalMs: 1000,
	calibrated: false,
} as const;

const BYTES_PER_MB = 1024 * 1024;

export interface EstimateSetupRamOptions {
	memoryLimitBytes?: number | null;
}

export function estimateSetupRam(
	peakMemoryBytes: number | null,
	options: EstimateSetupRamOptions = {},
): RamEstimate | null {
	if (peakMemoryBytes === null || peakMemoryBytes <= 0) return null;
	const limit = options.memoryLimitBytes ?? null;
	const limitHit = limit !== null && peakMemoryBytes >= limit;
	const peakMb = peakMemoryBytes / BYTES_PER_MB;
	const value = Math.round(peakMb * SETUP_RAM.margin) + SETUP_RAM.osAllowanceMb;
	return {
		value,
		unit: "MB",
		method: `peak container memory (cgroup peak or ${SETUP_RAM.sampleIntervalMs} ms sampling) x ${SETUP_RAM.margin} + ${SETUP_RAM.osAllowanceMb} MB OS/tools allowance`,
		caveat: limitHit
			? `The sandbox hit its ${Math.round(limit / BYTES_PER_MB)} MB memory limit, so this number reflects the cap rather than a measured peak.`
			: `Uncalibrated estimate; Node and JVM runtimes adapt to available memory, so a local machine may need less.`,
	};
}

export function peakFrom(
	observed: number | null,
	peak: number | null,
): number | null {
	if (observed === null) return peak;
	if (peak === null) return observed;
	return Math.max(peak, observed);
}
