import {
	DEFAULT_RESOURCE_LIMITS,
	type ResourceLimits,
	ResourceLimitsConfigError,
	resourceLimitsFromEnv,
} from "../jobs/limits.js";
import {
	buildNetworkPolicy,
	type ModalOutboundPolicyLike,
	modalOutboundPolicyDescriptor,
	NETWORK_POLICY_ENV,
	NetworkPolicyError,
	networkPolicyDescription,
	type OutboundNetworkPolicy,
	parseExtraAllowedHosts,
} from "./network-policy.js";
import {
	type CreateSandboxInput,
	type ExecOptions,
	type ExecResult,
	type ExposedPort,
	MAX_COMMAND_OUTPUT_BYTES,
	type MemoryMeasurementMethod,
	type NetworkPolicyInfo,
	type SandboxHandle,
	type SandboxProvider,
	type SandboxStats,
} from "./provider.js";

export const WORKDIR = "/workspace";
export const MODAL_MANAGED_TAG = "dry-runn-managed";
export const MODAL_DEFAULTS = {
	appName: "dry-runn-sandbox",
	imageEnv: "DRY_RUNN_MODAL_IMAGE",
	cpu: DEFAULT_RESOURCE_LIMITS.cpuCores,
	memoryMiB: DEFAULT_RESOURCE_LIMITS.memoryMiB,
	timeoutMs: DEFAULT_RESOURCE_LIMITS.sandboxLifetimeMs,
	readyTimeoutMs: 60_000,
	tunnelTimeoutMs: 10_000,
	execTimeoutMs: 60_000,
} as const;

const TIMEOUT_EXIT_CODE = 124;

export class ModalConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ModalConfigError";
	}
}

export interface ModalTunnelLike {
	url: string;
}

export interface ModalProcessLike {
	stdout: ReadableStream<string>;
	stderr: ReadableStream<string>;
	wait(): Promise<number>;
}

export interface ModalSandboxLike {
	readonly sandboxId: string;
	exec(
		command: string[],
		params?: {
			workdir?: string;
			timeoutMs?: number;
			stdout?: "pipe" | "ignore";
			stderr?: "pipe" | "ignore";
		},
	): Promise<ModalProcessLike>;
	terminate(): Promise<void>;
	waitUntilReady(timeoutMs?: number): Promise<void>;
	createConnectToken(params?: {
		port?: number;
		userMetadata?: string;
	}): Promise<{ url: string; token: string }>;
	tunnels(timeoutMs?: number): Promise<Record<number, ModalTunnelLike>>;
}

export interface ModalAppLike {
	readonly appId: string;
}

export interface ModalCreateParamsLike {
	runtime: "vm";
	cpu: number;
	cpuLimit: number;
	memoryMiB: number;
	memoryLimitMiB: number;
	timeoutMs: number;
	workdir: string;
	encryptedPorts?: number[];
	outboundPolicy?: ModalOutboundPolicyLike;
	tags: Record<string, string>;
}

export interface ModalClientLike {
	apps: {
		fromName(
			name: string,
			params?: { createIfMissing?: boolean },
		): Promise<ModalAppLike>;
	};
	images: {
		fromRegistry(tag: string): unknown;
	};
	sandboxes: {
		create(
			app: ModalAppLike,
			image: unknown,
			params: ModalCreateParamsLike,
		): Promise<ModalSandboxLike>;
		list(params: {
			appId: string;
			tags?: Record<string, string>;
		}): AsyncIterable<ModalSandboxLike>;
	};
}

export interface ModalProviderConfig {
	tokenId: string;
	tokenSecret: string;
	imageRef: string;
	appName: string;
	cpu: number;
	memoryMiB: number;
	timeoutMs: number;
	readyTimeoutMs: number;
	tunnelTimeoutMs: number;
	extraAllowedHosts: string[];
}

export interface ModalSandboxProviderOptions {
	client: ModalClientLike;
	imageRef: string;
	appName?: string;
	publishedPorts?: number[];
	cpu?: number;
	memoryMiB?: number;
	timeoutMs?: number;
	readyTimeoutMs?: number;
	tunnelTimeoutMs?: number;
	execTimeoutMs?: number;
	extraAllowedHosts?: string[];
}

