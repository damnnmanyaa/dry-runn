import {
	type Evidence,
	emptyTechnologyStack,
	evidence,
	inferred,
	type Reported,
	type Technology,
	type TechnologyCategory,
	type TechnologyStack,
	unavailable,
	verified,
} from "../../report/schema.js";

export interface StackDetectionInput {
	paths: string[];
	files?: Record<string, string>;
}

export interface StackAnalysis {
	stack: TechnologyStack;
	notes: string[];
}

interface DependencyRule {
	dependency: string;
	name: string;
	category: TechnologyCategory;
	purpose: string;
}

const DEPENDENCY_RULES: DependencyRule[] = [
	{
		dependency: "next",
		name: "Next.js",
		category: "frontend",
		purpose: "React framework for server-rendered and static apps",
	},
	{
		dependency: "react",
		name: "React",
		category: "frontend",
		purpose: "UI component library",
	},
	{
		dependency: "vue",
		name: "Vue",
		category: "frontend",
		purpose: "UI framework",
	},
	{
		dependency: "nuxt",
		name: "Nuxt",
		category: "frontend",
		purpose: "Vue application framework",
	},
	{
		dependency: "svelte",
		name: "Svelte",
		category: "frontend",
		purpose: "UI framework",
	},
	{
		dependency: "@sveltejs/kit",
		name: "SvelteKit",
		category: "frontend",
		purpose: "Svelte application framework",
	},
	{
		dependency: "@angular/core",
		name: "Angular",
		category: "frontend",
		purpose: "application framework",
	},
	{
		dependency: "astro",
		name: "Astro",
		category: "frontend",
		purpose: "content-focused web framework",
	},
	{
		dependency: "solid-js",
		name: "Solid",
		category: "frontend",
		purpose: "UI framework",
	},
	{
		dependency: "preact",
		name: "Preact",
		category: "frontend",
		purpose: "UI component library",
	},
	{
		dependency: "gatsby",
		name: "Gatsby",
		category: "frontend",
		purpose: "static site framework",
	},
	{
		dependency: "@remix-run/react",
		name: "Remix",
		category: "frontend",
		purpose: "web application framework",
	},
	{
		dependency: "tailwindcss",
		name: "Tailwind CSS",
		category: "frontend",
		purpose: "utility-first CSS framework",
	},
	{
		dependency: "express",
		name: "Express",
		category: "backend",
		purpose: "web framework for Node.js",
	},
	{
		dependency: "fastify",
		name: "Fastify",
		category: "backend",
		purpose: "web framework for Node.js",
	},
	{
		dependency: "koa",
		name: "Koa",
		category: "backend",
		purpose: "web framework for Node.js",
	},
	{
		dependency: "@nestjs/core",
		name: "NestJS",
		category: "backend",
		purpose: "server-side application framework",
	},
	{
		dependency: "hono",
		name: "Hono",
		category: "backend",
		purpose: "web framework",
	},
	{
		dependency: "@hapi/hapi",
		name: "hapi",
		category: "backend",
		purpose: "web framework for Node.js",
	},
	{
		dependency: "@strapi/strapi",
		name: "Strapi",
		category: "backend",
		purpose: "headless CMS and backend framework",
	},
	{
		dependency: "@apollo/server",
		name: "Apollo Server",
		category: "backend",
		purpose: "GraphQL server",
	},
	{
		dependency: "socket.io",
		name: "Socket.IO",
		category: "backend",
		purpose: "real-time event server",
	},
	{
		dependency: "vite",
		name: "Vite",
		category: "build_tool",
		purpose: "frontend build tool and dev server",
	},
	{
		dependency: "webpack",
		name: "Webpack",
		category: "build_tool",
		purpose: "module bundler",
	},
	{
		dependency: "rollup",
		name: "Rollup",
		category: "build_tool",
		purpose: "module bundler",
	},
	{
		dependency: "esbuild",
		name: "esbuild",
		category: "build_tool",
		purpose: "bundler and minifier",
	},
	{
		dependency: "parcel",
		name: "Parcel",
		category: "build_tool",
		purpose: "zero-config bundler",
	},
	{
		dependency: "turbo",
		name: "Turborepo",
		category: "build_tool",
		purpose: "monorepo task runner",
	},
	{
		dependency: "tsup",
		name: "tsup",
		category: "build_tool",
		purpose: "TypeScript bundler",
	},
	{
		dependency: "nx",
		name: "Nx",
		category: "build_tool",
		purpose: "monorepo build system",
	},
	{
		dependency: "eslint",
		name: "ESLint",
		category: "build_tool",
		purpose: "code linter",
	},
	{
		dependency: "biome",
		name: "Biome",
		category: "build_tool",
		purpose: "formatter and linter",
	},
	{
		dependency: "vitest",
		name: "Vitest",
		category: "testing",
		purpose: "unit test runner",
	},
	{
		dependency: "jest",
		name: "Jest",
		category: "testing",
		purpose: "test runner",
	},
	{
		dependency: "mocha",
		name: "Mocha",
		category: "testing",
		purpose: "test runner",
	},
	{
		dependency: "jasmine",
		name: "Jasmine",
		category: "testing",
		purpose: "test runner",
	},
	{
		dependency: "@playwright/test",
		name: "Playwright",
		category: "testing",
		purpose: "browser test runner",
	},
	{
		dependency: "cypress",
		name: "Cypress",
		category: "testing",
		purpose: "browser test runner",
	},
	{
		dependency: "ava",
		name: "AVA",
		category: "testing",
		purpose: "test runner",
	},
	{
		dependency: "pg",
		name: "PostgreSQL",
		category: "database",
		purpose: "database client (node-postgres)",
	},
	{
		dependency: "mysql2",
		name: "MySQL",
		category: "database",
		purpose: "database client (mysql2)",
	},
	{
		dependency: "mysql",
		name: "MySQL",
		category: "database",
		purpose: "database client (mysql)",
	},
	{
		dependency: "sqlite3",
		name: "SQLite",
		category: "database",
		purpose: "embedded database",
	},
	{
		dependency: "better-sqlite3",
		name: "SQLite",
		category: "database",
		purpose: "embedded database",
	},
	{
		dependency: "mongodb",
		name: "MongoDB",
		category: "database",
		purpose: "database driver",
	},
	{
		dependency: "mongoose",
		name: "Mongoose",
		category: "database",
		purpose: "MongoDB object modelling",
	},
	{
		dependency: "prisma",
		name: "Prisma",
		category: "database",
		purpose: "ORM and schema toolkit",
	},
	{
		dependency: "@prisma/client",
		name: "Prisma",
		category: "database",
		purpose: "ORM and schema toolkit",
	},
	{
		dependency: "sequelize",
		name: "Sequelize",
		category: "database",
		purpose: "ORM",
	},
	{
		dependency: "typeorm",
		name: "TypeORM",
		category: "database",
		purpose: "ORM",
	},
	{
		dependency: "knex",
		name: "Knex",
		category: "database",
		purpose: "query builder",
	},
	{
		dependency: "drizzle-orm",
		name: "Drizzle ORM",
		category: "database",
		purpose: "ORM",
	},
	{
		dependency: "redis",
		name: "Redis",
		category: "database",
		purpose: "in-memory data store client",
	},
	{
		dependency: "ioredis",
		name: "Redis",
		category: "database",
		purpose: "in-memory data store client",
	},
	{
		dependency: "typescript",
		name: "TypeScript",
		category: "language",
		purpose: "typed superset of JavaScript",
	},
];

