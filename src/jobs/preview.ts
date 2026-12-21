import type { SandboxHandle, SandboxProvider } from "../sandbox/provider.js";
import type { CommandOutcome } from "./lifecycle.js";
import { detectListeningPorts } from "./listening-ports.js";
import { boundedLogTail } from "./logs.js";
import type { InMemoryJobStore } from "./store.js";
import type { JobId, PreviewInfo, RuntimeAccessibility } from "./types.js";

export const PREVIEW_PORTS = [3000, 4173, 5000, 5173, 8000, 8080, 8081, 4321];
export const PREVIEW_LIFETIME_MINUTES = 25;
export const RUNTIME_READY_TIMEOUT_MS = 20_000;
export const PREVIEW_READY_TIMEOUT_MS = RUNTIME_READY_TIMEOUT_MS;

export const RUNTIME_LOG_PATH = "/workspace/.run.log";
export const RUNTIME_EXIT_PATH = "/workspace/.run.exit";
export const RUNTIME_PID_PATH = "/workspace/.run.pid";
const RUNTIME_LOG_TAIL_LINES = 200;

const PROBE_INTERVAL_MS = 500;
const PROBE_TIMEOUT_MS = 1_000;

export interface PreviewOptions {
	publishedPorts?: number[];
	probe?: (url: string) => Promise<boolean>;
	lifetimeMs?: number;
	readyTimeoutMs?: number;
}

export async function probeHttp(url: string): Promise<boolean> {
	try {
		await fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
		return true;
	} catch {
		return false;
	}
}

export type RuntimeStartupOutcome = Extract<
	CommandOutcome,
	"SUCCESS" | "FAILED" | "TIMED_OUT"
>;

export interface RuntimeStartResult {
	preview: PreviewInfo | null;
	startup: RuntimeStartupOutcome;
	reason: string | null;
	durationMs: number;
	exitCode: number | null;
	logs: string[];
	accessibility: RuntimeAccessibility;
}

export function buildRuntimeLaunchCommand(command: string): string {
	const inner = `(${command}) > ${RUNTIME_LOG_PATH} 2>&1; echo $? > ${RUNTIME_EXIT_PATH}`;
	return `rm -f ${RUNTIME_LOG_PATH} ${RUNTIME_EXIT_PATH} ${RUNTIME_PID_PATH}; nohup sh -c ${shellQuote(inner)} > /dev/null 2>&1 & echo $! > ${RUNTIME_PID_PATH}`;
}

