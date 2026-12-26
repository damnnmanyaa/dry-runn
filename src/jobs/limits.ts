export const RESOURCE_LIMIT_ENV = {
	cpuCores: "DRY_RUNN_LIMIT_CPU_CORES",
	memoryMiB: "DRY_RUNN_LIMIT_MEMORY_MIB",
	cloneSeconds: "DRY_RUNN_LIMIT_CLONE_SECONDS",
	installSeconds: "DRY_RUNN_LIMIT_INSTALL_SECONDS",
	buildSeconds: "DRY_RUNN_LIMIT_BUILD_SECONDS",
	sandboxSeconds: "DRY_RUNN_LIMIT_SANDBOX_SECONDS",
	maxRepoCheckoutMiB: "DRY_RUNN_LIMIT_REPO_CHECKOUT_MIB",
} as const;

export interface ResourceLimits {
	cpuCores: number;
	memoryMiB: number;
	cloneTimeoutMs: number;
	installTimeoutMs: number;
	buildTimeoutMs: number;
	sandboxLifetimeMs: number;
	maxRepoCheckoutMiB: number;
}

export const DEFAULT_RESOURCE_LIMITS: ResourceLimits = {
	cpuCores: 2,
	memoryMiB: 4096,
	cloneTimeoutMs: 5 * 60_000,
	installTimeoutMs: 10 * 60_000,
	buildTimeoutMs: 10 * 60_000,
	sandboxLifetimeMs: 60 * 60_000,
	maxRepoCheckoutMiB: 1024,
};

export class ResourceLimitsConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ResourceLimitsConfigError";
	}
}

const BOUNDS = {
	cpuCores: { min: 1, max: 64, unit: "cores" },
	memoryMiB: { min: 64, max: 65_536, unit: "MiB" },
	cloneSeconds: { min: 1, max: 86_400, unit: "seconds" },
	installSeconds: { min: 1, max: 86_400, unit: "seconds" },
	buildSeconds: { min: 1, max: 86_400, unit: "seconds" },
	sandboxSeconds: { min: 1, max: 86_400, unit: "seconds" },
	maxRepoCheckoutMiB: { min: 1, max: 102_400, unit: "MiB" },
} as const;

export function resourceLimitsFromEnv(
	env: NodeJS.ProcessEnv = process.env,
): ResourceLimits {
	const cpuCores = envInt(env, RESOURCE_LIMIT_ENV.cpuCores, 2, BOUNDS.cpuCores);
	const memoryMiB = envInt(
		env,
		RESOURCE_LIMIT_ENV.memoryMiB,
		4096,
		BOUNDS.memoryMiB,
	);
	const cloneSeconds = envInt(
		env,
		RESOURCE_LIMIT_ENV.cloneSeconds,
		300,
		BOUNDS.cloneSeconds,
	);
	const installSeconds = envInt(
		env,
		RESOURCE_LIMIT_ENV.installSeconds,
		600,
		BOUNDS.installSeconds,
	);
	const buildSeconds = envInt(
		env,
		RESOURCE_LIMIT_ENV.buildSeconds,
		600,
		BOUNDS.buildSeconds,
	);
	const sandboxSeconds = envInt(
		env,
		RESOURCE_LIMIT_ENV.sandboxSeconds,
		3600,
		BOUNDS.sandboxSeconds,
	);
	const maxRepoCheckoutMiB = envInt(
		env,
		RESOURCE_LIMIT_ENV.maxRepoCheckoutMiB,
		1024,
		BOUNDS.maxRepoCheckoutMiB,
	);
	return {
		cpuCores,
		memoryMiB,
		cloneTimeoutMs: cloneSeconds * 1000,
		installTimeoutMs: installSeconds * 1000,
		buildTimeoutMs: buildSeconds * 1000,
		sandboxLifetimeMs: sandboxSeconds * 1000,
		maxRepoCheckoutMiB,
	};
}

export function dockerSandboxOptionsFromLimits(limits: ResourceLimits): {
	cpus: number;
	memoryBytes: number;
	timeoutMs: number;
} {
	return {
		cpus: limits.cpuCores,
		memoryBytes: limits.memoryMiB * 1024 * 1024,
		timeoutMs: Math.max(
			limits.cloneTimeoutMs,
			limits.installTimeoutMs,
			limits.buildTimeoutMs,
		),
	};
}

export function resourceLimitsSummary(limits: ResourceLimits): string {
	return `CPU ${limits.cpuCores} core(s), memory ${limits.memoryMiB} MiB, step timeouts clone ${limits.cloneTimeoutMs / 1000}s / install ${limits.installTimeoutMs / 1000}s / build ${limits.buildTimeoutMs / 1000}s, sandbox lifetime ${limits.sandboxLifetimeMs / 1000}s, repository checkout cap ${limits.maxRepoCheckoutMiB} MiB`;
}

function envInt(
	env: NodeJS.ProcessEnv,
	name: string,
	fallback: number,
	bounds: { min: number; max: number; unit: string },
): number {
	const raw = env[name];
	if (raw === undefined || raw.trim() === "") return fallback;
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) {
		throw new ResourceLimitsConfigError(
			`${name} must be an integer between ${bounds.min} and ${bounds.max} ${bounds.unit}`,
		);
	}
	const value = Number(trimmed);
	if (
		!Number.isSafeInteger(value) ||
		value < bounds.min ||
		value > bounds.max
	) {
		throw new ResourceLimitsConfigError(
			`${name} must be an integer between ${bounds.min} and ${bounds.max} ${bounds.unit}`,
		);
	}
	return value;
}
