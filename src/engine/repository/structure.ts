import {
	evidence,
	type ImportantFile,
	inferred,
	type Reported,
	type TreeEntry,
	verified,
} from "../../report/schema.js";

export interface StructureLimits {
	maxDepth: number;
	maxEntries: number;
	maxChildrenPerDirectory: number;
}

export const STRUCTURE_LIMITS: StructureLimits = {
	maxDepth: 4,
	maxEntries: 300,
	maxChildrenPerDirectory: 60,
};

export const IGNORED_DIRECTORIES = [
	"node_modules",
	".git",
	"dist",
	"build",
	"out",
	"coverage",
	".next",
	".turbo",
	".cache",
	"vendor",
] as const;

const IGNORED = new Set<string>(IGNORED_DIRECTORIES);

export const DIRECTORY_PURPOSES: Record<string, string> = {
	src: "application source code",
	app: "application code or routes",
	pages: "page-based routes",
	components: "reusable UI components",
	routes: "route handlers",
	controllers: "request controllers",
	services: "service layer",
	models: "data models",
	database: "database layer",
	db: "database layer",
	api: "API handlers",
	lib: "shared library code",
	utils: "shared utilities",
	scripts: "project scripts",
	config: "project configuration",
	tests: "test suites",
	test: "test suites",
	__tests__: "test suites",
	public: "static assets",
	assets: "static assets",
	docs: "project documentation",
};

const FILE_PURPOSES: { pattern: RegExp; purpose: string }[] = [
	{ pattern: /^package\.json$/, purpose: "Node project manifest" },
	{ pattern: /^package-lock\.json$/, purpose: "npm lockfile" },
	{ pattern: /^yarn\.lock$/, purpose: "Yarn lockfile" },
	{ pattern: /^pnpm-lock\.yaml$/, purpose: "pnpm lockfile" },
	{ pattern: /^tsconfig.*\.json$/, purpose: "TypeScript configuration" },
	{ pattern: /^README(\..+)?$/i, purpose: "project documentation" },
	{ pattern: /^LICENSE(\..+)?$/i, purpose: "licence file" },
	{ pattern: /^CONTRIBUTING(\..+)?$/i, purpose: "contribution guide" },
	{ pattern: /^CODE_OF_CONDUCT(\..+)?$/i, purpose: "code of conduct" },
	{ pattern: /^Dockerfile(\..+)?$/i, purpose: "container build definition" },
	{
		pattern: /^(docker-)?compose\.ya?ml$/,
		purpose: "multi-service container definitions",
	},
	{
		pattern: /^\.env\.(example|sample|template)$/,
		purpose: "environment variable template",
	},
	{
		pattern: /^(vite|next|astro|webpack|rollup|esbuild)\.config\./,
		purpose: "build tool configuration",
	},
	{ pattern: /^\.eslintrc/, purpose: "linter configuration" },
	{ pattern: /^biome\.json$/, purpose: "formatter and linter configuration" },
	{ pattern: /^\.nvmrc$/, purpose: "Node version pin" },
	{ pattern: /^Makefile$/, purpose: "build and task commands" },
];

export interface StructureTruncation {
	truncated: boolean;
	omittedEntries: number;
	omittedChildren: number;
	depthLimited: boolean;
}

export interface StructureAnalysis {
	tree: Reported<TreeEntry | null>;
	importantFiles: ImportantFile[];
	truncation: StructureTruncation;
	ignoredDirectories: string[];
}

interface RawNode {
	name: string;
	path: string;
	type: "file" | "directory";
	children: Map<string, RawNode>;
}

export function analyzeRepositoryStructure(
	paths: string[],
	limits: Partial<StructureLimits> = {},
): StructureAnalysis {
	const resolved: StructureLimits = { ...STRUCTURE_LIMITS, ...limits };
	const normalized = normalizePaths(paths);
	const ignored = new Set<string>();
	const kept: string[] = [];

	for (const path of normalized) {
		const segments = path.split("/");
		const ignoredSegment = segments.find(
			(segment, index) => index < segments.length - 1 && IGNORED.has(segment),
		);
		if (ignoredSegment) {
			ignored.add(ignoredSegment);
			continue;
		}
		kept.push(path);
	}

	const root = buildRawTree(kept);
	const counters = {
		added: 0,
		omittedEntries: 0,
		omittedChildren: 0,
		depthLimited: false,
	};
	const children = finalizeChildren(root, 0, resolved, counters);
	const tree: TreeEntry = {
		name: ".",
		path: ".",
		type: "directory",
		children,
	};
	const truncation: StructureTruncation = {
		truncated:
			counters.omittedEntries > 0 ||
			counters.omittedChildren > 0 ||
			counters.depthLimited,
		omittedEntries: counters.omittedEntries,
		omittedChildren: counters.omittedChildren,
		depthLimited: counters.depthLimited,
	};

	const treeNote = truncation.truncated
		? `tree truncated: ${truncation.omittedEntries} entries, ${truncation.omittedChildren} per-directory children omitted${truncation.depthLimited ? ", depth limit reached" : ""}`
		: null;

	return {
		tree: {
			...verified(tree, [
				evidence("observation", null, "repository file listing"),
			]),
			note: treeNote,
		},
		importantFiles: classifyImportantFiles(kept),
		truncation,
		ignoredDirectories: [...ignored].sort(),
	};
}