export function modalProviderConfigFromEnv(
	env: NodeJS.ProcessEnv = process.env,
	limits?: ResourceLimits,
): ModalProviderConfig {
	const tokenId = env.MODAL_TOKEN_ID;
	const tokenSecret = env.MODAL_TOKEN_SECRET;
	const imageRef = env.DRY_RUNN_MODAL_IMAGE;
	if (!tokenId || tokenId.trim() === "") {
		throw new ModalConfigError(
			"MODAL_TOKEN_ID is required when DRY_RUNN_SANDBOX_PROVIDER=modal",
		);
	}
	if (!tokenSecret || tokenSecret.trim() === "") {
		throw new ModalConfigError(
			"MODAL_TOKEN_SECRET is required when DRY_RUNN_SANDBOX_PROVIDER=modal",
		);
	}
	if (!imageRef || imageRef.trim() === "") {
		throw new ModalConfigError(
			"DRY_RUNN_MODAL_IMAGE is required when DRY_RUNN_SANDBOX_PROVIDER=modal",
		);
	}
	const appName = env.DRY_RUNN_MODAL_APP?.trim() || MODAL_DEFAULTS.appName;
	let extraAllowedHosts: string[];
	let resolvedLimits: ResourceLimits;
	try {
		extraAllowedHosts = parseExtraAllowedHosts(env[NETWORK_POLICY_ENV]);
		resolvedLimits = limits ?? resourceLimitsFromEnv(env);
	} catch (error) {
		if (
			error instanceof NetworkPolicyError ||
			error instanceof ResourceLimitsConfigError
		) {
			throw new ModalConfigError(error.message);
		}
		throw error;
	}
	return {
		tokenId,
		tokenSecret,
		imageRef: imageRef.trim(),
		appName,
		cpu: resolvedLimits.cpuCores,
		memoryMiB: resolvedLimits.memoryMiB,
		timeoutMs: resolvedLimits.sandboxLifetimeMs,
		readyTimeoutMs: MODAL_DEFAULTS.readyTimeoutMs,
		tunnelTimeoutMs: MODAL_DEFAULTS.tunnelTimeoutMs,
		extraAllowedHosts,
	};
}

export interface ModalSdkClientOptions {
	tokenId: string;
	tokenSecret: string;
}

export interface ModalSdkPolicyClasses {
	OutboundPolicy: typeof import("modal").OutboundPolicy;
	OutboundRoute: typeof import("modal").OutboundRoute;
}

export function buildSdkOutboundPolicy(
	descriptor: ModalOutboundPolicyLike,
	sdk: ModalSdkPolicyClasses,
): import("modal").OutboundPolicy {
	if (descriptor.allowTlsDecryption !== false) {
		throw new Error("only non-decrypting TLS outbound routes are supported");
	}
	const routes = descriptor.routes.map((route) => {
		if (route.kind === "tls") {
			return sdk.OutboundRoute.tls({ domains: [...route.domains] });
		}
		return sdk.OutboundRoute.any().block();
	});
	return new sdk.OutboundPolicy({
		allowTlsDecryption: false,
		routes,
	});
}

export async function createModalSdkClient(
	options: ModalSdkClientOptions,
): Promise<ModalClientLike> {
	const modal = await import("modal");
	const client = new modal.ModalClient({
		tokenId: options.tokenId,
		tokenSecret: options.tokenSecret,
	});
	return {
		apps: {
			fromName: async (name, params) => {
				const app = await client.apps.fromName(name, params);
				return { appId: app.appId };
			},
		},
		images: {
			fromRegistry: (tag) => client.images.fromRegistry(tag),
		},
		sandboxes: {
			create: async (app, image, params) => {
				const sdkParams = { ...params } as Omit<
					ModalCreateParamsLike,
					"outboundPolicy"
				> & { outboundPolicy?: import("modal").OutboundPolicy };
				if (params.outboundPolicy) {
					sdkParams.outboundPolicy = buildSdkOutboundPolicy(
						params.outboundPolicy,
						{
							OutboundPolicy: modal.OutboundPolicy,
							OutboundRoute: modal.OutboundRoute,
						},
					);
				}
				const sandbox = await client.sandboxes.create(
					app as Parameters<typeof client.sandboxes.create>[0],
					image as Parameters<typeof client.sandboxes.create>[1],
					sdkParams as Parameters<typeof client.sandboxes.create>[2],
				);
				return sandbox as unknown as ModalSandboxLike;
			},
			list: (params) => {
				return client.sandboxes.list(
					params as Parameters<typeof client.sandboxes.list>[0],
				) as unknown as AsyncIterable<ModalSandboxLike>;
			},
		},
	};
}

