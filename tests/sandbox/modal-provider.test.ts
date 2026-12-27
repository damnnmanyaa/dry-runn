import { OutboundPolicy, OutboundRoute } from "modal";
import { describe, expect, it } from "vitest";
import {
	RESOURCE_LIMIT_ENV,
	ResourceLimitsConfigError,
} from "../../src/jobs/limits.js";
import { DockerSandboxProvider } from "../../src/sandbox/docker.js";
import {
	buildSdkOutboundPolicy,
	MODAL_DEFAULTS,
	MODAL_MANAGED_TAG,
	type ModalAppLike,
	type ModalClientLike,
	ModalConfigError,
	type ModalCreateParamsLike,
	type ModalProcessLike,
	type ModalSandboxLike,
	ModalSandboxProvider,
	modalProviderConfigFromEnv,
} from "../../src/sandbox/modal.js";
import {
	BASE_ALLOWED_HOSTS,
	buildNetworkPolicy,
	modalOutboundPolicyDescriptor,
	NETWORK_POLICY_ENV,
} from "../../src/sandbox/network-policy.js";
import { MAX_COMMAND_OUTPUT_BYTES } from "../../src/sandbox/provider.js";
import {
	createSandboxProviderFromEnv,
	SandboxProviderConfigError,
	sandboxProviderKindFromEnv,
} from "../../src/sandbox/select.js";

function streamOf(text: string, chunks?: string[]): ReadableStream<string> {
	return new ReadableStream<string>({
		start(controller) {
			for (const chunk of chunks ?? [text]) controller.enqueue(chunk);
			controller.close();
		},
	});
}

class FakeModalSandbox implements ModalSandboxLike {
	readonly execCalls: {
		command: string[];
		params: Parameters<ModalSandboxLike["exec"]>[1];
	}[] = [];
	readonly terminateCalls = 0;
	terminated = false;
	terminateError: Error | null = null;
	readonly connectTokenCalls: {
		port?: number;
		userMetadata?: string;
	}[] = [];
	connectTokenResult: { url: string; token: string } | null = null;
	connectTokenError: Error | null = null;
	connectTokenDelayMs = 0;
	tunnelsMap: Record<number, { url: string }> = {};
	tunnelsError: Error | null = null;
	lastTunnelTimeout: number | undefined;
	waitReadyError: Error | null = null;
	waitReadyCalls = 0;
	execHandler: (
		command: string[],
		params: Parameters<ModalSandboxLike["exec"]>[1],
	) => Promise<ModalProcessLike>;

	constructor(
		readonly sandboxId: string,
		execHandler?: FakeModalSandbox["execHandler"],
	) {
		this.execHandler =
			execHandler ??
			(async () => ({
				stdout: streamOf(""),
				stderr: streamOf(""),
				wait: async () => 0,
			}));
	}

	async exec(
		command: string[],
		params?: Parameters<ModalSandboxLike["exec"]>[1],
	) {
		this.execCalls.push({ command, params });
		return this.execHandler(command, params);
	}

	async terminate(): Promise<void> {
		(this as { terminateCalls: number }).terminateCalls += 1;
		if (this.terminateError) throw this.terminateError;
		this.terminated = true;
	}

	async waitUntilReady(): Promise<void> {
		this.waitReadyCalls += 1;
		if (this.waitReadyError) throw this.waitReadyError;
	}

	async createConnectToken(params?: { port?: number; userMetadata?: string }) {
		this.connectTokenCalls.push(params ?? {});
		if (this.connectTokenDelayMs > 0) {
			await new Promise((resolve) =>
				setTimeout(resolve, this.connectTokenDelayMs),
			);
		}
		if (this.connectTokenError) throw this.connectTokenError;
		return (
			this.connectTokenResult ?? {
				url: `https://${params?.port ?? 8080}-abc.modal.host`,
				token: "modal-connect-opaque-token-123",
			}
		);
	}

	async tunnels(timeoutMs?: number) {
		this.lastTunnelTimeout = timeoutMs;
		if (this.tunnelsError) throw this.tunnelsError;
		return this.tunnelsMap;
	}
}

