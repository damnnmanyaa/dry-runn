import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import Docker from "dockerode";
import { demuxDockerStream } from "./docker-stream.js";
import {
	type CreateSandboxInput,
	type ExecOptions,
	type ExecResult,
	type ExposedPort,
	MAX_COMMAND_OUTPUT_BYTES,
	type NetworkPolicyInfo,
	type SandboxHandle,
	type SandboxProvider,
	type SandboxStats,
} from "./provider.js";

export const DEVELOPMENT_SANDBOX = {
	image: "dry-runn-sandbox:dev",
	memoryBytes: 4 * 1024 ** 3,
	cpus: 2,
	timeoutMs: 10 * 60 * 1000,
	calibrated: false,
} as const;

const WORKDIR = "/workspace";
const ORPHAN_LABEL = "dry-runn.repo";
export const PREVIEW_HOST = "127.0.0.1";
const KILLED_EXIT_CODE = 124;

export interface ExecSession {
	start(options: {
		hijack: boolean;
		stdin: boolean;
	}): Promise<NodeJS.ReadableStream>;
	inspect(): Promise<{ ExitCode: number | null }>;
}

export interface ContainerLike {
	id: string;
	start(): Promise<unknown>;
	exec(options: {
		Cmd: string[];
		WorkingDir?: string;
		AttachStdout?: boolean;
		AttachStderr?: boolean;
		Tty?: boolean;
	}): Promise<ExecSession>;
	stats(options: { stream: boolean }): Promise<unknown>;
	inspect(): Promise<unknown>;
	remove(options?: { force?: boolean }): Promise<unknown>;
}

export interface DockerClientLike {
	createContainer(options: unknown): Promise<ContainerLike>;
	ping?(): Promise<unknown>;
	listContainers?(options: unknown): Promise<{ Id: string }[]>;
	getContainer?(id: string): ContainerLike;
}

export interface DockerSandboxOptions {
	client?: DockerClientLike;
	image?: string;
	memoryBytes?: number;
	cpus?: number;
	timeoutMs?: number;
	publishedPorts?: number[];
}

export class DockerSandboxProvider implements SandboxProvider {
	readonly networkPolicy: NetworkPolicyInfo = {
		enforced: false,
		description:
			"outbound network allowlist not enforced by the local Docker development provider; Docker bridge egress is unrestricted (development only)",
	};
	private readonly client: DockerClientLike;
	private readonly image: string;
	private readonly memoryBytes: number;
	private readonly cpus: number;
	private readonly timeoutMs: number;
	private readonly publishedPorts: number[];
	private readonly containers = new Map<string, ContainerLike>();

	constructor(options: DockerSandboxOptions = {}) {
		this.client =
			options.client ?? (createDockerClient() as unknown as DockerClientLike);
		this.image = options.image ?? DEVELOPMENT_SANDBOX.image;
		this.memoryBytes = options.memoryBytes ?? DEVELOPMENT_SANDBOX.memoryBytes;
		this.cpus = options.cpus ?? DEVELOPMENT_SANDBOX.cpus;
		this.timeoutMs = options.timeoutMs ?? DEVELOPMENT_SANDBOX.timeoutMs;
		this.publishedPorts = options.publishedPorts ?? [];
	}

	async create(input: CreateSandboxInput): Promise<SandboxHandle> {
		const exposed: Record<string, object> = {};
		const bindings: Record<string, { HostIp: string; HostPort: string }[]> = {};
		for (const port of this.publishedPorts) {
			exposed[`${port}/tcp`] = {};
			bindings[`${port}/tcp`] = [{ HostIp: PREVIEW_HOST, HostPort: "" }];
		}
		const container = await this.client.createContainer({
			Image: this.image,
			Cmd: ["sleep", "infinity"],
			WorkingDir: WORKDIR,
			Tty: false,
			AttachStdout: false,
			AttachStderr: false,
			AttachStdin: false,
			OpenStdin: false,
			Labels: { [ORPHAN_LABEL]: input.repoUrl },
			ExposedPorts: exposed,
			HostConfig: {
				Memory: this.memoryBytes,
				MemorySwap: this.memoryBytes,
				NanoCpus: this.cpus * 1e9,
				Privileged: false,
				AutoRemove: false,
				NetworkMode: "bridge",
				PortBindings: bindings,
			},
		});
		await container.start();
		this.containers.set(container.id, container);
		return { id: container.id };
	}

	async exec(
		sandbox: SandboxHandle,
		command: string,
		options: ExecOptions = {},
	): Promise<ExecResult> {
		const container = this.require(sandbox);
		const started = performance.now();
		const timeoutMs = options.timeoutMs ?? this.timeoutMs;
		const session = await container.exec({
			Cmd: ["sh", "-lc", command],
			WorkingDir: WORKDIR,
			AttachStdout: true,
			AttachStderr: true,
			Tty: false,
		});
		const stream = await session.start({ hijack: true, stdin: false });
		const { buffer, timedOut, truncated } = await collectWithTimeout(
			stream,
			timeoutMs,
			MAX_COMMAND_OUTPUT_BYTES,
		);
		const output = demuxDockerStream(buffer);
		const inspect = await session.inspect();
		let stderr = output.stderr;
		if (timedOut) stderr += `timed out after ${timeoutMs} ms\n`;
		if (truncated)
			stderr += `output truncated at ${MAX_COMMAND_OUTPUT_BYTES} bytes\n`;
		return {
			exitCode: timedOut ? KILLED_EXIT_CODE : (inspect.ExitCode ?? -1),
			stdout: output.stdout,
			stderr,
			durationMs: Math.round(performance.now() - started),
		};
	}

