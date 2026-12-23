import { describe, expect, it } from "vitest";
import { deriveDeveloperNotes } from "../../../src/engine/report/notes.js";
import {
	auditReportEvidence,
	createEmptyReport,
	evidence,
	REPORT_LIMITS,
	type ReportHeader,
	type RepositoryReportV1,
	unavailable,
	verified,
} from "../../../src/report/schema.js";

const header: ReportHeader = {
	repository: {
		owner: "owner",
		name: "repo",
		url: "https://github.com/owner/repo",
		defaultBranch: "main",
		commitSha: "abc123",
	},
	analyzedAt: "2026-12-01T00:00:00.000Z",
	overall: verified("success", [
		evidence("observation", null, "overall outcome SUCCESS"),
	]),
	installation: verified("success", [evidence("command", null, "npm ci")]),
	build: verified("success", [evidence("command", null, "npm run build")]),
	runtime: verified("success", [
		evidence("observation", null, "runtime ready"),
	]),
};

function richReport(): RepositoryReportV1 {
	const base = createEmptyReport(header);
	return {
		...base,
		completeness: "complete",
		overview: {
			...base.overview,
			purpose: verified("A small CLI tool.", [
				evidence("documentation", "README.md", "first descriptive paragraph"),
			]),
		},
		architecture: {
			...base.architecture,
			tree: verified(
				{ name: "repo", path: "", type: "directory", children: [] },
				[evidence("observation", null, "repository file listing")],
			),
			importantFiles: [
				{
					path: "src/index.ts",
					purpose: verified("entry module", [evidence("file", "src/index.ts")]),
				},
				{
					path: "README.md",
					purpose: verified("project documentation", [
						evidence("documentation", "README.md"),
					]),
				},
			],
			entryPoints: verified(
				["src/index.ts"],
				[evidence("observation", null, "entry point src/index.ts")],
			),
			boundaries: {
				value: ["src", "tests"],
				status: "inferred",
				evidence: [evidence("file", "src/index.ts")],
				note: null,
			},
			executionFlow: {
				value: ["src/index.ts -> server"],
				status: "inferred",
				evidence: [evidence("observation", null, "flow inferred")],
				note: null,
			},
		},
		setup: {
			steps: [
				{
					order: 1,
					title: "Install dependencies",
					command: verified("npm ci", [
						evidence("manifest", "package.json", "scripts"),
					]),
					explanation: verified("installs dependencies", [
						evidence("manifest", "package.json", "scripts"),
					]),
					required: true,
					evidence: [evidence("manifest", "package.json", "scripts")],
				},
				{
					order: 2,
					title: "Build",
					command: verified("npm run build", [
						evidence("manifest", "package.json", "scripts"),
					]),
					explanation: verified("builds", [
						evidence("manifest", "package.json", "scripts"),
					]),
					required: true,
					evidence: [evidence("manifest", "package.json", "scripts")],
				},
			],
			notes: verified(
				["startup command from package.json scripts.start"],
				[evidence("observation", null, "setup extraction notes")],
			),
		},
		environment: {
			...base.environment,
			files: verified(
				[".env.example"],
				[evidence("documentation", ".env.example")],
			),
			variables: [
				{
					name: "PORT",
					required: verified(false, [evidence("file", "src/index.ts")]),
					purpose: verified("server port", [evidence("file", "src/index.ts")]),
					evidence: [evidence("file", "src/index.ts")],
				},
			],
		},
		contribution: {
			files: [
				{
					path: "CONTRIBUTING.md",
					present: verified(true, [
						evidence("documentation", "CONTRIBUTING.md"),
					]),
					purpose: verified("contribution guide", [
						evidence("documentation", "CONTRIBUTING.md"),
					]),
				},
			],
			guidance: verified(
				["Open an issue first."],
				[evidence("documentation", "CONTRIBUTING.md")],
			),
		},
		requirements: {
			...base.requirements,
			runtimes: {
				value: ["Node.js"],
				status: "inferred",
				evidence: [evidence("manifest", "package.json")],
				note: null,
			},
			externalServices: verified(
				["PostgreSQL"],
				[evidence("manifest", "package.json", "dependencies")],
			),
		},
		execution: {
			...base.execution,
			steps: [
				{
					phase: "INSTALLING",
					command: "npm ci",
					status: "success",
					exitCode: 0,
					durationMs: 10,
					evidence: [evidence("command", null, "npm ci")],
				},
				{
					phase: "BUILDING",
					command: "npm run build",
					status: "success",
					exitCode: 0,
					durationMs: 20,
					evidence: [evidence("command", null, "npm run build")],
				},
			],
			startup: verified("success", [
				evidence("observation", null, "runtime ready"),
			]),
			accessibility: verified(true, [
				evidence("observation", null, "port accessible"),
			]),
			durationMs: verified(100, [
				evidence("observation", null, "runtime duration 100ms"),
			]),
			logs: { lines: ["npm ci ok"], truncated: false, omittedLineCount: 0 },
		},
		preview: verified({ url: "http://127.0.0.1:3000", expiresAt: null }, [
			evidence(
				"observation",
				null,
				"preview accessible at http://127.0.0.1:3000",
			),
		]),
	};
}

function deriveFrom(report: RepositoryReportV1) {
	return deriveDeveloperNotes({
		report,
		header: report.header,
		execution: report.execution,
		requirements: report.requirements,
		issues: report.issues,
		preview: report.preview,
		completeness: report.completeness,
	});
}

