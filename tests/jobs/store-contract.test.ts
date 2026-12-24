import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteJobStore } from "../../src/jobs/sqlite-store.js";
import {
	InMemoryJobStore,
	type JobStore,
	MAX_LOG_LINES,
} from "../../src/jobs/store.js";
import {
	createEmptyReport,
	evidence,
	type ReportHeader,
	type RepositoryReportV1,
	unavailable,
	verified,
} from "../../src/report/schema.js";

const cleanup: (() => void)[] = [];

afterEach(() => {
	for (const fn of cleanup.splice(0).reverse()) fn();
});

const header: ReportHeader = {
	repository: {
		owner: "owner",
		name: "repo",
		url: "https://github.com/owner/repo",
		defaultBranch: "main",
		commitSha: "abc",
	},
	analyzedAt: "2026-12-03T00:00:00.000Z",
	overall: verified("success", [
		evidence("observation", null, "overall SUCCESS"),
	]),
	installation: unavailable("not measured"),
	build: unavailable("not measured"),
	runtime: unavailable("not measured"),
};

function v1Report(): RepositoryReportV1 {
	const base = createEmptyReport(header);
	return {
		...base,
		overview: {
			...base.overview,
			purpose: verified("Deploy with token=sqlite-secret-value", [
				evidence(
					"documentation",
					"README.md",
					"API_KEY=sqlite-evidence-secret",
				),
			]),
		},
	};
}

function legacyReport(): NonNullable<ReturnType<JobStore["get"]>["report"]> {
	return {
		repository: {
			url: "https://github.com/owner/repo",
			defaultBranch: "main",
			commitSha: "abc",
			projectType: "node",
		},
		description: null,
		detectedCommands: [],
		executedCommands: [],
		setupRam: null,
		runtime: null,
		runtimeRam: null,
		preview: null,
		summary: "token=legacy-secret-value",
		logs: ["normal line"],
		errors: [],
	};
}

function tempDb(): { path: string; cleanup: () => void } {
	const dir = mkdtempSync(join(tmpdir(), "dry-runn-store-"));
	return {
		path: join(dir, "jobs.sqlite"),
		cleanup: () => rmSync(dir, { recursive: true, force: true }),
	};
}

function sqliteStore(
	path: string,
	options: { retentionMs?: number; clock?: () => number } = {},
): SqliteJobStore {
	const store = new SqliteJobStore({ path, ...options });
	cleanup.push(() => store.close());
	return store;
}

function memoryStore(
	options: { retentionMs?: number; clock?: () => number } = {},
): InMemoryJobStore {
	return new InMemoryJobStore(options);
}

describe.each([
	["InMemoryJobStore", () => memoryStore()],
	[
		"SqliteJobStore",
		() => {
			const db = tempDb();
			cleanup.push(db.cleanup);
			return sqliteStore(db.path);
		},
	],
])("%s store contract parity", (_name, factory) => {
	it("creates, lists, updates, logs, reports, AI results, ownership and kill switch", () => {
		const store = factory();
		const job = store.create({
			repoUrl: "https://github.com/owner/repo",
			owner: "alice",
		});
		expect(job.lifecycle).toBe("QUEUED");
		expect(job.report).toBeNull();
		expect(store.list().map((item) => item.id)).toEqual([job.id]);
		expect(store.getJobOwner(job.id)).toBe("alice");
		expect(store.getCompletedAt(job.id)).toBeNull();
		expect(store.getKillSwitch()).toBe(false);
		expect(store.setKillSwitch(true)).toBe(true);
		expect(store.getKillSwitch()).toBe(true);
		store.setKillSwitch(false);

		const running = store.update(job.id, {
			lifecycle: "RUNNING",
			report: legacyReport(),
		});
		expect(running.lifecycle).toBe("RUNNING");
		store.appendLog(job.id, "append token=append-secret");
		store.setReportV1(job.id, v1Report());
		store.setAiResult(job.id, {
			status: verified("available", [
				evidence("observation", null, "AI status"),
			]),
			explanations: [
				{
					section: "overview",
					text: "token=ai-secret",
					evidence: [evidence("file", "README.md", null)],
					label: "ai_explanation",
				},
			],
			suggestions: [],
		});
		const done = store.update(job.id, {
			lifecycle: "DONE",
			outcome: "SUCCESS",
		});
		expect(done.outcome).toBe("SUCCESS");
		expect(store.getCompletedAt(job.id)).toBe(done.updatedAt);
		expect(JSON.stringify(store.get(job.id))).not.toContain("append-secret");
		expect(JSON.stringify(store.get(job.id))).toContain("[redacted]");
		expect(JSON.stringify(store.getReportV1(job.id))).not.toContain(
			"sqlite-secret-value",
		);
		expect(JSON.stringify(store.getAiResult(job.id))).not.toContain(
			"ai-secret",
		);

		store.setJobOwner(job.id, "bob");
		expect(store.getJobOwner(job.id)).toBe("bob");
		expect(store.deleteJob(job.id)).toBe(true);
		expect(store.deleteJob(job.id)).toBe(false);
		expect(store.list()).toEqual([]);
		expect(store.getJobOwner(job.id)).toBeNull();
		expect(() => store.get(job.id)).toThrow();
		expect(() => store.getReportV1(job.id)).toThrow();
		expect(() => store.setReportV1("missing", v1Report())).toThrow();
	});

	it("bounds appended log lines like the legacy store", () => {
		const store = factory();
		const job = store.create({ repoUrl: "https://github.com/owner/repo" });
		store.update(job.id, { report: legacyReport() });
		for (let i = 0; i < MAX_LOG_LINES + 20; i += 1) {
			store.appendLog(job.id, `line ${i}`);
		}
		const logs = store.get(job.id).report?.logs ?? [];
		expect(logs).toHaveLength(MAX_LOG_LINES);
		expect(logs[0]).toBe("line 20");
		expect(logs.at(-1)).toBe(`line ${MAX_LOG_LINES + 19}`);
	});

	it("purges terminal jobs after retention while preserving active/preview jobs", () => {
		let now = Date.parse("2026-12-03T00:00:00.000Z");
		const retentionMs = 3 * 24 * 60 * 60 * 1000;
		const store =
			_name === "InMemoryJobStore"
				? memoryStore({ retentionMs, clock: () => now })
				: sqliteStore(
						(() => {
							const db = tempDb();
							cleanup.push(db.cleanup);
							return db.path;
						})(),
						{ retentionMs, clock: () => now },
					);
		const done = store.create({
			repoUrl: "https://github.com/owner/repo",
			owner: "alice",
		});
		const active = store.create({ repoUrl: "https://github.com/owner/repo" });
		const preview = store.create({ repoUrl: "https://github.com/owner/repo" });
		const expired = store.create({ repoUrl: "https://github.com/owner/repo" });
		store.update(done.id, { report: legacyReport() });
		store.update(active.id, { report: legacyReport() });
		store.update(preview.id, { report: legacyReport() });
		store.update(expired.id, { report: legacyReport() });
		store.update(done.id, { lifecycle: "DONE", outcome: "SUCCESS" });
		store.update(preview.id, { lifecycle: "DONE", outcome: "SUCCESS" });
		const previewReport = store.get(preview.id).report;
		if (previewReport) {
			store.update(preview.id, {
				report: {
					...previewReport,
					preview: { url: "http://127.0.0.1:3000", expiresAt: null },
				},
			});
		}
		store.update(expired.id, { lifecycle: "EXPIRED" });
		store.setReportV1(done.id, v1Report());
		store.setAiResult(done.id, {
			status: unavailable("not generated"),
			explanations: [],
			suggestions: [],
		});
		const completedAt = store.getCompletedAt(done.id) as string;
		expect(completedAt).toBeTruthy();
		now = Date.parse(completedAt) + retentionMs - 1;
		expect(store.purgeExpired(now)).toBe(0);
		now = Date.parse(completedAt) + retentionMs;
		expect(store.purgeExpired(now)).toBeGreaterThanOrEqual(2);
		expect(() => store.get(done.id)).toThrow();
		expect(
			store
				.list()
				.map((job) => job.id)
				.sort(),
		).toEqual([active.id, preview.id].sort());
		expect(store.getJobOwner(done.id)).toBeNull();
		// preview-active DONE is retained until EXPIRED
		store.update(preview.id, {
			lifecycle: "EXPIRED",
		});
		now += retentionMs;
		expect(store.purgeExpired(now)).toBe(1);
		expect(() => store.get(preview.id)).toThrow();
		expect(store.get(active.id).lifecycle).toBe("QUEUED");
	});
});

