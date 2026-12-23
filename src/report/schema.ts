export const REPORT_SCHEMA_VERSION = "1.2.0";

export const EVIDENCE_LIMITS = {
	pathChars: 300,
	detailChars: 500,
} as const;

export const REPORT_LIMITS = {
	logLines: 200,
	logLineChars: 2_000,
	aiExplanations: 20,
	aiTextChars: 4_000,
	developerNotes: 20,
	developerNoteChars: 500,
	evidencePerField: 10,
	listItems: 200,
} as const;

export type InfoStatus = "verified" | "estimated" | "inferred" | "unavailable";

export type EvidenceKind =
	| "file"
	| "manifest"
	| "command"
	| "observation"
	| "documentation"
	| "metadata";

export interface Evidence {
	kind: EvidenceKind;
	path: string | null;
	detail: string | null;
}

export interface Reported<T> {
	value: T | null;
	status: InfoStatus;
	evidence: Evidence[];
	note: string | null;
}

export function unavailable<T>(note: string | null = null): Reported<T> {
	return { value: null, status: "unavailable", evidence: [], note };
}

export function verified<T>(value: T, evidence: Evidence[] = []): Reported<T> {
	return { value, status: "verified", evidence, note: null };
}

export function estimated<T>(value: T, evidence: Evidence[] = []): Reported<T> {
	return { value, status: "estimated", evidence, note: null };
}

export function inferred<T>(value: T, evidence: Evidence[] = []): Reported<T> {
	return { value, status: "inferred", evidence, note: null };
}

export function evidence(
	kind: EvidenceKind,
	path: string | null = null,
	detail: string | null = null,
): Evidence {
	return { kind, path, detail };
}

export type RunStatus =
	| "success"
	| "failed"
	| "skipped"
	| "timed_out"
	| "not_supported";

export type OverallStatus = "success" | "partial" | "failed";

export interface ReportHeader {
	repository: {
		owner: string;
		name: string;
		url: string;
		defaultBranch: string;
		commitSha: string;
	};
	analyzedAt: string;
	overall: Reported<OverallStatus>;
	installation: Reported<RunStatus>;
	build: Reported<RunStatus>;
	runtime: Reported<RunStatus>;
}

export interface ProjectOverview {
	purpose: Reported<string>;
	primaryFunctionality: Reported<string[]>;
	audience: Reported<string[]>;
	components: Reported<string[]>;
}

export type TechnologyCategory =
	| "language"
	| "frontend"
	| "backend"
	| "package_manager"
	| "build_tool"
	| "database"
	| "testing"
	| "container"
	| "infrastructure";

export interface Technology {
	name: string;
	version: Reported<string>;
	purpose: Reported<string>;
	evidence: Evidence[];
}

export interface TechnologyStack {
	categories: Record<TechnologyCategory, Technology[]>;
}

export interface TreeEntry {
	name: string;
	path: string;
	type: "file" | "directory";
	children: TreeEntry[];
}

export interface ImportantFile {
	path: string;
	purpose: Reported<string>;
}

export interface ModuleSummary {
	path: string;
	summary: Reported<string>;
}

export interface ArchitectureSection {
	tree: Reported<TreeEntry | null>;
	importantFiles: ImportantFile[];
	entryPoints: Reported<string[]>;
	modules: ModuleSummary[];
	boundaries: Reported<string[]>;
	executionFlow: Reported<string[]>;
	diagram: Reported<string | null>;
}

export type MeasurementKind = "measured" | "estimated" | "unavailable";

export interface ResourceValue {
	value: number | null;
	unit: string;
	kind: MeasurementKind;
	method: string;
	caveat: string;
	limitHit?: boolean;
	reliable?: boolean;
	evidence?: Evidence[];
}

export interface PhaseResourceValue extends ResourceValue {
	phase: "installing" | "building";
}

export interface SystemRequirements {
	setupRam: {
		measuredPeak: ResourceValue;
		localEstimate: ResourceValue;
		phases?: PhaseResourceValue[];
	};
	runtimeRam: ResourceValue;
	runtimeCpu: ResourceValue;
	disk: ResourceValue;
	runtimes: Reported<string[]>;
	externalServices: Reported<string[]>;
	platformConstraints: Reported<string[]>;
}

export interface SetupStep {
	order: number;
	title: string;
	command: Reported<string>;
	explanation: Reported<string>;
	required: boolean;
	evidence: Evidence[];
}

