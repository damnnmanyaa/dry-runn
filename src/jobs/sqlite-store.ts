import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RepositoryReportV1 } from "../report/schema.js";
import { redactText, redactValue } from "../security/redaction.js";
import {
	type CreateJobInput,
	DEFAULT_REPORT_RETENTION_MS,
	JobNotFoundError,
	type JobStore,
	type JobUpdate,
	MAX_LOG_LINE_LENGTH,
	MAX_LOG_LINES,
	type StoreOptions,
} from "./store.js";
import type { AiJobResult, Job, JobId } from "./types.js";

const SCHEMA_VERSION = "1";

interface JobRow {
	id: string;
	repo_url: string;
	lifecycle: string;
	outcome: string | null;
	created_at: string;
	updated_at: string;
	expires_at: string | null;
	report_json: string | null;
	owner: string | null;
	completed_at: string | null;
}

export interface SqliteStoreOptions extends StoreOptions {
	path: string;
}

export class SqliteJobStore implements JobStore {
	private readonly db: DatabaseSync;
	private readonly retentionMs: number;
	private readonly clock: () => number;

	constructor(options: SqliteStoreOptions) {
		this.retentionMs = options.retentionMs ?? DEFAULT_REPORT_RETENTION_MS;
		this.clock = options.clock ?? Date.now;
		if (options.path !== ":memory:") {
			mkdirSync(dirname(options.path), { recursive: true });
		}
		this.db = new DatabaseSync(options.path);
		this.db.exec(
			"PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
		);
		this.initSchema();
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
		this.db
			.prepare(
				`INSERT INTO jobs (
					id, repo_url, lifecycle, outcome, created_at, updated_at,
					expires_at, report_json, owner, completed_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				job.id,
				job.repoUrl,
				job.lifecycle,
				job.outcome,
				job.createdAt,
				job.updatedAt,
				job.expiresAt,
				null,
				input.owner ?? null,
				null,
			);
		return structuredClone(job);
	}

	get(id: JobId): Job {
		const row = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as
			| JobRow
			| undefined;
		if (!row) throw new JobNotFoundError(id);
		return rowToJob(row);
	}

	list(): Job[] {
		const rows = this.db
			.prepare("SELECT * FROM jobs ORDER BY rowid")
			.all() as unknown as JobRow[];
		return rows.map(rowToJob);
	}

	update(id: JobId, changes: JobUpdate): Job {
		return this.transaction(() => {
			const current = this.get(id);
			const safeChanges: JobUpdate = changes.report
				? { ...changes, report: redactValue(changes.report) }
				: changes;
			const now = new Date(this.clock()).toISOString();
			const updated: Job = {
				...current,
				...safeChanges,
				updatedAt: now,
			};
			const existingCompleted = (
				this.db.prepare("SELECT completed_at FROM jobs WHERE id = ?").get(id) as
					| { completed_at: string | null }
					| undefined
			)?.completed_at;
			const completedAt =
				existingCompleted ??
				(safeChanges.lifecycle === "DONE" || safeChanges.lifecycle === "EXPIRED"
					? now
					: null);
			this.db
				.prepare(
					`UPDATE jobs SET
						lifecycle = ?, outcome = ?, expires_at = ?, updated_at = ?,
						report_json = ?, completed_at = ?
					WHERE id = ?`,
				)
				.run(
					updated.lifecycle,
					updated.outcome,
					updated.expiresAt,
					updated.updatedAt,
					updated.report ? JSON.stringify(updated.report) : null,
					completedAt,
					id,
				);
			return structuredClone(updated);
		});
	}

	appendLog(id: JobId, line: string): Job {
		return this.transaction(() => {
			const job = this.get(id);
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
			this.db
				.prepare("UPDATE jobs SET updated_at = ?, report_json = ? WHERE id = ?")
				.run(job.updatedAt, JSON.stringify(job.report), id);
			return structuredClone(job);
		});
	}

	setReportV1(id: JobId, report: RepositoryReportV1): void {
		this.assertJob(id);
		const safe = redactValue(structuredClone(report));
		this.db
			.prepare(
				`INSERT INTO reports_v1 (job_id, report_json) VALUES (?, ?)
				 ON CONFLICT(job_id) DO UPDATE SET report_json = excluded.report_json`,
			)
			.run(id, JSON.stringify(safe));
	}

	getReportV1(id: JobId): RepositoryReportV1 | null {
		this.assertJob(id);
		const row = this.db
			.prepare("SELECT report_json FROM reports_v1 WHERE job_id = ?")
			.get(id) as { report_json: string } | undefined;
		return row ? (JSON.parse(row.report_json) as RepositoryReportV1) : null;
	}

	setAiResult(id: JobId, result: AiJobResult): void {
		this.assertJob(id);
		const safe = redactValue(structuredClone(result));
		this.db
			.prepare(
				`INSERT INTO ai_results (job_id, result_json) VALUES (?, ?)
				 ON CONFLICT(job_id) DO UPDATE SET result_json = excluded.result_json`,
			)
			.run(id, JSON.stringify(safe));
	}

	getAiResult(id: JobId): AiJobResult | null {
		this.assertJob(id);
		const row = this.db
			.prepare("SELECT result_json FROM ai_results WHERE job_id = ?")
			.get(id) as { result_json: string } | undefined;
		return row ? (JSON.parse(row.result_json) as AiJobResult) : null;
	}

	getJobOwner(id: JobId): string | null {
		const row = this.db
			.prepare("SELECT owner FROM jobs WHERE id = ?")
			.get(id) as { owner: string | null } | undefined;
		return row?.owner ?? null;
	}

	setJobOwner(id: JobId, clientId: string): void {
		this.assertJob(id);
		this.db.prepare("UPDATE jobs SET owner = ? WHERE id = ?").run(clientId, id);
	}

	getCompletedAt(id: JobId): string | null {
		const row = this.db
			.prepare("SELECT completed_at FROM jobs WHERE id = ?")
			.get(id) as { completed_at: string | null } | undefined;
		return row?.completed_at ?? null;
	}

	getKillSwitch(): boolean {
		const row = this.db
			.prepare("SELECT value FROM state WHERE key = 'kill_switch'")
			.get() as { value: string } | undefined;
		return row?.value === "1";
	}

	setKillSwitch(active: boolean): boolean {
		this.db
			.prepare(
				`INSERT INTO state (key, value) VALUES ('kill_switch', ?)
				 ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
			)
			.run(active ? "1" : "0");
		return active;
	}

