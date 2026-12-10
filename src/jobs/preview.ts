import type { SandboxHandle, SandboxProvider } from "../sandbox/provider.js";
import type { InMemoryJobStore } from "./store.js";
import type { JobId, PreviewInfo } from "./types.js";

export const PREVIEW_PORTS = [3000, 5173, 8080, 4321];
export const PREVIEW_LIFETIME_MINUTES = 25;
export const PREVIEW_READY_TIMEOUT_MS = 20_000;
export const STATIC_SERVE_COMMAND =
	"node /opt/static-server.mjs /workspace 3000";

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

export async function openPreview(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
	command: string,
	options: PreviewOptions = {},
): Promise<PreviewInfo | null> {
	const ports = options.publishedPorts ?? PREVIEW_PORTS;
	const probe = options.probe ?? probeHttp;
	const lifetimeMs = options.lifetimeMs ?? PREVIEW_LIFETIME_MINUTES * 60_000;

	await provider.exec(
		sandbox,
		`nohup sh -lc ${shellQuote(command)} > /workspace/.run.log 2>&1 &`,
	);

	const deadline =
		Date.now() + (options.readyTimeoutMs ?? PREVIEW_READY_TIMEOUT_MS);
	while (Date.now() < deadline) {
		for (const port of ports) {
			let url: string;
			try {
				url = (await provider.exposePort(sandbox, port)).url;
			} catch {
				continue;
			}
			if (await probe(url)) {
				return {
					url,
					expiresAt: new Date(Date.now() + lifetimeMs).toISOString(),
				};
			}
		}
		await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS));
	}
	return null;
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
