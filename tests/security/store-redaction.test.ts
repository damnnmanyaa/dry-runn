import { describe, expect, it } from "vitest";
import { boundedLogTail } from "../../src/jobs/logs.js";
import { InMemoryJobStore } from "../../src/jobs/store.js";
import type { AiJobResult, JobReport } from "../../src/jobs/types.js";
import {
	auditReportEvidence,
	createEmptyReport,
	evidence,
	type ReportHeader,
	type RepositoryReportV1,
	validateReport,
	verified,
} from "../../src/report/schema.js";

const url = "https://github.com/owner/repo";

function legacyReport(): JobReport {
	return {
		repository: {
			url: "https://user:pass@github.com/owner/repo",
			defaultBranch: "main",
			commitSha: "abc",
			projectType: "node",
		},
		description: null,
		detectedCommands: ["npm ci --token=detected-secret"],
		executedCommands: [
			{
				phase: "INSTALLING",
				command: "npm ci --password=command-secret",
				outcome: "SUCCESS",
				exitCode: 0,
			},
		],
		setupRam: null,
		runtime: {
			command: "npm start",
			startup: "SUCCESS",
			reason: "token=runtime-reason-secret",
			durationMs: 10,
			logs: [
				"Authorization: Bearer runtime-log-secret",
				"OPENAI_API_KEY=sk-runtime-key-1234567890",
			],
			accessibility: {
				port: 3000,
				status: "accessible",
				reason: "password=access-reason-secret",
				url: "http://127.0.0.1:3000",
			},
			ram: null,
			cpu: null,
			cleanup: null,
		},
		runtimeRam: null,
		preview: null,
		summary: "setup failed: password=summary-secret",
		logs: ["token=log-secret", "normal log line"],
		errors: ["Bearer error-secret"],
	};
}

function reportV1WithSecrets(): RepositoryReportV1 {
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
			evidence("observation", null, "overall outcome SUCCESS"),
		]),
		installation: verified("success", [evidence("command", null, "npm ci")]),
		build: verified("success", [evidence("command", null, "npm run build")]),
		runtime: verified("success", [
			evidence("observation", null, "runtime ready"),
		]),
	};
	const base = createEmptyReport(header);
	return {
		...base,
		overview: {
			...base.overview,
			purpose: verified("Deploy with token=purpose-secret", [
				evidence("documentation", "README.md", "API_KEY=evidence-secret"),
			]),
		},
		aiExplanations: [
			{
				section: "overview",
				text: "Use password=ai-text-secret to start.",
				evidence: [
					evidence("documentation", "README.md", "token=ai-evidence-secret"),
				],
				label: "ai_explanation",
			},
		],
		developerNotes: [
			{
				text: "Inspect secret=note-secret",
				kind: "fact",
				evidence: [evidence("file", "README.md", null)],
			},
		],
	};
}

describe("store and log redaction", () => {
	it("redacts bounded log tails before truncation", () => {
		const line = `${"x".repeat(480)} token=tail-secret-value`;
		const [redacted] = boundedLogTail(line);
		expect(redacted).not.toContain("tail-secret-value");
		expect(redacted).not.toContain("tail-se");
		expect(redacted).toContain("[redacted]");
		expect(redacted?.length).toBeLessThanOrEqual(500);
		expect(boundedLogTail("normal build output\nnpm ci ok\n")).toEqual([
			"normal build output",
			"npm ci ok",
		]);
	});

	it("redacts repoUrl and appended log lines in the job store", () => {
		const store = new InMemoryJobStore();
		const job = store.create({
			repoUrl: "https://user:pass@github.com/owner/repo",
		});
		expect(job.repoUrl).toBe("https://[redacted]@github.com/owner/repo");
		expect(JSON.stringify(job)).not.toContain("pass");

		store.update(job.id, { report: legacyReport() });
		store.appendLog(job.id, "Bearer appended-secret");
		store.appendLog(job.id, "normal appended line");
		const stored = store.get(job.id).report as JobReport;
		const json = JSON.stringify(stored);
		for (const secret of [
			"user:pass",
			"detected-secret",
			"command-secret",
			"runtime-reason-secret",
			"runtime-log-secret",
			"sk-runtime-key-1234567890",
			"access-reason-secret",
			"summary-secret",
			"log-secret",
			"error-secret",
			"appended-secret",
		]) {
			expect(json, secret).not.toContain(secret);
		}
		expect(json).toContain("[redacted]");
		expect(stored.logs).toContain("normal log line");
		expect(stored.logs).toContain("normal appended line");
	});

	it("redacts stored v1 report and AI result fields while keeping a valid report", () => {
		const store = new InMemoryJobStore();
		const job = store.create({ repoUrl: url });
		store.setReportV1(job.id, reportV1WithSecrets());
		const stored = store.getReportV1(job.id) as RepositoryReportV1;
		const json = JSON.stringify(stored);
		for (const secret of [
			"purpose-secret",
			"evidence-secret",
			"ai-text-secret",
			"ai-evidence-secret",
			"note-secret",
		]) {
			expect(json, secret).not.toContain(secret);
		}
		expect(json).toContain("[redacted]");
		expect(validateReport(stored)).toEqual([]);
		expect(auditReportEvidence(stored)).toEqual([]);

		const ai: AiJobResult = {
			status: verified("available", [
				evidence("observation", null, "AI token=ai-status-secret"),
			]),
			explanations: [
				{
					section: "overview",
					text: "password=stored-ai-secret",
					evidence: [
						evidence("documentation", "README.md", "token=stored-ev-secret"),
					],
					label: "ai_explanation",
				},
			],
			suggestions: [
				{
					text: "Set API_KEY=stored-suggestion-secret",
					kind: "suggestion",
					evidence: [evidence("file", "README.md", null)],
				},
			],
		};
		store.setAiResult(job.id, ai);
		const storedAiJson = JSON.stringify(store.getAiResult(job.id));
		for (const secret of [
			"ai-status-secret",
			"stored-ai-secret",
			"stored-ev-secret",
			"stored-suggestion-secret",
		]) {
			expect(storedAiJson, secret).not.toContain(secret);
		}
	});
});
