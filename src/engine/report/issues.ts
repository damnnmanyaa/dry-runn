import type { Job, JobReport, RuntimeReport } from "../../jobs/types.js";
import {
	type Evidence,
	type ExecutionSection,
	type ExecutionStep,
	evidence,
	type PreviewReport,
	REPORT_LIMITS,
	type Reported,
	type ReportHeader,
	type ReportIssue,
	type RepositoryReportV1,
	type SystemRequirements,
	verified,
} from "../../report/schema.js";

export const MAX_REPORT_ISSUES = 50;

export interface IssueDerivationInput {
	base: RepositoryReportV1 | null;
	job: Job;
	legacy: JobReport;
	header: ReportHeader;
	execution: ExecutionSection;
	requirements: SystemRequirements;
	preview: Reported<PreviewReport | null>;
	completeness: "complete" | "partial";
}

const SEVERITY_RANK = { error: 0, warning: 1, info: 2 } as const;

export function deriveReportIssues(input: IssueDerivationInput): ReportIssue[] {
	const issues: ReportIssue[] = [];
	const {
		base,
		job,
		legacy,
		header,
		execution,
		requirements,
		preview,
		completeness,
	} = input;
	const runtime = legacy.runtime;
	const unsupported =
		legacy.repository.projectType === null &&
		legacy.executedCommands.some((step) => step.outcome === "NOT_SUPPORTED");
	let limitHitIssued = false;

	const add = (
		code: string,
		severity: ReportIssue["severity"],
		confirmed: boolean,
		message: string,
		items: Evidence[],
	) => {
		issues.push({
			code,
			severity,
			confirmed,
			message,
			evidence: capEvidence(dedupeEvidence(items)),
		});
	};

	for (const step of execution.steps) {
		if (step.phase === "RUNNING" && runtime) continue;
		const detail = commandDetail(step);
		if (step.exitCode === 137) {
			limitHitIssued = true;
			add(
				"command_limit_hit",
				"error",
				true,
				`The ${phaseLabel(step.phase)} command hit the sandbox memory limit (exit 137): \`${step.command}\`.`,
				[evidence("command", null, detail)],
			);
			continue;
		}
		switch (step.status) {
			case "failed":
				add(
					`${phaseCode(step.phase)}_failed`,
					"error",
					true,
					`${capitalize(phaseLabel(step.phase))} failed: \`${step.command}\` exited ${step.exitCode ?? "non-zero"}.`,
					[evidence("command", null, detail)],
				);
				break;
			case "timed_out":
				add(
					"command_timed_out",
					"error",
					true,
					`${capitalize(phaseLabel(step.phase))} timed out: \`${step.command}\` exited 124.`,
					[evidence("command", null, detail)],
				);
				break;
			case "skipped":
				add(
					`${phaseCode(step.phase)}_not_attempted`,
					"warning",
					true,
					`${capitalize(phaseLabel(step.phase))} was skipped: ${step.command}.`,
					[evidence("command", null, detail)],
				);
				break;
			case "not_supported":
				if (!unsupported) {
					add(
						`${phaseCode(step.phase)}_not_supported`,
						"warning",
						true,
						`${capitalize(phaseLabel(step.phase))} is not supported for this project: ${step.command}.`,
						[evidence("command", null, detail)],
					);
				}
				break;
			default:
				break;
		}
	}

	const repoSizeLimitError = legacy.errors.find((error) =>
		/^Repository checkout exceeded the \d+ MiB limit/.test(error),
	);
	for (const error of legacy.errors) {
		if (error === repoSizeLimitError) continue;
		add("setup_error", "error", true, `Setup error: ${error}.`, [
			evidence("observation", null, error),
		]);
	}

	if (job.outcome === "LIMIT_REACHED" && !limitHitIssued) {
		limitHitIssued = true;
		if (repoSizeLimitError) {
			add("repo_size_limit", "error", true, repoSizeLimitError, [
				evidence("observation", null, repoSizeLimitError),
			]);
		} else {
			add(
				"command_limit_hit",
				"error",
				true,
				"A setup command hit the sandbox memory limit.",
				[evidence("observation", null, "job outcome LIMIT_REACHED")],
			);
		}
	}

	if (!limitHitIssued && requirements.setupRam.measuredPeak.limitHit === true) {
		add(
			"setup_ram_limit_hit",
			"warning",
			true,
			"The setup memory measurement reached the sandbox memory limit; the measured peak is not reliable.",
			[
				evidence(
					"observation",
					null,
					requirements.setupRam.measuredPeak.caveat,
				),
			],
		);
	}
	if (requirements.runtimeRam.limitHit === true) {
		add(
			"runtime_ram_limit_hit",
			"warning",
			true,
			"The runtime memory measurement reached the sandbox memory limit; the measured peak is not reliable.",
			[evidence("observation", null, requirements.runtimeRam.caveat)],
		);
	}

	if (runtime) {
		deriveRuntimeIssues(runtime, add);
	}

	if (unsupported) {
		const reason = detectionReason(legacy);
		add(
			"unsupported_ecosystem",
			"warning",
			false,
			reason
				? `Automatic setup is not supported for this project: ${reason}.`
				: "Automatic setup is not supported for this project.",
			[
				evidence(
					"observation",
					null,
					reason ?? "detection reported an unsupported project",
				),
			],
		);
	}

	if (base) {
		const missingConfig = base.environment.missingRequirements;
		for (const entry of missingConfig.value ?? []) {
			add(
				"missing_configuration",
				"warning",
				false,
				entry,
				missingConfig.evidence,
			);
		}
		const external = base.requirements.externalServices;
		for (const entry of external.value ?? []) {
			add(
				"external_service_required",
				"warning",
				false,
				`External service requirement: ${entry}.`,
				external.evidence,
			);
		}
		for (const step of base.setup.steps) {
			if (step.command.status !== "unavailable") continue;
			add(
				"manual_setup_required",
				"warning",
				false,
				`Manual setup required for "${step.title}": ${step.command.note ?? step.explanation.value ?? "no automatic command"}.`,
				[
					...step.evidence,
					...step.command.evidence,
					...step.explanation.evidence,
				],
			);
		}
	}

	if (completeness === "partial" || job.outcome !== "SUCCESS") {
		const gaps = validationGaps(execution, runtime);
		add(
			"validation_incomplete",
			"warning",
			false,
			`Validation is incomplete: ${gaps.length > 0 ? gaps.join(", ") : "some stages were not fully validated"}.`,
			[
				evidence(
					"observation",
					null,
					`job outcome ${job.outcome ?? "unknown"}; completeness ${completeness}`,
				),
			],
		);
	}

	if (
		preview.status === "unavailable" &&
		preview.note?.includes("preview expired")
	) {
		add(
			"preview_expired",
			"info",
			true,
			"The preview expired and its sandbox was destroyed; the report is retained while the job is in memory.",
			[evidence("observation", null, preview.note)],
		);
	}

	const sorted = issues
		.map((issue, index) => ({ issue, index }))
		.sort(
			(a, b) =>
				SEVERITY_RANK[a.issue.severity] - SEVERITY_RANK[b.issue.severity] ||
				a.index - b.index,
		)
		.map(({ issue }) => issue);
	if (sorted.length <= MAX_REPORT_ISSUES) return sorted;
	const omitted = sorted.length - (MAX_REPORT_ISSUES - 1);
	const kept = sorted.slice(0, MAX_REPORT_ISSUES - 1);
	kept.push({
		code: "issues_truncated",
		severity: "info",
		confirmed: true,
		message: `${omitted} additional issues were omitted (cap ${MAX_REPORT_ISSUES}).`,
		evidence: [evidence("observation", null, "issue list bounded")],
	});
	return kept;
}

