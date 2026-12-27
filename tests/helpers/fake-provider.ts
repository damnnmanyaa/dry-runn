import type {
	CpuCounters,
	CreateSandboxInput,
	ExecOptions,
	ExecResult,
	ExposedPort,
	MemoryMeasurementMethod,
	NetworkPolicyInfo,
	SandboxHandle,
	SandboxProvider,
	SandboxStats,
} from "../../src/sandbox/provider.js";

export interface FakeRepoOptions {
	files?: Record<string, string>;
	exitCodes?: Record<string, number>;
	peakMemoryBytes?: number | null;
	available?: boolean;
	outputs?: Record<string, string>;
	peakMethod?: MemoryMeasurementMethod;
	currentMemoryBytes?: number | null;
	memoryLimitBytes?: number | null;
	statsByCommand?: {
		prefix: string;
		stats: Partial<SandboxStats>;
	}[];
	runtimeExitCode?: number | null;
	runtimeLogs?: string;
	procNetTcp?: string;
	procNetTcp6?: string;
	cpu?: CpuCounters | null;
	runtimeStats?: Partial<SandboxStats>[];
	runtimeIgnoresTerm?: boolean;
	runtimeNeverStops?: boolean;
	failDestroy?: boolean;
	createDelayMs?: number;
	networkPolicy?: NetworkPolicyInfo;
	exposeAccessUrl?: string;
}

const ok = (stdout = ""): ExecResult => ({
	exitCode: 0,
	stdout,
	stderr: "",
	durationMs: 1,
});

export class FakeSandboxProvider implements SandboxProvider {
	readonly networkPolicy?: NetworkPolicyInfo;
	readonly execCalls: string[] = [];
	readonly execOptions: {
		command: string;
		timeoutMs: number | undefined;
	}[] = [];
	readonly destroyed: string[] = [];
	readonly exposeCalls: number[] = [];
	private readonly live = new Set<string>();
	private activeStats: Partial<SandboxStats> = {};
	private runtimeActivated = false;
	private runtimeSampleIndex = 0;
	private runtimePid: number | null = null;
	private runtimeAlive = false;
	private counter = 0;

	constructor(private readonly options: FakeRepoOptions = {}) {
		this.networkPolicy = options.networkPolicy;
	}

	async create(input: CreateSandboxInput): Promise<SandboxHandle> {
		if (this.options.createDelayMs) {
			await new Promise((resolve) =>
				setTimeout(resolve, this.options.createDelayMs),
			);
		}
		this.counter += 1;
		this.runtimeActivated = false;
		this.runtimeSampleIndex = 0;
		this.runtimePid = null;
		this.runtimeAlive = false;
		const id = `fake-${this.counter}`;
		this.live.add(id);
		this.execCalls.push(`create ${input.repoUrl}`);
		return { id };
	}

