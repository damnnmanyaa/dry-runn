import { describe, expect, it } from "vitest";
import { mergeRepositoryReportV1 } from "../../../src/engine/report/merge.js";
import type { JobOutcome } from "../../../src/jobs/lifecycle.js";
import type { Job, JobReport } from "../../../src/jobs/types.js";
import {
	auditReportEvidence,
	createEmptyReport,
	type RepositoryReportV1,
	unavailable,
	validateReport,
} from "../../../src/report/schema.js";

const MB = 1024 * 1024;
const repoUrl = "https://github.com/owner/repo";

function baseReport(
	lifecycle: "DONE" | "EXPIRED" = "DONE",
): RepositoryReportV1 {
	const report = createEmptyReport({
		repository: {
			owner: "owner",
			name: "repo",
			url: repoUrl,
			defaultBranch: "main",
			commitSha: "abc1234",
		},
		analyzedAt: "2026-12-23T00:00:00.000Z",
		overall: unavailable("not evaluated"),
		installation: unavailable("not evaluated"),
		build: unavailable("not evaluated"),
		runtime: unavailable("not evaluated"),
	});
	return {
		...report,
		header: { ...report.header, analyzedAt: "2026-12-23T00:00:00.000Z" },
	};
}

function makeJob(
	overrides: Partial<Job> = {},
	reportOverrides: Partial<JobReport> = {},
): Job {
	const now = "2026-12-23T01:00:00.000Z";
	return {
		id: "job-1",
		repoUrl,
		lifecycle: "DONE",
		outcome: "SUCCESS",
		createdAt: now,
		updatedAt: now,
		expiresAt: null,
		report: {
			repository: {
				url: repoUrl,
				defaultBranch: "main",
				commitSha: "abc1234",
				projectType: "node",
			},
			description: null,
			detectedCommands: ["npm ci", "npm run build", "npm start"],
			executedCommands: [
				{
					phase: "CLONING",
					command: "git clone --depth 1 <repo>",
					outcome: "SUCCESS",
					exitCode: 0,
				},
				{
					phase: "INSTALLING",
					command: "npm ci",
					outcome: "SUCCESS",
					exitCode: 0,
				},
				{
					phase: "BUILDING",
					command: "npm run build",
					outcome: "SUCCESS",
					exitCode: 0,
				},
				{
					phase: "RUNNING",
					command: "npm start",
					outcome: "SUCCESS",
					exitCode: null,
				},
			],
			setupRam: null,
			runtime: null,
			runtimeRam: null,
			preview: null,
			summary: "done",
			logs: ["setup log"],
			errors: [],
			...reportOverrides,
		},
		...overrides,
	};
}