export async function createModalProviderFromEnv(
	env: NodeJS.ProcessEnv = process.env,
	publishedPorts: number[] = [],
	limits?: ResourceLimits,
): Promise<ModalSandboxProvider> {
	const config = modalProviderConfigFromEnv(env, limits);
	const client = await createModalSdkClient({
		tokenId: config.tokenId,
		tokenSecret: config.tokenSecret,
	});
	return new ModalSandboxProvider({
		client,
		imageRef: config.imageRef,
		appName: config.appName,
		publishedPorts,
		cpu: config.cpu,
		memoryMiB: config.memoryMiB,
		timeoutMs: config.timeoutMs,
		readyTimeoutMs: config.readyTimeoutMs,
		tunnelTimeoutMs: config.tunnelTimeoutMs,
		extraAllowedHosts: config.extraAllowedHosts,
	});
}

export class ModalSandboxProvider implements SandboxProvider {
	private readonly client: ModalClientLike;
	private readonly imageRef: string;
	private readonly appName: string;
	private readonly publishedPorts: number[];
	private readonly cpu: number;
	private readonly memoryMiB: number;
	private readonly timeoutMs: number;
	private readonly readyTimeoutMs: number;
	private readonly tunnelTimeoutMs: number;
	private readonly execTimeoutMs: number;
	private readonly outboundPolicy: OutboundNetworkPolicy;
	readonly networkPolicy: NetworkPolicyInfo;
	private readonly sandboxes = new Map<string, ModalSandboxLike>();
	private readonly sampledPeak = new Map<string, number>();
	private appPromise: Promise<ModalAppLike> | null = null;

	constructor(options: ModalSandboxProviderOptions) {
		this.client = options.client;
		this.imageRef = options.imageRef;
		this.appName = options.appName ?? MODAL_DEFAULTS.appName;
		this.publishedPorts = options.publishedPorts ?? [];
		this.cpu = options.cpu ?? MODAL_DEFAULTS.cpu;
		this.memoryMiB = options.memoryMiB ?? MODAL_DEFAULTS.memoryMiB;
		this.timeoutMs = options.timeoutMs ?? MODAL_DEFAULTS.timeoutMs;
		this.readyTimeoutMs =
			options.readyTimeoutMs ?? MODAL_DEFAULTS.readyTimeoutMs;
		this.tunnelTimeoutMs =
			options.tunnelTimeoutMs ?? MODAL_DEFAULTS.tunnelTimeoutMs;
		this.execTimeoutMs = options.execTimeoutMs ?? MODAL_DEFAULTS.execTimeoutMs;
		this.outboundPolicy = buildNetworkPolicy(options.extraAllowedHosts ?? []);
		this.networkPolicy = {
			enforced: true,
			description: networkPolicyDescription(this.outboundPolicy),
		};
	}

	async create(input: CreateSandboxInput): Promise<SandboxHandle> {
		const app = await this.getApp();
		const image = this.client.images.fromRegistry(this.imageRef);
		const params: ModalCreateParamsLike = {
			runtime: "vm",
			cpu: this.cpu,
			cpuLimit: this.cpu,
			memoryMiB: this.memoryMiB,
			memoryLimitMiB: this.memoryMiB,
			timeoutMs: this.timeoutMs,
			workdir: WORKDIR,
			outboundPolicy: modalOutboundPolicyDescriptor(this.outboundPolicy),
			tags: { [MODAL_MANAGED_TAG]: "true" },
		};
		void input;
		const sandbox = await this.client.sandboxes.create(app, image, params);
		try {
			await sandbox.waitUntilReady(this.readyTimeoutMs);
		} catch (error) {
			try {
				await sandbox.terminate();
			} catch (cleanupError) {
				throw new Error(
					`${errorMessage(error)}; sandbox cleanup failed: ${errorMessage(cleanupError)}`,
				);
			}
			throw error;
		}
		this.sandboxes.set(sandbox.sandboxId, sandbox);
		this.sampledPeak.delete(sandbox.sandboxId);
		return { id: sandbox.sandboxId };
	}

