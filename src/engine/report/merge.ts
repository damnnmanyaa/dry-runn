import type { CommandOutcome, JobOutcome } from "../../jobs/lifecycle.js";
import type {
	AiJobResult,
	CommandStep,
	Job,
	JobReport,
	RamValue,
	RuntimeReport,
} from "../../jobs/types.js";
import {
	createEmptyReport,
	type ExecutionSection,
	type ExecutionStep,
	evidence,
	type OverallStatus,
	type PhaseResourceValue,
	type PreviewReport,
	REPORT_LIMITS,
	type Reported,
	type ReportHeader,
	type RepositoryReportV1,
	type ResourceValue,
	type RunStatus,
	type SystemRequirements,
	unavailable,
	unavailableMeasurement,
	verified,
} from "../../report/schema.js";
import { redactValue } from "../../security/redaction.js";
import { deriveReportIssues } from "./issues.js";
import { deriveDeveloperNotes } from "./notes.js";

const RUN_STATUS: Record<CommandOutcome, RunStatus> = {
	SUCCESS: "success",
	FAILED: "failed",
	SKIPPED: "skipped",
	TIMED_OUT: "timed_out",
	NOT_SUPPORTED: "not_supported",
};

const OVERALL_STATUS: Record<JobOutcome, OverallStatus> = {
	SUCCESS: "success",
	PARTIAL: "partial",
	FAILED: "failed",
	TIMED_OUT: "failed",
	LIMIT_REACHED: "failed",
};

export function mergeRepositoryReportV1(
	base: RepositoryReportV1 | null,
	job: Job,
	ai?: AiJobResult | null,
): RepositoryReportV1 | null {
	if (!job.report) return null;
	if (job.lifecycle !== "DONE" && job.lifecycle !== "EXPIRED") return null;
	const legacy = job.report;
	const header = buildHeader(base?.header, job, legacy);
	const root = base ?? createEmptyReport(header);
	const runtime = legacy.runtime;
	const execution = buildExecution(legacy, runtime);
	const requirements = mergeRequirements(root.requirements, legacy, runtime);
	const preview = buildPreview(legacy, job, runtime);
	const completeness = reportCompleteness(base, job, execution, runtime);
	const issues = deriveReportIssues({
		base,
		job,
		legacy,
		header,
		execution,
		requirements,
		preview,
		completeness,
	});
	const deterministicNotes = deriveDeveloperNotes({
		report: root,
		header,
		execution,
		requirements,
		issues,
		preview,
		completeness,
	});
	const developerNotes = [
		...deterministicNotes,
		...(ai?.suggestions ?? []),
	].slice(0, REPORT_LIMITS.developerNotes);
	return redactValue({
		...root,
		completeness,
		header,
		execution,
		requirements,
		preview,
		issues,
		developerNotes,
		...(ai ? { aiExplanations: ai.explanations, aiStatus: ai.status } : {}),
	});
}

function buildHeader(
	baseHeader: ReportHeader | undefined,
	job: Job,
	legacy: JobReport,
): ReportHeader {
	const repository = baseHeader?.repository ?? {
		owner: parseOwner(job.repoUrl),
		name: parseRepo(job.repoUrl),
		url: legacy.repository.url,
		defaultBranch: legacy.repository.defaultBranch,
		commitSha: legacy.repository.commitSha,
	};
	const overall: Reported<OverallStatus> = job.outcome
		? verified(OVERALL_STATUS[job.outcome], [
				evidence("observation", null, `job outcome ${job.outcome}`),
			])
		: unavailable("job outcome not recorded");
	const steps = legacy.executedCommands;
	return {
		repository: {
			...repository,
			url: legacy.repository.url,
			defaultBranch:
				legacy.repository.defaultBranch !== "unknown"
					? legacy.repository.defaultBranch
					: repository.defaultBranch,
			commitSha:
				legacy.repository.commitSha !== "unknown"
					? legacy.repository.commitSha
					: repository.commitSha,
		},
		analyzedAt: baseHeader?.analyzedAt ?? job.updatedAt,
		overall,
		installation: phaseStatus(steps, "INSTALLING"),
		build: phaseStatus(steps, "BUILDING"),
		runtime: runtimeStatus(steps, legacy.runtime),
	};
}

