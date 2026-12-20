import type { SandboxHandle, SandboxProvider } from "../sandbox/provider.js";
import type { CommandOutcome } from "./lifecycle.js";
import { boundedLogTail } from "./logs.js";
import type { InMemoryJobStore } from "./store.js";
import type { JobId, PreviewInfo } from "./types.js";

export const PREVIEW_PORTS = [3000, 5173, 8080, 4321];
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

	await provider.exec(sandbox, buildRuntimeLaunchCommand(command));

	for (;;) {
		const exitCode = await readRuntimeExitCode(provider, sandbox);
		if (exitCode !== null) {
			const logs = await captureRuntimeLogs(provider, sandbox);
			return {
				preview: null,
				startup: "FAILED",
				reason: `application process exited with code ${exitCode} before becoming ready`,
				durationMs: Date.now() - started,
				exitCode,
				logs,
			};
		}
		for (const port of ports) {
			let url: string;
			try {
				url = (await provider.exposePort(sandbox, port)).url;
			} catch {
				continue;
			}
			if (await probe(url)) {
				const logs = await captureRuntimeLogs(provider, sandbox);
				return {
					preview: {
						url,
						expiresAt: new Date(Date.now() + lifetimeMs).toISOString(),
					},
					startup: "SUCCESS",
					reason: null,
					durationMs: Date.now() - started,
					exitCode: null,
					logs,
				};
			}
		}
		const remaining = deadline - Date.now();
		if (remaining <= 0) {
			const logs = await captureRuntimeLogs(provider, sandbox);
			return {
				preview: null,
				startup: "TIMED_OUT",
				reason: `application did not become ready within ${readyTimeoutMs} ms`,
				durationMs: Date.now() - started,
				exitCode: null,
				logs,
			};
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