function normalizePaths(paths: string[]): string[] {
	const unique = new Set<string>();
	for (const raw of paths) {
		const path = raw
			.trim()
			.replace(/^\.\//, "")
			.replace(/^\/+/, "")
			.replace(/\/+/g, "/");
		if (path === "" || path.endsWith("/")) continue;
		unique.add(path);
	}
	return [...unique].sort();
}

function buildRawTree(paths: string[]): RawNode {
	const root: RawNode = {
		name: ".",
		path: ".",
		type: "directory",
		children: new Map(),
	};
	for (const path of paths) {
		const segments = path.split("/");
		let current = root;
		for (let index = 0; index < segments.length; index += 1) {
			const segment = segments[index] ?? "";
			const isFile = index === segments.length - 1;
			const nodePath = segments.slice(0, index + 1).join("/");
			let next = current.children.get(segment);
			if (!next) {
				next = {
					name: segment,
					path: nodePath,
					type: isFile ? "file" : "directory",
					children: new Map(),
				};
				current.children.set(segment, next);
			}
			current = next;
		}
	}
	return root;
}

function finalizeChildren(
	node: RawNode,
	depth: number,
	limits: StructureLimits,
	counters: {
		added: number;
		omittedEntries: number;
		omittedChildren: number;
		depthLimited: boolean;
	},
): TreeEntry[] {
	const all = [...node.children.values()].sort(compareNodes);
	const kept = all.slice(0, limits.maxChildrenPerDirectory);
	for (const child of all.slice(limits.maxChildrenPerDirectory)) {
		counters.omittedChildren += 1;
		countOmitted(child, counters);
	}

	const result: TreeEntry[] = [];
	for (const child of kept) {
		if (counters.added >= limits.maxEntries) {
			counters.omittedEntries += 1;
			countOmitted(child, counters);
			continue;
		}
		if (depth + 1 > limits.maxDepth) {
			counters.depthLimited = true;
			counters.omittedEntries += 1;
			countOmitted(child, counters);
			continue;
		}
		counters.added += 1;
		const entry: TreeEntry = {
			name: child.name,
			path: child.path,
			type: child.type,
			children: [],
		};
		if (child.type === "directory") {
			entry.children = finalizeChildren(child, depth + 1, limits, counters);
		}
		result.push(entry);
	}
	return result;
}

function countOmitted(
	node: RawNode,
	counters: { omittedEntries: number },
): void {
	let count = 0;
	const visit = (current: RawNode): void => {
		for (const child of current.children.values()) {
			count += 1;
			visit(child);
		}
	};
	visit(node);
	counters.omittedEntries += count;
}

function compareNodes(a: RawNode, b: RawNode): number {
	if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
	return a.name.localeCompare(b.name, "en");
}

function classifyImportantFiles(paths: string[]): ImportantFile[] {
	const entries: ImportantFile[] = [];
	const directories = new Set<string>();
	for (const path of paths) {
		const segments = path.split("/");
		for (let index = 0; index < segments.length - 1; index += 1) {
			const dirPath = segments.slice(0, index + 1).join("/");
			if (index === 0) directories.add(dirPath);
			if (
				dirPath === ".github/workflows" ||
				dirPath === ".github/ISSUE_TEMPLATE"
			) {
				directories.add(dirPath);
			}
		}
	}

	for (const dirPath of [...directories].sort()) {
		const name = dirPath.split("/").pop() ?? dirPath;
		const purpose = directoryPurpose(dirPath, name);
		if (!purpose) continue;
		entries.push({
			path: dirPath,
			purpose: inferred(purpose, [
				evidence("file", dirPath, "conventional directory name"),
			]),
		});
	}

	for (const path of paths) {
		const name = path.split("/").pop() ?? path;
		const purpose = filePurpose(path, name);
		if (!purpose) continue;
		entries.push({
			path,
			purpose: inferred(purpose, [
				evidence("file", path, "conventional file name"),
			]),
		});
	}

	return entries.sort((a, b) => a.path.localeCompare(b.path, "en"));
}

function directoryPurpose(dirPath: string, name: string): string | null {
	if (dirPath === ".github/workflows") return "CI workflow definitions";
	if (dirPath === ".github/ISSUE_TEMPLATE") return "issue templates";
	const conventional = DIRECTORY_PURPOSES[name];
	if (!conventional) return null;
	return `${conventional} (inferred from the conventional directory name)`;
}

function filePurpose(path: string, name: string): string | null {
	if (path.startsWith(".github/workflows/")) return "CI workflow definition";
	if (path.startsWith(".github/ISSUE_TEMPLATE/")) return "issue template";
	if (/^PULL_REQUEST_TEMPLATE/i.test(name)) return "pull-request template";
	for (const rule of FILE_PURPOSES) {
		if (rule.pattern.test(name)) {
			return `${rule.purpose} (inferred from the conventional file name)`;
		}
	}
	return null;
}
