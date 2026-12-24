import {
	type ArchitectureSection,
	type ContributionSection,
	createEmptyReport,
	type EnvironmentSection,
	type Evidence,
	evidence,
	type ProjectOverview,
	REPORT_LIMITS,
	type Reported,
	type ReportHeader,
	type RepositoryReportV1,
	type SetupInstructions,
	type Technology,
	type TechnologyStack,
	unavailable,
	validateReport,
} from "../../report/schema.js";
import type { SandboxHandle, SandboxProvider } from "../../sandbox/provider.js";
import { redactValue } from "../../security/redaction.js";
import {
	type ArchitectureAnalysis,
	type ArchitectureArea,
	analyzeArchitecture,
} from "../repository/architecture.js";
import { analyzeContribution } from "../repository/contribution.js";
import { analyzeDocumentation } from "../repository/documentation.js";
import { detectEntryPointsAndRoutes } from "../repository/entrypoints.js";
import { detectEnvironmentVariables } from "../repository/environment.js";
import { extractSetupInstructions } from "../repository/setup.js";
import { detectTechnologyStack } from "../repository/stack.js";
import { analyzeRepositoryStructure } from "../repository/structure.js";
import {
	collectRepositoryFiles,
	type RepositoryFileStats,
	type RepositoryReadLimits,
} from "./files.js";

export interface DeterministicReportInput {
	provider: SandboxProvider;
	sandbox: SandboxHandle;
	paths: string[];
	owner: string;
	repoName: string;
	repoUrl: string;
	defaultBranch: string;
	commitSha: string;
	analyzedAt?: string;
	readLimits?: RepositoryReadLimits;
}

export interface DeterministicReportResult {
	report: RepositoryReportV1;
	stats: RepositoryFileStats;
}

const RUNTIME_NAMES = new Set([
	"Node.js",
	"Python",
	"Java",
	"Go",
	"Rust",
	"Ruby",
	"PHP",
	".NET",
]);

const BOUNDARY_AREAS: ArchitectureArea[] = [
	"frontend",
	"backend",
	"api_communication",
	"database",
	"authentication",
	"external_services",
	"background_processing",
];

export async function buildDeterministicReport(
	input: DeterministicReportInput,
): Promise<DeterministicReportResult> {
	const collected = await collectRepositoryFiles(
		input.provider,
		input.sandbox,
		input.paths,
		input.readLimits,
	);
	const { paths, files } = collected;

	const documentation = analyzeDocumentation({ paths, files });
	const stack = detectTechnologyStack({ paths, files });
	const structure = analyzeRepositoryStructure(paths);
	const entries = detectEntryPointsAndRoutes({ paths, files });
	const environment = detectEnvironmentVariables({ paths, files });
	const setup = extractSetupInstructions({
		paths,
		files,
		repositoryUrl: input.repoUrl,
	});
	const contribution = analyzeContribution({ paths, files });
	const architecture = analyzeArchitecture({ paths, files });

	const header: ReportHeader = {
		repository: {
			owner: input.owner,
			name: input.repoName,
			url: input.repoUrl,
			defaultBranch: input.defaultBranch,
			commitSha: input.commitSha,
		},
		analyzedAt: input.analyzedAt ?? new Date().toISOString(),
		overall: unavailable("setup and runtime results are merged in F6.2"),
		installation: unavailable("not evaluated"),
		build: unavailable("not evaluated"),
		runtime: unavailable("not evaluated"),
	};

	const base = createEmptyReport(header);
	const report: RepositoryReportV1 = {
		...base,
		completeness: "partial",
		header,
		overview: buildOverview(documentation.description, architecture),
		stack: mapStack(stack.stack),
		architecture: buildArchitecture(architecture, structure, entries),
		requirements: {
			...base.requirements,
			...buildStaticRequirements(stack.stack, setup),
		},
		setup: buildSetup(setup),
		environment: buildEnvironment(environment),
		contribution: buildContribution(contribution),
	};

	const problems = validateReport(report);
	if (problems.length > 0) {
		throw new Error(
			`deterministic report failed validation: ${problems.join("; ")}`,
		);
	}
	return { report: redactValue(report), stats: collected.stats };
}

