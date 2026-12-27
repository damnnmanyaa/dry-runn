export interface SandboxHandle {
	id: string;
}

export interface CreateSandboxInput {
	repoUrl: string;
}

export interface ExecOptions {
	timeoutMs?: number;
}

export const MAX_COMMAND_OUTPUT_BYTES = 256 * 1024;

export interface ExecResult {
	exitCode: number;
	stdout: string;
	stderr: string;
	durationMs: number;
}

export interface CpuCounters {
	totalUsageNanos: number;
	onlineCpus: number;
}

export interface SandboxStats {
	peakMemoryBytes: number | null;
	method?: MemoryMeasurementMethod | null;
	currentMemoryBytes?: number | null;
	memoryLimitBytes?: number | null;
	cpu?: CpuCounters | null;
}

export type MemoryMeasurementMethod = "cgroup_v2_memory_peak" | "sampling_1s";

export interface ExposedPort {
	port: number;
	url: string;
	accessUrl?: string;
	expiresAt: string | null;
}

export interface NetworkPolicyInfo {
	enforced: boolean;
	description: string;
}

export interface SandboxProvider {
	create(input: CreateSandboxInput): Promise<SandboxHandle>;
	exec(
		sandbox: SandboxHandle,
		command: string,
		options?: ExecOptions,
	): Promise<ExecResult>;
	stats(sandbox: SandboxHandle): Promise<SandboxStats>;
	exposePort(sandbox: SandboxHandle, port: number): Promise<ExposedPort>;
	destroy(sandbox: SandboxHandle): Promise<void>;
	health(): Promise<boolean>;
	destroyAll?(): Promise<number>;
	readonly networkPolicy?: NetworkPolicyInfo;
}
