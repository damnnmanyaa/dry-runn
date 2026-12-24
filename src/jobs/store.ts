import { randomUUID } from "node:crypto";
import type { RepositoryReportV1 } from "../report/schema.js";
import type { AccessStateStore } from "../security/access-control.js";
import { redactText, redactValue } from "../security/redaction.js";
import type { AiJobResult, Job, JobId } from "./types.js";

export const MAX_LOG_LINES = 200;
export const MAX_LOG_LINE_LENGTH = 2_000;
export const REPORT_RETENTION_DAYS = 3;
export const DEFAULT_REPORT_RETENTION_MS =
	REPORT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export class JobNotFoundError extends Error {
	constructor(id: JobId) {
		super(`job ${id} not found`);
		this.name = "JobNotFoundError";
	}
}

export interface CreateJobInput {
	repoUrl: string;
	owner?: string | null;
}

export type JobUpdate = Partial<
	Pick<Job, "lifecycle" | "outcome" | "expiresAt" | "report">
>;

export interface StoreOptions {
	retentionMs?: number;
	clock?: () => number;
}

export interface JobStore extends AccessStateStore {
	create(input: CreateJobInput): Job;
	get(id: JobId): Job;
	list(): Job[];
	update(id: JobId, changes: JobUpdate): Job;
	appendLog(id: JobId, line: string): Job;
	setReportV1(id: JobId, report: RepositoryReportV1): void;
	getReportV1(id: JobId): RepositoryReportV1 | null;
	setAiResult(id: JobId, result: AiJobResult): void;
	getAiResult(id: JobId): AiJobResult | null;
	getJobOwner(id: JobId): string | null;
	setJobOwner(id: JobId, clientId: string): void;
	getCompletedAt(id: JobId): string | null;
	getKillSwitch(): boolean;
	setKillSwitch(active: boolean): boolean;
	deleteJob(id: JobId): boolean;
	purgeExpired(nowMs?: number): number;
	close(): void;
}

export class InMemoryJobStore implements JobStore {
	private readonly jobs = new Map<JobId, Job>();
	private readonly reportsV1 = new Map<JobId, RepositoryReportV1>();
	private readonly aiResults = new Map<JobId, AiJobResult>();
	private readonly owners = new Map<JobId, string>();
	private readonly completedAt = new Map<JobId, string>();
	private killSwitchActive = false;
	private readonly retentionMs: number;
	private readonly clock: () => number;

	constructor(options: StoreOptions = {}) {
		this.retentionMs = options.retentionMs ?? DEFAULT_REPORT_RETENTION_MS;
		this.clock = options.clock ?? Date.now;
	}

	create(input: CreateJobInput): Job {
		const now = new Date(this.clock()).toISOString();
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
		if (input.owner) this.owners.set(job.id, input.owner);
		return structuredClone(job);
	}

	get(id: JobId): Job {
		const job = this.jobs.get(id);
		if (!job) throw new JobNotFoundError(id);
		return structuredClone(job);
	}

	list(): Job[] {
		return [...this.jobs.values()].map((job) => structuredClone(job));
	}

	update(id: JobId, changes: JobUpdate): Job {
		const job = this.jobs.get(id);
		if (!job) throw new JobNotFoundError(id);
		const safeChanges: JobUpdate = changes.report
			? { ...changes, report: redactValue(changes.report) }
			: changes;
		const now = new Date(this.clock()).toISOString();
		Object.assign(job, safeChanges, { updatedAt: now });
		if (
			!this.completedAt.has(id) &&
			(safeChanges.lifecycle === "DONE" || safeChanges.lifecycle === "EXPIRED")
		) {
			this.completedAt.set(id, now);
		}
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

	getJobOwner(id: JobId): string | null {
		if (!this.jobs.has(id)) return null;
		return this.owners.get(id) ?? null;
	}

	setJobOwner(id: JobId, clientId: string): void {
		this.get(id);
		this.owners.set(id, clientId);
	}

	getCompletedAt(id: JobId): string | null {
		if (!this.jobs.has(id)) return null;
		return this.completedAt.get(id) ?? null;
	}

	getKillSwitch(): boolean {
		return this.killSwitchActive;
	}

	setKillSwitch(active: boolean): boolean {
		this.killSwitchActive = active;
		return this.killSwitchActive;
	}

	deleteJob(id: JobId): boolean {
		if (!this.jobs.has(id)) return false;
		this.jobs.delete(id);
		this.reportsV1.delete(id);
		this.aiResults.delete(id);
		this.owners.delete(id);
		this.completedAt.delete(id);
		return true;
	}

	purgeExpired(nowMs: number = this.clock()): number {
		const cutoff = nowMs - this.retentionMs;
		const expired: JobId[] = [];
		for (const [id, job] of this.jobs) {
			if (job.lifecycle !== "DONE" && job.lifecycle !== "EXPIRED") continue;
			if (job.lifecycle === "DONE" && job.report?.preview) continue;
			const completed = this.completedAt.get(id);
			if (!completed) continue;
			const completedMs = Date.parse(completed);
			if (!Number.isFinite(completedMs) || completedMs > cutoff) continue;
			expired.push(id);
		}
		for (const id of expired) this.deleteJob(id);
		return expired.length;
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
		job.updatedAt = new Date(this.clock()).toISOString();
		return structuredClone(job);
	}

	close(): void {}
}
