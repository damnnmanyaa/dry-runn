import type { JobLifecycle, JobOutcome } from "./lifecycle.js";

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

export type StepStatus = "succeeded" | "failed" | "skipped";

export interface CommandStep {
	phase: Exclude<JobLifecycle, "QUEUED" | "DONE" | "EXPIRED">;
	command: string;
	status: StepStatus;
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

export interface JobReport {
	repository: RepositoryInfo;
	description: RepositoryDescription | null;
	detectedCommands: string[];
	executedCommands: CommandStep[];
	setupRam: RamEstimate | null;
	runtimeRam: RamEstimate | null;
	preview: PreviewInfo | null;
	summary: string;
	logs: string[];
	errors: string[];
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
