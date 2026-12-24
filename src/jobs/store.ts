import { randomUUID } from "node:crypto";
import type { RepositoryReportV1 } from "../report/schema.js";
import { redactText, redactValue } from "../security/redaction.js";
import type { AiJobResult, Job, JobId } from "./types.js";

export const MAX_LOG_LINES = 200;
export const MAX_LOG_LINE_LENGTH = 2_000;

export class JobNotFoundError extends Error {
	constructor(id: JobId) {
		super(`job ${id} not found`);
		this.name = "JobNotFoundError";
	}
}

export interface CreateJobInput {
	repoUrl: string;
}

export type JobUpdate = Partial<
	Pick<Job, "lifecycle" | "outcome" | "expiresAt" | "report">
>;

export class InMemoryJobStore {
	private readonly jobs = new Map<JobId, Job>();
	private readonly reportsV1 = new Map<JobId, RepositoryReportV1>();
	private readonly aiResults = new Map<JobId, AiJobResult>();

	create(input: CreateJobInput): Job {
		const now = new Date().toISOString();
		const job: Job = {
			id: randomUUID(),
			repoUrl: redactText(input.repoUrl),
			lifecycle: "QUEUED",
			outcome: null,
			createdAt: now,
			updatedAt: now,
			expiresAt: null,
			report: null,
		};
		this.jobs.set(job.id, job);
		return structuredClone(job);
	}

	get(id: JobId): Job {
		const job = this.jobs.get(id);
		if (!job) throw new JobNotFoundError(id);
		return structuredClone(job);
	}

	update(id: JobId, changes: JobUpdate): Job {
		const job = this.jobs.get(id);
		if (!job) throw new JobNotFoundError(id);
		const safeChanges: JobUpdate = changes.report
			? { ...changes, report: redactValue(changes.report) }
			: changes;
		Object.assign(job, safeChanges, { updatedAt: new Date().toISOString() });
		return structuredClone(job);
	}

	setReportV1(id: JobId, report: RepositoryReportV1): void {
		this.get(id);
		this.reportsV1.set(id, redactValue(structuredClone(report)));
	}

	getReportV1(id: JobId): RepositoryReportV1 | null {
		this.get(id);
		const report = this.reportsV1.get(id);
		return report ? structuredClone(report) : null;
	}

	setAiResult(id: JobId, result: AiJobResult): void {
		this.get(id);
		this.aiResults.set(id, redactValue(structuredClone(result)));
	}

	getAiResult(id: JobId): AiJobResult | null {
		this.get(id);
		const result = this.aiResults.get(id);
		return result ? structuredClone(result) : null;
	}

	appendLog(id: JobId, line: string): Job {
		const job = this.jobs.get(id);
		if (!job) throw new JobNotFoundError(id);
		if (!job.report)
			throw new Error(`job ${id} has no report to append logs to`);
		const safe = redactText(line);
		const bounded =
			safe.length > MAX_LOG_LINE_LENGTH
				? `${safe.slice(0, MAX_LOG_LINE_LENGTH)}…`
				: safe;
		job.report.logs.push(bounded);
		if (job.report.logs.length > MAX_LOG_LINES) {
			job.report.logs.splice(0, job.report.logs.length - MAX_LOG_LINES);
		}
		job.updatedAt = new Date().toISOString();
		return structuredClone(job);
	}

	list(): Job[] {
		return [...this.jobs.values()].map((job) => structuredClone(job));
	}
}