const EXTENSION_LANGUAGES: {
	extensions: string[];
	name: string;
	purpose: string;
}[] = [
	{
		extensions: [".ts", ".tsx"],
		name: "TypeScript",
		purpose: "source files with a TypeScript extension",
	},
	{
		extensions: [".js", ".jsx", ".mjs", ".cjs"],
		name: "JavaScript",
		purpose: "source files with a JavaScript extension",
	},
	{
		extensions: [".py"],
		name: "Python",
		purpose: "source files with a Python extension",
	},
	{
		extensions: [".java"],
		name: "Java",
		purpose: "source files with a Java extension",
	},
	{
		extensions: [".go"],
		name: "Go",
		purpose: "source files with a Go extension",
	},
	{
		extensions: [".rs"],
		name: "Rust",
		purpose: "source files with a Rust extension",
	},
	{
		extensions: [".rb"],
		name: "Ruby",
		purpose: "source files with a Ruby extension",
	},
	{
		extensions: [".php"],
		name: "PHP",
		purpose: "source files with a PHP extension",
	},
	{
		extensions: [".cs"],
		name: "C#",
		purpose: "source files with a C# extension",
	},
];

const LOCKFILES: { file: string; manager: string }[] = [
	{ file: "package-lock.json", manager: "npm" },
	{ file: "yarn.lock", manager: "yarn" },
	{ file: "pnpm-lock.yaml", manager: "pnpm" },
];

