import { describe, expect, it } from "vitest";
import { MAX_REPORT_ISSUES } from "../../../src/engine/report/issues.js";
import { mergeRepositoryReportV1 } from "../../../src/engine/report/merge.js";
import type { Job, JobReport } from "../../../src/jobs/types.js";
import {
	auditReportEvidence,
	createEmptyReport,
	evidence,
	type ReportHeader,
	type ReportIssue,
	type RepositoryReportV1,
	unavailable,
	validateReport,
	verified,
} from "../../../src/report/schema.js";

const MB = 1024 * 1024;
const repoUrl = "https://github.com/owner/repo";

function header(): ReportHeader {
	return {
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
	};
}

function baseReport(
	overrides: Partial<RepositoryReportV1> = {},
): RepositoryReportV1 {
	return { ...createEmptyReport(header()), ...overrides };
}

function makeJob(
	reportOverrides: Partial<JobReport> = {},
	jobOverrides: Partial<Job> = {},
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
			logs: [],
			errors: [],
			...reportOverrides,
		},
		...jobOverrides,
	};
}

function runtime(
	overrides: Partial<NonNullable<JobReport["runtime"]>> = {},
): NonNullable<JobReport["runtime"]> {
	return {
		command: "npm start",
		startup: "SUCCESS",
		reason: null,
		durationMs: 100,
		logs: [],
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
		...overrides,
	};
}

function codes(issues: ReportIssue[]): string[] {
	return issues.map((issue) => issue.code);
}