	async exec(
		_sandbox: SandboxHandle,
		command: string,
		options?: ExecOptions,
	): Promise<ExecResult> {
		this.execCalls.push(command);
		this.execOptions.push({ command, timeoutMs: options?.timeoutMs });
		const matchingStats = (this.options.statsByCommand ?? []).find((entry) =>
			command.startsWith(entry.prefix),
		);
		this.activeStats = matchingStats?.stats ?? {};
		const files = this.options.files ?? {};
		for (const [prefix, exitCode] of Object.entries(
			this.options.exitCodes ?? {},
		)) {
			if (command.startsWith(prefix)) {
				return {
					exitCode,
					stdout: "",
					stderr: exitCode === 0 ? "" : "command failed",
					durationMs: 2,
				};
			}
		}
		for (const [prefix, output] of Object.entries(this.options.outputs ?? {})) {
			if (command.startsWith(prefix)) return ok(output);
		}
		if (command === "du -sk .") return ok("1024\t.\n");
		const head = command.match(/^head -c (\d+) -- (.+)$/);
		if (head) {
			const raw = (head[2] ?? "").trim();
			const path =
				raw.startsWith("'") && raw.endsWith("'")
					? raw.slice(1, -1).split("'\\''").join("'")
					: raw;
			const content = files[path];
			if (content === undefined) {
				return { exitCode: 1, stdout: "", stderr: "no file", durationMs: 1 };
			}
			return ok(content.slice(0, Number(head[1] ?? 0)));
		}
		if (
			command === "cat /proc/net/tcp" &&
			this.options.procNetTcp !== undefined
		) {
			return ok(this.options.procNetTcp);
		}
		if (
			command === "cat /proc/net/tcp6" &&
			this.options.procNetTcp6 !== undefined
		) {
			return ok(this.options.procNetTcp6);
		}
		if (command.includes(".run.pid") && command.includes("nohup")) {
			this.runtimeActivated = true;
			this.runtimeSampleIndex = 0;
			this.runtimePid = 4000 + this.counter;
			this.runtimeAlive =
				this.options.runtimeExitCode === undefined ||
				this.options.runtimeExitCode === null;
		}
		if (command.startsWith("cat /workspace/.run.pid")) {
			return this.runtimePid === null
				? {
						exitCode: 1,
						stdout: "",
						stderr: "no runtime pid",
						durationMs: 1,
					}
				: ok(`${this.runtimePid}\n`);
		}
		if (command.startsWith("awk ")) {
			return this.runtimeAlive
				? ok("")
				: { exitCode: 1, stdout: "", stderr: "", durationMs: 1 };
		}
		if (command.includes("kill -TERM")) {
			if (!this.options.runtimeIgnoresTerm && !this.options.runtimeNeverStops) {
				this.runtimeAlive = false;
			}
			return ok("");
		}
		if (command.includes("kill -KILL")) {
			if (!this.options.runtimeNeverStops) this.runtimeAlive = false;
			return ok("");
		}
		if (command.includes(".run.exit")) {
			return ok(
				this.options.runtimeExitCode === undefined ||
					this.options.runtimeExitCode === null
					? ""
					: `${this.options.runtimeExitCode}\n`,
			);
		}
		if (command.startsWith("tail -n") && command.includes(".run.log")) {
			return ok(this.options.runtimeLogs ?? "");
		}
		if (command.startsWith("git clone")) return ok();
		if (command.startsWith("git rev-parse HEAD"))
			return ok("abc1234def\nmain\n");
		if (command.includes("find . -type f"))
			return ok(`${Object.keys(files).join("\n")}\n`);
		if (command.startsWith("cat ")) {
			const file = command.slice("cat ".length);
			const content = files[file];
			return content === undefined
				? { exitCode: 1, stdout: "", stderr: `no ${file}`, durationMs: 1 }
				: ok(content);
		}
		return ok("done\n");
	}

	async health(): Promise<boolean> {
		return this.options.available ?? true;
	}

	async stats(): Promise<SandboxStats> {
		const peakMemoryBytes = this.options.peakMemoryBytes ?? null;
		const base: SandboxStats = {
			peakMemoryBytes,
			method:
				this.options.peakMethod ??
				(peakMemoryBytes !== null ? "sampling_1s" : null),
			currentMemoryBytes: this.options.currentMemoryBytes ?? null,
			memoryLimitBytes: this.options.memoryLimitBytes ?? null,
			cpu: this.options.cpu ?? null,
			...this.activeStats,
		};
		if (this.runtimeActivated && this.options.runtimeStats?.length) {
			const index = Math.min(
				this.runtimeSampleIndex,
				this.options.runtimeStats.length - 1,
			);
			this.runtimeSampleIndex += 1;
			return { ...base, ...this.options.runtimeStats[index] };
		}
		return base;
	}

	async exposePort(
		_sandbox: SandboxHandle,
		port: number,
	): Promise<ExposedPort> {
		this.exposeCalls.push(port);
		return {
			port,
			url: `http://127.0.0.1:${port}`,
			...(this.options.exposeAccessUrl
				? {
						accessUrl: this.options.exposeAccessUrl.replaceAll(
							"{port}",
							String(port),
						),
					}
				: {}),
			expiresAt: null,
		};
	}

	async destroy(sandbox: SandboxHandle): Promise<void> {
		if (this.options.failDestroy) throw new Error("destroy failed");
		this.live.delete(sandbox.id);
		this.destroyed.push(sandbox.id);
	}

	liveCount(): number {
		return this.live.size;
	}
}