const IGNORED_SEGMENTS = new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	"out",
	"coverage",
	".next",
]);
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:[-+].*)?$/;

export function detectTechnologyStack(
	input: StackDetectionInput,
): StackAnalysis {
	const paths = normalizePaths(input.paths);
	const files = input.files ?? {};
	const notes: string[] = [];
	const categories = emptyTechnologyStack();
	const index = new Map<
		string,
		{ category: TechnologyCategory; technology: Technology }
	>();

	const add = (category: TechnologyCategory, technology: Technology): void => {
		const key = `${category}:${technology.name}`;
		const existing = index.get(key);
		if (!existing) {
			index.set(key, { category, technology });
			return;
		}
		const target = existing.technology;
		for (const item of technology.evidence) {
			if (!target.evidence.some((seen) => sameEvidence(seen, item)))
				target.evidence.push(item);
		}
		if (
			target.version.status === "unavailable" &&
			technology.version.status !== "unavailable"
		) {
			target.version = technology.version;
		}
	};

	const manifest = parsePackageJson(files["package.json"], notes);
	if (manifest) detectFromManifest(manifest, add);
	for (const lockfile of LOCKFILES) {
		if (!paths.has(lockfile.file)) continue;
		if (manifest?.packageManager) {
			if (manifest.packageManager.name !== lockfile.manager) {
				notes.push(
					`packageManager field declares ${manifest.packageManager.name} but lockfile ${lockfile.file} suggests ${lockfile.manager}; using ${manifest.packageManager.name} from the packageManager field`,
				);
			}
			continue;
		}
		add("package_manager", {
			name: lockfile.manager,
			version: unavailable("version not declared"),
			purpose: inferred("package manager selected by lockfile", [
				evidence("file", lockfile.file, "lockfile present"),
			]),
			evidence: [evidence("file", lockfile.file, "lockfile present")],
		});
	}
	detectFromFiles(paths, files, add);
	detectFromExtensions(paths, add);

	if (
		manifest &&
		!manifest.hasPackageManagerSource &&
		!LOCKFILES.some((lockfile) => paths.has(lockfile.file))
	) {
		notes.push(
			"package.json found without a lockfile or packageManager field: package manager not determined",
		);
	}

	for (const entry of index.values()) {
		categories[entry.category].push(entry.technology);
	}
	for (const category of Object.keys(categories) as TechnologyCategory[]) {
		categories[category].sort((a, b) => a.name.localeCompare(b.name, "en"));
	}
	if (Object.values(categories).every((entries) => entries.length === 0)) {
		notes.push(
			"no technology manifests or recognised source files were detected",
		);
	}
	return { stack: { categories }, notes };
}