describe("deterministic developer notes", () => {
	it("derives evidence-backed fact notes from E3 findings and execution observations", () => {
		const notes = deriveFrom(richReport());
		expect(notes.length).toBeGreaterThanOrEqual(10);
		expect(notes.every((note) => note.kind === "fact")).toBe(true);
		expect(notes.every((note) => note.evidence.length > 0)).toBe(true);
		expect(
			notes.every(
				(note) => note.text.length <= REPORT_LIMITS.developerNoteChars,
			),
		).toBe(true);
		const texts = notes.map((note) => note.text).join("\n");
		expect(texts).toContain("Inspect `src/index.ts`: entry module.");
		expect(texts).toContain("Entry points recorded: `src/index.ts`.");
		expect(texts).toContain(
			"Useful commands recorded in the repository: `npm ci`, `npm run build`.",
		);
		expect(texts).toContain(
			"Setup consideration: startup command from package.json scripts.start",
		);
		expect(texts).toContain("Environment variables referenced: `PORT`");
		expect(texts).toContain(
			"Environment example file(s) present: `.env.example`",
		);
		expect(texts).toContain(
			"External service requirements recorded: PostgreSQL.",
		);
		expect(texts).toContain("Contributor guidance: Open an issue first.");
		expect(texts).toContain(
			"Unverified assumption: runtime requirements were inferred, not verified (Node.js).",
		);
		expect(texts).toContain(
			"Unverified assumption: architecture boundaries were inferred",
		);
		expect(texts).toContain("Sandbox validation completed");
		expect(new Set(notes.map((note) => note.text)).size).toBe(notes.length);
		const reportWithNotes = { ...richReport(), developerNotes: notes };
		expect(auditReportEvidence(reportWithNotes)).toEqual([]);
	});

	it("records a stopped validation fact for failed runs and partial runs", () => {
		const report = richReport();
		report.completeness = "partial";
		report.header = {
			...report.header,
			overall: verified("partial", [
				evidence("observation", null, "overall outcome PARTIAL"),
			]),
			installation: verified("failed", [evidence("command", null, "npm ci")]),
		};
		report.execution = {
			...report.execution,
			steps: [
				{
					phase: "INSTALLING",
					command: "npm ci",
					status: "failed",
					exitCode: 1,
					durationMs: 10,
					evidence: [evidence("command", null, "npm ci")],
				},
			],
			startup: unavailable("runtime did not start"),
			accessibility: unavailable("runtime did not start"),
		};
		report.issues = [
			{
				code: "install_failed",
				severity: "error",
				confirmed: true,
				message: "Dependency installation failed",
				evidence: [evidence("command", null, "npm ci")],
			},
		];
		const failedTexts = deriveFrom(report)
			.map((note) => note.text)
			.join("\n");
		expect(failedTexts).toContain(
			"Validation stopped during INSTALLING: `npm ci` exited with code 1.",
		);
		expect(failedTexts).not.toContain("Sandbox validation completed");

		const partial = richReport();
		partial.completeness = "partial";
		partial.issues = [
			{
				code: "validation_incomplete",
				severity: "warning",
				confirmed: false,
				message: "Runtime was not validated",
				evidence: [evidence("observation", null, "runtime not validated")],
			},
		];
		const partialTexts = deriveFrom(partial)
			.map((note) => note.text)
			.join("\n");
		expect(partialTexts).toContain("Sandbox validation was partial");
	});

	it("returns no notes for an empty/unanalysed report", () => {
		const empty = createEmptyReport({
			...header,
			overall: unavailable("not evaluated"),
			installation: unavailable("not evaluated"),
			build: unavailable("not evaluated"),
			runtime: unavailable("not evaluated"),
		});
		expect(deriveFrom(empty)).toEqual([]);
	});

	it("bounds note count, text length and evidence entries", () => {
		const report = richReport();
		report.architecture.importantFiles = Array.from({ length: 10 }, (_, i) => ({
			path: `file-${i}.ts`,
			purpose: verified("x".repeat(700), [evidence("file", `file-${i}.ts`)]),
		}));
		report.setup.steps = Array.from({ length: 12 }, (_, i) => ({
			order: i + 1,
			title: `Step ${i}`,
			command: verified(`npm run step-${i}`, [
				evidence("manifest", "package.json", `scripts.step-${i}`),
			]),
			explanation: verified("run step", [
				evidence("manifest", "package.json", `scripts.step-${i}`),
			]),
			required: true,
			evidence: [evidence("manifest", "package.json", `scripts.step-${i}`)],
		}));
		const notes = deriveFrom(report);
		expect(notes.length).toBeLessThanOrEqual(REPORT_LIMITS.developerNotes);
		expect(
			notes.every(
				(note) => note.text.length <= REPORT_LIMITS.developerNoteChars,
			),
		).toBe(true);
		expect(
			notes.every(
				(note) => note.evidence.length <= REPORT_LIMITS.evidencePerField,
			),
		).toBe(true);
	});

	it("maps an empty issue list and missing setup commands gracefully", () => {
		const report = richReport();
		report.setup.steps = [];
		report.execution.steps = [
			{
				phase: "CLONING",
				command: "git clone --depth 1 <repo>",
				status: "success",
				exitCode: 0,
				durationMs: 5,
				evidence: [evidence("command", null, "git clone --depth 1 <repo>")],
			},
		];
		const notes = deriveFrom(report);
		expect(
			notes.some((note) => note.text.includes("Useful commands recorded")),
		).toBe(false);
		expect(notes.some((note) => note.text.includes("git clone"))).toBe(false);
	});
});
