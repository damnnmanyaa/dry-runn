import type { MemoryMeasurementMethod } from "../sandbox/provider.js";
import type { RamPhaseValue, RamValue, SetupRamReport } from "./types.js";

export const SETUP_RAM = {
	margin: 1.25,
	osAllowanceMb: 512,
	sampleIntervalMs: 1000,
	calibrated: false,
} as const;

const BYTES_PER_MB = 1024 * 1024;

export interface PhaseMemoryReading {
	phase: "INSTALLING" | "BUILDING";
	peakBytes: number;
	method: MemoryMeasurementMethod;
}

export interface SetupRamInput {
	peakBytes: number | null;
	method: MemoryMeasurementMethod | null;
	memoryLimitBytes?: number | null;
	phases?: PhaseMemoryReading[];
	oomHit?: boolean;
}

export function analyzeSetupRam(input: SetupRamInput): SetupRamReport | null {
	if (input.peakBytes === null || input.peakBytes <= 0) return null;
	const limit = input.memoryLimitBytes ?? null;
	const limitHit =
		input.oomHit === true || (limit !== null && input.peakBytes >= limit);
	const reliable = !limitHit;
	const peakMb = input.peakBytes / BYTES_PER_MB;
	const limitMb = limit === null ? null : Math.round(limit / BYTES_PER_MB);
	const method = input.method ?? "sampling_1s";

	const measuredPeak: RamValue = {
		value: Math.round(peakMb),
		unit: "MB",
		kind: "measured",
		method,
		caveat: limitHit
			? limitMb !== null
				? `The sandbox hit its ${limitMb} MB memory limit, so this is the cap rather than a reliable peak.`
				: "A command was stopped by the memory limit, so this peak is not reliable."
			: `Peak container memory reported by ${describeMethod(method)}; this is a sandbox measurement, not a local-machine requirement.`,
		limitHit,
		reliable,
	};

	const localEstimate: RamValue = {
		value: Math.round(peakMb * SETUP_RAM.margin) + SETUP_RAM.osAllowanceMb,
		unit: "MB",
		kind: "estimated",
		method: `peak container memory (${method}) x ${SETUP_RAM.margin} + ${SETUP_RAM.osAllowanceMb} MB OS/tools allowance`,
		caveat: limitHit
			? "Based on a capped sandbox peak (memory limit was hit); treat this as a lower-bound estimate, not a reliable local requirement."
			: "Uncalibrated estimate; Node and JVM runtimes adapt to available memory, so a local machine may need less.",
		limitHit,
	};

	const phases: RamPhaseValue[] = (input.phases ?? []).map((phase) => {
		const phaseLimitHit =
			limit !== null && phase.peakBytes >= limit ? true : false;
		return {
			phase: phase.phase,
			value: Math.round(phase.peakBytes / BYTES_PER_MB),
			unit: "MB",
			kind: "measured",
			method: phase.method,
			caveat: phaseLimitHit
				? "Reached the sandbox memory limit; not a reliable peak."
				: `Peak observed during ${phase.phase.toLowerCase()} in the sandbox.`,
			limitHit: phaseLimitHit,
			reliable: !phaseLimitHit,
		};
	});

	return { measuredPeak, localEstimate, phases };
}

function describeMethod(method: MemoryMeasurementMethod): string {
	return method === "cgroup_v2_memory_peak"
		? "cgroup v2 memory.peak"
		: "one-second sampling";
}

export function peakFrom(
	observed: number | null,
	peak: number | null,
): number | null {
	if (observed === null) return peak;
	if (peak === null) return observed;
	return Math.max(peak, observed);
}