function parseOwner(repoUrl: string): string {
	try {
		const parts = new URL(repoUrl).pathname.split("/").filter(Boolean);
		return parts[0] ?? "unknown";
	} catch {
		return "unknown";
	}
}

function parseRepo(repoUrl: string): string {
	try {
		const parts = new URL(repoUrl).pathname.split("/").filter(Boolean);
		const name = (parts[1] ?? "unknown").replace(/\.git$/, "");
		return name || "unknown";
	} catch {
		return "unknown";
	}
}

function phaseStatus(
	steps: CommandStep[],
	phase: CommandStep["phase"],
): Reported<RunStatus> {
	const step = steps.find((candidate) => candidate.phase === phase);
	if (!step) return unavailable(`${phase.toLowerCase()} was not attempted`);
	const detail = `${step.command} (${step.outcome}${step.exitCode === null ? "" : `, exit ${step.exitCode}`})`;
	return verified(RUN_STATUS[step.outcome], [
		evidence("command", null, detail),
	]);
}

function runtimeStatus(
	steps: CommandStep[],
	runtime: RuntimeReport | null,
): Reported<RunStatus> {
	if (runtime) {
		const detail = `runtime startup ${runtime.startup}${runtime.reason ? `: ${runtime.reason}` : ""}`;
		const status = verified(RUN_STATUS[runtime.startup], [
			evidence("observation", null, detail),
		]);
		return { ...status, note: runtime.reason };
	}
	return phaseStatus(steps, "RUNNING");
}

function buildExecution(
	legacy: JobReport,
	runtime: RuntimeReport | null,
): ExecutionSection {
	const steps: ExecutionStep[] = legacy.executedCommands.map((step) => {
		const status = RUN_STATUS[step.outcome];
		const detail = `${step.command} (${status.replace("_", " ").toUpperCase()}${step.exitCode === null ? "" : `, exit ${step.exitCode}`})`;
		return {
			phase: step.phase,
			command: step.command,
			status,
			exitCode: step.exitCode,
			durationMs: null,
			evidence: [
				evidence(
					status === "success" || status === "failed" || status === "timed_out"
						? "command"
						: "observation",
					null,
					detail,
				),
			],
		};
	});
	const startup = runtimeStatus(legacy.executedCommands, runtime);
	const accessibility = accessibilityResult(runtime);
	const durationMs: Reported<number> =
		runtime && runtime.durationMs !== null
			? verified(runtime.durationMs, [
					evidence(
						"observation",
						null,
						`runtime startup duration ${runtime.durationMs} ms`,
					),
				])
			: unavailable(
					runtime?.reason ??
						(runtime
							? "runtime duration was not measured"
							: "runtime was not attempted"),
				);
	const combined = [...legacy.logs, ...(runtime?.logs ?? [])];
	let lineTruncated = false;
	const clipped = combined.map((line) => {
		if (line.length <= REPORT_LIMITS.logLineChars) return line;
		lineTruncated = true;
		return line.slice(0, REPORT_LIMITS.logLineChars);
	});
	const omitted = Math.max(0, clipped.length - REPORT_LIMITS.logLines);
	const lines = omitted > 0 ? clipped.slice(-REPORT_LIMITS.logLines) : clipped;
	return {
		steps,
		startup,
		accessibility,
		durationMs,
		logs: {
			lines,
			truncated: lineTruncated || omitted > 0,
			omittedLineCount: omitted,
		},
	};
}

function accessibilityResult(runtime: RuntimeReport | null): Reported<boolean> {
	if (!runtime?.accessibility) {
		return unavailable("accessibility was not checked");
	}
	const accessibility = runtime.accessibility;
	if (accessibility.status === "accessible") {
		return verified(true, [
			evidence(
				"observation",
				null,
				`HTTP accessible on port ${accessibility.port ?? "unknown"}${accessibility.url ? ` at ${accessibility.url}` : ""}`,
			),
		]);
	}
	if (accessibility.status === "not_accessible") {
		const result = verified(false, [
			evidence(
				"observation",
				null,
				accessibility.reason ?? "no HTTP response was received",
			),
		]);
		return { ...result, note: accessibility.reason };
	}
	if (accessibility.status === "not_exposed") {
		const result = {
			value: false,
			status: "inferred" as const,
			evidence: [
				evidence(
					"observation",
					null,
					accessibility.reason ?? "port is not in the published preview list",
				),
			],
			note: accessibility.reason,
		};
		return result;
	}
	return unavailable(accessibility.reason ?? "accessibility was not attempted");
}

