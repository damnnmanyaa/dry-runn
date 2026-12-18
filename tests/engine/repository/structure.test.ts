import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
	analyzeRepositoryStructure,
	STRUCTURE_LIMITS,
} from "../../../src/engine/repository/structure.js";
import type { TreeEntry } from "../../../src/report/schema.js";

const fixtureRoot = new URL("../../fixtures/structure/", import.meta.url)
	.pathname;

const IGNORED_PATHS = [".git/HEAD", "node_modules/pkg/index.js", "dist/app.js"];

async function fixturePaths(root: string): Promise<string[]> {
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	const tracked = entries
		.filter((entry) => entry.isFile())
		.map((entry) =>
			relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"),
		);
	return [...tracked, ...IGNORED_PATHS].sort();
}

function flatten(entries: TreeEntry[]): TreeEntry[] {
	return entries.flatMap((entry) => [entry, ...flatten(entry.children)]);
}

describe("analyzeRepositoryStructure", () => {
	it("builds a deterministic tree for a fixture repository", async () => {
		const paths = await fixturePaths(fixtureRoot);
		const first = analyzeRepositoryStructure(paths);
		const second = analyzeRepositoryStructure(paths);

		expect(first).toEqual(second);
		expect(first.tree.status).toBe("verified");
		expect(first.truncation.truncated).toBe(false);

		const entries = flatten(first.tree.value?.children ?? []);
		const pathsInTree = entries.map((entry) => entry.path);
		expect(pathsInTree).toContain("src/index.ts");
		expect(pathsInTree).toContain("src/routes/users.ts");
		expect(pathsInTree).toContain("tests/unit.ts");
		expect(pathsInTree).toContain("deep/a/b/leaf.txt");
		expect(pathsInTree.some((path) => path.startsWith("node_modules"))).toBe(
			false,
		);
		expect(pathsInTree.some((path) => path.startsWith("dist"))).toBe(false);
		expect(pathsInTree.some((path) => path.startsWith(".git"))).toBe(false);
	});

	it("reports which directories were ignored", async () => {
		const paths = await fixturePaths(fixtureRoot);
		const result = analyzeRepositoryStructure(paths);
		expect(result.ignoredDirectories).toEqual([".git", "dist", "node_modules"]);
	});

	it("sorts directories before files and names alphabetically", async () => {
		const paths = await fixturePaths(fixtureRoot);
		const result = analyzeRepositoryStructure(paths);
		const names = (result.tree.value?.children ?? []).map(
			(entry) => `${entry.type}:${entry.name}`,
		);
		const firstFile = names.findIndex((name) => name.startsWith("file:"));
		const lastDirectory = names
			.map((name) => name.startsWith("directory:"))
			.lastIndexOf(true);
		expect(lastDirectory).toBeLessThan(firstFile);
	});

	it("classifies important files with inferred purpose and evidence", async () => {
		const paths = await fixturePaths(fixtureRoot);
		const result = analyzeRepositoryStructure(paths);
		const byPath = new Map(
			result.importantFiles.map((file) => [file.path, file]),
		);

		for (const expected of [
			"src",
			"tests",
			"config",
			"public",
			"app",
			"package.json",
			"README.md",
			"LICENSE",
			"Dockerfile",
			".env.example",
		]) {
			const entry = byPath.get(expected);
			expect(entry, expected).toBeDefined();
			expect(entry?.purpose.status).toBe("inferred");
			expect(entry?.purpose.evidence[0]?.path).toBe(expected);
			expect(entry?.purpose.value).toMatch(/inferred from the conventional/);
		}
		expect(byPath.get("src")?.purpose.value).toMatch(/source code/);
	});

	it("does not classify directories it has no convention for", () => {
		const result = analyzeRepositoryStructure([
			"widgets/button.ts",
			"widgets/card.ts",
			"lib/shared.ts",
		]);
		const important = result.importantFiles.map((file) => file.path);
		expect(important).not.toContain("widgets");
		expect(important).toContain("lib");
	});

	it("marks the tree truncated when the depth limit is reached", () => {
		const result = analyzeRepositoryStructure(
			["deep/a/b/c/d/e/file.txt", "top.txt"],
			{ maxDepth: 2 },
		);
		const paths = flatten(result.tree.value?.children ?? []).map(
			(entry) => entry.path,
		);
		expect(paths).toContain("deep");
		expect(paths).toContain("deep/a");
		expect(paths).not.toContain("deep/a/b");
		expect(result.truncation.depthLimited).toBe(true);
		expect(result.truncation.truncated).toBe(true);
		expect(result.tree.note).toMatch(/truncated/);
	});

	it("caps total entries and reports what was omitted", () => {
		const paths = Array.from(
			{ length: 120 },
			(_, index) => `file-${String(index).padStart(3, "0")}.txt`,
		);
		const result = analyzeRepositoryStructure(paths, {
			maxEntries: 50,
			maxChildrenPerDirectory: 200,
		});
		const entries = flatten(result.tree.value?.children ?? []);
		expect(entries).toHaveLength(50);
		expect(result.truncation.truncated).toBe(true);
		expect(result.truncation.omittedEntries).toBe(70);
		expect(result.tree.note).toContain("70 entries");
	});

	it("caps children per directory", () => {
		const paths = Array.from(
			{ length: 70 },
			(_, index) => `src/file-${String(index).padStart(2, "0")}.ts`,
		);
		const result = analyzeRepositoryStructure(paths, {
			maxChildrenPerDirectory: 10,
		});
		const src = (result.tree.value?.children ?? []).find(
			(entry) => entry.name === "src",
		);
		expect(src?.children).toHaveLength(10);
		expect(result.truncation.omittedChildren).toBe(60);
		expect(result.truncation.truncated).toBe(true);
	});

	it("normalizes leading ./ and duplicate slashes", () => {
		const result = analyzeRepositoryStructure(["./src//index.ts"]);
		const paths = flatten(result.tree.value?.children ?? []).map(
			(entry) => entry.path,
		);
		expect(paths).toEqual(["src", "src/index.ts"]);
	});

	it("uses bounded defaults", () => {
		expect(STRUCTURE_LIMITS.maxDepth).toBeGreaterThan(0);
		expect(STRUCTURE_LIMITS.maxEntries).toBeGreaterThan(0);
		expect(STRUCTURE_LIMITS.maxChildrenPerDirectory).toBeGreaterThan(0);
	});
});