describe("deriveReportIssues", () => {
	it("reports confirmed install, build and clone failures with command evidence", () => {
		const install = mergeRepositoryReportV1(
			baseReport(),
			makeJob(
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
							outcome: "FAILED",
							exitCode: 1,
						},
					],
				},
				{ outcome: "FAILED" },
			),
		) as RepositoryReportV1;
		expect(validateReport(install)).toEqual([]);
		expect(auditReportEvidence(install)).toEqual([]);
		expect(
			install.issues.map(
				(issue) => `${issue.code}:${issue.severity}:${issue.confirmed}`,
			),
		).toEqual([
			"install_failed:error:true",
			"validation_incomplete:warning:false",
		]);
		expect(install.issues[0]?.message).toContain("npm ci");
		expect(install.issues[0]?.evidence[0]).toMatchObject({
			kind: "command",
			detail: expect.stringContaining("FAILED"),
		});
		expect(install.issues[1]?.confirmed).toBe(false);

		const build = mergeRepositoryReportV1(
			baseReport(),
			makeJob(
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
							outcome: "SUCCESS",
							exitCode: 0,
						},
						{
							phase: "BUILDING",
							command: "npm run build",
							outcome: "FAILED",
							exitCode: 2,
						},
					],
				},
				{ outcome: "FAILED" },
			),
		) as RepositoryReportV1;
		expect(codes(build.issues)).toEqual([
			"build_failed",
			"validation_incomplete",
		]);
		expect(build.issues[0]?.confirmed).toBe(true);

		const clone = mergeRepositoryReportV1(
			null,
			makeJob(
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
				},
				{ outcome: "FAILED" },
			),
		) as RepositoryReportV1;
		expect(codes(clone.issues)).toEqual([
			"clone_failed",
			"validation_incomplete",
		]);
	});

	it("reports legacy setup errors as confirmed failures", () => {
		const report = mergeRepositoryReportV1(
			null,
			makeJob(
				{
					executedCommands: [],
					errors: ["sandbox provider unavailable"],
				},
				{ outcome: "FAILED" },
			),
		) as RepositoryReportV1;
		expect(report.issues[0]).toMatchObject({
			code: "setup_error",
			severity: "error",
			confirmed: true,
		});
		expect(report.issues[0]?.message).toContain("sandbox provider unavailable");
		expect(report.issues[0]?.evidence[0]).toMatchObject({
			kind: "observation",
		});
	});

	it("reports timeouts and memory limit hits as confirmed errors", () => {
		const timeout = mergeRepositoryReportV1(
			baseReport(),
			makeJob(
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
							outcome: "TIMED_OUT",
							exitCode: 124,
						},
					],
				},
				{ outcome: "TIMED_OUT" },
			),
		) as RepositoryReportV1;
		expect(codes(timeout.issues)[0]).toBe("command_timed_out");
		expect(timeout.issues[0]).toMatchObject({
			severity: "error",
			confirmed: true,
		});
		expect(timeout.issues[0]?.evidence[0]?.detail).toContain("exit 124");

		const limit = mergeRepositoryReportV1(
			baseReport(),
			makeJob(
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
							outcome: "SUCCESS",
							exitCode: 0,
						},
						{
							phase: "BUILDING",
							command: "npm run build",
							outcome: "FAILED",
							exitCode: 137,
						},
					],
					setupRam: {
						measuredPeak: {
							value: 4096,
							unit: "MB",
							kind: "measured",
							method: "cgroup_v2_memory_peak",
							caveat: "cap",
							limitHit: true,
							reliable: false,
						},
						localEstimate: {
							value: 5120,
							unit: "MB",
							kind: "estimated",
							method: "formula",
							caveat: "lower bound",
						},
						phases: [],
					},
				},
				{ outcome: "LIMIT_REACHED" },
			),
		) as RepositoryReportV1;
		expect(codes(limit.issues)[0]).toBe("command_limit_hit");
		expect(limit.issues[0]?.confirmed).toBe(true);
		expect(codes(limit.issues)).not.toContain("setup_ram_limit_hit");
	});

	it("reports repository checkout size limit as repo_size_limit, not a memory limit", () => {
		const sizeError =
			"Repository checkout exceeded the 1024 MiB limit (2048 MiB measured).";
		const limited = mergeRepositoryReportV1(
			baseReport(),
			makeJob(
				{
					executedCommands: [
						{
							phase: "CLONING",
							command: "git clone --depth 1 <repo>",
							outcome: "SUCCESS",
							exitCode: 0,
						},
					],
					errors: [sizeError],
				},
				{ outcome: "LIMIT_REACHED" },
			),
		) as RepositoryReportV1;
		expect(codes(limited.issues)).toContain("repo_size_limit");
		expect(codes(limited.issues)).not.toContain("command_limit_hit");
		expect(codes(limited.issues)).not.toContain("setup_error");
		expect(limited.issues[0]?.message).toBe(sizeError);
		expect(limited.issues[0]?.confirmed).toBe(true);
	});

	it("reports runtime startup, accessibility, non-published port and cleanup issues", () => {
		const failed = mergeRepositoryReportV1(
			baseReport(),
			makeJob(
				{
					runtime: runtime({
						startup: "FAILED",
						reason: "application process exited with code 3",
						accessibility: {
							port: null,
							status: "not_attempted",
							reason: "exited before checking",
							url: null,
						},
					}),
				},
				{ outcome: "PARTIAL" },
			),
		) as RepositoryReportV1;
		expect(failed.issues[0]).toMatchObject({
			code: "runtime_startup_failed",
			severity: "error",
			confirmed: true,
		});
		expect(failed.issues[0]?.message).toContain("exited with code 3");

		const inaccessible = mergeRepositoryReportV1(
			baseReport(),
			makeJob(
				{
					runtime: runtime({
						accessibility: {
							port: 3000,
							status: "not_accessible",
							reason:
								"listening on port 3000, but no HTTP response was received",
							url: null,
						},
					}),
				},
				{ outcome: "PARTIAL" },
			),
		) as RepositoryReportV1;
		expect(inaccessible.issues[0]).toMatchObject({
			code: "accessibility_failed",
			severity: "error",
			confirmed: true,
		});

		const unexposed = mergeRepositoryReportV1(
			baseReport(),
			makeJob(
				{
					runtime: runtime({
						accessibility: {
							port: 7000,
							status: "not_exposed",
							reason:
								"listening on port(s) 7000, which are not in the published preview port list",
							url: null,
						},
					}),
				},
				{ outcome: "PARTIAL" },
			),
		) as RepositoryReportV1;
		expect(unexposed.issues[0]).toMatchObject({
			code: "preview_port_not_published",
			severity: "warning",
			confirmed: true,
		});

		const cleanup = mergeRepositoryReportV1(
			baseReport(),
			makeJob({
				runtime: runtime({
					cleanup: {
						stopped: false,
						destroyed: true,
						reason: "runtime process did not stop after SIGTERM and SIGKILL",
					},
				}),
			}),
		) as RepositoryReportV1;
		expect(codes(cleanup.issues)).toContain("cleanup_failed");
	});

	it("reports missing support, untested requirements and incomplete validation as unconfirmed when appropriate", () => {
		const base = baseReport({
			setup: {
				steps: [
					{
						order: 1,
						title: "Set up the runtime",
						command: {
							value: null,
							status: "unavailable",
							evidence: [],
							note: "install Node.js >=24 with a version manager",
						},
						explanation: verified("package.json declares engines.node.", [
							evidence("manifest", "package.json", "engines.node"),
						]),
						required: true,
						evidence: [evidence("manifest", "package.json", "engines.node")],
					},
				],
				notes: verified([], [evidence("observation", null, "setup notes")]),
			},
			environment: {
				files: verified([".env.example"], [evidence("file", ".env.example")]),
				variables: [],
				missingRequirements: verified(
					[
						"needs a .env file: API_KEY referenced in code without an example env file",
					],
					[evidence("observation", null, "source references")],
				),
			},
			requirements: {
				...baseReport().requirements,
				externalServices: verified(
					[
						"needs PostgreSQL server (package dependency, docker-compose service)",
					],
					[evidence("manifest", "package.json", "pg")],
				),
			},
		});
		const unsupportedJob = makeJob(
			{
				repository: {
					url: repoUrl,
					defaultBranch: "main",
					commitSha: "abc1234",
					projectType: null,
				},
				detectedCommands: [],
				executedCommands: [
					{
						phase: "CLONING",
						command: "git clone --depth 1 <repo>",
						outcome: "SUCCESS",
						exitCode: 0,
					},
					{
						phase: "INSTALLING",
						command: "(not supported for this project)",
						outcome: "NOT_SUPPORTED",
						exitCode: null,
					},
					{
						phase: "BUILDING",
						command: "(not supported for this project)",
						outcome: "NOT_SUPPORTED",
						exitCode: null,
					},
					{
						phase: "RUNNING",
						command: "(not supported for this project)",
						outcome: "NOT_SUPPORTED",
						exitCode: null,
					},
				],
				logs: [
					"detection: Python project detected (setup.py); automatic setup supports requirements.txt and pyproject.toml only",
				],
			},
			{ outcome: "PARTIAL" },
		);
		const report = mergeRepositoryReportV1(
			base,
			unsupportedJob,
		) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report as RepositoryReportV1)).toEqual([]);

		const missing = report.issues.find(
			(issue) => issue.code === "missing_configuration",
		);
		expect(missing).toMatchObject({ severity: "warning", confirmed: false });
		expect(missing?.message).toContain("API_KEY");
		expect(missing?.evidence.length).toBeGreaterThan(0);

		const external = report.issues.find(
			(issue) => issue.code === "external_service_required",
		);
		expect(external).toMatchObject({ severity: "warning", confirmed: false });
		expect(external?.message).toContain("PostgreSQL");

		const manual = report.issues.find(
			(issue) => issue.code === "manual_setup_required",
		);
		expect(manual).toMatchObject({ severity: "warning", confirmed: false });
		expect(manual?.message).toContain("Node.js >=24");

		const unsupported = report.issues.find(
			(issue) => issue.code === "unsupported_ecosystem",
		);
		expect(unsupported).toMatchObject({
			severity: "warning",
			confirmed: false,
		});
		expect(unsupported?.message).toContain("setup.py");

		const incomplete = report.issues.find(
			(issue) => issue.code === "validation_incomplete",
		);
		expect(incomplete).toMatchObject({ severity: "warning", confirmed: false });
		expect(incomplete?.evidence[0]?.kind).toBe("observation");
		expect(codes(report.issues)).not.toContain("install_not_supported");
	});

	it("reports a complete static-style run with only observed skipped-stage warnings", () => {
		const report = mergeRepositoryReportV1(
			baseReport(),
			makeJob(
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
							command: "(static site: no install step)",
							outcome: "SKIPPED",
							exitCode: null,
						},
						{
							phase: "BUILDING",
							command: "(static site: no build step)",
							outcome: "SKIPPED",
							exitCode: null,
						},
						{
							phase: "RUNNING",
							command: "node /opt/static-server.mjs /workspace 3000",
							outcome: "SUCCESS",
							exitCode: null,
						},
					],
					runtime: runtime(),
					preview: {
						url: "http://127.0.0.1:3000",
						expiresAt: "2026-12-23T01:25:00.000Z",
					},
				},
				{ outcome: "SUCCESS" },
			),
		) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report as RepositoryReportV1)).toEqual([]);
		expect(report.completeness).toBe("complete");
		expect(report.issues.map((issue) => issue.code)).toEqual([
			"install_not_attempted",
			"build_not_attempted",
		]);
		expect(report.issues.every((issue) => issue.confirmed)).toBe(true);
		expect(report.issues.every((issue) => issue.evidence.length > 0)).toBe(
			true,
		);
	});

	it("bounds the issue list and records truncation", () => {
		const missing = Array.from(
			{ length: 60 },
			(_, index) => `missing var ${index}`,
		);
		const base = baseReport({
			environment: {
				files: unavailable("none"),
				variables: [],
				missingRequirements: verified(missing, [
					evidence("observation", null, "generated fixture"),
				]),
			},
		});
		const report = mergeRepositoryReportV1(
			base,
			makeJob(),
		) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report as RepositoryReportV1)).toEqual([]);
		expect(report.issues).toHaveLength(MAX_REPORT_ISSUES);
		expect(report.issues.at(-1)?.code).toBe("issues_truncated");
		expect(report.issues.at(-1)?.message).toContain("additional issues");
	});
});
