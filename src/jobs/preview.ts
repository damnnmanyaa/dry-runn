import type { SandboxHandle, SandboxProvider } from "../sandbox/provider.js";
import type { CommandOutcome } from "./lifecycle.js";
import { detectListeningPorts } from "./listening-ports.js";
import { boundedLogTail } from "./logs.js";
import type { JobStore } from "./store.js";
import type {
	JobId,
	PreviewInfo,
	RuntimeAccessibility,
	RuntimeCleanup,
} from "./types.js";

export const PREVIEW_PORTS = [3000, 4173, 5000, 5173, 8000, 8080, 8081, 4321];
export const PREVIEW_LIFETIME_MINUTES = 25;
export const RUNTIME_READY_TIMEOUT_MS = 20_000;
export const PREVIEW_READY_TIMEOUT_MS = RUNTIME_READY_TIMEOUT_MS;

export const RUNTIME_LOG_PATH = "/workspace/.run.log";
export const RUNTIME_EXIT_PATH = "/workspace/.run.exit";
export const RUNTIME_PID_PATH = "/workspace/.run.pid";
const RUNTIME_LOG_TAIL_LINES = 200;

export const RUNTIME_SHUTDOWN_GRACE_MS = 5_000;
export const RUNTIME_SHUTDOWN_KILL_WAIT_MS = 500;
const SHUTDOWN_POLL_MS = 100;

const PROBE_INTERVAL_MS = 500;
const PROBE_TIMEOUT_MS = 1_000;

export interface PreviewOptions {
	publishedPorts?: number[];
	probe?: (url: string) => Promise<boolean>;
	lifetimeMs?: number;
	readyTimeoutMs?: number;
	shutdownGraceMs?: number;
}

