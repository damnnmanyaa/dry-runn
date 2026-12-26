import { describe, expect, it } from "vitest";
import {
	DEFAULT_RESOURCE_LIMITS,
	dockerSandboxOptionsFromLimits,
	RESOURCE_LIMIT_ENV,
	ResourceLimitsConfigError,
	resourceLimitsFromEnv,
	resourceLimitsSummary,
} from "../../src/jobs/limits.js";

describe("resource limits config", () => {
	it("defaults to the owner-declined recommended values", () => {
		expect(DEFAULT_RESOURCE_LIMITS).toEqual({
			cpuCores: 2,
			memoryMiB: 4096,
			cloneTimeoutMs: 300_000,
			installTimeoutMs: 600_000,
			buildTimeoutMs: 600_000,
			sandboxLifetimeMs: 3_600_000,
			maxRepoCheckoutMiB: 1024,
		});
		expect(resourceLimitsFromEnv({})).toEqual(DEFAULT_RESOURCE_LIMITS);
		expect(resourceLimitsFromEnv({ DRY_RUNN_LIMIT_CPU_CORES: "  " })).toEqual(
			DEFAULT_RESOURCE_LIMITS,
		);
	});

	it("parses env overrides and converts seconds to milliseconds", () => {
		const limits = resourceLimitsFromEnv({
			[RESOURCE_LIMIT_ENV.cpuCores]: "4",
			[RESOURCE_LIMIT_ENV.memoryMiB]: "8192",
			[RESOURCE_LIMIT_ENV.cloneSeconds]: "60",
			[RESOURCE_LIMIT_ENV.installSeconds]: "120",
			[RESOURCE_LIMIT_ENV.buildSeconds]: "180",
			[RESOURCE_LIMIT_ENV.sandboxSeconds]: "900",
			[RESOURCE_LIMIT_ENV.maxRepoCheckoutMiB]: "256",
		});
		expect(limits).toEqual({
			cpuCores: 4,
			memoryMiB: 8192,
			cloneTimeoutMs: 60_000,
			installTimeoutMs: 120_000,
			buildTimeoutMs: 180_000,
			sandboxLifetimeMs: 900_000,
			maxRepoCheckoutMiB: 256,
		});
	});

	it("rejects malformed, fractional, zero, negative and out-of-range values with the env name", () => {
		const cases: [string, string][] = [
			[RESOURCE_LIMIT_ENV.cpuCores, "0"],
			[RESOURCE_LIMIT_ENV.cpuCores, "1.5"],
			[RESOURCE_LIMIT_ENV.cpuCores, "65"],
			[RESOURCE_LIMIT_ENV.cpuCores, "two"],
			[RESOURCE_LIMIT_ENV.memoryMiB, "63"],
			[RESOURCE_LIMIT_ENV.memoryMiB, "65537"],
			[RESOURCE_LIMIT_ENV.memoryMiB, "4096MB"],
			[RESOURCE_LIMIT_ENV.cloneSeconds, "0"],
			[RESOURCE_LIMIT_ENV.cloneSeconds, "86401"],
			[RESOURCE_LIMIT_ENV.installSeconds, "-1"],
			[RESOURCE_LIMIT_ENV.buildSeconds, "1e3"],
			[RESOURCE_LIMIT_ENV.sandboxSeconds, "0"],
			[RESOURCE_LIMIT_ENV.sandboxSeconds, "86401"],
			[RESOURCE_LIMIT_ENV.maxRepoCheckoutMiB, "0"],
			[RESOURCE_LIMIT_ENV.maxRepoCheckoutMiB, "102401"],
		];
		for (const [name, value] of cases) {
			expect(
				() => resourceLimitsFromEnv({ [name]: value }),
				`${name}=${value}`,
			).toThrow(ResourceLimitsConfigError);
			try {
				resourceLimitsFromEnv({ [name]: value });
			} catch (error) {
				expect(String(error)).toContain(name);
			}
		}
	});

	it("maps limits to Docker provider options and a readable summary", () => {
		expect(dockerSandboxOptionsFromLimits(DEFAULT_RESOURCE_LIMITS)).toEqual({
			cpus: 2,
			memoryBytes: 4096 * 1024 * 1024,
			timeoutMs: 600_000,
		});
		expect(
			dockerSandboxOptionsFromLimits({
				...DEFAULT_RESOURCE_LIMITS,
				cpuCores: 3,
				memoryMiB: 2048,
				cloneTimeoutMs: 10_000,
				installTimeoutMs: 40_000,
				buildTimeoutMs: 30_000,
			}),
		).toEqual({
			cpus: 3,
			memoryBytes: 2048 * 1024 * 1024,
			timeoutMs: 40_000,
		});
		const summary = resourceLimitsSummary(DEFAULT_RESOURCE_LIMITS);
		expect(summary).toContain("CPU 2 core(s)");
		expect(summary).toContain("memory 4096 MiB");
		expect(summary).toContain("clone 300s");
		expect(summary).toContain("install 600s");
		expect(summary).toContain("build 600s");
		expect(summary).toContain("sandbox lifetime 3600s");
		expect(summary).toContain("repository checkout cap 1024 MiB");
	});
});
