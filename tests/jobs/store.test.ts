import { describe, expect, it } from "vitest";
import {
	InMemoryJobStore,
	JobNotFoundError,
	MAX_LOG_LINES,
} from "../../src/jobs/store.js";

const url = "https://github.com/owner/repo";

describe("InMemoryJobStore", () => {
	it("creates a job in QUEUED with no outcome", () => {
		const job = new InMemoryJobStore().create({ repoUrl: url });
		expect(job.lifecycle).toBe("QUEUED");
		expect(job.outcome).toBeNull();
		expect(job.report).toBeNull();
		expect(job.repoUrl).toBe(url);
		expect(job.createdAt).toBe(job.updatedAt);
	});

	it("gives each job a different id that is not a short guessable value", () => {
		const store = new InMemoryJobStore();
		const a = store.create({ repoUrl: url });
		const b = store.create({ repoUrl: url });
		expect(a.id).not.toBe(b.id);
		expect(a.id.length).toBeGreaterThanOrEqual(32);
	});

	it("returns copies so callers cannot mutate stored jobs", () => {
		const store = new InMemoryJobStore();
		const job = store.create({ repoUrl: url });
		job.lifecycle = "DONE";
		expect(store.get(job.id).lifecycle).toBe("QUEUED");
	});

	it("updates lifecycle and outcome and bumps updatedAt", () => {
		const store = new InMemoryJobStore();
		const job = store.create({ repoUrl: url });
		const updated = store.update(job.id, {
			lifecycle: "DONE",
			outcome: "SUCCESS",
		});
		expect(updated.lifecycle).toBe("DONE");
		expect(updated.outcome).toBe("SUCCESS");
		expect(updated.updatedAt >= job.updatedAt).toBe(true);
	});

	it("throws JobNotFoundError for an unknown id", () => {
		const store = new InMemoryJobStore();
		expect(() => store.get("missing")).toThrow(JobNotFoundError);
		expect(() => store.update("missing", { lifecycle: "DONE" })).toThrow(
			JobNotFoundError,
		);
	});

	it("keeps logs bounded", () => {
		const store = new InMemoryJobStore();
		const job = store.create({ repoUrl: url });
		store.update(job.id, {
			report: {
				repository: {
					url,
					defaultBranch: "main",
					commitSha: "abc",
					projectType: null,
				},
				description: null,
				detectedCommands: [],
				executedCommands: [],
				setupRam: null,
				runtime: null,
				runtimeRam: null,
				preview: null,
				summary: "",
				logs: [],
				errors: [],
			},
		});
		for (let i = 0; i < MAX_LOG_LINES + 50; i += 1)
			store.appendLog(job.id, `line ${i}`);
		const logs = store.get(job.id).report?.logs ?? [];
		expect(logs).toHaveLength(MAX_LOG_LINES);
		expect(logs[0]).toBe("line 50");
		expect(logs.at(-1)).toBe(`line ${MAX_LOG_LINES + 49}`);
	});
});
