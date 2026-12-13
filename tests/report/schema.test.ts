import { describe, expect, it } from "vitest";
import {
	createEmptyReport,
	estimated,
	evidence,
	inferred,
	REPORT_LIMITS,
	REPORT_SCHEMA_VERSION,
	type ReportHeader,
	type RepositoryReportV1,
	unavailable,
	validateReport,
	verified,
} from "../../src/report/schema.js";

const header: ReportHeader = {
	repository: {
		owner: "owner",
		name: "repo",
		url: "https://github.com/owner/repo",
		defaultBranch: "main",
		commitSha: "abc1234",
	},
	analyzedAt: "2026-12-10T00:00:00.000Z",
	overall: verified("success"),
	installation: verified("success"),
	build: verified("success"),
	runtime: verified("success"),
};

function completeReport(): RepositoryReportV1 {
	const report = createEmptyReport(header);
	return {
		...report,
		completeness: "complete",
		overview: {
			purpose: verified("A small library.", [
				evidence("documentation", "README.md"),
			]),
			primaryFunctionality: verified(["expose a function"]),
			audience: inferred(["Node developers"]),
			components: estimated(["one module"]),
		},
		stack: {
			categories: {
				...report.stack.categories,
				language: [
					{
						name: "TypeScript",
						version: verified("5.9.0", [
							evidence(
								"manifest",
								"package.json",
								"devDependencies.typescript",
							),
						]),
						purpose: verified("source language"),
						evidence: [evidence("file", "tsconfig.json")],
					},
				],
			},
		},
		architecture: {
			...report.architecture,
			tree: verified({
				name: "repo",
				path: ".",
				type: "directory",
				children: [],
			}),
			entryPoints: verified(["src/index.ts"]),
		},
		requirements: {
			...report.requirements,
			setupRam: {
				measuredPeak: {
					value: 210,
					unit: "MB",
					kind: "measured",
					method: "cgroup peak",
					caveat: "sandbox only",
				},
				localEstimate: {
					value: 775,
					unit: "MB",
					kind: "estimated",
					method: "peak x 1.25 + 512 MB",
					caveat: "uncalibrated",
				},
			},
			runtimeRam: {
				value: 65,
				unit: "MB",
				kind: "measured",
				method: "cgroup peak",
				caveat: "after startup",
			},
		},
		setup: {
			steps: [
				{
					order: 1,
					title: "Install dependencies",
					command: verified("npm ci"),
					explanation: verified("Installs from the lockfile."),
					required: true,
					evidence: [evidence("manifest", "package-lock.json")],
				},
			],
			notes: verified([]),
		},
		environment: {
			files: verified([".env.example"]),
			variables: [
				{
					name: "PORT",
					required: verified(true),
					purpose: inferred("listening port"),
					evidence: [evidence("file", ".env.example")],
				},
			],
			missingRequirements: verified([]),
		},
		contribution: {
			files: [
				{
					path: "LICENSE",
					present: verified(true),
					purpose: verified("licence text"),
				},
			],
			guidance: verified(["run tests before opening a PR"]),
		},
		execution: {
			steps: [
				{
					phase: "INSTALLING",
					command: "npm ci",
					status: "success",
					exitCode: 0,
					durationMs: 1200,
				},
				{
					phase: "BUILDING",
					command: "npm run build",
					status: "success",
					exitCode: 0,
					durationMs: 800,
				},
			],
			startup: verified("success"),
			accessibility: verified(true),
			durationMs: verified(2300),
			logs: {
				lines: ["added 12 packages", "built ok"],
				truncated: false,
				omittedLineCount: 0,
			},
		},
		issues: [
			{
				code: "MISSING_ENV",
				severity: "warning",
				confirmed: true,
				message: "PORT is documented but has no default.",
				evidence: [evidence("file", ".env.example")],
			},
		],
		developerNotes: [
			{
				text: "Start with src/index.ts.",
				kind: "fact",
				evidence: [evidence("file", "src/index.ts")],
			},
			{
				text: "Consider adding a build script.",
				kind: "suggestion",
				evidence: [],
			},
		],
		aiExplanations: [
			{
				section: "overview",
				text: "A small library that exposes one function.",
				evidence: [evidence("documentation", "README.md")],
				label: "ai_explanation",
			},
		],
		preview: verified({
			url: "http://127.0.0.1:3000",
			expiresAt: "2026-12-10T00:25:00.000Z",
		}),
	};
}

