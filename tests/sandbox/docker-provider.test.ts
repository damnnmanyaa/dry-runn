import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
	type ContainerLike,
	DEVELOPMENT_SANDBOX,
	type DockerClientLike,
	DockerSandboxProvider,
	type ExecSession,
} from "../../src/sandbox/docker.js";
import { encodeDockerStreamFrame } from "../../src/sandbox/docker-stream.js";
import { MAX_COMMAND_OUTPUT_BYTES } from "../../src/sandbox/provider.js";

interface Recorded {
	created: unknown[];
	executed: string[];
	removed: string[];
}

function fakeClient(
	options: {
		stdout?: string;
		stderr?: string;
		exitCode?: number;
		hostPort?: string;
		hang?: boolean;
		cgroupPeak?: number;
		cpuStats?: { total_usage: number; online_cpus: number };
	} = {},
) {
	const recorded: Recorded = { created: [], executed: [], removed: [] };
	const frames = Buffer.concat([
		encodeDockerStreamFrame(1, options.stdout ?? ""),
		encodeDockerStreamFrame(2, options.stderr ?? ""),
	]);
	let counter = 0;
	const client: DockerClientLike = {
		async createContainer(createOptions: unknown) {
			recorded.created.push(createOptions);
			counter += 1;
			const container: ContainerLike = {
				id: `container-${counter}`,
				start: async () => undefined,
				exec: async (execOptions) => {
					const command = execOptions.Cmd.join(" ");
					recorded.executed.push(command);
					return {
						start: async () => {
							if (options.hang) return new Readable({ read() {} });
							if (
								options.cgroupPeak !== undefined &&
								command.includes("memory.peak")
							) {
								return Readable.from([
									encodeDockerStreamFrame(1, `${options.cgroupPeak}\n`),
								]);
							}
							return Readable.from([frames]);
						},
						inspect: async () => ({ ExitCode: options.exitCode ?? 0 }),
					} satisfies ExecSession;
				},
				stats: async () => ({
					memory_stats: { max_usage: 1234, usage: 100 },
					...(options.cpuStats
						? {
								cpu_stats: {
									cpu_usage: { total_usage: options.cpuStats.total_usage },
									online_cpus: options.cpuStats.online_cpus,
								},
							}
						: {}),
				}),
				inspect: async () => ({
					NetworkSettings: {
						Ports: options.hostPort
							? { "3000/tcp": [{ HostPort: options.hostPort }] }
							: {},
					},
				}),
				remove: async () => {
					recorded.removed.push(container.id);
				},
			};
			return container;
		},
	};
	return { client, recorded };
}