describe("SQLite persistence", () => {
	it("survives close/reopen with jobs, reports, AI, ownership, completedAt and kill switch", () => {
		const db = tempDb();
		cleanup.push(db.cleanup);
		const store = sqliteStore(db.path);
		const job = store.create({
			repoUrl: "https://github.com/owner/repo",
			owner: "alice",
		});
		store.update(job.id, { lifecycle: "RUNNING", report: legacyReport() });
		store.setReportV1(job.id, v1Report());
		store.setAiResult(job.id, {
			status: unavailable("no provider"),
			explanations: [],
			suggestions: [],
		});
		const done = store.update(job.id, {
			lifecycle: "DONE",
			outcome: "SUCCESS",
		});
		store.setKillSwitch(true);
		store.close();
		cleanup.pop();

		const raw = readFileSync(db.path).toString("utf8");
		expect(raw).not.toContain("sqlite-secret-value");
		expect(raw).not.toContain("sqlite-evidence-secret");

		const reopened = sqliteStore(db.path);
		expect(reopened.get(job.id).lifecycle).toBe("DONE");
		expect(reopened.get(job.id).report?.summary).toContain("[redacted]");
		expect(reopened.getReportV1(job.id)?.schemaVersion).toBe("1.2.0");
		expect(reopened.getAiResult(job.id)?.status.status).toBe("unavailable");
		expect(reopened.getJobOwner(job.id)).toBe("alice");
		expect(reopened.getCompletedAt(job.id)).toBe(done.updatedAt);
		expect(reopened.getKillSwitch()).toBe(true);
		expect(reopened.list().map((item) => item.id)).toEqual([job.id]);
	});

	it("cascades delete to reports and AI results and rejects unknown schema versions", () => {
		const db = tempDb();
		cleanup.push(db.cleanup);
		const store = sqliteStore(db.path);
		const job = store.create({ repoUrl: "https://github.com/owner/repo" });
		store.setReportV1(job.id, v1Report());
		store.setAiResult(job.id, {
			status: unavailable("not generated"),
			explanations: [],
			suggestions: [],
		});
		expect(store.deleteJob(job.id)).toBe(true);
		const inspect = new DatabaseSync(db.path);
		expect(
			(
				inspect.prepare("SELECT count(*) AS n FROM reports_v1").get() as {
					n: number;
				}
			).n,
		).toBe(0);
		expect(
			(
				inspect.prepare("SELECT count(*) AS n FROM ai_results").get() as {
					n: number;
				}
			).n,
		).toBe(0);
		inspect
			.prepare("UPDATE state SET value = ? WHERE key = 'schema_version'")
			.run("999");
		inspect.close();
		store.close();
		cleanup.pop();
		expect(() => new SqliteJobStore({ path: db.path })).toThrow(
			/unsupported persistent store schema version/,
		);
	});
});
