import {
	type Evidence,
	evidence,
	inferred,
	type Reported,
	unavailable,
	verified,
} from "../../report/schema.js";

export interface EnvironmentInput {
	paths: string[];
	files?: Record<string, string>;
}

export interface EnvironmentOptions {
	maxFiles?: number;
	maxFileChars?: number;
	maxEvidencePerVariable?: number;
}

export const ENVIRONMENT_LIMITS = {
	maxFiles: 100,
	maxFileChars: 200_000,
	maxEvidencePerVariable: 10,
} as const;

export interface DetectedEnvironmentVariable {
	name: string;
	documented: boolean;
	referencedInCode: boolean;
	required: Reported<boolean>;
	purpose: Reported<string>;
	evidence: Evidence[];
}

export interface EnvironmentAnalysis {
	exampleFiles: Reported<string[]>;
	variables: DetectedEnvironmentVariable[];
	missingExampleFile: boolean;
	missingRequirements: Reported<string[]>;
	ignoredSecretFiles: string[];
	notes: string[];
}

const EXAMPLE_ENV_FILE = /^\.?env\.(example|sample|template|dist)$/i;
const SECRET_ENV_FILE = /^\.env(?:\..+)?$/;
const IGNORED_SEGMENTS = new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	"out",
	"coverage",
	".next",
]);
const SOURCE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs|vue|svelte)$/;

const REFERENCE_PATTERNS: { regex: RegExp; label: (name: string) => string }[] =
	[
		{
			regex: /(?<![A-Za-z0-9_])process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
			label: (name) => `process.env.${name}`,
		},
		{
			regex:
				/(?<![A-Za-z0-9_])process\.env\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\]/g,
			label: (name) => `process.env["${name}"]`,
		},
		{
			regex: /(?<![A-Za-z0-9_])import\.meta\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
			label: (name) => `import.meta.env.${name}`,
		},
	];

interface ExampleEntry {
	path: string;
	comment: string | null;
	requiredByComment: boolean;
}

interface CodeReference {
	path: string;
	line: number;
	label: string;
}

