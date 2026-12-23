import { describe, expect, it } from "vitest";
import {
	collectRepositoryFiles,
	REPOSITORY_READ_LIMITS,
} from "../../../src/engine/report/files.js";
import { FakeSandboxProvider } from "../../helpers/fake-provider.js";

const repoUrl = "https://github.com/owner/repo";

async function collect(
	files: Record<string, string>,
	paths = Object.keys(files),
	limits?: Parameters<typeof collectRepositoryFiles>[3],
) {
	const provider = new FakeSandboxProvider({ files });
	const sandbox = await provider.create({ repoUrl });
	const result = await collectRepositoryFiles(provider, sandbox, paths, limits);
	return { provider, result };
}

describe("collectRepositoryFiles", () => {
	it("reads selected text files and skips secrets, ignored directories and binaries", async () => {
		const { provider, result } = await collect({
			"package.json": '{"name":"demo"}',
			"README.md": "# Demo\n",
			"src/index.ts": "export const x = 1;\n",
			".env.example": "PORT=3000\n",
			"CONTRIBUTING.md": "# Contributing\n",
			".github/workflows/ci.yml": "name: CI\n",
			"docs/guide.md": "# Guide\n",
			".env": "SECRET=do-not-read\n",
			".npmrc": "//registry/:_authToken=secret\n",
			"node_modules/pkg/index.js": "x\n",
			"dist/app.js": "x\n",
			".git/config": "x\n",
			"src/broken.ts": "\u0000binary",
		});

		expect(Object.keys(result.files).sort()).toEqual([
			".env.example",
			".github/workflows/ci.yml",
			"CONTRIBUTING.md",
			"README.md",
			"docs/guide.md",
			"package.json",
			"src/index.ts",
		]);
		expect(result.files["package.json"]).toBe('{"name":"demo"}');
		expect(result.stats.read).toBe(7);
		expect(result.stats.binary).toBe(1);
		expect(result.files["src/broken.ts"]).toBeUndefined();
		expect(result.stats.truncated).toBe(false);
		expect(provider.execCalls.some((call) => call.includes("-- '.env'"))).toBe(
			false,
		);
		expect(provider.execCalls.some((call) => call.includes(".npmrc"))).toBe(
			false,
		);
		expect(
			provider.execCalls.some(
				(call) => call.includes("node_modules") || call.includes("dist/"),
			),
		).toBe(false);
	});

	it("skips oversized files and respects file/total limits", async () => {
		const { result } = await collect(
			{
				"package.json": '{"name":"demo"}',
				"README.md": "12345678901234567890",
				"src/a.ts": "12345678",
				"src/b.ts": "12345678",
			},
			["package.json", "README.md", "src/a.ts", "src/b.ts"],
			{ maxFiles: 10, maxFileBytes: 15, maxTotalBytes: 30 },
		);
		expect(Object.keys(result.files)).toEqual(["package.json", "src/a.ts"]);
		expect(result.stats.large).toBe(1);
		expect(result.stats.truncated).toBe(true);
		expect(result.stats.totalBytes).toBeLessThanOrEqual(30);
	});

	it("stops at maxFiles and truncates the list", async () => {
		const files = {
			"package.json": "{}",
			"README.md": "# Demo",
			"src/a.ts": "const a = 1;",
		};
		const { result } = await collect(files, Object.keys(files), {
			maxFiles: 2,
			maxFileBytes: 100,
			maxTotalBytes: 100,
		});
		expect(Object.keys(result.files)).toEqual(["package.json", "README.md"]);
		expect(result.stats.truncated).toBe(true);
	});

	it("skips unsafe paths, missing files and unreadable files", async () => {
		const { result } = await collect({ "package.json": "{}" }, [
			"package.json",
			"../outside.txt",
			"missing.ts",
			"./src/a.ts",
		]);
		expect(Object.keys(result.files)).toEqual(["package.json"]);
		expect(result.stats.skipped).toBeGreaterThanOrEqual(1);
	});

	it("exposes bounded default limits", () => {
		expect(REPOSITORY_READ_LIMITS).toEqual({
			maxFiles: 80,
			maxFileBytes: 64 * 1024,
			maxTotalBytes: 512 * 1024,
		});
	});
});
