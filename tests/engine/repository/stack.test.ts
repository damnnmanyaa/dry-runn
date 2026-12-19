import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
	detectTechnologyStack,
	type StackAnalysis,
} from "../../../src/engine/repository/stack.js";
import type { Technology } from "../../../src/report/schema.js";

async function loadFixture(
	name: string,
): Promise<{ paths: string[]; files: Record<string, string> }> {
	const root = new URL(`../../fixtures/${name}/`, import.meta.url).pathname;
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	const paths: string[] = [];
	const files: Record<string, string> = {};
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		const path = relative(root, join(entry.parentPath, entry.name))
			.split(sep)
			.join("/");
		paths.push(path);
		if (path === "package.json")
			files["package.json"] = await readFile(
				join(entry.parentPath, entry.name),
				"utf8",
			);
	}
	return { paths, files };
}

function byName(
	analysis: StackAnalysis,
	category: keyof StackAnalysis["stack"]["categories"],
): Technology[] {
	return analysis.stack.categories[category];
}

function names(
	analysis: StackAnalysis,
	category: keyof StackAnalysis["stack"]["categories"],
): string[] {
	return byName(analysis, category).map((technology) => technology.name);
}

describe("detectTechnologyStack", () => {
	it("detects an npm fixture project", async () => {
		const analysis = detectTechnologyStack(await loadFixture("npm"));
		const packageManagers = byName(analysis, "package_manager");
		expect(packageManagers).toHaveLength(1);
		expect(packageManagers[0]?.name).toBe("npm");
		expect(packageManagers[0]?.evidence[0]).toMatchObject({
			kind: "file",
			path: "package-lock.json",
		});
		expect(names(analysis, "language")).toEqual(["Node.js", "TypeScript"]);
		expect(analysis.notes).toEqual([]);
	});

	it("detects Yarn from yarn.lock", async () => {
		const analysis = detectTechnologyStack(await loadFixture("yarn"));
		expect(names(analysis, "package_manager")).toEqual(["yarn"]);
		expect(byName(analysis, "package_manager")[0]?.evidence[0]?.path).toBe(
			"yarn.lock",
		);
	});

	it("reads the packageManager field including its version", async () => {
		const analysis = detectTechnologyStack(await loadFixture("pnpm"));
		const [pnpm] = byName(analysis, "package_manager");
		expect(pnpm?.name).toBe("pnpm");
		expect(pnpm?.version).toMatchObject({
			value: "9.12.0",
			status: "verified",
		});
		expect(pnpm?.evidence[0]).toMatchObject({
			kind: "manifest",
			path: "package.json",
			detail: "packageManager",
		});
	});

	it("reports no technologies for a bare static site", async () => {
		const analysis = detectTechnologyStack(await loadFixture("static-site"));
		expect(
			Object.values(analysis.stack.categories).every(
				(entries) => entries.length === 0,
			),
		).toBe(true);
		expect(analysis.notes.join(" ")).toMatch(/no technology manifests/);
	});

	it("detects a full stack from manifest, config and files with evidence", () => {
		const analysis = detectTechnologyStack({
			paths: [
				"package.json",
				"package-lock.json",
				"tsconfig.json",
				"vite.config.ts",
				"next.config.mjs",
				"src/index.ts",
				"Dockerfile",
				"docker-compose.yml",
				".github/workflows/ci.yml",
				"infra/main.tf",
			],
			files: {
				"package.json": JSON.stringify({
					engines: { node: ">=24" },
					dependencies: {
						react: "^18.2.0",
						next: "15.0.0",
						express: "^4.19.0",
						prisma: "^5.0.0",
						pg: "^8.0.0",
					},
					devDependencies: {
						typescript: "5.6.0",
						vite: "^5.0.0",
						vitest: "^1.0.0",
						tailwindcss: "^3.4.0",
						eslint: "^9.0.0",
					},
				}),
				Dockerfile: "FROM node:24-slim\n",
			},
		});

		expect(names(analysis, "frontend")).toEqual([
			"Next.js",
			"React",
			"Tailwind CSS",
		]);
		expect(names(analysis, "backend")).toEqual(["Express"]);
		expect(names(analysis, "package_manager")).toEqual(["npm"]);
		expect(names(analysis, "build_tool")).toEqual(["ESLint", "Vite"]);
		expect(names(analysis, "testing")).toEqual(["Vitest"]);
		expect(names(analysis, "database")).toEqual(["PostgreSQL", "Prisma"]);
		expect(names(analysis, "language")).toEqual([
			"JavaScript",
			"Node.js",
			"TypeScript",
		]);
		expect(
			byName(analysis, "language").find(
				(technology) => technology.name === "JavaScript",
			)?.evidence[0]?.path,
		).toBe("next.config.mjs");
		expect(names(analysis, "container")).toEqual(["Docker", "Docker Compose"]);
		expect(names(analysis, "infrastructure")).toEqual([
			"GitHub Actions",
			"Terraform",
		]);

		const react = byName(analysis, "frontend").find(
			(technology) => technology.name === "React",
		);
		expect(react?.version).toMatchObject({
			value: "^18.2.0",
			status: "verified",
		});
		expect(react?.version.note).toMatch(/declared range/);
		expect(react?.evidence[0]).toMatchObject({
			kind: "manifest",
			path: "package.json",
			detail: "dependencies.react",
		});
		expect(react?.purpose.status).toBe("inferred");

		const next = byName(analysis, "frontend").find(
			(technology) => technology.name === "Next.js",
		);
		expect(next?.version).toMatchObject({
			value: "15.0.0",
			status: "verified",
		});
		expect(next?.version.note).toBeNull();

		const vite = byName(analysis, "build_tool").find(
			(technology) => technology.name === "Vite",
		);
		expect(vite?.version.value).toBe("^5.0.0");
		expect(vite?.evidence.map((item) => item.path)).toEqual([
			"package.json",
			"vite.config.ts",
		]);

		const docker = byName(analysis, "container").find(
			(technology) => technology.name === "Docker",
		);
		expect(docker?.version).toMatchObject({
			value: "node:24-slim",
			status: "verified",
		});
		expect(docker?.evidence[0]).toMatchObject({
			kind: "file",
			path: "Dockerfile",
			detail: "FROM node:24-slim",
		});

		const node = byName(analysis, "language").find(
			(technology) => technology.name === "Node.js",
		);
		expect(node?.version).toMatchObject({ value: ">=24", status: "verified" });
		expect(node?.version.note).toMatch(/declared range/);
	});

	it("uses the packageManager field when there is no lockfile", () => {
		const analysis = detectTechnologyStack({
			paths: ["package.json"],
			files: {
				"package.json": JSON.stringify({ packageManager: "yarn@4.1.0" }),
			},
		});
		expect(names(analysis, "package_manager")).toEqual(["yarn"]);
		expect(byName(analysis, "package_manager")[0]?.version.value).toBe("4.1.0");
		expect(analysis.notes).toEqual([]);
	});

	it("lets the packageManager field win over a conflicting lockfile", () => {
		const analysis = detectTechnologyStack({
			paths: ["package.json", "package-lock.json"],
			files: {
				"package.json": JSON.stringify({
					packageManager: "pnpm@9.0.0",
					scripts: {},
				}),
			},
		});
		expect(names(analysis, "package_manager")).toEqual(["pnpm"]);
		expect(byName(analysis, "package_manager")[0]?.version.value).toBe("9.0.0");
		expect(analysis.notes.join(" ")).toMatch(/declares pnpm/);
		expect(analysis.notes.join(" ")).toMatch(/package-lock\.json suggests npm/);
	});

	it("records a note when the package manager cannot be determined", () => {
		const analysis = detectTechnologyStack({
			paths: ["package.json"],
			files: { "package.json": JSON.stringify({ dependencies: {} }) },
		});
		expect(names(analysis, "package_manager")).toEqual([]);
		expect(analysis.notes.join(" ")).toMatch(/package manager not determined/);
	});

	it("detects config-only and version-pin evidence", () => {
		const analysis = detectTechnologyStack({
			paths: ["vite.config.ts", "tsconfig.json", ".nvmrc"],
			files: { ".nvmrc": "22\n" },
		});
		expect(names(analysis, "build_tool")).toEqual(["Vite"]);
		expect(names(analysis, "language")).toEqual(["Node.js", "TypeScript"]);
		expect(
			byName(analysis, "language").find(
				(technology) => technology.name === "Node.js",
			)?.version.value,
		).toBe("22");
		expect(byName(analysis, "build_tool")[0]?.version.status).toBe(
			"unavailable",
		);
	});

	it("reports an unparsable package.json and still detects files", () => {
		const analysis = detectTechnologyStack({
			paths: ["package.json", "Dockerfile"],
			files: {
				"package.json": "{ bad json",
				Dockerfile: "FROM node:24-slim\n",
			},
		});
		expect(analysis.notes.join(" ")).toMatch(
			/package\.json could not be parsed/,
		);
		expect(names(analysis, "container")).toEqual(["Docker"]);
	});

	it("does not infer technologies from directory names", () => {
		const analysis = detectTechnologyStack({
			paths: ["react/src/App.jsx", "express/index.ts"],
			files: {},
		});
		expect(names(analysis, "frontend")).toEqual([]);
		expect(names(analysis, "backend")).toEqual([]);
		expect(names(analysis, "language")).toEqual(["JavaScript", "TypeScript"]);
	});

	it("is deterministic and sorts names within a category", () => {
		const input = {
			paths: ["package.json"],
			files: {
				"package.json": JSON.stringify({
					dependencies: { react: "^18.2.0", vue: "^3.4.0", svelte: "^4.0.0" },
				}),
			},
		};
		const first = detectTechnologyStack(input);
		const second = detectTechnologyStack(input);
		expect(first).toEqual(second);
		expect(names(first, "frontend")).toEqual(["React", "Svelte", "Vue"]);
	});

	it("ignores source files inside node_modules and dist", () => {
		const analysis = detectTechnologyStack({
			paths: ["node_modules/react/index.js", "dist/app.js"],
			files: {},
		});
		expect(
			Object.values(analysis.stack.categories).every(
				(entries) => entries.length === 0,
			),
		).toBe(true);
	});
});
