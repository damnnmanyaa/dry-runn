import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = new URL("../../", import.meta.url).pathname;

async function sourceFiles(
	directory: string,
): Promise<{ path: string; text: string }[]> {
	const entries = await readdir(join(ROOT, directory), {
		recursive: true,
		withFileTypes: true,
	});
	const files: { path: string; text: string }[] = [];
	for (const entry of entries) {
		if (!entry.isFile() || !/\.(ts|js)$/.test(entry.name)) continue;
		const path = join(entry.parentPath, entry.name);
		files.push({ path, text: await readFile(path, "utf8") });
	}
	return files;
}

function imports(text: string): string[] {
	return [...text.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1] ?? "");
}

describe("architecture boundaries", () => {
	it("keeps the report schema free of imports", async () => {
		const files = await sourceFiles("src/report");
		expect(files.length).toBeGreaterThan(0);
		const offenders = files.flatMap((file) =>
			imports(file.text).map((specifier) => `${file.path} -> ${specifier}`),
		);
		expect(offenders).toEqual([]);
	});

	it("keeps the engine free of HTTP, MCP and web imports", async () => {
		const files = await sourceFiles("src/engine");
		expect(files.length).toBeGreaterThan(0);
		const offenders = files.flatMap((file) =>
			imports(file.text)
				.filter((specifier) =>
					/^(\.\.\/)+((api|mcp)\/|web\/)|node:http|express|hono/.test(
						specifier,
					),
				)
				.map((specifier) => `${file.path} -> ${specifier}`),
		);
		expect(offenders).toEqual([]);
	});

	it("keeps the MCP adapter free of analysis and sandbox imports", async () => {
		const files = await sourceFiles("src/mcp");
		const forbidden =
			/^(\.\.\/)+(engine|detect|sandbox|jobs\/(ram|preview|store))/;
		const offenders = files.flatMap((file) =>
			imports(file.text)
				.filter((specifier) => forbidden.test(specifier))
				.map((specifier) => `${file.path} -> ${specifier}`),
		);
		expect(offenders).toEqual([]);
	});

	it("keeps the HTTP adapter free of analysis imports", async () => {
		const files = await sourceFiles("src/api");
		const forbidden = /^(\.\.\/)+(detect|sandbox|jobs\/(ram|preview))/;
		const offenders = files.flatMap((file) =>
			imports(file.text)
				.filter((specifier) => forbidden.test(specifier))
				.map((specifier) => `${file.path} -> ${specifier}`),
		);
		expect(offenders).toEqual([]);
	});

	it("keeps the web app free of server-side imports", async () => {
		const files = await sourceFiles("web");
		expect(files.length).toBeGreaterThan(0);
		const offenders = files.flatMap((file) =>
			imports(file.text)
				.filter((specifier) => !specifier.startsWith("node:"))
				.map((specifier) => `${file.path} -> ${specifier}`),
		);
		expect(offenders).toEqual([]);
	});
});