class FakeModalClient implements ModalClientLike {
	readonly appCalls: { name: string; params: unknown }[] = [];
	readonly imageCalls: string[] = [];
	readonly createCalls: {
		app: ModalAppLike;
		image: unknown;
		params: ModalCreateParamsLike;
	}[] = [];
	readonly listCalls: { appId: string; tags?: Record<string, string> }[] = [];
	appError: Error | null = null;
	listError: Error | null = null;
	listSandboxes: FakeModalSandbox[] = [];
	createError: Error | null = null;
	nextCreate!: (params: ModalCreateParamsLike) => FoodSandbox;
	created: FoodSandbox[] = [];

	apps = {
		fromName: async (name: string, params?: { createIfMissing?: boolean }) => {
			this.appCalls.push({ name, params });
			if (this.appError) throw this.appError;
			return { appId: "app-1" };
		},
	};

	images = {
		fromRegistry: (tag: string) => {
			this.imageCalls.push(tag);
			return { tag };
		},
	};

	sandboxes = {
		create: async (
			app: ModalAppLike,
			image: unknown,
			params: ModalCreateParamsLike,
		) => {
			this.createCalls.push({ app, image, params });
			if (this.createError) throw this.createError;
			const sandbox = this.nextCreate(params);
			this.created.push(sandbox);
			return sandbox;
		},
		list: async function* (
			this: FakeModalClient,
			params: { appId: string; tags?: Record<string, string> },
		) {
			this.listCalls.push(params);
			if (this.listError) throw this.listError;
			for (const sandbox of this.listSandboxes) {
				if (!sandbox.terminated) yield sandbox;
			}
		}.bind(this),
	};
}

type FoodSandbox = FakeModalSandbox;

function providerWith(
	client: FakeModalClient,
	options: {
		publishedPorts?: number[];
		timeout?: number;
		extraAllowedHosts?: string[];
	} = {},
) {
	return new ModalSandboxProvider({
		client,
		imageRef: "ghcr.io/example/dry-runn-sandbox:abc123",
		publishedPorts: options.publishedPorts ?? [3000, 5173],
		readyTimeoutMs: 100,
		tunnelTimeoutMs: 25,
		execTimeoutMs: options.timeout ?? 1000,
		extraAllowedHosts: options.extraAllowedHosts,
	});
}

function createdSandbox(client: FakeModalClient, index = 0): FakeModalSandbox {
	const sandbox = client.created[index];
	if (!sandbox) throw new Error(`missing created sandbox ${index}`);
	return sandbox;
}

function fakeClient(): FakeModalClient {
	const client = new FakeModalClient();
	client.nextCreate = (params) =>
		new FakeModalSandbox(`sb-${client.createCalls.length}`, async (command) => {
			if (command.join(" ").includes("memory.peak")) {
				return {
					stdout: streamOf(
						"peak=104857600\ncurrent=52428800\ncpu_usec=123456\nonline=2\n",
					),
					stderr: streamOf(""),
					wait: async () => 0,
				};
			}
			return {
				stdout: streamOf(`ran ${params.runtime}`),
				stderr: streamOf(""),
				wait: async () => 0,
			};
		});
	return client;
}

