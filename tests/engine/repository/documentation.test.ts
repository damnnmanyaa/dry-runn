import { describe, expect, it } from "vitest";
import { analyzeDocumentation } from "../../../src/engine/repository/documentation.js";

describe("analyzeDocumentation", () => {
	it("analyses a README and docs folder with links and mentions", () => {
		const result = analyzeDocumentation({
			paths: [
				"README.md",
				"docs/installation.md",
				"docs/api.md",
				"docs/architecture.md",
			],
			files: {
				"README.md": [
					"# Widget Toolkit",
					"",
					"[![badge](https://img.shields.io/x)](https://x)",
					"",
					"Widget Toolkit helps developers build *fast* widgets with [minimal setup](https://example.com).",
					"",
					"## Installation",
					"See the [Installation Guide](docs/installation.md).",
					"",
					"## Development",
					"Run `npm install` then `npm run dev`.",
					"",
					"```bash",
					"npm test",
					"```",
				].join("\n"),
				"docs/installation.md": "# Installation\n\nRun `npm install`.\n",
				"docs/api.md":
					"# API\n\nSee the [reference](https://example.com/docs) and run `yarn install`.\n",
				"docs/architecture.md": "# Architecture\n\nComponents overview.\n",
			},
		});

		expect(result.description).toMatchObject({ status: "verified" });
		expect(result.description.value).toMatchObject({
			text: "Widget Toolkit helps developers build fast widgets with minimal setup.",
			sourceBasis: "readme",
		});
		expect(result.description.evidence[0]).toMatchObject({
			kind: "documentation",
			path: "README.md",
		});

		const files = result.files.value ?? [];
		expect(files.map((file) => [file.path, file.kind])).toEqual([
			["README.md", "readme"],
			["docs/api.md", "guide"],
			["docs/architecture.md", "guide"],
			["docs/installation.md", "guide"],
		]);
		expect(files[0]?.headings).toEqual([
			"Widget Toolkit",
			"Installation",
			"Development",
		]);

		const guides = result.guides.value ?? [];
		expect(
			guides.map((guide) => [guide.category, guide.target, guide.source]),
		).toEqual([
			["api", "docs/api.md", "filename"],
			["architecture", "docs/architecture.md", "filename"],
			["installation", "docs/installation.md", "link"],
		]);
		expect(guides[2]).toMatchObject({
			label: "Installation Guide",
			file: "README.md",
			line: 8,
		});

		expect(result.mentions.value).toEqual([
			{
				kind: "install",
				command: "yarn install",
				file: "docs/api.md",
				line: 3,
			},
			{
				kind: "install",
				command: "npm install",
				file: "docs/installation.md",
				line: 3,
			},
			{ kind: "install", command: "npm install", file: "README.md", line: 11 },
			{ kind: "run", command: "npm run dev", file: "README.md", line: 11 },
			{ kind: "test", command: "npm test", file: "README.md", line: 14 },
		]);

		expect(result.missing).toEqual([]);
		expect(result.notes).toEqual([]);
	});

	it("falls back to docs/index.md and reports the missing README", () => {
		const result = analyzeDocumentation({
			paths: ["docs/index.md"],
			files: { "docs/index.md": "# Docs Index\n\nIndex summary paragraph.\n" },
		});
		expect(result.description.value).toEqual({
			text: "Index summary paragraph.",
			sourceBasis: "index_md",
		});
		expect(result.files.value?.map((file) => file.path)).toEqual([
			"docs/index.md",
		]);
		expect(result.guides.status).toBe("unavailable");
		expect(result.mentions.status).toBe("unavailable");
		expect(result.missing).toEqual([
			"no README file found",
			"no installation instructions found in documentation",
			"no run instructions found in documentation",
			"no test instructions found in documentation",
		]);
	});

	it("reports everything missing for a repository without documentation", () => {
		const result = analyzeDocumentation({ paths: ["src/index.ts"], files: {} });
		expect(result.description.status).toBe("unavailable");
		expect(result.files.status).toBe("unavailable");
		expect(result.guides.status).toBe("unavailable");
		expect(result.mentions.status).toBe("unavailable");
		expect(result.missing).toEqual([
			"no README file found",
			"no documentation directory found",
			"no installation instructions found in documentation",
			"no run instructions found in documentation",
			"no test instructions found in documentation",
		]);
	});

	it("cleans markdown and ignores headings inside code fences", () => {
		const result = analyzeDocumentation({
			paths: ["README.md"],
			files: {
				"README.md": [
					"# Title",
					"[![b](x)](y)",
					"<center>html</center>",
					"",
					"A **bold** tool for [testing](https://x) things.",
					"",
					"```sh",
					"# not a heading",
					"npm install",
					"```",
				].join("\n"),
			},
		});
		expect(result.description.value?.text).toBe(
			"A bold tool for testing things.",
		);
		expect(result.files.value?.[0]?.headings).toEqual(["Title"]);
		expect(result.mentions.value).toEqual([
			{ kind: "install", command: "npm install", file: "README.md", line: 9 },
		]);
	});

	it("notes documentation files whose content was not provided", () => {
		const result = analyzeDocumentation({
			paths: ["README.md", "docs/install.md"],
			files: {
				"README.md": "# Tool\n\nDoes a thing.\n\n```bash\nnpm test\n```\n",
			},
		});
		expect(result.notes).toContain(
			"documentation content was not provided for docs/install.md",
		);
		expect(result.files.value?.map((file) => file.path)).toEqual([
			"README.md",
			"docs/install.md",
		]);
		expect(result.guides.value).toEqual([
			{
				label: "install.md",
				target: "docs/install.md",
				file: "docs/install.md",
				line: null,
				category: "installation",
				source: "filename",
			},
		]);
	});

	it("bounds documentation files and content length", () => {
		const result = analyzeDocumentation(
			{
				paths: ["README.md", "docs/a.md", "docs/b.md", "docs/installation.md"],
				files: {
					"README.md": `# Title\n\n${"x".repeat(200)}\n`,
					"docs/a.md": "# A\n",
					"docs/b.md": "# B\n",
					"docs/installation.md": "# Installation\n",
				},
			},
			{ maxFiles: 2, maxChars: 50 },
		);
		expect(result.files.value?.map((file) => file.path)).toEqual([
			"README.md",
			"docs/a.md",
		]);
		expect(result.notes).toEqual([
			"documentation limited to the first 2 files; 2 omitted",
			"documentation content truncated for README.md",
		]);
		expect(result.missing).toContain(
			"no installation instructions found in documentation",
		);
	});

	it("is deterministic", () => {
		const input = {
			paths: ["README.md", "docs/api.md"],
			files: {
				"README.md": "# Tool\n\nA tool.\n\n## Setup\n\n`npm install`\n",
				"docs/api.md": "# API\n\nUse `npm run dev`.\n",
			},
		};
		expect(analyzeDocumentation(input)).toEqual(analyzeDocumentation(input));
	});
});