	async stats(sandbox: SandboxHandle): Promise<SandboxStats> {
		const container = this.require(sandbox);
		const cgroupPeak = await readCgroupMemoryPeak(container).catch(() => null);
		const stats = (await container.stats({ stream: false })) as {
			memory_stats?: { max_usage?: number; usage?: number };
			cpu_stats?: {
				cpu_usage?: { total_usage?: number; percpu_usage?: number[] };
				online_cpus?: number;
			};
		};
		const usage = stats.memory_stats?.usage;
		const fallbackPeak = stats.memory_stats?.max_usage ?? usage ?? null;
		const peak =
			cgroupPeak ?? (typeof fallbackPeak === "number" ? fallbackPeak : null);
		let method: SandboxStats["method"] = null;
		if (cgroupPeak !== null) method = "cgroup_v2_memory_peak";
		else if (peak !== null) method = "sampling_1s";
		const cpuTotal = stats.cpu_stats?.cpu_usage?.total_usage;
		const onlineCpus =
			stats.cpu_stats?.online_cpus ??
			stats.cpu_stats?.cpu_usage?.percpu_usage?.length;
		const cpu =
			typeof cpuTotal === "number" &&
			typeof onlineCpus === "number" &&
			onlineCpus > 0
				? { totalUsageNanos: cpuTotal, onlineCpus }
				: null;
		return {
			peakMemoryBytes: peak,
			method,
			currentMemoryBytes: typeof usage === "number" ? usage : null,
			memoryLimitBytes: this.memoryBytes,
			cpu,
		};
	}

	async exposePort(sandbox: SandboxHandle, port: number): Promise<ExposedPort> {
		const container = this.require(sandbox);
		const info = (await container.inspect()) as {
			NetworkSettings?: {
				Ports?: Record<string, { HostPort?: string }[] | null>;
			};
		};
		const binding = info.NetworkSettings?.Ports?.[`${port}/tcp`]?.[0]?.HostPort;
		if (!binding) {
			throw new Error(
				`port ${port} is not published for sandbox ${sandbox.id}; pass it in publishedPorts when creating the provider`,
			);
		}
		return { port, url: `http://${PREVIEW_HOST}:${binding}`, expiresAt: null };
	}

	async health(): Promise<boolean> {
		if (!this.client.ping) return false;
		try {
			await this.client.ping();
			return true;
		} catch {
			return false;
		}
	}

	async destroyAll(): Promise<number> {
		const list = this.client.listContainers?.bind(this.client);
		const get = this.client.getContainer?.bind(this.client);
		if (!list || !get) return 0;
		const containers = await list({
			all: true,
			filters: { label: [ORPHAN_LABEL] },
		});
		let removed = 0;
		for (const info of containers) {
			try {
				await get(info.Id).remove({ force: true });
				removed += 1;
			} catch {}
		}
		return removed;
	}

	async destroy(sandbox: SandboxHandle): Promise<void> {
		const container = this.containers.get(sandbox.id);
		if (!container) return;
		this.containers.delete(sandbox.id);
		await container.remove({ force: true }).catch(() => undefined);
	}

	private require(sandbox: SandboxHandle): ContainerLike {
		const container = this.containers.get(sandbox.id);
		if (!container) throw new Error(`unknown sandbox ${sandbox.id}`);
		return container;
	}
}

function createDockerClient(): Docker {
	const socketPath = resolveSocketPath();
	return socketPath ? new Docker({ socketPath }) : new Docker();
}

function resolveSocketPath(): string | undefined {
	const host = process.env.DOCKER_HOST;
	if (host?.startsWith("unix://")) return host.slice("unix://".length);
	const candidates = [
		"/var/run/docker.sock",
		join(homedir(), ".docker/run/docker.sock"),
	];
	return candidates.find((candidate) => existsSync(candidate));
}

async function readCgroupMemoryPeak(
	container: ContainerLike,
): Promise<number | null> {
	const session = await container.exec({
		Cmd: ["sh", "-lc", "cat /sys/fs/cgroup/memory.peak"],
		WorkingDir: WORKDIR,
		AttachStdout: true,
		AttachStderr: true,
		Tty: false,
	});
	const stream = await session.start({ hijack: true, stdin: false });
	const { buffer } = await collectWithTimeout(stream, 2_000, 1_024);
	const text = demuxDockerStream(buffer).stdout.trim();
	if (!/^\d+$/.test(text)) return null;
	const value = Number(text);
	return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function collectWithTimeout(
	stream: NodeJS.ReadableStream & { destroy?: () => void },
	timeoutMs: number,
	maxBytes: number,
): Promise<{ buffer: Buffer; timedOut: boolean; truncated: boolean }> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let stored = 0;
		let timedOut = false;
		let truncated = false;
		const timer = setTimeout(() => {
			timedOut = true;
			stream.destroy?.();
			resolve({ buffer: Buffer.concat(chunks), timedOut, truncated });
		}, timeoutMs);
		stream.on("data", (chunk: Buffer | string) => {
			const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			const remaining = maxBytes - stored;
			if (remaining <= 0) {
				truncated = true;
				return;
			}
			if (data.length > remaining) {
				chunks.push(data.subarray(0, remaining));
				stored += remaining;
				truncated = true;
				return;
			}
			chunks.push(data);
			stored += data.length;
		});
		stream.on("end", () => {
			clearTimeout(timer);
			resolve({ buffer: Buffer.concat(chunks), timedOut, truncated });
		});
		stream.on("error", (error) => {
			clearTimeout(timer);
			if (timedOut) return;
			reject(error);
		});
	});
}