describe("Modal Sandboxes provider contract", () => {
	it("creates VM sandboxes from the configured registry image with limits, workdir, policy and tags only", async () => {
		const client = fakeClient();
		const provider = providerWith(client);
		const handle = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		expect(handle.id).toBe("sb-1");
		expect(client.appCalls).toEqual([
			{
				name: MODAL_DEFAULTS.appName,
				params: { createIfMissing: true },
			},
		]);
		expect(client.imageCalls).toEqual([
			"ghcr.io/example/dry-runn-sandbox:abc123",
		]);
		const call = client.createCalls[0];
		if (!call) throw new Error("missing Modal create call");
		expect(call.app).toEqual({ appId: "app-1" });
		const params = call.params;
		expect(params).toEqual({
			runtime: "vm",
			cpu: 2,
			cpuLimit: 2,
			memoryMiB: 4096,
			memoryLimitMiB: 4096,
			timeoutMs: MODAL_DEFAULTS.timeoutMs,
			workdir: "/workspace",
			outboundPolicy: modalOutboundPolicyDescriptor(buildNetworkPolicy()),
			tags: { [MODAL_MANAGED_TAG]: "true" },
		});
		expect(params.outboundPolicy?.allowTlsDecryption).toBe(false);
		expect(params.outboundPolicy?.routes).toEqual([
			{ kind: "tls", domains: [...BASE_ALLOWED_HOSTS] },
			{ kind: "block" },
		]);
		// Isolation/privacy: no host mounts, secrets, env, region pin or commands.
		expect(params).not.toHaveProperty("volumes");
		expect(params).not.toHaveProperty("secrets");
		expect(params).not.toHaveProperty("env");
		expect(params).not.toHaveProperty("regions");
		expect(params).not.toHaveProperty("command");
		expect(params).not.toHaveProperty("customDomain");
		expect(params).not.toHaveProperty("includeOidcIdentityToken");
		expect(params).not.toHaveProperty("i6pn");
		expect(params).not.toHaveProperty("blockNetwork");
		expect(params).not.toHaveProperty("outboundCidrAllowlist");
		expect(params).not.toHaveProperty("outboundDomainAllowlist");
		expect(params).not.toHaveProperty("encryptedPorts");
		expect(params).not.toHaveProperty("unencryptedPorts");
		expect(params).not.toHaveProperty("h2Ports");
		expect(params).not.toHaveProperty("inboundCidrAllowlist");
		expect(params.outboundPolicy?.routes.some((r) => r.kind === "tls")).toBe(
			true,
		);
		expect(JSON.stringify(params.tags)).not.toContain("github.com");
		expect(client.created[0]?.waitReadyCalls).toBe(1);

		const second = await provider.create({
			repoUrl: "https://github.com/other/repo",
		});
		expect(second.id).toBe("sb-2");
		expect(client.appCalls).toHaveLength(1);
		expect(client.imageCalls).toHaveLength(2);
	});

	it("adds validated mirror hosts to the TLS outbound policy and reports policy metadata", async () => {
		const client = fakeClient();
		const provider = providerWith(client, {
			extraAllowedHosts: ["mirror.example.com", "*.cdn.example.net"],
		});
		await provider.create({ repoUrl: "https://github.com/owner/repo" });
		const policy = client.createCalls[0]?.params.outboundPolicy;
		expect(policy).toEqual({
			allowTlsDecryption: false,
			routes: [
				{
					kind: "tls",
					domains: [
						...BASE_ALLOWED_HOSTS,
						"*.cdn.example.net",
						"mirror.example.com",
					],
				},
				{ kind: "block" },
			],
		});
		expect(provider.networkPolicy).toMatchObject({ enforced: true });
		expect(provider.networkPolicy.description).toContain("default deny");
		expect(provider.networkPolicy.description).toContain("mirror.example.com");
		expect(provider.networkPolicy.description).toContain("IP literals blocked");
		expect(() =>
			providerWith(client, { extraAllowedHosts: ["169.254.169.254"] }),
		).toThrow(/IP addresses/);
	});

	it("builds a valid Modal SDK OutboundPolicy with TLS routes then default block", () => {
		const descriptor = modalOutboundPolicyDescriptor(
			buildNetworkPolicy(["mirror.example.com"]),
		);
		const policy = buildSdkOutboundPolicy(descriptor, {
			OutboundPolicy,
			OutboundRoute,
		});
		expect(policy).toBeInstanceOf(OutboundPolicy);
		expect(() => policy._validate()).not.toThrow();
	});

	it("uses configured CPU, memory and sandbox lifetime limits at creation", async () => {
		const client = fakeClient();
		const provider = new ModalSandboxProvider({
			client,
			imageRef: "ghcr.io/example/dry-runn-sandbox:abc123",
			cpu: 3,
			memoryMiB: 2048,
			timeoutMs: 120_000,
			readyTimeoutMs: 100,
		});
		await provider.create({ repoUrl: "https://github.com/owner/repo" });
		expect(client.createCalls[0]?.params).toMatchObject({
			cpu: 3,
			cpuLimit: 3,
			memoryMiB: 2048,
			memoryLimitMiB: 2048,
			timeoutMs: 120_000,
		});
	});

	it("terminates the sandbox if readiness fails and does not retain the handle", async () => {
		const client = fakeClient();
		client.nextCreate = () => {
			const sandbox = new FakeModalSandbox(`sb-fail`);
			sandbox.waitReadyError = new Error("not ready");
			return sandbox;
		};
		const provider = providerWith(client);
		await expect(
			provider.create({ repoUrl: "https://github.com/owner/repo" }),
		).rejects.toThrow("not ready");
		expect(client.created[0]?.terminateCalls).toBe(1);
		expect(client.created[0]?.terminated).toBe(true);
		await expect(provider.exec({ id: "sb-fail" }, "echo hi")).rejects.toThrow(
			"unknown sandbox",
		);
	});

	it("surfaces a readiness-failure cleanup error too", async () => {
		const client = fakeClient();
		client.nextCreate = () => {
			const sandbox = new FakeModalSandbox("sb-fail-cleanup");
			sandbox.waitReadyError = new Error("not ready");
			sandbox.terminateError = new Error("terminate failed");
			return sandbox;
		};
		const provider = providerWith(client);
		await expect(
			provider.create({ repoUrl: "https://github.com/owner/repo" }),
		).rejects.toThrow(/not ready; sandbox cleanup failed: terminate failed/);
	});

	it("runs commands with workdir and timeout, captures both streams and returns exit code", async () => {
		const client = fakeClient();
		client.nextCreate = () =>
			new FakeModalSandbox("sb-exec", async () => ({
				stdout: streamOf("hello\n", ["hel", "lo\n"]),
				stderr: streamOf("warning\n"),
				wait: async () => 7,
			}));
		const provider = providerWith(client);
		const handle = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		const result = await provider.exec(handle, "echo hello", {
			timeoutMs: 1234,
		});
		expect(result).toMatchObject({
			exitCode: 7,
			stdout: "hello\n",
			stderr: "warning\n",
		});
		expect(result.durationMs).toBeGreaterThanOrEqual(0);
		const execCall = client.created[0]?.execCalls[0];
		expect(execCall?.command).toEqual(["sh", "-lc", "echo hello"]);
		expect(execCall?.params).toMatchObject({
			workdir: "/workspace",
			timeoutMs: 1234,
			stdout: "pipe",
			stderr: "pipe",
		});
	});

	it("bounds command output at 256 KiB and notes truncation", async () => {
		const client = fakeClient();
		const huge = "x".repeat(MAX_COMMAND_OUTPUT_BYTES + 500);
		client.nextCreate = () =>
			new FakeModalSandbox("sb-huge", async () => ({
				stdout: streamOf(huge),
				stderr: streamOf(""),
				wait: async () => 0,
			}));
		const provider = providerWith(client);
		const handle = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		const result = await provider.exec(handle, "cat huge");
		expect(Buffer.byteLength(result.stdout, "utf8")).toBe(
			MAX_COMMAND_OUTPUT_BYTES,
		);
		expect(result.stderr).toContain("output truncated");
	});

	it("maps command timeouts to exit 124 with bounded partial output and cancels streams", async () => {
		const client = fakeClient();
		let stdoutCancelled = false;
		let stderrCancelled = false;
		client.nextCreate = () =>
			new FakeModalSandbox("sb-timeout", async () => ({
				stdout: new ReadableStream<string>({
					start(controller) {
						controller.enqueue("partial stdout");
					},
					cancel() {
						stdoutCancelled = true;
					},
				}),
				stderr: new ReadableStream<string>({
					start(controller) {
						controller.enqueue("partial stderr");
					},
					cancel() {
						stderrCancelled = true;
					},
				}),
				wait: () => new Promise<number>(() => undefined),
			}));
		const provider = providerWith(client, { timeout: 20 });
		const handle = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		const result = await provider.exec(handle, "sleep 99", { timeoutMs: 20 });
		expect(result.exitCode).toBe(124);
		expect(result.stdout).toContain("partial stdout");
		expect(result.stderr).toContain("partial stderr");
		expect(result.stderr).toContain("timed out after 20 ms");
		expect(stdoutCancelled).toBe(true);
		expect(stderrCancelled).toBe(true);
	});

	it("reads cgroup stats, tracks sampled peak fallback, and reports unavailable honestly", async () => {
		const client = fakeClient();
		let output =
			"peak=104857600\ncurrent=52428800\ncpu_usec=123456\nonline=2\n";
		client.nextCreate = () =>
			new FakeModalSandbox("sb-stats", async () => ({
				stdout: streamOf(output),
				stderr: streamOf(""),
				wait: async () => 0,
			}));
		const provider = providerWith(client);
		const handle = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		expect(await provider.stats(handle)).toEqual({
			peakMemoryBytes: 104_857_600,
			method: "cgroup_v2_memory_peak",
			currentMemoryBytes: 52_428_800,
			memoryLimitBytes: 4096 * 1024 * 1024,
			cpu: { totalUsageNanos: 123_456_000, onlineCpus: 2 },
		});

		output = "peak=\ncurrent=1000\ncpu_usec=\nonline=\n";
		expect(await provider.stats(handle)).toEqual({
			peakMemoryBytes: 1000,
			method: "sampling_1s",
			currentMemoryBytes: 1000,
			memoryLimitBytes: 4096 * 1024 * 1024,
			cpu: null,
		});
		output = "peak=\ncurrent=2500\ncpu_usec=\nonline=\n";
		expect(await provider.stats(handle)).toEqual({
			peakMemoryBytes: 2500,
			method: "sampling_1s",
			currentMemoryBytes: 2500,
			memoryLimitBytes: 4096 * 1024 * 1024,
			cpu: null,
		});
		output = "peak=\ncurrent=500\ncpu_usec=\nonline=\n";
		expect(await provider.stats(handle)).toMatchObject({
			peakMemoryBytes: 2500,
			method: "sampling_1s",
			currentMemoryBytes: 500,
		});

		output = "peak=\ncurrent=\ncpu_usec=\nonline=\n";
		expect(await provider.stats(handle)).toEqual({
			peakMemoryBytes: null,
			method: null,
			currentMemoryBytes: null,
			memoryLimitBytes: 4096 * 1024 * 1024,
			cpu: null,
		});

		createdSandbox(client).execHandler = async () => {
			throw new Error("stats exec failed");
		};
		expect(await provider.stats(handle)).toMatchObject({
			peakMemoryBytes: null,
			method: null,
			currentMemoryBytes: null,
			cpu: null,
		});
		await expect(provider.stats({ id: "missing" })).rejects.toThrow(
			"unknown sandbox",
		);
	});

	it("issues Modal Connect Token access URLs only for configured preview ports", async () => {
		const client = fakeClient();
		const provider = providerWith(client, { publishedPorts: [3000] });
		const handle = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		const exposed = await provider.exposePort(handle, 3000);
		expect(exposed).toEqual({
			port: 3000,
			url: "https://3000-abc.modal.host/",
			accessUrl:
				"https://3000-abc.modal.host/?_modal_connect_token=modal-connect-opaque-token-123",
			expiresAt: null,
		});
		expect(exposed.url).not.toContain("modal-connect-opaque-token-123");
		expect(createdSandbox(client).connectTokenCalls).toEqual([{ port: 3000 }]);
		expect(createdSandbox(client).lastTunnelTimeout).toBeUndefined();
		await expect(provider.exposePort(handle, 8080)).rejects.toThrow(
			"not an enabled hosted preview port",
		);
		expect(createdSandbox(client).connectTokenCalls).toHaveLength(1);

		createdSandbox(client).connectTokenResult = {
			url: "https://3000-abc.modal.host/?_modal_connect_token=ignored",
			token: "fresh token/with+marks",
		};
		const tokenized = await provider.exposePort(handle, 3000);
		expect(tokenized.url).toBe("https://3000-abc.modal.host/");
		expect(tokenized.accessUrl).toBe(
			"https://3000-abc.modal.host/?_modal_connect_token=fresh+token%2Fwith%2Bmarks",
		);

		createdSandbox(client).connectTokenError = new Error("token unavailable");
		await expect(provider.exposePort(handle, 3000)).rejects.toThrow(
			"token unavailable",
		);
		await expect(provider.exposePort({ id: "missing" }, 3000)).rejects.toThrow(
			"unknown sandbox",
		);
	});

	it("times out connect-token creation and reports an invalid URL", async () => {
		const client = fakeClient();
		const provider = new ModalSandboxProvider({
			client,
			imageRef: "ghcr.io/example/dry-runn-sandbox:abc123",
			publishedPorts: [3000],
			tunnelTimeoutMs: 20,
			readyTimeoutMs: 100,
		});
		const handle = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		createdSandbox(client).connectTokenDelayMs = 100;
		await expect(provider.exposePort(handle, 3000)).rejects.toThrow(
			/timed out after 20 ms/,
		);
		createdSandbox(client).connectTokenDelayMs = 0;
		createdSandbox(client).connectTokenResult = {
			url: "not a url",
			token: "token",
		};
		await expect(provider.exposePort(handle, 3000)).rejects.toThrow(
			"URL was invalid",
		);
		createdSandbox(client).connectTokenResult = {
			url: "https://3000-abc.modal.host",
			token: "",
		};
		await expect(provider.exposePort(handle, 3000)).rejects.toThrow(
			"incomplete",
		);
	});

	it("terminates sandboxes idempotently and surfaces cleanup failures for retry", async () => {
		const client = fakeClient();
		const provider = providerWith(client);
		const first = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		await provider.create({ repoUrl: "https://github.com/owner/other" });
		createdSandbox(client).terminateError = new Error("terminate failed");
		await expect(provider.destroy(first)).rejects.toThrow("terminate failed");
		expect(createdSandbox(client).terminateCalls).toBe(1);
		expect(createdSandbox(client).terminated).toBe(false);
		// Retry succeeds after the transient failure and frees the handle.
		createdSandbox(client).terminateError = null;
		await provider.destroy(first);
		expect(createdSandbox(client).terminateCalls).toBe(2);
		expect(createdSandbox(client).terminated).toBe(true);
		expect(client.created[1]?.terminated).toBe(false);
		await provider.destroy(first); // already gone: no-op
		expect(createdSandbox(client).terminateCalls).toBe(2);
	});

	it("lists tagged sandboxes for destroyAll, clears handles and reports cleanup failures", async () => {
		const client = fakeClient();
		const provider = providerWith(client);
		const handle = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		const leftoverA = new FakeModalSandbox("sb-leftover-a");
		const leftoverB = new FakeModalSandbox("sb-leftover-b");
		client.listSandboxes = [createdSandbox(client), leftoverA, leftoverB];
		leftoverB.terminateError = new Error("leak failed");
		await expect(provider.destroyAll()).rejects.toThrow("leak failed");
		expect(client.listCalls).toEqual([
			{ appId: "app-1", tags: { [MODAL_MANAGED_TAG]: "true" } },
		]);
		expect(leftoverA.terminated).toBe(true);
		expect(leftoverB.terminated).toBe(false);
		expect(client.created[0]?.terminated).toBe(true);
		await expect(provider.exec(handle, "echo hi")).rejects.toThrow(
			"unknown sandbox",
		);
		// Retry surfaces the same remaining failure; after recovery the sweep completes.
		leftoverB.terminateError = null;
		await expect(provider.destroyAll()).resolves.toBe(1);
		expect(leftoverB.terminated).toBe(true);

		client.listError = new Error("list failed");
		await expect(provider.destroyAll()).rejects.toThrow("list failed");
	});

	it("caches app lookup for health and retries after failure", async () => {
		const client = fakeClient();
		client.appError = new Error("auth failed");
		const provider = providerWith(client);
		expect(await provider.health()).toBe(false);
		expect(await provider.health()).toBe(false);
		expect(client.appCalls).toHaveLength(2);
		client.appError = null;
		expect(await provider.health()).toBe(true);
		expect(await provider.health()).toBe(true);
		expect(client.appCalls).toHaveLength(3);
	});
});