describe("report schema", () => {
	it("exposes a version", () => {
		expect(REPORT_SCHEMA_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
		expect(createEmptyReport(header).schemaVersion).toBe(REPORT_SCHEMA_VERSION);
	});

	it("accepts a complete report", () => {
		const report = completeReport();
		expect(report.completeness).toBe("complete");
		expect(validateReport(report)).toEqual([]);
	});

	it("accepts a partial report with unavailable fields", () => {
		const report = createEmptyReport(header);
		expect(report.completeness).toBe("partial");
		expect(report.overview.purpose.status).toBe("unavailable");
		expect(report.overview.purpose.value).toBeNull();
		expect(report.execution.logs.lines).toEqual([]);
		expect(validateReport(report)).toEqual([]);
	});

	it("accepts a failed report with confirmed issues", () => {
		const report: RepositoryReportV1 = {
			...createEmptyReport({
				...header,
				overall: verified("failed"),
				installation: verified("failed"),
				build: verified("skipped"),
				runtime: verified("not_supported"),
			}),
			completeness: "partial",
			execution: {
				steps: [
					{
						phase: "INSTALLING",
						command: "npm ci",
						status: "failed",
						exitCode: 1,
						durationMs: 900,
					},
				],
				startup: unavailable("not attempted"),
				accessibility: unavailable("not attempted"),
				durationMs: verified(900),
				logs: {
					lines: ["npm ERR! code ELIFECYCLE"],
					truncated: true,
					omittedLineCount: 40,
				},
			},
			issues: [
				{
					code: "INSTALL_FAILED",
					severity: "error",
					confirmed: true,
					message: "npm ci exited 1.",
					evidence: [evidence("command", null, "npm ci")],
				},
			],
		};
		expect(validateReport(report)).toEqual([]);
	});

	it("keeps verified, estimated, inferred and unavailable distinct", () => {
		expect(verified("x").status).toBe("verified");
		expect(estimated("x").status).toBe("estimated");
		expect(inferred("x").status).toBe("inferred");
		expect(unavailable().status).toBe("unavailable");
		expect(unavailable().value).toBeNull();
	});

	it("rejects a schema version mismatch", () => {
		const report = {
			...completeReport(),
			schemaVersion: "0.9.0",
		} as unknown as RepositoryReportV1;
		expect(validateReport(report).join(" ")).toContain("schemaVersion");
	});

	it("enforces log, AI and evidence bounds", () => {
		const report = completeReport();
		report.execution.logs.lines = Array.from(
			{ length: REPORT_LIMITS.logLines + 1 },
			() => "line",
		);
		report.execution.logs.lines[0] = "x".repeat(REPORT_LIMITS.logLineChars + 1);
		report.aiExplanations = [
			{
				section: "overview",
				text: "x".repeat(REPORT_LIMITS.aiTextChars + 1),
				evidence: [],
				label: "ai_explanation",
			},
		];
		report.overview.purpose = verified(
			"purpose",
			Array.from({ length: REPORT_LIMITS.evidencePerField + 1 }, () =>
				evidence("file", "README.md"),
			),
		);
		const problems = validateReport(report).join("\n");
		expect(problems).toContain("logs exceed");
		expect(problems).toContain("log line exceeds");
		expect(problems).toContain("ai explanation exceeds");
		expect(problems).toContain("evidence entries");
	});

	it("rejects an unavailable field that carries a value", () => {
		const report = completeReport();
		report.overview.purpose = {
			...unavailable(),
			value: "still here",
		} as never;
		expect(validateReport(report).join(" ")).toContain(
			"unavailable but has a value",
		);
	});
});