describe("mergeRepositoryReportV1", () => {
	it("maps every job outcome to the v1 overall status", () => {
		const expected: [JobOutcome, string][] = [
			["SUCCESS", "success"],
			["PARTIAL", "partial"],
			["FAILED", "failed"],
			["TIMED_OUT", "failed"],
			["LIMIT_REACHED", "failed"],
		];
		for (const [outcome, overall] of expected) {
			const report = mergeRepositoryReportV1(
				baseReport(),
				makeJob({ outcome }),
			);
			expect(report?.header.overall).toMatchObject({
				status: "verified",
				value: overall,
			});
			expect(validateReport(report as RepositoryReportV1)).toEqual([]);
			expect(auditReportEvidence(report as RepositoryReportV1)).toEqual([]);
		}
	});

	it("maps all command outcomes, runtime observations, resources and preview", () => {
		const base = baseReport();
		const job = makeJob(
			{},
			{
				executedCommands: [
					{
						phase: "CLONING",
						command: "git clone --depth 1 <repo>",
						outcome: "SUCCESS",
						exitCode: 0,
					},
					{
						phase: "INSTALLING",
						command: "npm ci",
						outcome: "SKIPPED",
						exitCode: null,
					},
					{
						phase: "BUILDING",
						command: "npm run build",
						outcome: "FAILED",
						exitCode: 2,
					},
					{
						phase: "RUNNING",
						command: "(no start or dev script detected)",
						outcome: "NOT_SUPPORTED",
						exitCode: null,
					},
				],
				setupRam: {
					measuredPeak: {
						value: 200,
						unit: "MB",
						kind: "measured",
						method: "cgroup_v2_memory_peak",
						caveat: "peak",
						limitHit: false,
						reliable: true,
					},
					localEstimate: {
						value: 762,
						unit: "MB",
						kind: "estimated",
						method: "1.25x + 512",
						caveat: "uncalibrated",
						limitHit: false,
					},
					phases: [
						{
							phase: "INSTALLING",
							value: 120,
							unit: "MB",
							kind: "measured",
							method: "sampling_1s",
							caveat: "phase",
							limitHit: false,
							reliable: true,
						},
					],
				},
				runtime: {
					command: "npm start",
					startup: "SUCCESS",
					reason: null,
					durationMs: 250,
					logs: ["runtime log"],
					accessibility: {
						port: 3000,
						status: "accessible",
						reason: null,
						url: "http://127.0.0.1:3000",
					},
					ram: {
						value: 80,
						unit: "MB",
						kind: "measured",
						method: "sampling_1s",
						caveat: "runtime peak",
						limitHit: false,
						reliable: true,
					},
					cpu: {
						value: 1.5,
						unit: "%",
						kind: "measured",
						method: "sampling_1s",
						caveat: "cpu",
					},
				},
				preview: {
					url: "http://127.0.0.1:3000",
					expiresAt: "2026-12-23T01:25:00.000Z",
				},
			},
		);
		const report = mergeRepositoryReportV1(base, job) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report as RepositoryReportV1)).toEqual([]);
		expect(report.header.installation.value).toBe("skipped");
		expect(report.header.build.value).toBe("failed");
		expect(report.header.runtime.value).toBe("success");
		expect(
			report.execution.steps.map((step) => [
				step.phase,
				step.status,
				step.exitCode,
			]),
		).toEqual([
			["CLONING", "success", 0],
			["INSTALLING", "skipped", null],
			["BUILDING", "failed", 2],
			["RUNNING", "not_supported", null],
		]);
		expect(report.execution.startup).toMatchObject({
			status: "verified",
			value: "success",
		});
		expect(report.execution.accessibility).toMatchObject({
			status: "verified",
			value: true,
		});
		expect(report.execution.durationMs).toMatchObject({
			status: "verified",
			value: 250,
		});
		expect(report.execution.logs.lines).toEqual(["setup log", "runtime log"]);
		expect(report.requirements.setupRam.measuredPeak).toMatchObject({
			value: 200,
			kind: "measured",
			limitHit: false,
			reliable: true,
		});
		expect(report.requirements.setupRam.localEstimate.kind).toBe("estimated");
		expect(report.requirements.setupRam.phases?.[0]?.phase).toBe("installing");
		expect(report.requirements.runtimeRam).toMatchObject({
			value: 80,
			kind: "measured",
		});
		expect(report.requirements.runtimeCpu).toMatchObject({
			value: 1.5,
			unit: "%",
		});
		expect(report.requirements.disk.kind).toBe("unavailable");
		expect(report.preview).toMatchObject({
			status: "verified",
			value: {
				url: "http://127.0.0.1:3000",
				expiresAt: "2026-12-23T01:25:00.000Z",
			},
		});
		expect(report.completeness).toBe("partial");
	});

	it("maps accessibility failures distinctly and keeps setup/runtime incomplete", () => {
		const make = (status: "not_accessible" | "not_exposed" | "not_attempted") =>
			mergeRepositoryReportV1(
				baseReport(),
				makeJob(
					{ outcome: "PARTIAL" },
					{
						runtime: {
							command: "npm start",
							startup: status === "not_attempted" ? "TIMED_OUT" : "SUCCESS",
							reason:
								status === "not_attempted"
									? "application did not become ready within 20 ms"
									: null,
							durationMs: 20,
							logs: [],
							accessibility: {
								port: status === "not_attempted" ? null : 3000,
								status,
								reason: `${status} reason`,
								url: null,
							},
							ram: {
								value: null,
								unit: "",
								kind: "unavailable",
								method: "",
								caveat: "not measured",
							},
							cpu: {
								value: null,
								unit: "",
								kind: "unavailable",
								method: "",
								caveat: "not measured",
							},
						},
					},
				),
			) as RepositoryReportV1;
		const notAccessible = make("not_accessible");
		expect(notAccessible.execution.accessibility).toMatchObject({
			status: "verified",
			value: false,
			note: "not_accessible reason",
		});
		const notExposed = make("not_exposed");
		expect(notExposed.execution.accessibility).toMatchObject({
			status: "inferred",
			value: false,
			note: "not_exposed reason",
		});
		const notAttempted = make("not_attempted");
		expect(notAttempted.execution.accessibility).toMatchObject({
			status: "unavailable",
			value: null,
		});
		expect(notAttempted.preview).toMatchObject({
			status: "unavailable",
			value: null,
		});
	});

	it("bounds combined setup and runtime logs", () => {
		const setupLogs = Array.from(
			{ length: 200 },
			(_, index) => `setup-${index}`,
		);
		const runtimeLogs = Array.from(
			{ length: 40 },
			(_, index) => `runtime-${index}-${"x".repeat(600)}`,
		);
		const report = mergeRepositoryReportV1(
			baseReport(),
			makeJob(
				{},
				{
					logs: setupLogs,
					runtime: {
						command: "npm start",
						startup: "SUCCESS",
						reason: null,
						durationMs: 10,
						logs: runtimeLogs,
						accessibility: {
							port: 3000,
							status: "accessible",
							reason: null,
							url: "http://127.0.0.1:3000",
						},
						ram: {
							value: 50,
							unit: "MB",
							kind: "measured",
							method: "sampling_1s",
							caveat: "ram",
						},
						cpu: {
							value: 0,
							unit: "%",
							kind: "measured",
							method: "sampling_1s",
							caveat: "cpu",
						},
					},
					preview: { url: "http://127.0.0.1:3000", expiresAt: null },
				},
			),
		) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report as RepositoryReportV1)).toEqual([]);
		expect(report.execution.logs.lines).toHaveLength(200);
		expect(report.execution.logs.omittedLineCount).toBe(40);
		expect(report.execution.logs.truncated).toBe(true);
		expect(report.execution.logs.lines.at(-1)).toContain("runtime-39-");
		expect(
			report.execution.logs.lines.every((line) => line.length <= 2000),
		).toBe(true);
	});

	it("keeps the expired report valid with preview unavailable", () => {
		const report = mergeRepositoryReportV1(
			baseReport(),
			makeJob(
				{ lifecycle: "EXPIRED" },
				{
					preview: null,
					logs: [
						"setup log",
						"preview expired cleanup: runtime stopped, sandbox destroyed",
					],
					runtime: {
						command: "npm start",
						startup: "SUCCESS",
						reason: null,
						durationMs: 10,
						logs: ["runtime log"],
						accessibility: {
							port: 3000,
							status: "accessible",
							reason: null,
							url: "http://127.0.0.1:3000",
						},
						ram: {
							value: 50,
							unit: "MB",
							kind: "measured",
							method: "sampling_1s",
							caveat: "ram",
						},
						cpu: {
							value: 0,
							unit: "%",
							kind: "measured",
							method: "sampling_1s",
							caveat: "cpu",
						},
						cleanup: { stopped: true, destroyed: true, reason: null },
					},
				},
			),
		) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report as RepositoryReportV1)).toEqual([]);
		expect(report.header.overall.value).toBe("success");
		expect(report.preview).toMatchObject({
			status: "unavailable",
			value: null,
		});
		expect(report.preview.note).toContain("preview expired");
		expect(
			report.execution.logs.lines.some((line) =>
				line.includes("preview expired cleanup"),
			),
		).toBe(true);
	});

	it("builds a valid failed report without a deterministic base", () => {
		const report = mergeRepositoryReportV1(
			null,
			makeJob(
				{ outcome: "FAILED" },
				{
					repository: {
						url: repoUrl,
						defaultBranch: "unknown",
						commitSha: "unknown",
						projectType: null,
					},
					executedCommands: [
						{
							phase: "CLONING",
							command: "git clone --depth 1 <repo>",
							outcome: "FAILED",
							exitCode: 128,
						},
					],
					detectedCommands: [],
					summary: "Cloning failed",
				},
			),
		) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report as RepositoryReportV1)).toEqual([]);
		expect(report.completeness).toBe("partial");
		expect(report.header.repository).toMatchObject({
			owner: "owner",
			name: "repo",
			defaultBranch: "unknown",
			commitSha: "unknown",
		});
		expect(report.header.overall.value).toBe("failed");
		expect(report.execution.steps).toEqual([
			{
				phase: "CLONING",
				command: "git clone --depth 1 <repo>",
				status: "failed",
				exitCode: 128,
				durationMs: null,
				evidence: [
					{
						kind: "command",
						path: null,
						detail: "git clone --depth 1 <repo> (FAILED, exit 128)",
					},
				],
			},
		]);
		expect(report.overview.purpose.status).toBe("unavailable");
	});
});