	deleteJob(id: JobId): boolean {
		return this.transaction(() => {
			const result = this.db.prepare("DELETE FROM jobs WHERE id = ?").run(id);
			return Number(result.changes) > 0;
		});
	}

	purgeExpired(nowMs: number = this.clock()): number {
		return this.transaction(() => {
			const cutoff = nowMs - this.retentionMs;
			const rows = this.db
				.prepare(
					`SELECT id, lifecycle, report_json, completed_at FROM jobs
					 WHERE lifecycle IN ('DONE', 'EXPIRED') AND completed_at IS NOT NULL`,
				)
				.all() as unknown as {
				id: string;
				lifecycle: string;
				report_json: string | null;
				completed_at: string;
			}[];
			const expired: string[] = [];
			for (const row of rows) {
				if (row.lifecycle === "DONE" && row.report_json) {
					const report = JSON.parse(row.report_json) as {
						preview?: unknown;
					};
					if (report.preview) continue;
				}
				const completedMs = Date.parse(row.completed_at);
				if (!Number.isFinite(completedMs) || completedMs > cutoff) continue;
				expired.push(row.id);
			}
			const remove = this.db.prepare("DELETE FROM jobs WHERE id = ?");
			for (const id of expired) remove.run(id);
			return expired.length;
		});
	}

	close(): void {
		this.db.close();
	}

	private initSchema(): void {
		this.db.exec(`
			CREATE TABLE IF NOT EXISTS jobs (
				id TEXT PRIMARY KEY,
				repo_url TEXT NOT NULL,
				lifecycle TEXT NOT NULL,
				outcome TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				expires_at TEXT,
				report_json TEXT,
				owner TEXT,
				completed_at TEXT
			);
			CREATE TABLE IF NOT EXISTS reports_v1 (
				job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
				report_json TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS ai_results (
				job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
				result_json TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS state (
				key TEXT PRIMARY KEY,
				value TEXT NOT NULL
			);
		`);
		const version = this.db
			.prepare("SELECT value FROM state WHERE key = 'schema_version'")
			.get() as { value: string } | undefined;
		if (version && version.value !== SCHEMA_VERSION) {
			throw new Error(
				`unsupported persistent store schema version ${version.value}; expected ${SCHEMA_VERSION}`,
			);
		}
		if (!version) {
			this.db
				.prepare("INSERT INTO state (key, value) VALUES ('schema_version', ?)")
				.run(SCHEMA_VERSION);
		}
	}

	private assertJob(id: JobId): void {
		const row = this.db.prepare("SELECT id FROM jobs WHERE id = ?").get(id) as
			| { id: string }
			| undefined;
		if (!row) throw new JobNotFoundError(id);
	}

	private transaction<T>(fn: () => T): T {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const result = fn();
			this.db.exec("COMMIT");
			return result;
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}
}

function rowToJob(row: JobRow): Job {
	return {
		id: row.id,
		repoUrl: row.repo_url,
		lifecycle: row.lifecycle as Job["lifecycle"],
		outcome: row.outcome as Job["outcome"],
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		expiresAt: row.expires_at,
		report: row.report_json
			? (JSON.parse(row.report_json) as Job["report"])
			: null,
	};
}