function deriveRuntimeIssues(
	runtime: RuntimeReport,
	add: (
		code: string,
		severity: ReportIssue["severity"],
		confirmed: boolean,
		message: string,
		items: Evidence[],
	) => void,
): void {
	const reason = runtime.reason ?? "no reason recorded";
	if (runtime.startup === "FAILED") {
		add(
			"runtime_startup_failed",
			"error",
			true,
			`Runtime startup failed: ${reason}.`,
			[evidence("observation", null, `runtime startup FAILED: ${reason}`)],
		);
	} else if (runtime.startup === "TIMED_OUT") {
		add(
			"runtime_startup_timed_out",
			"error",
			true,
			`Runtime startup timed out: ${reason}.`,
			[evidence("observation", null, `runtime startup TIMED_OUT: ${reason}`)],
		);
	} else if (runtime.startup === "NOT_SUPPORTED") {
		add(
			"runtime_not_supported",
			"warning",
			true,
			`Runtime startup was not attempted: ${reason}.`,
			[
				evidence(
					"observation",
					null,
					`runtime startup NOT_SUPPORTED: ${reason}`,
				),
			],
		);
	}

	const accessibility = runtime.accessibility;
	if (accessibility?.status === "not_accessible") {
		add(
			"accessibility_failed",
			"error",
			true,
			`Application accessibility check failed: ${accessibility.reason ?? "no HTTP response was received"}.`,
			[
				evidence(
					"observation",
					null,
					accessibility.reason ?? "HTTP probe failed",
				),
			],
		);
	} else if (accessibility?.status === "not_exposed") {
		add(
			"preview_port_not_published",
			"warning",
			true,
			accessibility.reason ??
				"The application is listening on a port outside the published preview list.",
			[
				evidence(
					"observation",
					null,
					accessibility.reason ?? "listening port is not published",
				),
			],
		);
	}

	if (
		runtime.cleanup &&
		(!runtime.cleanup.stopped || !runtime.cleanup.destroyed)
	) {
		const parts = [
			runtime.cleanup.stopped ? null : "runtime process did not stop",
			runtime.cleanup.destroyed ? null : "sandbox was not destroyed",
			runtime.cleanup.reason,
		].filter((part): part is string => part !== null);
		add(
			"cleanup_failed",
			"error",
			true,
			`Cleanup failed: ${parts.join("; ")}.`,
			[evidence("observation", null, parts.join("; "))],
		);
	}
}

