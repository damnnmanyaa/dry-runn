import {
	type DeveloperNote,
	EVIDENCE_LIMITS,
	type Evidence,
	type ExecutionSection,
	evidence,
	type PreviewReport,
	REPORT_LIMITS,
	type Reported,
	type ReportHeader,
	type ReportIssue,
	type RepositoryReportV1,
	type SystemRequirements,
} from "../../report/schema.js";

export const MAX_DETERMINISTIC_NOTES = 17;

export interface DeveloperNoteInput {
	report: RepositoryReportV1;
	header: ReportHeader;
	execution: ExecutionSection;
	requirements: SystemRequirements;
	issues: ReportIssue[];
	preview: Reported<PreviewReport | null>;
	completeness: "complete" | "partial";
}

export function deriveDeveloperNotes(
	input: DeveloperNoteInput,
): DeveloperNote[] {
	const { report, execution, requirements, issues, completeness } = input;
	const notes: DeveloperNote[] = [];
	const seenText = new Set<string>();

	const add = (rawText: string, rawEvidence: Evidence[] = []) => {
		if (notes.length >= MAX_DETERMINISTIC_NOTES) return;
		const text = clipText(rawText);
		if (!text) return;
		const key = text.toLowerCase();
		if (seenText.has(key)) return;
		seenText.add(key);
		const cleaned = capEvidence(dedupeEvidence(rawEvidence));
		notes.push({
			text,
			kind: "fact",
			evidence:
				cleaned.length > 0
					? cleaned
					: [
							evidence(
								"observation",
								null,
								"derived from recorded report findings",
							),
						],
		});
	};

	const failedStep = execution.steps.find(
		(step) => step.status === "failed" || step.status === "timed_out",
	);
	if (failedStep) {
		const outcome =
			failedStep.status === "timed_out"
				? "timed out"
				: `exited with code ${failedStep.exitCode ?? "unknown"}`;
		add(
			`Validation stopped during ${failedStep.phase}: \`${failedStep.command}\` ${outcome}.`,
			failedStep.evidence?.length
				? failedStep.evidence
				: [
						evidence(
							"command",
							null,
							failedStep.command.slice(0, EVIDENCE_LIMITS.detailChars),
						),
					],
		);
	} else if (execution.steps.length > 0 || issues.length > 0) {
		if (completeness === "complete") {
			add(
				"Sandbox validation completed: recorded steps were successful or skipped, and runtime checks succeeded.",
				[...execution.startup.evidence, ...execution.accessibility.evidence],
			);
		} else {
			const incomplete = issues.find(
				(issue) => issue.code === "validation_incomplete",
			);
			const stepEvidence = execution.steps.flatMap(
				(step) => step.evidence ?? [],
			);
			add(
				"Sandbox validation was partial: some stages were skipped, unsupported or not accessible; see Issues and warnings.",
				incomplete?.evidence.length ? incomplete.evidence : stepEvidence,
			);
		}
	}

	for (const file of report.architecture.importantFiles.slice(0, 3)) {
		const purpose = textValue(file.purpose);
		add(
			`Inspect \`${file.path}\`${purpose ? `: ${clipText(purpose, 200)}` : ""}.`,
			fieldEvidence(file.purpose, `important file ${file.path}`),
		);
	}

	const entryPoints = report.architecture.entryPoints.value;
	if (entryPoints?.length) {
		add(
			`Entry points recorded: ${entryPoints
				.slice(0, 5)
				.map((path) => `\`${path}\``)
				.join(", ")}.`,
			fieldEvidence(
				report.architecture.entryPoints,
				"entry points from architecture analysis",
			),
		);
	}

	const commandNotes: { command: string; evidence: Evidence[] }[] = [];
	const seenCommands = new Set<string>();
	for (const step of report.setup.steps) {
		const value = step.command.value?.trim();
		if (!value || value.startsWith("(") || /^git clone\b/i.test(value)) {
			continue;
		}
		const normalized = value.replace(/\s+/g, " ");
		if (seenCommands.has(normalized)) continue;
		seenCommands.add(normalized);
		commandNotes.push({
			command: normalized,
			evidence:
				step.command.evidence.length > 0
					? step.command.evidence
					: step.evidence,
		});
		if (commandNotes.length >= 6) break;
	}
	if (commandNotes.length === 0) {
		for (const step of execution.steps) {
			if (step.phase !== "INSTALLING" && step.phase !== "BUILDING") continue;
			const value = step.command.trim();
			if (!value || value.startsWith("(") || seenCommands.has(value)) continue;
			seenCommands.add(value);
			commandNotes.push({
				command: value,
				evidence: step.evidence?.length
					? step.evidence
					: [
							evidence(
								"command",
								null,
								value.slice(0, EVIDENCE_LIMITS.detailChars),
							),
						],
			});
			if (commandNotes.length >= 6) break;
		}
	}
	if (commandNotes.length > 0) {
		add(
			`Useful commands recorded in the repository: ${commandNotes
				.map((entry) => `\`${entry.command}\``)
				.join(", ")}.`,
			commandNotes.flatMap((entry) => entry.evidence),
		);
	}

	const setupNotes = report.setup.notes.value;
	if (setupNotes?.length) {
		for (const note of setupNotes.slice(0, 3)) {
			add(
				`Setup consideration: ${note}`,
				fieldEvidence(report.setup.notes, "setup analysis note"),
			);
		}
	}

	if (report.environment.variables.length > 0) {
		add(
			`Environment variables referenced: ${report.environment.variables
				.slice(0, 8)
				.map((variable) => `\`${variable.name}\``)
				.join(", ")}; configure them locally before starting.`,
			report.environment.variables.flatMap((variable) => variable.evidence),
		);
	}
	const environmentFiles = report.environment.files.value;
	if (environmentFiles?.length) {
		add(
			`Environment example file(s) present: ${environmentFiles
				.slice(0, 5)
				.map((path) => `\`${path}\``)
				.join(", ")}; values are never read.`,
			fieldEvidence(
				report.environment.files,
				"environment files from repository analysis",
			),
		);
	}

	const externalServices = requirements.externalServices.value;
	if (externalServices?.length) {
		add(
			`External service requirements recorded: ${externalServices.slice(0, 6).join(", ")}.`,
			fieldEvidence(
				requirements.externalServices,
				"external services from setup analysis",
			),
		);
	}

	const guidance = report.contribution.guidance.value;
	if (guidance?.length) {
		for (const item of guidance.slice(0, 2)) {
			add(
				`Contributor guidance: ${item}`,
				fieldEvidence(
					report.contribution.guidance,
					"contributor guidance from repository documentation",
				),
			);
		}
	} else {
		const present = report.contribution.files
			.filter((file) => file.present.value === true)
			.slice(0, 5);
		if (present.length > 0) {
			add(
				`Contributor documentation present: ${present
					.map((file) => `\`${file.path}\``)
					.join(", ")}.`,
				present.flatMap((file) =>
					fieldEvidence(file.purpose, "contribution file"),
				),
			);
		}
	}

	const assumptions: {
		label: string;
		field: Reported<unknown>;
	}[] = [
		{ label: "runtime requirements", field: requirements.runtimes },
		{
			label: "architecture boundaries",
			field: report.architecture.boundaries,
		},
		{ label: "execution flow", field: report.architecture.executionFlow },
	];
	let assumptionCount = 0;
	for (const candidate of assumptions) {
		if (assumptionCount >= 3) break;
		if (
			candidate.field.status !== "inferred" &&
			candidate.field.status !== "estimated"
		) {
			continue;
		}
		const summary = textValue(candidate.field);
		if (!summary) continue;
		add(
			`Unverified assumption: ${candidate.label} were inferred, not verified (${clipText(summary, 260)}).`,
			fieldEvidence(
				candidate.field,
				`${candidate.label} inferred from repository evidence`,
			),
		);
		assumptionCount += 1;
	}

	return notes.slice(0, MAX_DETERMINISTIC_NOTES);
}

function textValue<T>(field: Reported<T>): string | null {
	if (field.status === "unavailable" || field.value === null) return null;
	if (Array.isArray(field.value)) {
		return field.value.length ? field.value.join(", ") : null;
	}
	if (typeof field.value === "object") return JSON.stringify(field.value);
	return String(field.value);
}

function fieldEvidence(field: Reported<unknown>, detail: string): Evidence[] {
	return field.evidence.length > 0
		? field.evidence
		: [evidence("observation", null, detail)];
}

function clipText(
	text: string,
	maxChars: number = REPORT_LIMITS.developerNoteChars,
): string {
	const trimmed = text.trim();
	if (trimmed.length <= maxChars) return trimmed;
	return `${trimmed.slice(0, Math.max(0, maxChars - 3))}...`;
}

function dedupeEvidence(items: Evidence[]): Evidence[] {
	const seen = new Set<string>();
	const unique: Evidence[] = [];
	for (const item of items) {
		const key = `${item.kind}\u0000${item.path ?? ""}\u0000${item.detail ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		unique.push(item);
	}
	return unique;
}

function capEvidence(items: Evidence[]): Evidence[] {
	return items.slice(0, REPORT_LIMITS.evidencePerField);
}