export interface SetupInstructions {
	steps: SetupStep[];
	notes: Reported<string[]>;
}

export interface EnvironmentVariable {
	name: string;
	required: Reported<boolean>;
	purpose: Reported<string>;
	evidence: Evidence[];
}

export interface EnvironmentSection {
	files: Reported<string[]>;
	variables: EnvironmentVariable[];
	missingRequirements: Reported<string[]>;
}

export interface ContributionFile {
	path: string;
	present: Reported<boolean>;
	purpose: Reported<string>;
}

export interface ContributionSection {
	files: ContributionFile[];
	guidance: Reported<string[]>;
}

export interface ExecutionStep {
	phase: string;
	command: string;
	status: RunStatus;
	exitCode: number | null;
	durationMs: number | null;
	evidence?: Evidence[];
}

export interface ExecutionSection {
	steps: ExecutionStep[];
	startup: Reported<RunStatus>;
	accessibility: Reported<boolean>;
	durationMs: Reported<number>;
	logs: {
		lines: string[];
		truncated: boolean;
		omittedLineCount: number;
	};
}

export interface ReportIssue {
	code: string;
	severity: "error" | "warning" | "info";
	confirmed: boolean;
	message: string;
	evidence: Evidence[];
}

export interface DeveloperNote {
	text: string;
	kind: "fact" | "suggestion";
	evidence: Evidence[];
}

export type ReportSection =
	| "overview"
	| "stack"
	| "architecture"
	| "requirements"
	| "setup"
	| "environment"
	| "contribution"
	| "execution"
	| "issues"
	| "notes";

export interface AiExplanation {
	section: ReportSection;
	text: string;
	evidence: Evidence[];
	label: "ai_explanation";
}

export type AiStatusValue = "available" | "unavailable";

export interface PreviewReport {
	url: string;
	expiresAt: string | null;
}

export interface RepositoryReportV1 {
	schemaVersion: typeof REPORT_SCHEMA_VERSION;
	completeness: "complete" | "partial";
	header: ReportHeader;
	overview: ProjectOverview;
	stack: TechnologyStack;
	architecture: ArchitectureSection;
	requirements: SystemRequirements;
	setup: SetupInstructions;
	environment: EnvironmentSection;
	contribution: ContributionSection;
	execution: ExecutionSection;
	issues: ReportIssue[];
	developerNotes: DeveloperNote[];
	aiExplanations: AiExplanation[];
	aiStatus?: Reported<AiStatusValue>;
	preview: Reported<PreviewReport | null>;
}

export function emptyTechnologyStack(): Record<
	TechnologyCategory,
	Technology[]
> {
	return {
		language: [],
		frontend: [],
		backend: [],
		package_manager: [],
		build_tool: [],
		database: [],
		testing: [],
		container: [],
		infrastructure: [],
	};
}

export function createEmptyReport(header: ReportHeader): RepositoryReportV1 {
	return {
		schemaVersion: REPORT_SCHEMA_VERSION,
		completeness: "partial",
		header,
		overview: {
			purpose: unavailable("not analysed"),
			primaryFunctionality: unavailable("not analysed"),
			audience: unavailable("not analysed"),
			components: unavailable("not analysed"),
		},
		stack: { categories: emptyTechnologyStack() },
		architecture: {
			tree: unavailable("not analysed"),
			importantFiles: [],
			entryPoints: unavailable("not analysed"),
			modules: [],
			boundaries: unavailable("not analysed"),
			executionFlow: unavailable("not analysed"),
			diagram: unavailable("not available"),
		},
		requirements: {
			setupRam: {
				measuredPeak: unavailableMeasurement("not measured"),
				localEstimate: unavailableMeasurement("not estimated"),
				phases: [],
			},
			runtimeRam: unavailableMeasurement("runtime not inspected"),
			runtimeCpu: unavailableMeasurement("runtime not inspected"),
			disk: unavailableMeasurement("not measured"),
			runtimes: unavailable("not analysed"),
			externalServices: unavailable("not analysed"),
			platformConstraints: unavailable("not analysed"),
		},
		setup: { steps: [], notes: unavailable("not analysed") },
		environment: {
			files: unavailable("not analysed"),
			variables: [],
			missingRequirements: unavailable("not analysed"),
		},
		contribution: { files: [], guidance: unavailable("not analysed") },
		execution: {
			steps: [],
			startup: unavailable("not attempted"),
			accessibility: unavailable("not attempted"),
			durationMs: unavailable("not measured"),
			logs: { lines: [], truncated: false, omittedLineCount: 0 },
		},
		issues: [],
		developerNotes: [],
		aiExplanations: [],
		aiStatus: unavailable("AI explanations have not been generated"),
		preview: unavailable("preview not available"),
	};
}