describe("Modal provider config and selection", () => {
	const secretId = "ak-token-id-secretish";
	const secretKey = "ck-token-key-super-secret";

	it("parses required env without echoing credentials or accepting a region override", () => {
		expect(() => modalProviderConfigFromEnv({})).toThrow(/MODAL_TOKEN_ID/);
		expect(() =>
			modalProviderConfigFromEnv({ MODAL_TOKEN_ID: secretId }),
		).toThrow(/MODAL_TOKEN_SECRET/);
		try {
			modalProviderConfigFromEnv({
				MODAL_TOKEN_ID: secretId,
				MODAL_TOKEN_SECRET: secretKey,
			});
		} catch (error) {
			expect(String(error)).not.toContain(secretId);
			expect(String(error)).not.toContain(secretKey);
		}
		const config = modalProviderConfigFromEnv({
			MODAL_TOKEN_ID: secretId,
			MODAL_TOKEN_SECRET: secretKey,
			DRY_RUNN_MODAL_IMAGE: " ghcr.io/example/sandbox@sha256:abc ",
			DRY_RUNN_MODAL_APP: "dry-runn-test",
			MODAL_REGION: "us-east-1",
		});
		expect(config).toEqual({
			tokenId: secretId,
			tokenSecret: secretKey,
			imageRef: "ghcr.io/example/sandbox@sha256:abc",
			appName: "dry-runn-test",
			cpu: MODAL_DEFAULTS.cpu,
			memoryMiB: MODAL_DEFAULTS.memoryMiB,
			timeoutMs: MODAL_DEFAULTS.timeoutMs,
			readyTimeoutMs: MODAL_DEFAULTS.readyTimeoutMs,
			tunnelTimeoutMs: MODAL_DEFAULTS.tunnelTimeoutMs,
			extraAllowedHosts: [],
		});
		const withExtra = modalProviderConfigFromEnv({
			MODAL_TOKEN_ID: secretId,
			MODAL_TOKEN_SECRET: secretKey,
			DRY_RUNN_MODAL_IMAGE: "ghcr.io/example/sandbox:latest",
			[NETWORK_POLICY_ENV]: " mirror.example.com , *.cdn.example.net ",
		});
		expect(withExtra.extraAllowedHosts).toEqual([
			"*.cdn.example.net",
			"mirror.example.com",
		]);
		expect(() =>
			modalProviderConfigFromEnv({
				MODAL_TOKEN_ID: secretId,
				MODAL_TOKEN_SECRET: secretKey,
				DRY_RUNN_MODAL_IMAGE: "ghcr.io/example/sandbox:latest",
				[NETWORK_POLICY_ENV]: "169.254.169.254",
			}),
		).toThrow(ModalConfigError);
		const withLimits = modalProviderConfigFromEnv({
			MODAL_TOKEN_ID: secretId,
			MODAL_TOKEN_SECRET: secretKey,
			DRY_RUNN_MODAL_IMAGE: "ghcr.io/example/sandbox:latest",
			[RESOURCE_LIMIT_ENV.cpuCores]: "3",
			[RESOURCE_LIMIT_ENV.memoryMiB]: "2048",
			[RESOURCE_LIMIT_ENV.sandboxSeconds]: "1200",
		});
		expect(withLimits).toMatchObject({
			cpu: 3,
			memoryMiB: 2048,
			timeoutMs: 1_200_000,
		});
		expect(() =>
			modalProviderConfigFromEnv({
				MODAL_TOKEN_ID: secretId,
				MODAL_TOKEN_SECRET: secretKey,
				DRY_RUNN_MODAL_IMAGE: "ghcr.io/example/sandbox:latest",
				[RESOURCE_LIMIT_ENV.memoryMiB]: "0",
			}),
		).toThrow(ModalConfigError);
	});

	it("selects Docker by default and Modal only when explicitly configured", async () => {
		expect(sandboxProviderKindFromEnv({})).toBe("docker");
		expect(
			sandboxProviderKindFromEnv({ DRY_RUNN_SANDBOX_PROVIDER: " MODAL " }),
		).toBe("modal");
		expect(() =>
			sandboxProviderKindFromEnv({ DRY_RUNN_SANDBOX_PROVIDER: "e2b" }),
		).toThrow(SandboxProviderConfigError);

		const docker = await createSandboxProviderFromEnv({}, [3000]);
		expect(docker.kind).toBe("docker");
		expect(docker.provider).toBeInstanceOf(DockerSandboxProvider);
		expect(docker.provider.networkPolicy).toMatchObject({ enforced: false });
		expect(docker.provider.networkPolicy?.description).toContain(
			"not enforced",
		);
		const limitedDocker = await createSandboxProviderFromEnv(
			{
				[RESOURCE_LIMIT_ENV.cpuCores]: "3",
				[RESOURCE_LIMIT_ENV.memoryMiB]: "2048",
				[RESOURCE_LIMIT_ENV.cloneSeconds]: "30",
				[RESOURCE_LIMIT_ENV.installSeconds]: "40",
				[RESOURCE_LIMIT_ENV.buildSeconds]: "90",
			},
			[3000],
		);
		expect(limitedDocker.provider).toMatchObject({
			cpus: 3,
			memoryBytes: 2048 * 1024 * 1024,
			timeoutMs: 90_000,
		});
		await expect(
			createSandboxProviderFromEnv(
				{ [RESOURCE_LIMIT_ENV.cpuCores]: "0" },
				[3000],
			),
		).rejects.toBeInstanceOf(ResourceLimitsConfigError);

		await expect(
			createSandboxProviderFromEnv({}, [3000]),
		).resolves.toMatchObject({
			kind: "docker",
		});
		await expect(
			createSandboxProviderFromEnv(
				{ DRY_RUNN_SANDBOX_PROVIDER: "modal" },
				[3000],
			),
		).rejects.toBeInstanceOf(ModalConfigError);
	});
});