function validationGaps(
	execution: ExecutionSection,
	runtime: RuntimeReport | null,
): string[] {
	const gaps: string[] = [];
	for (const phase of ["CLONING", "INSTALLING", "BUILDING", "RUNNING"]) {
		const step = execution.steps.find((candidate) => candidate.phase === phase);
		if (!step) {
			gaps.push(`${phaseLabel(phase)} was not attempted`);
			continue;
		}
		if (
			step.status === "failed" ||
			step.status === "timed_out" ||
			step.status === "skipped" ||
			step.status === "not_supported"
		) {
			gaps.push(`${phaseLabel(phase)} ${step.status.replace("_", " ")}`);
		}
	}
	if (
		runtime?.accessibility &&
		["not_accessible", "not_exposed", "not_attempted"].includes(
			runtime.accessibility.status,
		)
	) {
		gaps.push(
			`accessibility ${runtime.accessibility.status.replace("_", " ")}`,
		);
	}
	return gaps;
}

function phaseLabel(phase: string): string {
	return phase.toLowerCase();
}

function phaseCode(phase: string): string {
	if (phase === "CLONING") return "clone";
	if (phase === "INSTALLING") return "install";
	if (phase === "BUILDING") return "build";
	if (phase === "RUNNING") return "runtime";
	return phase.toLowerCase();
}

function capitalize(value: string): string {
	return value.charAt(0).toUpperCase() + value.slice(1);
}

function commandDetail(step: ExecutionStep): string {
	return `${step.command} (${step.status.replace("_", " ").toUpperCase()}${step.exitCode === null ? "" : `, exit ${step.exitCode}`})`;
}

function detectionReason(legacy: JobReport): string | null {
	const line = legacy.logs.find((entry) => entry.startsWith("detection: "));
	return line ? line.slice("detection: ".length) : null;
}

function capEvidence(items: Evidence[]): Evidence[] {
	return items.slice(0, REPORT_LIMITS.evidencePerField);
}

function dedupeEvidence(items: Evidence[]): Evidence[] {
	const seen = new Set<string>();
	const result: Evidence[] = [];
	for (const item of items) {
		const key = `${item.kind}\u0000${item.path ?? ""}\u0000${item.detail ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(item);
	}
	return result;
}