export function unavailableMeasurement(caveat: string): ResourceValue {
	return { value: null, unit: "", kind: "unavailable", method: "", caveat };
}

export function validateReport(report: RepositoryReportV1): string[] {
	const problems: string[] = [];
	if (report.schemaVersion !== REPORT_SCHEMA_VERSION) {
		problems.push(
			`schemaVersion ${report.schemaVersion} does not match ${REPORT_SCHEMA_VERSION}`,
		);
	}
	if (report.completeness !== "complete" && report.completeness !== "partial") {
		problems.push("completeness must be complete or partial");
	}
	if (report.execution.logs.lines.length > REPORT_LIMITS.logLines) {
		problems.push(
			`logs exceed ${REPORT_LIMITS.logLines} lines (${report.execution.logs.lines.length})`,
		);
	}
	for (const line of report.execution.logs.lines) {
		if (line.length > REPORT_LIMITS.logLineChars) {
			problems.push(
				`log line exceeds ${REPORT_LIMITS.logLineChars} characters`,
			);
			break;
		}
	}
	if (report.aiExplanations.length > REPORT_LIMITS.aiExplanations) {
		problems.push(
			`ai explanations exceed ${REPORT_LIMITS.aiExplanations} entries`,
		);
	}
	if (report.developerNotes.length > REPORT_LIMITS.developerNotes) {
		problems.push(
			`developer notes exceed ${REPORT_LIMITS.developerNotes} entries`,
		);
	}
	if (
		report.developerNotes.some(
			(note) => note.text.length > REPORT_LIMITS.developerNoteChars,
		)
	) {
		problems.push(
			`developer note exceeds ${REPORT_LIMITS.developerNoteChars} characters`,
		);
	}
	for (const explanation of report.aiExplanations) {
		if (explanation.text.length > REPORT_LIMITS.aiTextChars) {
			problems.push(
				`ai explanation exceeds ${REPORT_LIMITS.aiTextChars} characters`,
			);
			break;
		}
	}
	walkReported(report, (field, path) => {
		if (field.evidence.length > REPORT_LIMITS.evidencePerField) {
			problems.push(
				`${path} has more than ${REPORT_LIMITS.evidencePerField} evidence entries`,
			);
		}
		if (field.status === "unavailable" && field.value !== null) {
			problems.push(`${path} is unavailable but has a value`);
		}
		if (field.status !== "unavailable" && field.value === null) {
			problems.push(`${path} has no value but is marked ${field.status}`);
		}
	});
	return problems;
}

const EVIDENCE_KINDS = new Set<EvidenceKind>([
	"file",
	"manifest",
	"command",
	"observation",
	"documentation",
	"metadata",
]);

const SECRET_EVIDENCE_PATH =
	/(?:^|\/)(?:\.env(?:\.(?!example|sample|template|dist)[^/]+)?|\.envrc|\.npmrc|\.netrc|\.git-credentials|id_rsa(?:\..+)?|id_ed25519(?:\..+)?|.*\.(?:pem|key|p12|pfx|keystore))$/i;

