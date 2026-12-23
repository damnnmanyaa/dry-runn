import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { buildDeterministicReport } from "../../../src/engine/report/deterministic.js";
import {
	auditReportEvidence,
	validateReport,
} from "../../../src/report/schema.js";
import { FakeSandboxProvider } from "../../helpers/fake-provider.js";

const repoUrl = "https://github.com/owner/repo";

async function runBuilder(
	files: Record<string, string>,
	paths = Object.keys(files),
) {
	const provider = new FakeSandboxProvider({ files });
	const sandbox = await provider.create({ repoUrl });
	return buildDeterministicReport({
		provider,
		sandbox,
		paths,
		owner: "owner",
		repoName: "repo",
		repoUrl,
		defaultBranch: "main",
		commitSha: "abc1234",
		analyzedAt: "2026-12-23T00:00:00.000Z",
	});
}

async function structureFixture(): Promise<{
	files: Record<string, string>;
	paths: string[];
}> {
	const root = new URL("../../fixtures/structure/", import.meta.url).pathname;
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	const files: Record<string, string> = {};
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		const path = relative(root, join(entry.parentPath, entry.name))
			.split(sep)
			.join("/");
		files[path] = await readFile(join(entry.parentPath, entry.name), "utf8");
	}
	return { files, paths: Object.keys(files).sort() };
}

describe("buildDeterministicReport", () => {
	it("builds a valid partial v1 report from a fixture repository", async () => {
		const { files, paths } = await structureFixture();
		const { report, stats } = await runBuilder(files, paths);

		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
		expect(stats.read).toBeGreaterThan(0);
		expect(report.schemaVersion).toBe("1.2.0");
		expect(report.completeness).toBe("partial");
		expect(report.header).toMatchObject({
			repository: {
				owner: "owner",
				name: "repo",
				url: repoUrl,
				defaultBranch: "main",
				commitSha: "abc1234",
			},
			analyzedAt: "2026-12-23T00:00:00.000Z",
		});
		expect(report.header.overall.status).toBe("unavailable");
		expect(report.overview.purpose.value).toContain("fixture");
		expect(report.architecture.tree.status).toBe("verified");
		expect(
			report.architecture.importantFiles.some(
				(file) => file.path === "package.json",
			),
		).toBe(true);
		expect(
			report.stack.categories.container.map((tech) => tech.name),
		).toContain("Docker");
		expect(report.environment.files.status).toBe("verified");
		expect(report.environment.files.value).toEqual([".env.example"]);
		expect(
			report.environment.variables.map((variable) => variable.name),
		).toContain("PORT");
		expect(
			report.contribution.files.some((file) => file.path === "LICENSE"),
		).toBe(true);
		expect(report.execution.steps).toEqual([]);
		expect(report.execution.startup.status).toBe("unavailable");
		expect(report.requirements.setupRam.measuredPeak.kind).toBe("unavailable");
		expect(report.requirements.runtimeRam.kind).toBe("unavailable");
		expect(report.issues).toEqual([]);
		expect(report.developerNotes).toEqual([]);
		expect(report.aiExplanations).toEqual([]);
	});

	it("merges overview, architecture, setup, environment, contribution and static requirements", async () => {
		const files: Record<string, string> = {
			"package.json": JSON.stringify({
				name: "demo-service",
				engines: { node: ">=24" },
				scripts: {
					build: "tsc",
					start: "node dist/server.js",
					test: "vitest",
				},
				dependencies: {
					express: "^4.19.0",
					react: "^18.2.0",
					pg: "^8.0.0",
				},
				devDependencies: { typescript: "^5.6.0", vitest: "^1.0.0" },
			}),
			"package-lock.json": "{}",
			".nvmrc": "24.1.0\n",
			"README.md": [
				"# Demo service",
				"",
				"Demo service helps developers test repository reports.",
				"",
				"## Development",
				"",
				"```bash",
				"npm install",
				"npm run build",
				"npm test",
				"```",
				"",
				"## Contributing",
				"",
				"Fork the repository and open a pull request with tests.",
			].join("\n"),
			"CONTRIBUTING.md":
				"# Contributing\n\nFork the repository and run `npm install`.\n",
			"CODE_OF_CONDUCT.md": "# Code of Conduct\n\nBe respectful.\n",
			LICENSE: "MIT License\n\nPermission is hereby granted.\n",
			".github/workflows/ci.yml": "name: CI\non: push\n",
			".env.example":
				"# Port for the server\nPORT=3000\n# Database connection\nDATABASE_URL=postgres://localhost/db\n",
			"docker-compose.yml": "services:\n  db:\n    image: postgres:16\n",
			"src/server.ts": [
				"import express from 'express';",
				"const app = express();",
				"app.get('/api/users', () => 'ok');",
				"const port = process.env.PORT;",
				"const key = process.env.API_KEY;",
				"app.listen(port);",
			].join("\n"),
			"components/Button.tsx": "export const Button = () => 'button';\n",
			".env": "PORT=9999\nSECRET_TOKEN=never-read\n",
		};
		const { report } = await runBuilder(files);

		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
		expect(report.overview.purpose.value).toBe(
			"Demo service helps developers test repository reports.",
		);
		expect(report.overview.components.value).toEqual(
			expect.arrayContaining([expect.stringContaining("React")]),
		);
		expect(report.overview.primaryFunctionality.status).toBe("unavailable");
		expect(report.architecture.entryPoints.value).toContain("src/server.ts");
		expect(report.architecture.modules.length).toBeGreaterThan(0);
		expect(report.architecture.boundaries.value?.length).toBeGreaterThan(0);
		expect(report.architecture.executionFlow.status).toBe("verified");
		expect(report.architecture.diagram.status).toBe("unavailable");
		expect(
			report.stack.categories.language.map((technology) => technology.name),
		).toEqual(expect.arrayContaining(["Node.js", "TypeScript"]));
		expect(
			report.setup.steps.some((step) => step.title === "Install dependencies"),
		).toBe(true);
		expect(
			report.environment.variables.map((variable) => variable.name),
		).toEqual(expect.arrayContaining(["PORT", "DATABASE_URL", "API_KEY"]));
		expect(
			report.environment.variables.some(
				(variable) => variable.name === "SECRET_TOKEN",
			),
		).toBe(false);
		expect(report.contribution.files.map((file) => file.path)).toEqual(
			expect.arrayContaining([
				"CONTRIBUTING.md",
				"CODE_OF_CONDUCT.md",
				"LICENSE",
				".github/workflows/ci.yml",
			]),
		);
		expect(report.contribution.guidance.status).toBe("verified");
		expect(report.contribution.guidance.value?.length).toBeGreaterThan(0);
		expect(report.requirements.runtimes.value).toEqual([
			expect.stringContaining("Node.js"),
		]);
		expect(report.requirements.externalServices.value).toEqual([
			expect.stringContaining("PostgreSQL server"),
		]);
		expect(
			report.requirements.platformConstraints.value?.length,
		).toBeGreaterThan(0);
	});
});
