import type {
	CpuCounters,
	SandboxHandle,
	SandboxProvider,
	SandboxStats,
} from "../sandbox/provider.js";
import type { RamValue } from "./types.js";

export const RUNTIME_SAMPLING = {
	intervalMs: 1_000,
	samples: 2,
	calibrated: false,
} as const;

const BYTES_PER_MB = 1024 * 1024;

export interface RuntimeSamplingOptions {
	intervalMs?: number;
	samples?: number;
}

export interface RuntimeMetricSample {
	wallTimeMs: number;
	currentMemoryBytes: number | null;
	memoryLimitBytes: number | null;
	cpu: CpuCounters | null;
}

export interface RuntimeMetrics {
	ram: RamValue;
	cpu: RamValue;
	windowMs: number | null;
}

export function unavailableRuntimeMetric(caveat: string): RamValue {
	return {
		value: null,
		unit: "",
		kind: "unavailable",
		method: "",
		caveat,
	};
}

export async function sampleRuntimeMetrics(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
	options: RuntimeSamplingOptions = {},
): Promise<RuntimeMetrics> {
	const intervalMs = Math.max(
		1,
		options.intervalMs ?? RUNTIME_SAMPLING.intervalMs,
	);
	const sampleCount = Math.max(
		RUNTIME_SAMPLING.samples,
		options.samples ?? RUNTIME_SAMPLING.samples,
	);
	const samples: RuntimeMetricSample[] = [];
	for (let index = 0; index < sampleCount; index += 1) {
		if (index > 0) {
			await new Promise((resolve) => setTimeout(resolve, intervalMs));
		}
		const takenAt = performance.now();
		let stats: SandboxStats | null = null;
		try {
			stats = await provider.stats(sandbox);
		} catch {
			stats = null;
		}
		samples.push({
			wallTimeMs: takenAt,
			currentMemoryBytes: stats?.currentMemoryBytes ?? null,
			memoryLimitBytes: stats?.memoryLimitBytes ?? null,
			cpu: stats?.cpu ?? null,
		});
	}
	return computeRuntimeMetrics(samples, { intervalMs });
}

export function computeRuntimeMetrics(
	samples: RuntimeMetricSample[],
	options: { intervalMs?: number } = {},
): RuntimeMetrics {
	const intervalMs = options.intervalMs ?? RUNTIME_SAMPLING.intervalMs;
	const first = samples[0];
	const last = samples[samples.length - 1];
	const windowMs =
		first && last && samples.length >= 2
			? Math.round(last.wallTimeMs - first.wallTimeMs)
			: null;
	return {
		ram: computeRuntimeRam(samples, intervalMs),
		cpu: computeRuntimeCpu(samples, intervalMs),
		windowMs,
	};
}

function computeRuntimeRam(
	samples: RuntimeMetricSample[],
	intervalMs: number,
): RamValue {
	const memorySamples = samples
		.map((sample) => sample.currentMemoryBytes)
		.filter((value): value is number => value !== null && value >= 0);
	if (memorySamples.length === 0) {
		return unavailableRuntimeMetric(
			"provider did not expose current memory usage during the runtime sampling window",
		);
	}
	const peakBytes = Math.max(...memorySamples);
	const limit =
		[...samples].reverse().find((sample) => sample.memoryLimitBytes !== null)
			?.memoryLimitBytes ?? null;
	const limitHit = limit !== null && peakBytes >= limit;
	const reliable = !limitHit;
	const peakMb = peakBytes / BYTES_PER_MB;
	const limitMb = limit === null ? null : Math.round(limit / BYTES_PER_MB);
	return {
		value: Math.round(peakMb),
		unit: "MB",
		kind: "measured",
		method: "sampling_1s",
		caveat: limitHit
			? `The runtime reached the sandbox's ${limitMb ?? limit} MB memory limit during the ${samples.length}-sample startup window (${intervalMs} ms interval); this is the cap, not a reliable runtime peak.`
			: `Peak current container memory over a bounded ${samples.length}-sample startup window (${intervalMs} ms interval) after the app became ready; measured in the sandbox only and includes page cache.`,
		limitHit,
		reliable,
	};
}

function computeRuntimeCpu(
	samples: RuntimeMetricSample[],
	intervalMs: number,
): RamValue {
	const withCpu = samples.filter(
		(sample): sample is RuntimeMetricSample & { cpu: CpuCounters } =>
			sample.cpu !== null,
	);
	const unavailable = (caveat: string): RamValue => ({
		value: null,
		unit: "",
		kind: "unavailable",
		method: "",
		caveat,
	});
	if (withCpu.length < 2) {
		return unavailable(
			"Docker CPU counters were not available for both samples during the runtime sampling window",
		);
	}
	const first = withCpu[0] as RuntimeMetricSample & { cpu: CpuCounters };
	const last = withCpu[withCpu.length - 1] as RuntimeMetricSample & {
		cpu: CpuCounters;
	};
	const wallDeltaMs = last.wallTimeMs - first.wallTimeMs;
	const cpuDelta = last.cpu.totalUsageNanos - first.cpu.totalUsageNanos;
	const onlineCpus = last.cpu.onlineCpus;
	if (wallDeltaMs <= 0 || onlineCpus <= 0) {
		return unavailable(
			"runtime CPU counters could not be compared because the sampling window or online CPU count was invalid",
		);
	}
	if (cpuDelta < 0) {
		return unavailable("runtime CPU counters reset during the sampling window");
	}
	const percent = (cpuDelta / (wallDeltaMs * 1e6) / onlineCpus) * 100;
	return {
		value: Math.round(percent * 10) / 10,
		unit: "%",
		kind: "measured",
		method: "sampling_1s",
		caveat: `CPU usage over the bounded ${withCpu.length}-sample startup window (${intervalMs} ms interval), computed as CPU delta / wall delta / ${onlineCpus} online CPUs; measured in the sandbox only, not a local-machine measurement.`,
	};
}
