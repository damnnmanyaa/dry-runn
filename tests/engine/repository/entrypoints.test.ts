import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
	detectEntryPointsAndRoutes,
	type RouteFinding,
} from "../../../src/engine/repository/entrypoints.js";

const fixtureRoot = new URL("../../fixtures/structure/", import.meta.url)
	.pathname;

async function loadStructureFixture(): Promise<{
	paths: string[];
	files: Record<string, string>;
}> {
	const entries = await readdir(fixtureRoot, {
		recursive: true,
		withFileTypes: true,
	});
	const paths: string[] = [];
	const files: Record<string, string> = {};
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		const path = relative(fixtureRoot, join(entry.parentPath, entry.name))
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

function routesOf(
	result: ReturnType<typeof detectEntryPointsAndRoutes>,
): RouteFinding[] {
	return result.routes.value ?? [];
}

describe("detectEntryPointsAndRoutes", () => {
	it("analyses the structure fixture", async () => {
		const result = detectEntryPointsAndRoutes(await loadStructureFixture());
		expect(result.entryPoints.status).toBe("verified");
		expect(result.entryPoints.value).toEqual(["src/index.ts"]);
		expect(result.entryPoints.evidence[0]).toMatchObject({
			kind: "file",
			path: "src/index.ts",
		});

		const routes = routesOf(result);
		expect(routes).toEqual([
			{
				framework: "Next.js (app router)",
				method: null,
				route: "/",
				file: "app/page.tsx",
				line: null,
			},
		]);

		expect(result.modules.map((module) => module.path)).toEqual([
			"app",
			"config",
			"public",
			"src",
			"tests",
		]);
		expect(result.modules[0]?.summary.status).toBe("inferred");
		expect(result.modules[0]?.summary.evidence[0]?.path).toBe("app");
		expect(result.notes).toEqual([]);
	});

	it("reads main and bin from package.json", () => {
		const result = detectEntryPointsAndRoutes({
			paths: ["package.json", "dist/server.js", "bin/cli.js"],
			files: {
				"package.json": JSON.stringify({
					main: "dist/server.js",
					bin: { dry: "bin/cli.js" },
				}),
			},
		});
		expect(result.entryPoints.value).toEqual(["bin/cli.js", "dist/server.js"]);
		expect(result.entryPoints.evidence).toEqual([
			{ kind: "manifest", path: "package.json", detail: "main" },
			{ kind: "manifest", path: "package.json", detail: "bin.dry" },
		]);
	});

	it("maps Next.js app router files including groups and dynamic segments", () => {
		const result = detectEntryPointsAndRoutes({
			paths: [
				"app/page.tsx",
				"app/about/page.tsx",
				"app/users/[id]/page.tsx",
				"app/(marketing)/pricing/page.tsx",
				"app/docs/[...slug]/page.tsx",
			],
			files: {},
		});
		expect(routesOf(result).map((route) => route.route)).toEqual([
			"/",
			"/about",
			"/docs/:slug*",
			"/pricing",
			"/users/:id",
		]);
		expect(new Set(routesOf(result).map((route) => route.framework))).toEqual(
			new Set(["Next.js (app router)"]),
		);
	});

	it("maps Next.js pages router and API routes, skipping special pages", () => {
		const result = detectEntryPointsAndRoutes({
			paths: [
				"pages/index.tsx",
				"pages/blog/[slug].tsx",
				"pages/_app.tsx",
				"pages/_document.tsx",
				"pages/api/health.ts",
			],
			files: {},
		});
		expect(routesOf(result)).toEqual([
			{
				framework: "Next.js (pages router)",
				method: null,
				route: "/",
				file: "pages/index.tsx",
				line: null,
			},
			{
				framework: "Next.js API route",
				method: null,
				route: "/api/health",
				file: "pages/api/health.ts",
				line: null,
			},
			{
				framework: "Next.js (pages router)",
				method: null,
				route: "/blog/:slug",
				file: "pages/blog/[slug].tsx",
				line: null,
			},
		]);
	});

	it("maps Astro, SvelteKit and Nuxt file routes", () => {
		const astro = detectEntryPointsAndRoutes({
			paths: ["src/pages/index.astro", "src/pages/blog/[slug].astro"],
			files: {},
		});
		expect(
			routesOf(astro).map((route) => [route.framework, route.route]),
		).toEqual([
			["Astro", "/"],
			["Astro", "/blog/:slug"],
		]);

		const svelte = detectEntryPointsAndRoutes({
			paths: [
				"src/routes/+page.svelte",
				"src/routes/about/+page.svelte",
				"src/routes/(app)/settings/+page.svelte",
			],
			files: {},
		});
		expect(routesOf(svelte).map((route) => route.route)).toEqual([
			"/",
			"/about",
			"/settings",
		]);

		const nuxt = detectEntryPointsAndRoutes({
			paths: ["pages/index.vue", "pages/users/[id].vue"],
			files: {},
		});
		expect(routesOf(nuxt).map((route) => route.route)).toEqual([
			"/",
			"/users/:id",
		]);
	});

	it("finds express/fastify-style route registrations with line numbers", () => {
		const result = detectEntryPointsAndRoutes({
			paths: ["src/app.ts"],
			files: {
				"src/app.ts": [
					'import express from "express";',
					"const app = express();",
					'app.get("/health", (req, res) => res.send("ok"));',
					"// comment",
					"router.post('/api/users', handler);",
					'app.all("/any", handler);',
				].join("\n"),
			},
		});
		expect(routesOf(result)).toEqual([
			{
				framework: "route registration (express/fastify/koa style)",
				method: null,
				route: "/any",
				file: "src/app.ts",
				line: 6,
			},
			{
				framework: "route registration (express/fastify/koa style)",
				method: "POST",
				route: "/api/users",
				file: "src/app.ts",
				line: 5,
			},
			{
				framework: "route registration (express/fastify/koa style)",
				method: "GET",
				route: "/health",
				file: "src/app.ts",
				line: 3,
			},
		]);
	});

	it("reports unavailable entry points and routes when nothing is found", () => {
		const result = detectEntryPointsAndRoutes({
			paths: ["README.md"],
			files: {},
		});
		expect(result.entryPoints.status).toBe("unavailable");
		expect(result.entryPoints.value).toBeNull();
		expect(result.entryPoints.note).toMatch(/no entry points/);
		expect(result.routes.status).toBe("unavailable");
		expect(result.routes.note).toMatch(/no route definitions/);
		expect(result.modules).toEqual([]);
	});

	it("does not guess routes from unsupported layouts", () => {
		const result = detectEntryPointsAndRoutes({
			paths: ["routes/users.ts", "src/controllers/users.ts"],
			files: { "routes/users.ts": "export const users = [];\n" },
		});
		expect(result.routes.status).toBe("unavailable");
	});

	it("reports an unparsable package.json and still uses conventional entry points", () => {
		const result = detectEntryPointsAndRoutes({
			paths: ["package.json", "src/index.js"],
			files: { "package.json": "{ bad" },
		});
		expect(result.notes.join(" ")).toMatch(/package\.json could not be parsed/);
		expect(result.entryPoints.value).toEqual(["src/index.js"]);
	});

	it("is deterministic", () => {
		const input = {
			paths: [
				"src/index.ts",
				"app/page.tsx",
				"app/about/page.tsx",
				"src/app.ts",
			],
			files: { "src/app.ts": 'app.get("/x", handler);\n' },
		};
		expect(detectEntryPointsAndRoutes(input)).toEqual(
			detectEntryPointsAndRoutes(input),
		);
	});
});