describe("DockerSandboxProvider", () => {
	it("creates a container with the development limits and no privileged mode", async () => {
		const { client, recorded } = fakeClient();
		const provider = new DockerSandboxProvider({ client });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		expect(sandbox.id).toBe("container-1");
		const created = recorded.created[0] as {
			Image: string;
			WorkingDir: string;
			Env?: string[];
			HostConfig: {
				Memory: number;
				MemorySwap: number;
				NanoCpus: number;
				Privileged: boolean;
				AutoRemove: boolean;
				NetworkMode: string;
				Binds?: string[];
			};
		};
		expect(created.Image).toBe(DEVELOPMENT_SANDBOX.image);
		expect(created.WorkingDir).toBe("/workspace");
		expect(created.HostConfig.Memory).toBe(DEVELOPMENT_SANDBOX.memoryBytes);
		expect(created.HostConfig.MemorySwap).toBe(DEVELOPMENT_SANDBOX.memoryBytes);
		expect(created.HostConfig.NanoCpus).toBe(DEVELOPMENT_SANDBOX.cpus * 1e9);
		expect(created.HostConfig.Privileged).toBe(false);
		expect(created.HostConfig.AutoRemove).toBe(false);
		expect(created.HostConfig.NetworkMode).toBe("bridge");
		expect(created.HostConfig).not.toHaveProperty("Binds");
		expect(created).not.toHaveProperty("Env");
	});

	it("publishes preview ports on loopback only", async () => {
		const { client, recorded } = fakeClient({ hostPort: "49153" });
		const provider = new DockerSandboxProvider({
			client,
			publishedPorts: [3000],
		});
		await provider.create({ repoUrl: "https://github.com/owner/repo" });
		const created = recorded.created[0] as {
			ExposedPorts: Record<string, object>;
			HostConfig: {
				PortBindings: Record<string, { HostIp: string; HostPort: string }[]>;
			};
		};
		expect(created.ExposedPorts["3000/tcp"]).toEqual({});
		expect(created.HostConfig.PortBindings["3000/tcp"]).toEqual([
			{ HostIp: "127.0.0.1", HostPort: "" },
		]);
	});

	it("runs a command in /workspace and splits its output", async () => {
		const { client, recorded } = fakeClient({
			stdout: "ok\n",
			stderr: "warn\n",
		});
		const provider = new DockerSandboxProvider({ client });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		const result = await provider.exec(sandbox, "npm ci");
		expect(recorded.executed[0]).toBe("sh -lc npm ci");
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toBe("ok\n");
		expect(result.stderr).toBe("warn\n");
		expect(result.durationMs).toBeGreaterThanOrEqual(0);
	});

	it("applies a per-call timeout override and reports it", async () => {
		const { client } = fakeClient({ hang: true });
		const provider = new DockerSandboxProvider({ client, timeoutMs: 60_000 });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		const result = await provider.exec(sandbox, "sleep 5", {
			timeoutMs: 25,
		});
		expect(result.exitCode).toBe(124);
		expect(result.stderr).toContain("timed out after 25 ms");
	});

	it("bounds captured output and notes the truncation", async () => {
		const { client } = fakeClient({
			stdout: "x".repeat(MAX_COMMAND_OUTPUT_BYTES + 50_000),
		});
		const provider = new DockerSandboxProvider({ client });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		const result = await provider.exec(sandbox, "npm ci");
		expect(result.exitCode).toBe(0);
		expect(result.stdout.length).toBeLessThanOrEqual(MAX_COMMAND_OUTPUT_BYTES);
		expect(result.stdout.length).toBeGreaterThan(
			MAX_COMMAND_OUTPUT_BYTES - 100,
		);
		expect(result.stderr).toContain(
			`output truncated at ${MAX_COMMAND_OUTPUT_BYTES} bytes`,
		);
	});

	it("prefers cgroup v2 memory.peak when it is available", async () => {
		const { client } = fakeClient({ cgroupPeak: 4321 });
		const provider = new DockerSandboxProvider({ client });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		expect(await provider.stats(sandbox)).toEqual({
			peakMemoryBytes: 4321,
			method: "cgroup_v2_memory_peak",
			currentMemoryBytes: 100,
			memoryLimitBytes: DEVELOPMENT_SANDBOX.memoryBytes,
			cpu: null,
		});
	});

	it("falls back to the sampled container peak with a recorded method", async () => {
		const { client } = fakeClient();
		const provider = new DockerSandboxProvider({ client });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		expect(await provider.stats(sandbox)).toEqual({
			peakMemoryBytes: 1234,
			method: "sampling_1s",
			currentMemoryBytes: 100,
			memoryLimitBytes: DEVELOPMENT_SANDBOX.memoryBytes,
			cpu: null,
		});
	});

	it("reports CPU counters when Docker exposes them", async () => {
		const { client } = fakeClient({
			cgroupPeak: 4321,
			cpuStats: { total_usage: 5_000_000_000, online_cpus: 2 },
		});
		const provider = new DockerSandboxProvider({ client });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		const stats = await provider.stats(sandbox);
		expect(stats.cpu).toEqual({
			totalUsageNanos: 5_000_000_000,
			onlineCpus: 2,
		});
	});

	it("exposes a published port and refuses an unpublished one", async () => {
		const { client } = fakeClient({ hostPort: "49153" });
		const provider = new DockerSandboxProvider({
			client,
			publishedPorts: [3000],
		});
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		expect(await provider.exposePort(sandbox, 3000)).toEqual({
			port: 3000,
			url: "http://127.0.0.1:49153",
			expiresAt: null,
		});
		await expect(provider.exposePort(sandbox, 4000)).rejects.toThrow(
			/not published/,
		);
	});

	it("sweeps leftover sandbox containers on startup", async () => {
		const removed: string[] = [];
		const provider = new DockerSandboxProvider({
			client: {
				createContainer: async () => {
					throw new Error("not used");
				},
				listContainers: async () => [{ Id: "stale-1" }, { Id: "stale-2" }],
				getContainer: (id: string) =>
					({
						id,
						start: async () => undefined,
						exec: async () => {
							throw new Error("not used");
						},
						stats: async () => ({}),
						inspect: async () => ({}),
						remove: async () => {
							removed.push(id);
						},
					}) satisfies ContainerLike,
			},
		});
		expect(await provider.destroyAll()).toBe(2);
		expect(removed).toEqual(["stale-1", "stale-2"]);
	});

	it("removes the container on destroy and forgets it", async () => {
		const { client, recorded } = fakeClient();
		const provider = new DockerSandboxProvider({ client });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		await provider.destroy(sandbox);
		expect(recorded.removed).toEqual(["container-1"]);
		await expect(provider.stats(sandbox)).rejects.toThrow(/unknown sandbox/);
	});
});
