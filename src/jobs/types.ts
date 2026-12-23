import type {
	AiExplanation,
	AiStatusValue,
	DeveloperNote,
	Reported,
} from "../report/schema.js";
import type { CommandOutcome, JobLifecycle, JobOutcome } from "./lifecycle.js";

export type JobId = string;

export interface RepositoryInfo {
	url: string;
	defaultBranch: string;
	commitSha: string;
	projectType: string | null;
}

export type DescriptionSource =
	| "readme"
	| "index_md"
	| "metadata"
	| "llm_summary";

export interface RepositoryDescription {
	text: string;
	sourceBasis: DescriptionSource;
}

export interface CommandStep {
	phase: Exclude<JobLifecycle, "QUEUED" | "DONE" | "EXPIRED">;
	command: string;
	outcome: CommandOutcome;
	exitCode: number | null;
}

export interface PreviewInfo {
	url: string;
	expiresAt: string | null;
}

export interface RamEstimate {
	value: number;
	unit: string;
	method: string;
	caveat: string;
}

export type RamMeasurementKind = "measured" | "estimated" | "unavailable";

export interface RamValue {
	value: number | null;
	unit: string;
	kind: RamMeasurementKind;
	method: string;
	caveat: string;
	limitHit?: boolean;
	reliable?: boolean;
}

export interface RamPhaseValue extends RamValue {
	phase: "INSTALLING" | "BUILDING";
}

export interface SetupRamReport {
	measuredPeak: RamValue;
	localEstimate: RamValue;
	phases: RamPhaseValue[];
}

export interface RuntimeAccessibility {
	port: number | null;
	status: "accessible" | "not_accessible" | "not_exposed" | "not_attempted";
	reason: string | null;
	url: string | null;
}

export interface RuntimeCleanup {
	stopped: boolean;
	destroyed: boolean;
	reason: string | null;
}

export interface RuntimeReport {
	command: string | null;
	startup: CommandOutcome;
	reason: string | null;
	durationMs: number | null;
	logs: string[];
	accessibility?: RuntimeAccessibility | null;
	ram?: RamValue | null;
	cpu?: RamValue | null;
	cleanup?: RuntimeCleanup | null;
}

export interface JobReport {
	repository: RepositoryInfo;
	description: RepositoryDescription | null;
	detectedCommands: string[];
	executedCommands: CommandStep[];
	setupRam: SetupRamReport | null;
	runtime: RuntimeReport | null;
	runtimeRam: RamEstimate | null;
	preview: PreviewInfo | null;
	summary: string;
	logs: string[];
	errors: string[];
}

export interface AiJobResult {
	status: Reported<AiStatusValue>;
	explanations: AiExplanation[];
	suggestions: DeveloperNote[];
}

export interface Job {
	id: JobId;
	repoUrl: string;
	lifecycle: JobLifecycle;
	outcome: JobOutcome | null;
	createdAt: string;
	updatedAt: string;
	expiresAt: string | null;
	report: JobReport | null;
}
