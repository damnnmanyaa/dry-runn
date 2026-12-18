import {
	type Evidence,
	evidence,
	inferred,
	type ModuleSummary,
	type Reported,
	unavailable,
	verified,
} from "../../report/schema.js";
import { DIRECTORY_PURPOSES } from "./structure.js";

export interface EntryPointsInput {
	paths: string[];
	files?: Record<string, string>;
}

export interface RouteFinding {
	framework: string;
	method: string | null;
	route: string;
	file: string;
	line: number | null;
}

export interface EntryPointsAnalysis {
	entryPoints: Reported<string[]>;
	routes: Reported<RouteFinding[]>;
	modules: ModuleSummary[];
	notes: string[];
}

export const ROUTE_SCAN_LIMITS = {
	maxFiles: 100,
	maxFileChars: 200_000,
} as const;

const CONVENTIONAL_ENTRY_POINTS = [
	"src/index.ts",
	"src/index.js",
	"src/server.ts",
	"src/server.js",
	"src/main.ts",
	"src/main.js",
	"src/app.ts",
	"src/app.js",
	"server.ts",
	"server.js",
	"app.ts",
	"app.js",
	"main.ts",
	"main.js",
	"index.ts",
	"index.js",
	"index.html",
];

const MODULE_DIRECTORY_PURPOSES: Record<string, string> = {
	...DIRECTORY_PURPOSES,
	middleware: "request middleware",
	hooks: "reusable hooks",
	store: "state or data store",
	stores: "state or data stores",
	types: "shared type definitions",
};