export function detectEnvironmentVariables(
	input: EnvironmentInput,
	options: EnvironmentOptions = {},
): EnvironmentAnalysis {
	const limits = { ...ENVIRONMENT_LIMITS, ...options };
	const paths = normalizePaths(input.paths);
	const files = input.files ?? {};
	const notes: string[] = [];

	const examplePaths = [...paths].filter(isExampleEnvFile).sort();
	const secretPaths = [...paths].filter(isSecretEnvFile).sort();
	const documented = new Map<string, ExampleEntry>();

	for (const examplePath of examplePaths) {
		const content = files[examplePath];
		if (content === undefined) continue;
		for (const entry of parseExampleFile(content)) {
			const existing = documented.get(entry.name);
			if (existing && existing.comment) continue;
			documented.set(entry.name, {
				path: examplePath,
				comment: entry.comment,
				requiredByComment: entry.requiredByComment,
			});
		}
	}

	const references = new Map<string, CodeReference[]>();
	const sourcePaths = Object.keys(files)
		.filter(
			(path) =>
				SOURCE_FILE.test(path) &&
				!path.split("/").some((segment) => IGNORED_SEGMENTS.has(segment)),
		)
		.sort()
		.slice(0, limits.maxFiles);
	for (const path of sourcePaths) {
		const content = (files[path] ?? "").slice(0, limits.maxFileChars);
		const lines = content.split("\n");
		for (const [index, line] of lines.entries()) {
			for (const pattern of REFERENCE_PATTERNS) {
				pattern.regex.lastIndex = 0;
				for (const match of line.matchAll(pattern.regex)) {
					const name = match[1];
					if (!name) continue;
					const list = references.get(name) ?? [];
					if (
						!list.some(
							(item) =>
								item.path === path &&
								item.line === index + 1 &&
								item.label === pattern.label(name),
						)
					) {
						list.push({ path, line: index + 1, label: pattern.label(name) });
						references.set(name, list);
					}
				}
			}
		}
	}

	const names = [
		...new Set([...documented.keys(), ...references.keys()]),
	].sort();
	const variables: DetectedEnvironmentVariable[] = [];
	const missing: string[] = [];

	for (const name of names) {
		const example = documented.get(name);
		const refs = (references.get(name) ?? []).sort(
			(a, b) => a.path.localeCompare(b.path, "en") || a.line - b.line,
		);
		const evidenceList: Evidence[] = [];
		if (example) {
			evidenceList.push(
				evidence(
					"file",
					example.path,
					"documented variable name; value not read",
				),
			);
		}
		for (const ref of refs.slice(0, limits.maxEvidencePerVariable)) {
			evidenceList.push(
				evidence("file", ref.path, `line ${ref.line}: ${ref.label}`),
			);
		}
		const required: Reported<boolean> = example?.requiredByComment
			? inferred(true, [
					evidence(
						"file",
						example.path,
						`comment marks the variable as required: ${example.comment}`,
					),
				])
			: unavailable("not verified by execution");
		const purpose: Reported<string> = example?.comment
			? inferred(example.comment, [
					evidence("file", example.path, "comment describes the variable"),
				])
			: unavailable("no description in an example env file");

		variables.push({
			name,
			documented: example !== undefined,
			referencedInCode: refs.length > 0,
			required,
			purpose,
			evidence: evidenceList,
		});
		if (!example && refs.length > 0) {
			missing.push(
				`${name} is referenced in code but not documented in an example env file`,
			);
		}
	}

	if (examplePaths.length === 0 && references.size > 0) {
		missing.unshift(
			`no example environment file found; ${references.size} variables are referenced in code`,
		);
	}
	if (secretPaths.length > 0) {
		notes.push(
			`ignored ${secretPaths.length} secret-like env file(s) without reading values: ${secretPaths.join(", ")}`,
		);
	}
	if (variables.length === 0) {
		notes.push("no environment variables detected");
	}

	return {
		exampleFiles: examplePaths.length
			? verified(
					examplePaths,
					examplePaths.map((path) =>
						evidence("file", path, "example env file"),
					),
				)
			: unavailable("no example environment file found"),
		variables,
		missingExampleFile: examplePaths.length === 0 && references.size > 0,
		missingRequirements: missing.length
			? verified(missing, [
					evidence(
						"observation",
						null,
						"derived from example env files and source references",
					),
				])
			: verified([]),
		ignoredSecretFiles: secretPaths,
		notes,
	};
}

function isExampleEnvFile(path: string): boolean {
	return !path.includes("/") && EXAMPLE_ENV_FILE.test(path);
}

function isSecretEnvFile(path: string): boolean {
	return (
		!isExampleEnvFile(path) && !path.includes("/") && SECRET_ENV_FILE.test(path)
	);
}

function parseExampleFile(
	content: string,
): { name: string; comment: string | null; requiredByComment: boolean }[] {
	const entries: {
		name: string;
		comment: string | null;
		requiredByComment: boolean;
	}[] = [];
	let comment: string | null = null;
	for (const rawLine of content.split("\n")) {
		const line = rawLine.trim();
		if (line === "") {
			comment = null;
			continue;
		}
		if (line.startsWith("#")) {
			comment = line.replace(/^#+\s*/, "").trim() || null;
			continue;
		}
		const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
		if (!match?.[1]) {
			comment = null;
			continue;
		}
		const inline = /#\s*(.+)$/.exec(match[2] ?? "")?.[1]?.trim() ?? null;
		const description = comment ?? inline;
		entries.push({
			name: match[1],
			comment: description,
			requiredByComment:
				description !== null && /\brequired\b/i.test(description),
		});
		comment = null;
	}
	return entries;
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
