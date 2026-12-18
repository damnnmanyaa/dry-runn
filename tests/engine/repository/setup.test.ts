import { describe, expect, it } from "vitest";
import {
	type DetectedSetupStep,
	extractSetupInstructions,
} from "../../../src/engine/repository/setup.js";

const readmeBash = (commands: string[]): string =>
	["# Demo", "", "```bash", ...commands, "```", ""].join("\n");

function overview(steps: DetectedSetupStep[]): {
	title: string;
	command: string | null;
	source: string;
	alsoDocumented: boolean;
	required: boolean;
}[] {
	return steps.map((step) => ({
		title: step.title,
		command: step.command.value,
		source: step.source,
		alsoDocumented: step.alsoDocumented,
		required: step.required,
	}));
}

describe("extractSetupInstructions", () => {
	it("extracts detected steps in order and marks README matches", () => {
		const result = extractSetupInstructions({
			paths: [
				"package.json",
				"package-lock.json",
				".nvmrc",
				".env.example",
				"docker-compose.yml",
				"README.md",
			],
			files: {
				"package.json": JSON.stringify({
					scripts: {
						dev: "vite",
						build: "tsc",
						test: "vitest",
						"db:migrate": "prisma migrate dev",
					},
					dependencies: { prisma: "^5.0.0", pg: "^8.0.0" },
				}),
				"package-lock.json": "{}",
				".nvmrc": "22\n",
				".env.example": "# Port\nPORT=3000\n",
				"docker-compose.yml": "services:\n  db:\n    image: postgres:16\n",
				"README.md": readmeBash([
					"git clone https://github.com/example/repo",
					"npm install",
					"npm run build",
					"npm run dev",
				]),
			},
			repositoryUrl: "https://github.com/example/repo",
		});

		expect(overview(result.steps)).toEqual([
			{
				title: "Clone the repository",
				command: "git clone https://github.com/example/repo",
				source: "detected",
				alsoDocumented: true,
				required: true,
			},
			{
				title: "Set up the runtime",
				command: "nvm use",
				source: "detected",
				alsoDocumented: false,
				required: true,
			},
			{
				title: "Install dependencies",
				command: "npm ci",
				source: "detected",
				alsoDocumented: true,
				required: true,
			},
			{
				title: "Configure environment variables",
				command: "cp .env.example .env",
				source: "detected",
				alsoDocumented: false,
				required: true,
			},
			{
				title: "Run database migrations",
				command: "npm run db:migrate",
				source: "detected",
				alsoDocumented: false,
				required: true,
			},
			{
				title: "Build the application",
				command: "npm run build",
				source: "detected",
				alsoDocumented: true,
				required: true,
			},
			{
				title: "Start the application",
				command: "npm run dev",
				source: "detected",
				alsoDocumented: true,
				required: true,
			},
			{
				title: "Run the test suite",
				command: "npm test",
				source: "detected",
				alsoDocumented: false,
				required: false,
			},
		]);

		const install = result.steps[2];
		expect(install?.evidence[0]).toMatchObject({
			kind: "file",
			path: "package-lock.json",
		});
		expect(
			install?.evidence.some(
				(item) =>
					item.kind === "documentation" && item.detail?.includes("npm install"),
			),
		).toBe(true);
		expect(result.missingRequirements.value).toEqual([
			"needs PostgreSQL server (package dependency, docker-compose service)",
		]);
		expect(
			result.notes.value?.some((note) =>
				note.includes("README documents `npm install`"),
			),
		).toBe(true);
	});

	it("falls back to documented README commands when no manifest exists", () => {
		const result = extractSetupInstructions({
			paths: ["README.md"],
			files: {
				"README.md": readmeBash([
					"$ git clone https://github.com/o/r",
					"# install dependencies",
					"npm install",
					"echo done",
					"npm run build",
					"npm start",
					"make bootstrap",
				]),
			},
		});

		expect(overview(result.steps)).toEqual([
			{
				title: "Clone the repository",
				command: "git clone <repository-url>",
				source: "detected",
				alsoDocumented: true,
				required: true,
			},
			{
				title: "Install dependencies",
				command: "npm install",
				source: "documented",
				alsoDocumented: true,
				required: true,
			},
			{
				title: "Build the application",
				command: "npm run build",
				source: "documented",
				alsoDocumented: true,
				required: true,
			},
			{
				title: "Start the application",
				command: "npm start",
				source: "documented",
				alsoDocumented: true,
				required: true,
			},
		]);
		const documentedStep = result.steps[1];
		expect(documentedStep?.evidence[0]).toMatchObject({
			kind: "documentation",
			path: "README.md",
		});
		expect(documentedStep?.evidence[0]?.detail).toMatch(/line 6: npm install/);
		expect(
			result.notes.value?.some(
				(note) =>
					note ===
					"documented command not mapped to a setup step: make bootstrap",
			),
		).toBe(true);
	});

	it("reports engines.node as a runtime requirement without inventing a command", () => {
		const result = extractSetupInstructions({
			paths: ["package.json"],
			files: {
				"package.json": JSON.stringify({
					engines: { node: ">=24" },
					scripts: { build: "tsc" },
				}),
			},
		});
		const runtime = result.steps.find(
			(step) => step.title === "Set up the runtime",
		);
		expect(runtime?.command.status).toBe("unavailable");
		expect(runtime?.command.value).toBeNull();
		expect(runtime?.command.note).toMatch(/>=24/);
		expect(runtime?.explanation.value).toMatch(/engines\.node/);
	});

	it("detects python-version pins", () => {
		const result = extractSetupInstructions({
			paths: [".python-version"],
			files: { ".python-version": "3.12.1\n" },
		});
		expect(
			result.steps.find((step) => step.title === "Set up the runtime")?.command,
		).toMatchObject({
			value: "pyenv install 3.12.1",
			status: "inferred",
		});
		expect(result.notes.value?.join(" ")).toMatch(/no package manifest/);
	});

	it("reports missing env and static site notes", () => {
		const missingEnv = extractSetupInstructions({
			paths: ["package.json", "src/index.ts"],
			files: {
				"package.json": JSON.stringify({ scripts: {} }),
				"src/index.ts": "const secret = process.env.API_SECRET;\n",
			},
		});
		expect(missingEnv.missingRequirements.value).toEqual([
			"needs a .env file: API_SECRET referenced in code without an example env file",
		]);

		const staticSite = extractSetupInstructions({
			paths: ["index.html"],
			files: {},
		});
		expect(overview(staticSite.steps).map((step) => step.title)).toEqual([
			"Clone the repository",
		]);
		expect(staticSite.notes.value?.join(" ")).toMatch(/static site/);
		expect(staticSite.missingRequirements.value).toEqual([]);
	});

	it("adds documented env and migrate steps when only README mentions them", () => {
		const result = extractSetupInstructions({
			paths: [".env.example", "README.md"],
			files: {
				".env.example": "PORT=3000\n",
				"README.md": readmeBash([
					"cp .env.example .env",
					"npx prisma migrate dev",
				]),
			},
		});
		const envStep = result.steps.find(
			(step) => step.title === "Configure environment variables",
		);
		expect(envStep).toMatchObject({
			command: { value: "cp .env.example .env" },
			source: "detected",
			alsoDocumented: true,
		});
		const migrateStep = result.steps.find(
			(step) => step.title === "Run database migrations",
		);
		expect(migrateStep).toMatchObject({
			command: { value: "npx prisma migrate dev" },
			source: "documented",
			alsoDocumented: true,
		});
	});

	it("reports nothing found for a bare repository", () => {
		const result = extractSetupInstructions({
			paths: ["notes.txt"],
			files: {},
		});
		expect(overview(result.steps)).toEqual([
			{
				title: "Clone the repository",
				command: "git clone <repository-url>",
				source: "detected",
				alsoDocumented: false,
				required: true,
			},
		]);
		expect(result.notes.value?.join(" ")).toMatch(
			/no package manifest and no documented setup commands/,
		);
		expect(result.missingRequirements.value).toEqual([]);
	});

	it("is deterministic", () => {
		const input = {
			paths: ["package.json", "README.md"],
			files: {
				"package.json": JSON.stringify({
					scripts: { dev: "vite", build: "tsc", test: "vitest" },
				}),
				"README.md": readmeBash(["npm install", "npm run dev"]),
			},
		};
		expect(extractSetupInstructions(input)).toEqual(
			extractSetupInstructions(input),
		);
	});
});