export interface ShutdownOptions {
	graceMs?: number;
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

export interface PreviewAccess {
	url: string;
	expiresAt: string | null;
}

export interface RuntimeStartResult {
	preview: PreviewInfo | null;
	previewAccess?: PreviewAccess | null;
	startup: RuntimeStartupOutcome;
	reason: string | null;
	durationMs: number;
	exitCode: number | null;
	logs: string[];
	accessibility: RuntimeAccessibility;
}

export function buildRuntimeLaunchCommand(command: string): string {
	const inner = `(${command}) > ${RUNTIME_LOG_PATH} 2>&1; echo $? > ${RUNTIME_EXIT_PATH}`;
	return `rm -f ${RUNTIME_LOG_PATH} ${RUNTIME_EXIT_PATH} ${RUNTIME_PID_PATH}; nohup setsid sh -c ${shellQuote(inner)} > /dev/null 2>&1 & echo $! > ${RUNTIME_PID_PATH}`;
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
			let exposed: Awaited<ReturnType<SandboxProvider["exposePort"]>>;
			try {
				exposed = await provider.exposePort(sandbox, port);
			} catch {
				continue;
			}
			const probeUrl = exposed.accessUrl ?? exposed.url;
			if (await probe(probeUrl)) {
				const expiresAt = new Date(Date.now() + lifetimeMs).toISOString();
				return finish({
					preview: {
						url: exposed.url,
						expiresAt,
					},
					previewAccess: exposed.accessUrl
						? { url: exposed.accessUrl, expiresAt }
						: null,
					startup: "SUCCESS",
					reason: null,
					exitCode: null,
					accessibility: {
						port,
						status: "accessible",
						reason: fallbackReason,
						url: exposed.url,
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

export interface StopRuntimeResult {
	stopped: boolean;
	reason: string | null;
}

export async function stopRuntimeProcess(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
	options: ShutdownOptions = {},
): Promise<StopRuntimeResult> {
	const graceMs = options.graceMs ?? RUNTIME_SHUTDOWN_GRACE_MS;
	let pid: number | null;
	try {
		const file = await provider.exec(
			sandbox,
			`cat ${RUNTIME_PID_PATH} 2>/dev/null || true`,
		);
		const text = file.stdout.trim();
		pid = /^\d+$/.test(text) ? Number(text) : null;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (/unknown sandbox/i.test(message)) {
			return { stopped: true, reason: "sandbox was already destroyed" };
		}
		return {
			stopped: false,
			reason: `runtime stop probe failed: ${message}`,
		};
	}
	if (pid === null) {
		return { stopped: true, reason: "no runtime process was recorded" };
	}
	if (!(await processGroupAlive(provider, sandbox, pid))) {
		return { stopped: true, reason: "runtime process was already stopped" };
	}
	await provider
		.exec(
			sandbox,
			`kill -TERM -${pid} 2>/dev/null || kill -TERM ${pid} 2>/dev/null || true`,
		)
		.catch(() => undefined);
	if (await waitForProcessExit(provider, sandbox, pid, graceMs)) {
		return { stopped: true, reason: null };
	}
	await provider
		.exec(
			sandbox,
			`kill -KILL -${pid} 2>/dev/null || kill -KILL ${pid} 2>/dev/null || true`,
		)
		.catch(() => undefined);
	if (
		await waitForProcessExit(
			provider,
			sandbox,
			pid,
			RUNTIME_SHUTDOWN_KILL_WAIT_MS,
		)
	) {
		return {
			stopped: true,
			reason: `runtime process required SIGKILL after ${graceMs} ms`,
		};
	}
	return {
		stopped: false,
		reason: "runtime process did not stop after SIGTERM and SIGKILL",
	};
}

export async function shutdownRuntimeApplication(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
	options: ShutdownOptions = {},
): Promise<RuntimeCleanup> {
	const stop = await stopRuntimeProcess(provider, sandbox, options);
	try {
		await provider.destroy(sandbox);
		return { stopped: stop.stopped, destroyed: true, reason: stop.reason };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			stopped: stop.stopped,
			destroyed: false,
			reason: stop.reason ? `${stop.reason}; ${message}` : message,
		};
	}
}

export function cleanupLogLine(label: string, cleanup: RuntimeCleanup): string {
	const stopped = cleanup.stopped ? "runtime stopped" : "runtime not stopped";
	const destroyed = cleanup.destroyed
		? "sandbox destroyed"
		: "sandbox not destroyed";
	return `${label}: ${stopped}, ${destroyed}${cleanup.reason ? ` (${cleanup.reason})` : ""}`;
}

async function processGroupAlive(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
	pid: number,
): Promise<boolean> {
	const check = `awk -v p='${pid}' 'BEGIN { found=0 } { if (match($0, /)/)) { rest=substr($0,RSTART+2); split(rest,a," "); if (a[3]==p && a[1]!="Z") found=1 } } END { exit found ? 0 : 1 }' /proc/[0-9]*/stat 2>/dev/null`;
	const result = await provider
		.exec(sandbox, check)
		.catch(() => ({ exitCode: 1, stdout: "", stderr: "", durationMs: 0 }));
	return result.exitCode === 0;
}

async function waitForProcessExit(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
	pid: number,
	timeoutMs: number,
): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (!(await processGroupAlive(provider, sandbox, pid))) return true;
		const remaining = deadline - Date.now();
		if (remaining <= 0) return false;
		await new Promise((resolve) =>
			setTimeout(resolve, Math.min(SHUTDOWN_POLL_MS, remaining)),
		);
	}
}

export function schedulePreviewExpiry(
	store: JobStore,
	provider: SandboxProvider,
	id: JobId,
	sandbox: SandboxHandle,
	lifetimeMs: number,
	options: ShutdownOptions = {},
): void {
	const timer = setTimeout(async () => {
		const cleanup = await shutdownRuntimeApplication(provider, sandbox, {
			graceMs: options.graceMs,
		});
		const job = store.get(id);
		store.update(id, {
			lifecycle: "EXPIRED",
			report: job.report
				? {
						...job.report,
						preview: null,
						runtime: job.report.runtime
							? { ...job.report.runtime, cleanup }
							: null,
						logs: [
							...job.report.logs,
							cleanupLogLine("preview expired cleanup", cleanup),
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