function buildOverview(
	description: ReturnType<typeof analyzeDocumentation>["description"],
	architecture: ArchitectureAnalysis,
): ProjectOverview {
	const evidenceCapped = capEvidence(description.evidence);
	const purpose: Reported<string> =
		description.status !== "unavailable" && description.value !== null
			? {
					value: description.value.text,
					status: description.status,
					evidence: evidenceCapped,
					note: description.note ?? `source: ${description.value.sourceBasis}`,
				}
			: {
					value: null,
					status: "unavailable",
					evidence: evidenceCapped,
					note: description.note ?? "no project description found",
				};
	return {
		purpose,
		primaryFunctionality: unavailable(
			"not derived from deterministic evidence",
		),
		audience: unavailable("not derived from deterministic evidence"),
		components: capReported(architecture.components),
	};
}

function buildArchitecture(
	architecture: ArchitectureAnalysis,
	structure: ReturnType<typeof analyzeRepositoryStructure>,
	entries: ReturnType<typeof detectEntryPointsAndRoutes>,
): ArchitectureSection {
	return {
		tree: capReported(structure.tree),
		importantFiles: structure.importantFiles.map((file) => ({
			path: file.path,
			purpose: capReported(file.purpose),
		})),
		entryPoints: capReported(entries.entryPoints),
		modules: entries.modules.map((module) => ({
			path: module.path,
			summary: capReported(module.summary),
		})),
		boundaries: areaClaims(
			architecture,
			BOUNDARY_AREAS,
			"no architecture boundaries inferred",
		),
		executionFlow: areaClaims(
			architecture,
			["execution_flow"],
			"no execution flow inferred",
		),
		diagram: unavailable("no diagram generated"),
	};
}

function areaClaims(
	architecture: ArchitectureAnalysis,
	areas: ArchitectureArea[],
	unavailableNote: string,
): Reported<string[]> {
	const statements = areas.flatMap((area) => {
		const report = architecture.areas[area];
		return report.status === "supported" ? report.statements : [];
	});
	if (statements.length === 0) return unavailable(unavailableNote);
	const claims = [...new Set(statements.map((statement) => statement.claim))];
	const status = statements.every(
		(statement) => statement.status === "verified",
	)
		? "verified"
		: "inferred";
	return {
		value: claims,
		status,
		evidence: capEvidence(
			dedupeEvidence(statements.flatMap((statement) => statement.evidence)),
		),
		note: null,
	};
}

function buildSetup(
	setup: ReturnType<typeof extractSetupInstructions>,
): SetupInstructions {
	return {
		steps: setup.steps.map((step) => ({
			order: step.order,
			title: step.title,
			command: capReported(step.command),
			explanation: capReported(step.explanation),
			required: step.required,
			evidence: ensureEvidenceList(step.evidence, `setup step: ${step.title}`),
		})),
		notes: capReported(setup.notes, "setup extraction notes"),
	};
}

function buildEnvironment(
	environment: ReturnType<typeof detectEnvironmentVariables>,
): EnvironmentSection {
	return {
		files: capReported(environment.exampleFiles),
		variables: environment.variables.map((variable) => ({
			name: variable.name,
			required: capReported(variable.required),
			purpose: capReported(variable.purpose),
			evidence: ensureEvidenceList(
				variable.evidence,
				`environment variable ${variable.name}`,
			),
		})),
		missingRequirements: capReported(environment.missingRequirements),
	};
}

function buildContribution(
	contribution: ReturnType<typeof analyzeContribution>,
): ContributionSection {
	const files = contribution.files.value ?? [];
	return {
		files: files.map((file) => ({
			path: file.path,
			present: capReported(file.present),
			purpose: capReported(file.purpose),
		})),
		guidance: mapReported(contribution.guidance, (items) =>
			items.map(
				(item) =>
					`${item.category}: ${item.text} (${item.file}${item.line ? `:${item.line}` : ""})`,
			),
		),
	};
}

