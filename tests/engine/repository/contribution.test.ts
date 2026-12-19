import { describe, expect, it } from "vitest";
import { analyzeContribution } from "../../../src/engine/repository/contribution.js";

describe("analyzeContribution", () => {
	it("detects contribution artefacts, licence and guidance", () => {
		const result = analyzeContribution({
			paths: [
				"README.md",
				"CONTRIBUTING.md",
				"CODE_OF_CONDUCT.md",
				"LICENSE",
				".github/pull_request_template.md",
				".github/ISSUE_TEMPLATE/bug_report.yml",
				".github/workflows/ci.yml",
			],
			files: {
				"README.md": [
					"# Tool",
					"",
					"## Development",
					"",
					"```bash",
					"npm install",
					"npm run dev",
					"```",
					"",
					"## Testing",
					"",
					"```bash",
					"npm test",
					"```",
				].join("\n"),
				"CONTRIBUTING.md":
					"# Contributing\n\nFork the repo and open a pull request with tests.\n\nRun `npm install` first.\n",
				"CODE_OF_CONDUCT.md":
					"# Code of Conduct\n\nBe respectful to everyone.\n",
				LICENSE:
					"MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy.\n",
				".github/pull_request_template.md": "## Summary\n",
				".github/ISSUE_TEMPLATE/bug_report.yml":
					"name: Bug report\ndescription: Report a bug\n",
				".github/workflows/ci.yml": "name: CI\non: push\njobs: {}\n",
			},
		});

		expect(result.files.status).toBe("verified");
		const findings = result.files.value ?? [];
		expect(findings.map((finding) => [finding.kind, finding.path])).toEqual([
			["contributing", "CONTRIBUTING.md"],
			["code_of_conduct", "CODE_OF_CONDUCT.md"],
			["license", "LICENSE"],
			["pull_request_template", ".github/pull_request_template.md"],
			["issue_template", ".github/ISSUE_TEMPLATE/bug_report.yml"],
			["workflow", ".github/workflows/ci.yml"],
		]);
		expect(findings.every((finding) => finding.present.value === true)).toBe(
			true,
		);
		expect(
			findings.every((finding) => finding.purpose.status === "inferred"),
		).toBe(true);
		expect(
			findings.find((finding) => finding.kind === "issue_template")?.purpose
				.value,
		).toBe("issue template: Bug report");
		expect(
			findings.find((finding) => finding.kind === "workflow")?.purpose.value,
		).toBe("GitHub Actions workflow: CI");
		expect(findings[0]?.evidence[0]).toMatchObject({
			kind: "file",
			path: "CONTRIBUTING.md",
		});

		expect(result.license).toMatchObject({ status: "verified", value: "MIT" });
		expect(result.license.evidence[0]).toMatchObject({
			kind: "file",
			path: "LICENSE",
		});

		const guidance = result.guidance.value ?? [];
		expect(
			guidance.find((item) => item.category === "contributing"),
		).toMatchObject({
			text: "Fork the repo and open a pull request with tests.",
			file: "CONTRIBUTING.md",
			line: 3,
		});
		expect(
			guidance.find((item) => item.category === "code_of_conduct"),
		).toMatchObject({
			text: "Be respectful to everyone.",
			file: "CODE_OF_CONDUCT.md",
		});
		expect(
			guidance
				.filter((item) => item.category === "development")
				.map((item) => [item.file, item.line, item.text]),
		).toEqual([
			["CONTRIBUTING.md", 5, "npm install"],
			["README.md", 6, "npm install"],
			["README.md", 7, "npm run dev"],
		]);
		expect(
			guidance
				.filter((item) => item.category === "testing")
				.map((item) => [item.file, item.line, item.text]),
		).toEqual([["README.md", 13, "npm test"]]);

		expect(result.missing).toEqual([]);
		expect(result.notes).toEqual([]);
	});

	it("reports every missing artefact without treating absence as prohibition", () => {
		const result = analyzeContribution({
			paths: ["README.md"],
			files: { "README.md": "# Small\n\nJust docs.\n" },
		});
		expect(result.files.status).toBe("unavailable");
		expect(result.license.status).toBe("unavailable");
		expect(result.guidance.status).toBe("unavailable");
		expect(result.missing).toEqual([
			"CONTRIBUTING guide not found",
			"code of conduct not found",
			"LICENSE file not found",
			"issue templates not found",
			"pull request template not found",
			"GitHub Actions workflows not found",
			"no development setup instructions found in documentation",
			"no testing instructions found in documentation",
		]);
		expect(result.notes.join(" ")).toMatch(
			/not as a prohibition on contributing/,
		);
	});

	it("falls back to the package.json license field", () => {
		const result = analyzeContribution({
			paths: ["package.json"],
			files: { "package.json": JSON.stringify({ license: "Apache-2.0" }) },
		});
		expect(result.license).toMatchObject({
			status: "verified",
			value: "Apache-2.0",
		});
		expect(result.license.evidence[0]).toMatchObject({
			kind: "manifest",
			path: "package.json",
			detail: "license",
		});
		expect(result.missing).toContain("LICENSE file not found");
	});

	it("reports an unrecognised licence file and keeps the file finding", () => {
		const result = analyzeContribution({
			paths: ["LICENSE"],
			files: { LICENSE: "Custom terms: all rights reserved by the author.\n" },
		});
		expect(result.license.status).toBe("unavailable");
		expect(result.license.note).toMatch(/not recognised/);
		expect(result.files.value?.map((finding) => finding.path)).toEqual([
			"LICENSE",
		]);
	});

	it("accepts .github contributing locations and alternate file names", () => {
		const result = analyzeContribution({
			paths: [
				".github/CONTRIBUTING.md",
				"docs/code_of_conduct.md",
				".github/issue_template.md",
				"LICENCE.md",
			],
			files: {
				".github/CONTRIBUTING.md": "# Contribute\n\nOpen an issue first.\n",
				"docs/code_of_conduct.md": "Be kind.\n",
				".github/issue_template.md": "Steps to reproduce:\n",
				"LICENCE.md":
					"ISC License\n\nPermission to use, copy, modify, and/or distribute this software.\n",
			},
		});
		expect(result.files.value?.map((finding) => finding.kind)).toEqual([
			"contributing",
			"code_of_conduct",
			"license",
			"issue_template",
		]);
		expect(
			result.files.value?.find((finding) => finding.kind === "issue_template")
				?.purpose.value,
		).toBe("issue template");
		expect(result.license).toMatchObject({ value: "ISC", status: "verified" });
	});

	it("bounds contribution files and content", () => {
		const result = analyzeContribution(
			{
				paths: [
					"CONTRIBUTING.md",
					"CODE_OF_CONDUCT.md",
					"LICENSE",
					"README.md",
				],
				files: {
					"CONTRIBUTING.md": `# Contributing\n\n${"x".repeat(120)} npm test\n`,
					"CODE_OF_CONDUCT.md": "# CoC\n\nBe nice.\n",
					LICENSE: "MIT License\n",
					"README.md": "# T\n\nDev\n\n```bash\nnpm run dev\n```\n",
				},
			},
			{ maxFiles: 1, maxChars: 60 },
		);
		expect(result.files.value?.map((finding) => finding.path)).toEqual([
			"CONTRIBUTING.md",
		]);
		expect(result.notes).toContain(
			"contribution files limited to the first 1; the rest were omitted",
		);
		expect(result.notes).toContain(
			"contribution content truncated for CONTRIBUTING.md",
		);
		expect(result.missing).toContain("code of conduct not found");
	});

	it("is deterministic", () => {
		const input = {
			paths: ["README.md", "CONTRIBUTING.md"],
			files: {
				"README.md": "# T\n\n## Dev\n\n```bash\nnpm run dev\nnpm test\n```\n",
				"CONTRIBUTING.md": "# Contributing\n\nSend a PR.\n",
			},
		};
		expect(analyzeContribution(input)).toEqual(analyzeContribution(input));
	});
});