function mergeRequirements(
	base: SystemRequirements,
	legacy: JobReport,
	runtime: RuntimeReport | null,
): SystemRequirements {
	const setup = legacy.setupRam;
	const phases: PhaseResourceValue[] = (setup?.phases ?? []).map((phase) => ({
		...mapRamValue(
			phase,
			"not measured",
			`phase ${phase.phase} memory measured via ${phase.method || "sampling"}`,
		),
		phase: phase.phase === "INSTALLING" ? "installing" : "building",
	}));
	return {
		...base,
		setupRam: {
			measuredPeak: setup
				? mapRamValue(
						setup.measuredPeak,
						"not measured",
						`setup peak container memory measured via ${setup.measuredPeak.method || "unknown method"}`,
					)
				: unavailableMeasurement("not measured"),
			localEstimate: setup
				? mapRamValue(
						setup.localEstimate,
						"not estimated",
						`local setup estimate derived from measured peak (${setup.localEstimate.method || "method not recorded"})`,
					)
				: unavailableMeasurement("not estimated"),
			phases,
		},
		runtimeRam: mapRamValue(
			runtime?.ram,
			runtime ? "runtime RAM was not measured" : "runtime was not attempted",
			`runtime memory sampled over the startup window (${runtime?.ram?.method || "sampling"})`,
		),
		runtimeCpu: mapRamValue(
			runtime?.cpu,
			runtime ? "runtime CPU was not measured" : "runtime was not attempted",
			`runtime CPU sampled from Docker counters (${runtime?.cpu?.method || "sampling"})`,
		),
		disk: unavailableMeasurement("disk was not measured"),
	};
}

function mapRamValue(
	value: RamValue | null | undefined,
	fallbackCaveat: string,
	evidenceDetail: string,
): ResourceValue {
	if (!value || value.kind === "unavailable" || value.value === null) {
		return unavailableMeasurement(value?.caveat || fallbackCaveat);
	}
	const result: ResourceValue = {
		value: value.value,
		unit: value.unit,
		kind: value.kind,
		method: value.method,
		caveat: value.caveat,
		evidence: [evidence("observation", null, evidenceDetail)],
	};
	if (value.limitHit !== undefined) result.limitHit = value.limitHit;
	if (value.reliable !== undefined) result.reliable = value.reliable;
	return result;
}

function buildPreview(
	legacy: JobReport,
	job: Job,
	runtime: RuntimeReport | null,
): Reported<PreviewReport | null> {
	if (legacy.preview) {
		return verified(
			{ url: legacy.preview.url, expiresAt: legacy.preview.expiresAt },
			[
				evidence(
					"observation",
					null,
					`preview accessible at ${legacy.preview.url}`,
				),
			],
		);
	}
	if (job.lifecycle === "EXPIRED") {
		return unavailable("preview expired and its sandbox was destroyed");
	}
	if (runtime?.accessibility) {
		return unavailable(
			runtime.accessibility.reason ??
				runtime.reason ??
				"preview was not available",
		);
	}
	if (runtime) {
		return unavailable(runtime.reason ?? "preview did not start");
	}
	return unavailable("preview was not attempted");
}

function reportCompleteness(
	base: RepositoryReportV1 | null,
	job: Job,
	execution: ExecutionSection,
	runtime: RuntimeReport | null,
): "complete" | "partial" {
	if (!base) return "partial";
	const stepsSupported = execution.steps.every(
		(step) => step.status === "success" || step.status === "skipped",
	);
	const runtimeComplete =
		runtime?.startup === "SUCCESS" &&
		runtime.accessibility?.status === "accessible";
	return job.outcome === "SUCCESS" && stepsSupported && runtimeComplete
		? "complete"
		: "partial";
}
