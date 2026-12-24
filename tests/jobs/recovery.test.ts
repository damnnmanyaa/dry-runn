import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { reconcilePersistedJobs } from "../../src/jobs/recovery.js";
import { SqliteJobStore } from "../../src/jobs/sqlite-store.js";
import { InMemoryJobStore, type JobStore } from "../../src/jobs/store.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const fn of cleanup.splice(0).reverse()) fn();
});

function legacyReport(overrides: Record<string, unknown> = {}) {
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
		summary: "Setup completed.",
		logs: ["normal log"],
		errors: [],
		...overrides,
	};
}

function stores(): [string, () => JobStore][] {
	return [
		["memory", () => new InMemoryJobStore()],
		[
			"sqlite",
			() => {
				const dir = mkdtempSync(join(tmpdir(), "dry-runn-recovery-"));
				cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
				const store = new SqliteJobStore({ path: join(dir, "jobs.sqlite") });
				cleanup.push(() => store.close());
				return store;
			},
		],
	];
}

describe.each(stores())("startup reconciliation (%s)", (_name, makeStore) => {
	it("marks interrupted active jobs failed and preserves partial report state", () => {
		const store = makeStore();
		const job = store.create({
			repoUrl: "https://github.com/owner/repo",
			owner: "alice",
		});
		store.update(job.id, {
			lifecycle: "INSTALLING",
			report: legacyReport({
				runtime: {
					command: "npm start",
					startup: "NOT_SUPPORTED",
					reason: "not attempted",
					durationMs: null,
					logs: [],
				},
				preview: { url: "http://127.0.0.1:3000", expiresAt: null },
				executedCommands: [
					{
						phase: "INSTALLING",
						command: "npm ci",
						outcome: "FAILED",
						exitCode: 1,
					},
				],
			}),
		});
		const result = reconcilePersistedJobs(store);
		expect(result.interrupted).toBe(1);
		expect(result.expiredPreviews).toBe(0);
		const recovered = store.get(job.id);
		expect(recovered.lifecycle).toBe("DONE");
		expect(recovered.outcome).toBe("FAILED");
		expect(recovered.report?.preview).toBeNull();
		expect(recovered.report?.summary).toContain(
			"interrupted by a server restart",
		);
		expect(recovered.report?.errors.at(-1)).toContain("during INSTALLING");
		expect(recovered.report?.runtime?.cleanup).toEqual({
			stopped: false,
			destroyed: true,
			reason: "sandbox cleanup ran during server startup",
		});
		expect(recovered.report?.executedCommands).toHaveLength(1);
		expect(recovered.report?.logs.join("\n")).toContain("restart recovery:");
		expect(recovered.report?.logs.join("\n")).toContain("restart cleanup:");
		expect(store.getCompletedAt(job.id)).toBe(recovered.updatedAt);
		expect(store.getJobOwner(job.id)).toBe("alice");
	});

	it("marks interrupted QUEUED jobs failed and creates an explicit failed report", () => {
		const store = makeStore();
		const job = store.create({ repoUrl: "https://github.com/owner/repo" });
		expect(job.lifecycle).toBe("QUEUED");
		expect(reconcilePersistedJobs(store).interrupted).toBe(1);
		const recovered = store.get(job.id);
		expect(recovered.lifecycle).toBe("DONE");
		expect(recovered.outcome).toBe("FAILED");
		expect(recovered.report).toMatchObject({
			repository: { url: "https://github.com/owner/repo", projectType: null },
			preview: null,
			runtime: null,
			executedCommands: [],
		});
		expect(recovered.report?.summary).toContain(
			"interrupted by a server restart",
		);
		expect(recovered.report?.logs.join("\n")).toContain("restart cleanup:");
	});

	it("expires persisted live previews and records cleanup without stale preview claims", () => {
		const store = makeStore();
		const future = store.create({ repoUrl: "https://github.com/owner/repo" });
		const past = store.create({ repoUrl: "https://github.com/owner/repo" });
		const keep = store.create({ repoUrl: "https://github.com/owner/repo" });
		for (const id of [future.id, past.id, keep.id]) {
			store.update(id, {
				lifecycle: "RUNNING",
				report: legacyReport({
					runtime: {
						command: "npm start",
						startup: "SUCCESS",
						reason: null,
						durationMs: 10,
						logs: ["runtime log line"],
					},
				}),
			});
		}
		const futureIso = "2026-12-03T01:00:00.000Z";
		const pastIso = "2026-12-02T23:00:00.000Z";
		store.update(future.id, {
			lifecycle: "DONE",
			outcome: "SUCCESS",
			report: legacyReport({
				runtime: {
					command: "npm start",
					startup: "SUCCESS",
					reason: null,
					durationMs: 10,
					logs: ["runtime log line"],
				},
				preview: { url: "http://127.0.0.1:3000", expiresAt: futureIso },
				summary: "Preview available at http://127.0.0.1:3000.",
			}),
		});
		store.update(past.id, {
			lifecycle: "DONE",
			outcome: "SUCCESS",
			report: legacyReport({
				runtime: {
					command: "npm start",
					startup: "SUCCESS",
					reason: null,
					durationMs: 10,
					logs: ["runtime log line"],
				},
				preview: { url: "http://127.0.0.1:3000", expiresAt: pastIso },
				summary: "Preview available at http://127.0.0.1:3000.",
			}),
		});
		store.update(keep.id, {
			lifecycle: "DONE",
			outcome: "SUCCESS",
			report: legacyReport({ summary: "Setup completed." }),
		});
		const now = Date.parse("2026-12-03T00:30:00.000Z");
		const result = reconcilePersistedJobs(store, { now: () => now });
		expect(result.expiredPreviews).toBe(2);
		for (const id of [future.id, past.id]) {
			const recovered = store.get(id);
			expect(recovered.lifecycle).toBe("EXPIRED");
			expect(recovered.report?.preview).toBeNull();
			expect(recovered.report?.runtime?.cleanup).toEqual({
				stopped: false,
				destroyed: true,
				reason: expect.stringContaining("startup"),
			});
			expect(recovered.report?.runtime?.logs).toEqual(["runtime log line"]);
			expect(recovered.report?.logs.join("\n")).toContain(
				"restart preview cleanup:",
			);
			expect(recovered.report?.summary).toContain("Preview available");
		}
		expect(store.get(future.id).report?.runtime?.cleanup?.reason).toContain(
			"server restarted",
		);
		expect(store.get(past.id).report?.runtime?.cleanup?.reason).toContain(
			"preview expired while the server was offline",
		);
		expect(store.get(keep.id).lifecycle).toBe("DONE");
		expect(store.get(keep.id).report?.preview).toBeNull();
	});

	it("purges retained terminal jobs during reconciliation", () => {
		let now = Date.parse("2026-12-01T00:00:00.000Z");
		const store =
			_name === "memory"
				? new InMemoryJobStore({ clock: () => now })
				: (() => {
						const dir = mkdtempSync(join(tmpdir(), "dry-runn-recovery-purge-"));
						cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
						const sqlite = new SqliteJobStore({
							path: join(dir, "jobs.sqlite"),
							clock: () => now,
						});
						cleanup.push(() => sqlite.close());
						return sqlite;
					})();
		const job = store.create({ repoUrl: "https://github.com/owner/repo" });
		store.update(job.id, { report: legacyReport() });
		store.update(job.id, { lifecycle: "DONE", outcome: "SUCCESS" });
		const completedAt = store.getCompletedAt(job.id) as string;
		now = Date.parse(completedAt) + 3 * 24 * 60 * 60 * 1000;
		const result = reconcilePersistedJobs(store, { now: () => now });
		expect(result.purged).toBe(1);
		expect(() => store.get(job.id)).toThrow();
	});
});
