export interface SandboxHandle {
	id: string;
}

export interface CreateSandboxInput {
	repoUrl: string;
}

export interface ExecResult {
	exitCode: number;
	stdout: string;
	stderr: string;
	durationMs: number;
}

export interface SandboxStats {
	peakMemoryBytes: number | null;
}

export interface ExposedPort {
	port: number;
	url: string;
	expiresAt: string | null;
}

export interface SandboxProvider {
	create(input: CreateSandboxInput): Promise<SandboxHandle>;
	exec(sandbox: SandboxHandle, command: string): Promise<ExecResult>;
	stats(sandbox: SandboxHandle): Promise<SandboxStats>;
	exposePort(sandbox: SandboxHandle, port: number): Promise<ExposedPort>;
	destroy(sandbox: SandboxHandle): Promise<void>;
	health(): Promise<boolean>;
}