export async function startRuntimeApplication(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
	command: string,
	options: PreviewOptions = {},
): Promise<RuntimeStartResult> {
	const ports = options.publishedPorts ?? PREVIEW_PORTS;
	const probe = options.probe ?? probeHttp;
	const lifetimeMs = options.lifetimeMs ?? PREVIEW_LIFETIME_MINUTES * 60_000;
	const readyTimeoutMs = options.readyTimeoutMs ?? RUNTIME_READY_TIMEOUT_MS;
	const started = Date.now();
	const deadline = started + readyTimeoutMs;

	const finish = async (
		result: Omit<RuntimeStartResult, "durationMs" | "logs">,
	): Promise<RuntimeStartResult> => ({
		...result,
		durationMs: Date.now() - started,
		logs: await captureRuntimeLogs(provider, sandbox),
	});

	await provider.exec(sandbox, buildRuntimeLaunchCommand(command));

	let lastListeners: number[] = [];
	let detectionUnavailable: string | null = null;

	for (;;) {
		const exitCode = await readRuntimeExitCode(provider, sandbox);
		if (exitCode !== null) {
			return finish({
				preview: null,
				startup: "FAILED",
				reason: `application process exited with code ${exitCode} before becoming ready`,
				exitCode,
				accessibility: {
					port: null,
					status: "not_attempted",
					reason: `application process exited with code ${exitCode} before accessibility could be checked`,
					url: null,
				},
			});
		}

		const detection = await detectListeningPorts(provider, sandbox);
		let candidates: number[];
		let fallbackReason: string | null = null;
		if (detection.ports === null) {
			detectionUnavailable = detection.reason;
			fallbackReason = detection.reason;
			candidates = ports;
		} else {
			lastListeners = detection.ports;
			const listeningPublished = detection.ports.filter((port) =>
				ports.includes(port),
			);
			if (detection.ports.length > 0 && listeningPublished.length === 0) {
				return finish({
					preview: null,
					startup: "SUCCESS",
					reason: null,
					exitCode: null,
					accessibility: {
						port: detection.ports[0] ?? null,
						status: "not_exposed",
						reason: `listening on port(s) ${detection.ports.join(", ")}, which are not in the published preview port list (${ports.join(", ")})`,
						url: null,
					},
				});
			}
			candidates = listeningPublished;
		}

		for (const port of candidates) {
			let url: string;
			try {
				url = (await provider.exposePort(sandbox, port)).url;
			} catch {
				continue;
			}
			if (await probe(url)) {
				return finish({
					preview: {
						url,
						expiresAt: new Date(Date.now() + lifetimeMs).toISOString(),
					},
					startup: "SUCCESS",
					reason: null,
					exitCode: null,
					accessibility: {
						port,
						status: "accessible",
						reason: fallbackReason,
						url,
					},
				});
			}
		}

		const remaining = deadline - Date.now();
		if (remaining <= 0) {
			if (detectionUnavailable) {
				return finish({
					preview: null,
					startup: "TIMED_OUT",
					reason: `application did not become ready within ${readyTimeoutMs} ms`,
					exitCode: null,
					accessibility: {
						port: null,
						status: "not_attempted",
						reason: `${detectionUnavailable}; no configured preview port responded within ${readyTimeoutMs} ms`,
						url: null,
					},
				});
			}
			const listeningPublished = lastListeners.filter((port) =>
				ports.includes(port),
			);
			if (lastListeners.length === 0) {
				return finish({
					preview: null,
					startup: "TIMED_OUT",
					reason: `application did not become ready within ${readyTimeoutMs} ms`,
					exitCode: null,
					accessibility: {
						port: null,
						status: "not_attempted",
						reason: `no listening port was detected within ${readyTimeoutMs} ms`,
						url: null,
					},
				});
			}
			return finish({
				preview: null,
				startup: "SUCCESS",
				reason: null,
				exitCode: null,
				accessibility: {
					port: listeningPublished[0] ?? null,
					status: "not_accessible",
					reason: `listening on port(s) ${listeningPublished.join(", ")}, but no HTTP response was received`,
					url: null,
				},
			});
		}
		await new Promise((resolve) =>
			setTimeout(resolve, Math.min(PROBE_INTERVAL_MS, remaining)),
		);
	}
}

async function readRuntimeExitCode(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
): Promise<number | null> {
	const result = await provider.exec(
		sandbox,
		`cat ${RUNTIME_EXIT_PATH} 2>/dev/null || true`,
	);
	const text = result.stdout.trim();
	if (!/^\d+$/.test(text)) return null;
	return Number(text);
}

async function captureRuntimeLogs(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
): Promise<string[]> {
	const result = await provider.exec(
		sandbox,
		`tail -n ${RUNTIME_LOG_TAIL_LINES} ${RUNTIME_LOG_PATH} 2>/dev/null || true`,
	);
	return boundedLogTail(result.stdout);
}

export function schedulePreviewExpiry(
	store: InMemoryJobStore,
	provider: SandboxProvider,
	id: JobId,
	sandbox: SandboxHandle,
	lifetimeMs: number,
): void {
	const timer = setTimeout(async () => {
		await provider.destroy(sandbox).catch(() => undefined);
		const job = store.get(id);
		store.update(id, {
			lifecycle: "EXPIRED",
			report: job.report
				? {
						...job.report,
						preview: null,
						logs: [
							...job.report.logs,
							"preview expired and its sandbox was destroyed",
						].slice(-200),
					}
				: null,
		});
	}, lifetimeMs);
	timer.unref?.();
}

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}
