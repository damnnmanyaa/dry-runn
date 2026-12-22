import { randomUUID } from "node:crypto";
import type {
	CreateSandboxInput,
	ExecOptions,
	ExecResult,
	ExposedPort,
	SandboxHandle,
	SandboxProvider,
	SandboxStats,
} from "./provider.js";

const EXEC_DELAY_MS = 50;

export class StubSandboxProvider implements SandboxProvider {
	private readonly sandboxes = new Map<string, CreateSandboxInput>();

	async create(input: CreateSandboxInput): Promise<SandboxHandle> {
		const handle: SandboxHandle = { id: randomUUID() };
		this.sandboxes.set(handle.id, input);
		return handle;
	}

	async exec(
		sandbox: SandboxHandle,
		_command?: string,
		_options?: ExecOptions,
	): Promise<ExecResult> {
		this.assertLive(sandbox);
		const started = performance.now();
		await new Promise((resolve) => setTimeout(resolve, EXEC_DELAY_MS));
		return {
			exitCode: 0,
			stdout: "stub: no command was executed\n",
			stderr: "",
			durationMs: Math.round(performance.now() - started),
		};
	}

	async stats(sandbox: SandboxHandle): Promise<SandboxStats> {
		this.assertLive(sandbox);
		return {
			peakMemoryBytes: null,
			method: null,
			currentMemoryBytes: null,
			memoryLimitBytes: null,
			cpu: null,
		};
	}

	async exposePort(sandbox: SandboxHandle): Promise<ExposedPort> {
		this.assertLive(sandbox);
		throw new Error("exposePort is not available in the stub provider");
	}

	async destroy(sandbox: SandboxHandle): Promise<void> {
		this.assertLive(sandbox);
		this.sandboxes.delete(sandbox.id);
	}

	async health(): Promise<boolean> {
		return true;
	}

	liveCount(): number {
		return this.sandboxes.size;
	}

	private assertLive(sandbox: SandboxHandle): void {
		if (!this.sandboxes.has(sandbox.id)) {
			throw new Error(`unknown sandbox ${sandbox.id}`);
		}
	}
}
