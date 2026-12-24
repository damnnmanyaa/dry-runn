import { type JobStore, MAX_LOG_LINES } from "./store.js";
import type { Job, JobReport, RuntimeCleanup } from "./types.js";

export interface RecoveryResult {
	interrupted: number;
	expiredPreviews: number;
	purged: number;
}

const ACTIVE_LIFECYCLES = new Set([
	"QUEUED",
	"CLONING",
	"DETECTING",
	"INSTALLING",
	"BUILDING",
	"RUNNING",
]);

export function reconcilePersistedJobs(
	store: JobStore,
	options: { now?: () => number } = {},
): RecoveryResult {
	const now = options.now?.() ?? Date.now();
	let interrupted = 0;
	let expiredPreviews = 0;

	for (const job of store.list()) {
		if (ACTIVE_LIFECYCLES.has(job.lifecycle)) {
			const reason = `job was interrupted by a server restart during ${job.lifecycle}; the sandbox and in-progress work were lost`;
			const cleanup: RuntimeCleanup = {
				stopped: false,
				destroyed: true,
				reason: "sandbox cleanup ran during server startup",
			};
			const report: JobReport = job.report
				? {
						...job.report,
						preview: null,
						runtime: job.report.runtime
							? { ...job.report.runtime, cleanup }
							: null,
						summary: `Setup failed: ${reason}.`,
						errors: [...job.report.errors, reason],
						logs: [
							...job.report.logs,
							`restart recovery: ${reason}`,
							cleanupLogLine("restart cleanup", cleanup),
						].slice(-MAX_LOG_LINES),
					}
				: interruptedReport(job, reason, cleanup);
			store.update(job.id, {
				lifecycle: "DONE",
				outcome: "FAILED",
				report,
			});
			interrupted += 1;
			continue;
		}

		if (job.lifecycle === "DONE" && job.report?.preview) {
			const preview = job.report.preview;
			const expired = preview.expiresAt
				? Date.parse(preview.expiresAt) <= now
				: false;
			const reason = expired
				? "preview expired while the server was offline; sandbox cleanup ran during startup"
				: "server restarted while the preview was active; sandbox cleanup ran during startup and the preview is no longer available";
			const cleanup: RuntimeCleanup = {
				stopped: false,
				destroyed: true,
				reason,
			};
			const report = {
				...job.report,
				preview: null,
				runtime: job.report.runtime ? { ...job.report.runtime, cleanup } : null,
				logs: [
					...job.report.logs,
					cleanupLogLine("restart preview cleanup", cleanup),
				].slice(-MAX_LOG_LINES),
			};
			store.update(job.id, { lifecycle: "EXPIRED", report });
			expiredPreviews += 1;
		}
	}

	const purged = store.purgeExpired(now);
	return { interrupted, expiredPreviews, purged };
}

function interruptedReport(
	job: Job,
	reason: string,
	cleanup: RuntimeCleanup,
): JobReport {
	return {
		repository: {
			url: job.repoUrl,
			defaultBranch: "unknown",
			commitSha: "unknown",
			projectType: null,
		},
		description: null,
		detectedCommands: [],
		executedCommands: [],
		setupRam: null,
		runtime: null,
		runtimeRam: null,
		preview: null,
		summary: `Setup failed: ${reason}.`,
		logs: [
			`restart recovery: ${reason}`,
			cleanupLogLine("restart cleanup", cleanup),
		],
		errors: [reason],
	};
}

function cleanupLogLine(label: string, cleanup: RuntimeCleanup): string {
	const stopped = cleanup.stopped ? "runtime stopped" : "runtime not stopped";
	const destroyed = cleanup.destroyed
		? "sandbox destroyed"
		: "sandbox not destroyed";
	return `${label}: ${stopped}, ${destroyed}${cleanup.reason ? ` (${cleanup.reason})` : ""}`;
}