	async exec(
		sandbox: SandboxHandle,
		command: string,
		options: ExecOptions = {},
	): Promise<ExecResult> {
		const target = this.require(sandbox);
		const started = performance.now();
		const timeoutMs = options.timeoutMs ?? this.execTimeoutMs;
		let process: ModalProcessLike;
		try {
			process = await target.exec(["sh", "-lc", command], {
				workdir: WORKDIR,
				timeoutMs,
				stdout: "pipe",
				stderr: "pipe",
			});
		} catch (error) {
			if (isTimeoutError(error)) {
				return timedOutExec(started, timeoutMs, "", "");
			}
			throw error;
		}

		const stdout = collectStream(process.stdout, MAX_COMMAND_OUTPUT_BYTES);
		const stderr = collectStream(process.stderr, MAX_COMMAND_OUTPUT_BYTES);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeoutPromise = new Promise<{ kind: "timeout" }>((resolve) => {
			timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
		});
		const waitPromise = process.wait().then(
			(code) => ({ kind: "exit" as const, code }),
			(error: unknown) => ({ kind: "error" as const, error }),
		);
		const outcome = await Promise.race([waitPromise, timeoutPromise]);
		if (timer) clearTimeout(timer);

		if (outcome.kind === "timeout") {
			stdout.cancel();
			stderr.cancel();
			return timedOutExec(started, timeoutMs, stdout.text(), stderr.text());
		}
		if (outcome.kind === "error") {
			stdout.cancel();
			stderr.cancel();
			if (isTimeoutError(outcome.error)) {
				return {
					...timedOutExec(started, timeoutMs, stdout.text(), stderr.text()),
				};
			}
			throw outcome.error;
		}
		await Promise.all([stdout.promise, stderr.promise]);
		let stderrText = stderr.text();
		if (stdout.truncated || stderr.truncated) {
			stderrText += `${stderrText ? "\n" : ""}output truncated at ${MAX_COMMAND_OUTPUT_BYTES} bytes\n`;
		}
		return {
			exitCode: outcome.code,
			stdout: stdout.text(),
			stderr: stderrText,
			durationMs: Math.round(performance.now() - started),
		};
	}

	async stats(sandbox: SandboxHandle): Promise<SandboxStats> {
		const target = this.require(sandbox);
		const memoryLimitBytes = this.memoryMiB * 1024 * 1024;
		try {
			const result = await this.exec(sandbox, CGROUP_STATS_COMMAND, {
				timeoutMs: 2_500,
			});
			const values = parseKeyValues(result.stdout);
			const peak = positiveNumber(values.peak);
			let current = nonNegativeNumber(values.current);
			const cpuUsec = nonNegativeNumber(values.cpu_usec);
			const online = positiveNumber(values.online);
			let method: MemoryMeasurementMethod | null = null;
			let peakBytes: number | null = null;
			if (peak !== null) {
				peakBytes = peak;
				method = "cgroup_v2_memory_peak";
			} else if (current !== null) {
				const tracked = Math.max(
					this.sampledPeak.get(target.sandboxId) ?? 0,
					current,
				);
				this.sampledPeak.set(target.sandboxId, tracked);
				peakBytes = tracked;
				method = "sampling_1s";
			} else {
				current = null;
			}
			const cpu =
				cpuUsec !== null && online !== null
					? { totalUsageNanos: Math.round(cpuUsec * 1_000), onlineCpus: online }
					: null;
			return {
				peakMemoryBytes: peakBytes,
				method,
				currentMemoryBytes: current,
				memoryLimitBytes,
				cpu,
			};
		} catch {
			return {
				peakMemoryBytes: null,
				method: null,
				currentMemoryBytes: null,
				memoryLimitBytes,
				cpu: null,
			};
		}
	}

	async exposePort(sandbox: SandboxHandle, port: number): Promise<ExposedPort> {
		const target = this.require(sandbox);
		if (!this.publishedPorts.includes(port)) {
			throw new Error(
				`port ${port} is not an enabled hosted preview port for sandbox ${sandbox.id}; pass it in publishedPorts when creating the provider`,
			);
		}
		const credentials = await withTimeout(
			target.createConnectToken({ port }),
			this.tunnelTimeoutMs,
			"Modal preview connect token",
		);
		if (!credentials?.url || !credentials.token) {
			throw new Error("Modal preview connect token response was incomplete");
		}
		let base: URL;
		try {
			base = new URL(credentials.url);
		} catch {
			throw new Error("Modal preview connect token URL was invalid");
		}
		base.searchParams.delete("_modal_connect_token");
		const safeUrl = base.toString();
		const accessUrl = new URL(safeUrl);
		accessUrl.searchParams.set("_modal_connect_token", credentials.token);
		return {
			port,
			url: safeUrl,
			accessUrl: accessUrl.toString(),
			expiresAt: null,
		};
	}

	async destroy(sandbox: SandboxHandle): Promise<void> {
		const target = this.sandboxes.get(sandbox.id);
		if (!target) return;
		await target.terminate();
		this.sandboxes.delete(sandbox.id);
		this.sampledPeak.delete(sandbox.id);
	}