const SOURCE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const ROUTE_REGISTRATION =
	/\b(?:app|router|server|fastify|api)\.(get|post|put|patch|delete|options|head|all)\s*\(\s*["'`]([^"'`]+)["'`]/i;

export function detectEntryPointsAndRoutes(
	input: EntryPointsInput,
): EntryPointsAnalysis {
	const paths = normalizePaths(input.paths);
	const files = input.files ?? {};
	const notes: string[] = [];

	const entryEvidence: Evidence[] = [];
	const entryPaths = new Set<string>();

	if (files["package.json"] !== undefined) {
		const manifest = parseManifest(files["package.json"], notes);
		if (manifest) {
			if (manifest.main) {
				entryPaths.add(manifest.main);
				entryEvidence.push(evidence("manifest", "package.json", "main"));
			}
			for (const [name, path] of manifest.bin) {
				entryPaths.add(path);
				entryEvidence.push(evidence("manifest", "package.json", `bin.${name}`));
			}
		}
	}
	for (const candidate of CONVENTIONAL_ENTRY_POINTS) {
		if (!paths.has(candidate) || entryPaths.has(candidate)) continue;
		if (isRouteOnlyFile(candidate)) continue;
		entryPaths.add(candidate);
		entryEvidence.push(evidence("file", candidate, "conventional entry file"));
	}

	const routes = new Map<string, RouteFinding>();
	const addRoute = (finding: RouteFinding): void => {
		const key = `${finding.framework}|${finding.method ?? ""}|${finding.route}|${finding.file}|${finding.line ?? ""}`;
		if (!routes.has(key)) routes.set(key, finding);
	};

	for (const path of [...paths].sort()) {
		const fileBased = routeFromFilePath(path);
		if (fileBased) addRoute(fileBased);
	}

	const scannedFiles = [...paths]
		.filter((path) => SOURCE_FILE.test(path) && files[path] !== undefined)
		.sort()
		.slice(0, ROUTE_SCAN_LIMITS.maxFiles);
	for (const path of scannedFiles) {
		const content = (files[path] ?? "").slice(
			0,
			ROUTE_SCAN_LIMITS.maxFileChars,
		);
		const lines = content.split("\n");
		for (const [index, line] of lines.entries()) {
			const match = ROUTE_REGISTRATION.exec(line);
			if (!match) continue;
			const method = (match[1] ?? "").toUpperCase();
			const route = match[2] ?? "/";
			addRoute({
				framework: "route registration (express/fastify/koa style)",
				method: method === "ALL" ? null : method,
				route,
				file: path,
				line: index + 1,
			});
		}
	}

	const sortedRoutes = [...routes.values()].sort(
		(a, b) =>
			a.route.localeCompare(b.route, "en") ||
			(a.method ?? "").localeCompare(b.method ?? "", "en") ||
			a.file.localeCompare(b.file, "en") ||
			(a.line ?? 0) - (b.line ?? 0),
	);

	const modules = detectModules(paths);

	return {
		entryPoints: entryPaths.size
			? verified([...entryPaths].sort(), dedupeEvidence(entryEvidence))
			: unavailable("no entry points detected"),
		routes: sortedRoutes.length
			? verified(
					sortedRoutes,
					dedupeEvidence(
						sortedRoutes.map((route) =>
							evidence(
								"file",
								route.file,
								`${route.framework}: ${route.method ? `${route.method} ` : ""}${route.route}${route.line ? ` (line ${route.line})` : ""}`,
							),
						),
					),
				)
			: unavailable("no route definitions detected"),
		modules,
		notes,
	};
}

interface ParsedManifest {
	main: string | null;
	bin: [string, string][];
}

function parseManifest(raw: string, notes: string[]): ParsedManifest | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		notes.push("package.json could not be parsed");
		return null;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		notes.push("package.json is not a JSON object");
		return null;
	}
	const record = parsed as Record<string, unknown>;
	const main =
		typeof record.main === "string" ? normalizePath(record.main) : null;
	const bin: [string, string][] = [];
	if (typeof record.bin === "string") {
		bin.push(["bin", normalizePath(record.bin)]);
	} else if (
		typeof record.bin === "object" &&
		record.bin !== null &&
		!Array.isArray(record.bin)
	) {
		for (const [name, value] of Object.entries(record.bin)) {
			if (typeof value === "string") bin.push([name, normalizePath(value)]);
		}
	}
	return { main, bin };
}

function isRouteOnlyFile(path: string): boolean {
	return (
		/^(src\/)?app\/(?:.*\/)?page\.(tsx|ts|jsx|js)$/.test(path) ||
		/^(src\/)?pages\//.test(path)
	);
}

function routeFromFilePath(path: string): RouteFinding | null {
	const nextApp = /^(?:src\/)?app\/(.+)\/page\.(tsx|ts|jsx|js)$/.exec(path);
	if (nextApp?.[1]) return fileRoute(path, "Next.js (app router)", nextApp[1]);
	if (/^(?:src\/)?app\/page\.(tsx|ts|jsx|js)$/.test(path)) {
		return {
			framework: "Next.js (app router)",
			method: null,
			route: "/",
			file: path,
			line: null,
		};
	}

	const nextPages = /^(?:src\/)?pages\/(.+)\.(tsx|ts|jsx|js|mdx)$/.exec(path);
	if (nextPages?.[1]) {
		const segments = nextPages[1].split("/");
		const last = segments.at(-1) ?? "";
		if (last.startsWith("_")) return null;
		const isApi = segments[0] === "api";
		const cleaned = [...segments];
		if (cleaned.at(-1) === "index") cleaned.pop();
		return {
			framework: isApi ? "Next.js API route" : "Next.js (pages router)",
			method: null,
			route: toRoute(cleaned),
			file: path,
			line: null,
		};
	}

	const astro = /^(?:src\/)?pages\/(.+)\.(astro|md|mdx|html)$/.exec(path);
	if (astro?.[1]) return fileRoute(path, "Astro", astro[1]);

	const svelte = /^(?:src\/)?routes\/(?:(.+)\/)?\+page\.(svelte|ts|js)$/.exec(
		path,
	);
	if (svelte) return fileRoute(path, "SvelteKit", svelte[1] ?? "");

	const nuxt = /^(?:app\/)?pages\/(.+)\.vue$/.exec(path);
	if (nuxt?.[1]) return fileRoute(path, "Nuxt", nuxt[1]);

	return null;
}

function fileRoute(file: string, framework: string, raw: string): RouteFinding {
	const segments = raw
		.split("/")
		.filter((segment) => !/^\(.+\)$/.test(segment))
		.filter((segment) => segment !== "index");
	return {
		framework,
		method: null,
		route: toRoute(segments),
		file,
		line: null,
	};
}

function toRoute(segments: string[]): string {
	const mapped = segments.map((segment) => {
		if (/^\[\[\.\.\.(.+)\]\]$/.test(segment))
			return `:${/^\[\[\.\.\.(.+)\]\]$/.exec(segment)?.[1] ?? ""}*`;
		if (/^\[\.\.\.(.+)\]$/.test(segment))
			return `:${/^\[\.\.\.(.+)\]$/.exec(segment)?.[1] ?? ""}*`;
		if (/^\[(.+)\]$/.test(segment))
			return `:${/^\[(.+)\]$/.exec(segment)?.[1] ?? ""}`;
		return segment;
	});
	return `/${mapped.join("/")}`;
}

function detectModules(paths: Set<string>): ModuleSummary[] {
	const directories = new Set<string>();
	for (const path of paths) {
		const segments = path.split("/");
		if (segments.length > 1 && segments[0]) directories.add(segments[0]);
	}
	const modules: ModuleSummary[] = [];
	for (const directory of [...directories].sort()) {
		const purpose = MODULE_DIRECTORY_PURPOSES[directory];
		if (!purpose) continue;
		modules.push({
			path: directory,
			summary: inferred(`conventional directory: ${purpose}`, [
				evidence("file", directory, "conventional directory name"),
			]),
		});
	}
	return modules;
}

function normalizePaths(paths: string[]): Set<string> {
	const result = new Set<string>();
	for (const raw of paths) {
		const path = normalizePath(raw);
		if (path !== "") result.add(path);
	}
	return result;
}

function normalizePath(raw: string): string {
	return raw
		.trim()
		.replace(/^\.\//, "")
		.replace(/^\/+/, "")
		.replace(/\/+/g, "/");
}

function dedupeEvidence(items: Evidence[]): Evidence[] {
	const seen = new Set<string>();
	const result: Evidence[] = [];
	for (const item of items) {
		const key = `${item.kind}|${item.path ?? ""}|${item.detail ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(item);
	}
	return result;
}