interface ParsedManifest {
	dependencies: Map<string, { field: string; specifier: string }>;
	enginesNode: string | null;
	packageManager: { name: string; version: string | null } | null;
	hasPackageManagerSource: boolean;
}

function parsePackageJson(
	raw: string | undefined,
	notes: string[],
): ParsedManifest | null {
	if (raw === undefined) return null;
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
	const dependencies = new Map<string, { field: string; specifier: string }>();
	for (const field of ["dependencies", "devDependencies"]) {
		const group = record[field];
		if (typeof group !== "object" || group === null || Array.isArray(group))
			continue;
		for (const [name, value] of Object.entries(group)) {
			if (typeof value === "string")
				dependencies.set(name, { field, specifier: value });
		}
	}
	const engines = record.engines;
	const enginesNode =
		typeof engines === "object" &&
		engines !== null &&
		!Array.isArray(engines) &&
		typeof (engines as Record<string, unknown>).node === "string"
			? ((engines as Record<string, unknown>).node as string)
			: null;
	const packageManagerRaw = record.packageManager;
	let packageManager: ParsedManifest["packageManager"] = null;
	if (typeof packageManagerRaw === "string") {
		const [name = "", version = ""] = packageManagerRaw.split("@");
		if (name !== "") packageManager = { name, version: version || null };
	}
	return {
		dependencies,
		enginesNode,
		packageManager,
		hasPackageManagerSource: packageManager !== null,
	};
}

type AddTechnology = (
	category: TechnologyCategory,
	technology: Technology,
) => void;

function detectFromManifest(
	manifest: ParsedManifest,
	add: AddTechnology,
): void {
	for (const rule of DEPENDENCY_RULES) {
		const found = manifest.dependencies.get(rule.dependency);
		if (!found) continue;
		const source = evidence(
			"manifest",
			"package.json",
			`${found.field}.${rule.dependency}`,
		);
		add(rule.category, {
			name: rule.name,
			version: versionValue(found.specifier, source),
			purpose: inferred(rule.purpose, [source]),
			evidence: [source],
		});
	}

	const nodeSource = manifest.enginesNode
		? evidence("manifest", "package.json", "engines.node")
		: evidence("manifest", "package.json");
	add("language", {
		name: "Node.js",
		version: manifest.enginesNode
			? versionValue(manifest.enginesNode, nodeSource)
			: unavailable("not declared"),
		purpose: inferred("JavaScript runtime", [nodeSource]),
		evidence: [nodeSource],
	});

	if (manifest.packageManager) {
		const source = evidence("manifest", "package.json", "packageManager");
		add("package_manager", {
			name: manifest.packageManager.name,
			version: manifest.packageManager.version
				? verified(manifest.packageManager.version, [source])
				: unavailable("version not declared"),
			purpose: inferred("package manager", [source]),
			evidence: [source],
		});
	}
}