function buildStaticRequirements(
	stack: TechnologyStack,
	setup: ReturnType<typeof extractSetupInstructions>,
): {
	runtimes: Reported<string[]>;
	externalServices: Reported<string[]>;
	platformConstraints: Reported<string[]>;
} {
	const runtimeTech = stack.categories.language.filter((technology) =>
		RUNTIME_NAMES.has(technology.name),
	);
	const runtimes: Reported<string[]> =
		runtimeTech.length > 0
			? {
					value: runtimeTech.map((technology) => {
						const version = technology.version.value;
						return version ? `${technology.name} ${version}` : technology.name;
					}),
					status: "inferred",
					evidence: capEvidence(
						dedupeEvidence(
							runtimeTech.flatMap((technology) => [
								...technology.evidence,
								...technology.version.evidence,
							]),
						),
					),
					note: "derived from detected runtime technologies",
				}
			: unavailable("no runtime requirement detected");

	const missing = setup.missingRequirements;
	let externalServices: Reported<string[]>;
	if (missing.status === "unavailable" || missing.value === null) {
		externalServices = unavailable(
			missing.note ?? "missing requirements not analysed",
		);
	} else {
		const services = missing.value.filter((line) => /\bserver\b/i.test(line));
		externalServices = {
			value: services,
			status: missing.status,
			evidence: capEvidence(missing.evidence),
			note:
				services.length > 0 ? missing.note : "no external services detected",
		};
	}

	const runtimeSteps = setup.steps.filter(
		(step) => step.title === "Set up the runtime",
	);
	const constraints = runtimeSteps.flatMap((step) =>
		step.explanation.value ? [step.explanation.value] : [],
	);
	const platformConstraints: Reported<string[]> =
		constraints.length > 0
			? {
					value: constraints,
					status: runtimeSteps.every(
						(step) => step.explanation.status === "verified",
					)
						? "verified"
						: "inferred",
					evidence: capEvidence(
						dedupeEvidence(
							runtimeSteps.flatMap((step) => [
								...step.evidence,
								...step.explanation.evidence,
							]),
						),
					),
					note: null,
				}
			: unavailable("no platform constraints detected");

	return {
		runtimes: capReported(runtimes, "detected runtime technologies"),
		externalServices: capReported(
			externalServices,
			"setup missing requirements",
		),
		platformConstraints: capReported(
			platformConstraints,
			"setup runtime step explanations",
		),
	};
}

function mapStack(stack: TechnologyStack): TechnologyStack {
	const mapTechnology = (technology: Technology): Technology => ({
		...technology,
		version: capReported(technology.version),
		purpose: capReported(technology.purpose),
		evidence: ensureEvidenceList(
			technology.evidence,
			`detected ${technology.name} technology`,
		),
	});
	const categories = { ...stack.categories };
	for (const category of Object.keys(
		categories,
	) as (keyof typeof categories)[]) {
		categories[category] = categories[category].map(mapTechnology);
	}
	return { categories };
}

function mapReported<T, U>(
	field: Reported<T>,
	mapValue: (value: T) => U,
): Reported<U> {
	if (field.status === "unavailable" || field.value === null) {
		return {
			value: null,
			status: "unavailable",
			evidence: capEvidence(field.evidence),
			note: field.note ?? "unavailable",
		};
	}
	return capReported({
		value: mapValue(field.value),
		status: field.status,
		evidence: field.evidence,
		note: field.note,
	});
}

function capReported<T>(
	field: Reported<T>,
	fallbackDetail = "repository analysis evidence",
): Reported<T> {
	const capped = capEvidence(field.evidence);
	if (field.status === "unavailable") {
		return {
			...field,
			evidence: capped,
			note: field.note?.trim()
				? field.note
				: "not available from repository evidence",
		};
	}
	if (
		capped.length === 0 &&
		!(field.status === "inferred" && field.note?.trim())
	) {
		return {
			...field,
			evidence: [evidence("observation", null, fallbackDetail)],
		};
	}
	return { ...field, evidence: capped };
}

function ensureEvidenceList(
	items: Evidence[],
	fallbackDetail: string,
): Evidence[] {
	const capped = capEvidence(items);
	return capped.length > 0
		? capped
		: [evidence("observation", null, fallbackDetail)];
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