	async destroyAll(): Promise<number> {
		const app = await this.getApp();
		let removed = 0;
		let firstError: unknown;
		for await (const sandbox of this.client.sandboxes.list({
			appId: app.appId,
			tags: { [MODAL_MANAGED_TAG]: "true" },
		})) {
			try {
				await sandbox.terminate();
				removed += 1;
				this.sandboxes.delete(sandbox.sandboxId);
				this.sampledPeak.delete(sandbox.sandboxId);
			} catch (error) {
				firstError ??= error;
			}
		}
		if (firstError) throw firstError;
		return removed;
	}

	async health(): Promise<boolean> {
		try {
			await this.getApp();
			return true;
		} catch {
			return false;
		}
	}

	private getApp(): Promise<ModalAppLike> {
		if (!this.appPromise) {
			const promise = this.client.apps.fromName(this.appName, {
				createIfMissing: true,
			});
			promise.catch(() => {
				if (this.appPromise === promise) this.appPromise = null;
			});
			this.appPromise = promise;
		}
		return this.appPromise;
	}

	private require(sandbox: SandboxHandle): ModalSandboxLike {
		const target = this.sandboxes.get(sandbox.id);
		if (!target) throw new Error(`unknown sandbox ${sandbox.id}`);
		return target;
	}
}

const CGROUP_STATS_COMMAND = `peak=$(cat /sys/fs/cgroup/memory.peak 2>/dev/null || true)
current=$(cat /sys/fs/cgroup/memory.current 2>/dev/null || true)
cpu_usec=$(awk '$1 == "usage_usec" { print $2 }' /sys/fs/cgroup/cpu.stat 2>/dev/null | head -n 1)
online=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || true)
printf 'peak=%s\\ncurrent=%s\\ncpu_usec=%s\\nonline=%s\\n' "$peak" "$current" "$cpu_usec" "$online"`;

interface StreamCollector {
	promise: Promise<void>;
	cancel(): void;
	text(): string;
	truncated: boolean;
}

function collectStream(
	stream: ReadableStream<string>,
	maxBytes: number,
): StreamCollector {
	const reader = stream.getReader();
	const chunks: Buffer[] = [];
	let storedBytes = 0;
	let truncated = false;
	let finished = false;
	const promise = (async () => {
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				if (typeof value !== "string") continue;
				if (storedBytes >= maxBytes) {
					truncated = true;
					continue;
				}
				const bytes = Buffer.from(value, "utf8");
				const remaining = maxBytes - storedBytes;
				if (bytes.length <= remaining) {
					chunks.push(bytes);
					storedBytes += bytes.length;
				} else {
					let sliced = bytes.subarray(0, remaining);
					while (
						sliced.length > 0 &&
						Buffer.byteLength(sliced.toString("utf8"), "utf8") > remaining
					) {
						sliced = sliced.subarray(0, sliced.length - 1);
					}
					chunks.push(sliced);
					storedBytes = maxBytes;
					truncated = true;
				}
			}
		} catch {
			// A terminated or cancelled stream simply ends collection.
		} finally {
			finished = true;
			reader.releaseLock?.();
		}
	})();
	return {
		promise,
		cancel: () => {
			if (finished) return;
			void reader.cancel().catch(() => undefined);
		},
		text: () => Buffer.concat(chunks).toString("utf8"),
		get truncated() {
			return truncated;
		},
	};
}

function timedOutExec(
	started: number,
	timeoutMs: number,
	stdoutText: string,
	stderrText: string,
): ExecResult {
	const prefix = stderrText ? `${stderrText}\n` : "";
	return {
		exitCode: TIMEOUT_EXIT_CODE,
		stdout: stdoutText,
		stderr: `${prefix}timed out after ${timeoutMs} ms\n`,
		durationMs: Math.round(performance.now() - started),
	};
}

async function withTimeout<T>(
	promise: Promise<T>,
	timeoutMs: number,
	label: string,
): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error(`${label} timed out after ${timeoutMs} ms`)),
					timeoutMs,
				);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isTimeoutError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	return (
		/timeout/i.test(error.name) ||
		/timed out|deadline exceeded/i.test(error.message)
	);
}

function parseKeyValues(stdout: string): Record<string, string> {
	const values: Record<string, string> = {};
	for (const line of stdout.split("\n")) {
		const index = line.indexOf("=");
		if (index <= 0) continue;
		values[line.slice(0, index).trim()] = line.slice(index + 1).trim();
	}
	return values;
}

function positiveNumber(value: string | undefined): number | null {
	if (!value || !/^\d+$/.test(value)) return null;
	const parsed = Number(value);
	return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function nonNegativeNumber(value: string | undefined): number | null {
	if (!value || !/^\d+$/.test(value)) return null;
	const parsed = Number(value);
	return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}