function detectFromFiles(
	paths: Set<string>,
	files: Record<string, string>,
	add: AddTechnology,
): void {
	const addFile = (
		category: TechnologyCategory,
		name: string,
		purpose: string,
		path: string,
		detail: string | null = null,
		version?: Reported<string>,
	): void => {
		const source = evidence("file", path, detail ?? "file present");
		add(category, {
			name,
			version: version ?? unavailable("not declared"),
			purpose: inferred(purpose, [source]),
			evidence: [source],
		});
	};

	if (paths.has("tsconfig.json"))
		addFile(
			"language",
			"TypeScript",
			"TypeScript configuration file",
			"tsconfig.json",
		);
	const viteConfig = [...paths].find((path) => /^vite\.config\./.test(path));
	if (viteConfig)
		addFile("build_tool", "Vite", "Vite configuration file", viteConfig);
	const nextConfig = [...paths].find((path) => /^next\.config\./.test(path));
	if (nextConfig)
		addFile("frontend", "Next.js", "Next.js configuration file", nextConfig);
	const webpackConfig = [...paths].find((path) =>
		/^webpack\.config\./.test(path),
	);
	if (webpackConfig)
		addFile(
			"build_tool",
			"Webpack",
			"Webpack configuration file",
			webpackConfig,
		);
	if (paths.has("biome.json"))
		addFile(
			"build_tool",
			"Biome",
			"formatter and linter configuration file",
			"biome.json",
		);
	const eslintConfig = [...paths].find((path) =>
		/^(\.eslintrc|eslint\.config\.)/.test(path),
	);
	if (eslintConfig)
		addFile("build_tool", "ESLint", "linter configuration file", eslintConfig);

	const dockerfile = [...paths].find((path) =>
		/^Dockerfile(\..+)?$/i.test(path),
	);
	if (dockerfile) {
		const content = files[dockerfile];
		const fromImage = content
			? (/^\s*FROM\s+([^\s]+)/im.exec(content)?.[1] ?? null)
			: null;
		addFile(
			"container",
			"Docker",
			"container build definition",
			dockerfile,
			fromImage ? `FROM ${fromImage}` : "Dockerfile present",
			fromImage
				? verified(fromImage, [
						evidence("file", dockerfile, `FROM ${fromImage}`),
					])
				: unavailable("no base image found"),
		);
	}
	const compose = [...paths].find((path) =>
		/^((docker-)?compose)\.ya?ml$/.test(path),
	);
	if (compose)
		addFile(
			"container",
			"Docker Compose",
			"multi-service container definitions",
			compose,
		);

	const workflow = [...paths].find((path) =>
		/^\.github\/workflows\/.+\.ya?ml$/.test(path),
	);
	if (workflow)
		addFile(
			"infrastructure",
			"GitHub Actions",
			"CI workflow definitions",
			workflow,
		);
	const terraform = [...paths].find((path) => path.endsWith(".tf"));
	if (terraform)
		addFile("infrastructure", "Terraform", "infrastructure as code", terraform);

	if (paths.has(".nvmrc")) {
		const version = files[".nvmrc"]?.trim() ?? "";
		addFile(
			"language",
			"Node.js",
			"JavaScript runtime version pin",
			".nvmrc",
			".nvmrc present",
			version
				? verified(version, [evidence("file", ".nvmrc", "version pin")])
				: unavailable("version not declared"),
		);
	}
}

function detectFromExtensions(paths: Set<string>, add: AddTechnology): void {
	for (const language of EXTENSION_LANGUAGES) {
		const matches = [...paths].filter(
			(path) =>
				!path.split("/").some((segment) => IGNORED_SEGMENTS.has(segment)) &&
				language.extensions.some((extension) =>
					path.toLowerCase().endsWith(extension),
				),
		);
		if (matches.length === 0) continue;
		const first = matches[0] as string;
		const source = evidence(
			"file",
			first,
			`${matches.length} ${matches.length === 1 ? "file" : "files"} with a matching extension`,
		);
		add("language", {
			name: language.name,
			version: unavailable("version not declared"),
			purpose: inferred(language.purpose, [source]),
			evidence: [source],
		});
	}
}

function versionValue(raw: string, source: Evidence): Reported<string> {
	const value = raw.trim();
	if (value === "") return unavailable("version not declared");
	if (EXACT_VERSION.test(value)) return verified(value, [source]);
	const result = verified(value, [source]);
	result.note = "declared range, not an installed version";
	return result;
}

function normalizePaths(paths: string[]): Set<string> {
	const result = new Set<string>();
	for (const raw of paths) {
		const path = raw
			.trim()
			.replace(/^\.\//, "")
			.replace(/^\/+/, "")
			.replace(/\/+/g, "/");
		if (path !== "") result.add(path);
	}
	return result;
}

function sameEvidence(a: Evidence, b: Evidence): boolean {
	return a.kind === b.kind && a.path === b.path && a.detail === b.detail;
}