export function auditReportEvidence(report: RepositoryReportV1): string[] {
	const problems: string[] = [];
	walkReported(report, (field, path) => {
		const evidence = Array.isArray(field.evidence) ? field.evidence : [];
		const note = typeof field.note === "string" ? field.note.trim() : "";
		if (field.status === "unavailable") {
			if (note.length === 0)
				problems.push(`${path} is unavailable without an explanatory note`);
		} else if (evidence.length === 0) {
			if (!(field.status === "inferred" && note.length > 0)) {
				problems.push(
					`${path} is ${field.status} without evidence or an inferred note`,
				);
			}
		}
		auditEvidenceList(evidence, path, problems);
	});

	const requireEvidence = (items: Evidence[] | undefined, path: string) => {
		const list = items ?? [];
		if (list.length === 0) problems.push(`${path} has no evidence`);
		auditEvidenceList(list, path, problems);
	};

	for (const [index, step] of report.execution.steps.entries()) {
		requireEvidence(step.evidence, `report.execution.steps[${index}].evidence`);
	}
	const resources: [string, ResourceValue][] = [
		[
			"report.requirements.setupRam.measuredPeak",
			report.requirements.setupRam.measuredPeak,
		],
		[
			"report.requirements.setupRam.localEstimate",
			report.requirements.setupRam.localEstimate,
		],
		...(report.requirements.setupRam.phases?.map(
			(phase, index) =>
				[`report.requirements.setupRam.phases[${index}]`, phase] as [
					string,
					ResourceValue,
				],
		) ?? []),
		["report.requirements.runtimeRam", report.requirements.runtimeRam],
		["report.requirements.runtimeCpu", report.requirements.runtimeCpu],
		["report.requirements.disk", report.requirements.disk],
	];
	for (const [path, resource] of resources) {
		if (resource.kind === "unavailable") {
			if (resource.caveat.trim().length === 0)
				problems.push(`${path} is unavailable without a caveat`);
			continue;
		}
		requireEvidence(resource.evidence, `${path}.evidence`);
	}
	for (const [category, technologies] of Object.entries(
		report.stack.categories,
	)) {
		technologies.forEach((technology, index) => {
			requireEvidence(
				technology.evidence,
				`report.stack.categories.${category}[${index}].evidence`,
			);
		});
	}
	report.setup.steps.forEach((step, index) => {
		requireEvidence(step.evidence, `report.setup.steps[${index}].evidence`);
	});
	report.environment.variables.forEach((variable, index) => {
		requireEvidence(
			variable.evidence,
			`report.environment.variables[${index}].evidence`,
		);
	});
	report.issues.forEach((issue, index) => {
		requireEvidence(issue.evidence, `report.issues[${index}].evidence`);
	});
	report.developerNotes.forEach((note, index) => {
		requireEvidence(note.evidence, `report.developerNotes[${index}].evidence`);
	});
	report.aiExplanations.forEach((explanation, index) => {
		requireEvidence(
			explanation.evidence,
			`report.aiExplanations[${index}].evidence`,
		);
	});
	return problems;
}

function auditEvidenceList(
	items: Evidence[],
	path: string,
	problems: string[],
): void {
	if (items.length > REPORT_LIMITS.evidencePerField) {
		problems.push(
			`${path} has more than ${REPORT_LIMITS.evidencePerField} evidence entries`,
		);
	}
	items.forEach((item, index) => {
		const itemPath = `${path}[${index}]`;
		if (!EVIDENCE_KINDS.has(item.kind)) {
			problems.push(
				`${itemPath} has unknown evidence kind ${String(item.kind)}`,
			);
		}
		if (item.path !== null) {
			if (item.path.length > EVIDENCE_LIMITS.pathChars) {
				problems.push(
					`${itemPath}.path exceeds ${EVIDENCE_LIMITS.pathChars} characters`,
				);
			}
			if (
				item.path.startsWith("/") ||
				item.path.includes("\u0000") ||
				item.path.split("/").includes("..")
			) {
				problems.push(
					`${itemPath}.path is not a safe repository-relative path`,
				);
			}
			if (SECRET_EVIDENCE_PATH.test(item.path)) {
				problems.push(`${itemPath}.path references a secret-like file`);
			}
		}
		if (
			item.detail !== null &&
			item.detail.length > EVIDENCE_LIMITS.detailChars
		) {
			problems.push(
				`${itemPath}.detail exceeds ${EVIDENCE_LIMITS.detailChars} characters`,
			);
		}
	});
}

function walkReported(
	node: unknown,
	visit: (field: Reported<unknown>, path: string) => void,
	path = "report",
): void {
	if (node === null || typeof node !== "object") return;
	if (Array.isArray(node)) {
		node.forEach((item, index) => {
			walkReported(item, visit, `${path}[${index}]`);
		});
		return;
	}
	const record = node as Record<string, unknown>;
	if (isReported(record)) {
		visit(record, path);
		return;
	}
	for (const [key, value] of Object.entries(record)) {
		walkReported(value, visit, `${path}.${key}`);
	}
}

function isReported(
	value: Record<string, unknown>,
): value is Reported<unknown> & Record<string, unknown> {
	return (
		typeof value.status === "string" &&
		"value" in value &&
		Array.isArray(value.evidence) &&
		"note" in value
	);
}
