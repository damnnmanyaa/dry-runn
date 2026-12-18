import type { RepositoryDescription } from "../../jobs/types.js";
import {
	type Evidence,
	evidence,
	type Reported,
	unavailable,
	verified,
} from "../../report/schema.js";

export interface DocumentationInput {
	paths: string[];
	files?: Record<string, string>;
}

export interface DocumentationOptions {
	maxFiles?: number;
	maxChars?: number;
	maxMentionsPerKind?: number;
}

export const DOCUMENTATION_LIMITS = {
	maxFiles: 50,
	maxChars: 100_000,
	maxMentionsPerKind: 20,
} as const;

export type GuideCategory =
	| "installation"
	| "development"
	| "api"
	| "architecture"
	| "deployment"
	| "troubleshooting"
	| "other";

export interface DocumentationFile {
	path: string;
	kind: "readme" | "guide";
	headings: string[];
}

export interface GuideLink {
	label: string;
	target: string;
	file: string;
	line: number | null;
	category: GuideCategory;
	source: "link" | "filename";
}

export interface InstructionMention {
	kind: "install" | "run" | "test";
	command: string;
	file: string;
	line: number;
}

export interface DocumentationAnalysis {
	description: Reported<RepositoryDescription>;
	files: Reported<DocumentationFile[]>;
	guides: Reported<GuideLink[]>;
	mentions: Reported<InstructionMention[]>;
	missing: string[];
	notes: string[];
}

const DOC_EXTENSION = /\.(?:md|mdx|rst|txt|adoc)$/i;
const README_ROOT = /^readme(?:\..+)?$/i;
const FENCE = /^\s*```/;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const LINK = /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const INLINE_CODE = /`([^`]+)`/g;

const GUIDE_KEYWORDS: { pattern: RegExp; category: GuideCategory }[] = [
	{ pattern: /install|setup|getting[-_ ]?started/i, category: "installation" },
	{ pattern: /develop|contribut|hacking/i, category: "development" },
	{ pattern: /api|reference/i, category: "api" },
	{ pattern: /architect|design|structure/i, category: "architecture" },
	{ pattern: /deploy|deployment|hosting|production/i, category: "deployment" },
	{
		pattern: /troubleshoot|faq|common[-_ ]?issues/i,
		category: "troubleshooting",
	},
];

const MENTION_PATTERNS: {
	kind: InstructionMention["kind"];
	pattern: RegExp;
}[] = [
	{
		kind: "install",
		pattern:
			/^(?:npm|yarn|pnpm|bun)\s+(?:install|ci|i)\b|^pip3?\s+install\b|^bundle\s+install\b|^composer\s+install\b|^poetry\s+install\b|^go\s+mod\s+download\b/i,
	},
	{
		kind: "run",
		pattern:
			/^(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?(?:dev|start|serve)\b|^docker(?:-compose)?\s+up\b|^flask\s+run\b|^uvicorn\b/i,
	},
	{
		kind: "test",
		pattern:
			/^(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?test\b|^pytest\b|^vitest\b|^jest\b|^go\s+test\b|^cargo\s+test\b/i,
	},
];

export function analyzeDocumentation(
	input: DocumentationInput,
	options: DocumentationOptions = {},
): DocumentationAnalysis {
	const limits = { ...DOCUMENTATION_LIMITS, ...options };
	const paths = [...normalizePaths(input.paths)];
	const files = input.files ?? {};
	const notes: string[] = [];

	const allDocPaths = paths
		.filter((path) => {
			if (path.startsWith("node_modules/")) return false;
			if (!path.includes("/") && README_ROOT.test(path)) return true;
			if (/^(?:docs|documentation)\//.test(path) && DOC_EXTENSION.test(path))
				return true;
			if (!path.includes("/") && DOC_EXTENSION.test(path)) {
				const base = basename(path).toLowerCase();
				return guideCategoryForName(base) !== "other";
			}
			return false;
		})
		.sort();

	const considered = allDocPaths.slice(0, limits.maxFiles);
	if (allDocPaths.length > limits.maxFiles) {
		notes.push(
			`documentation limited to the first ${limits.maxFiles} files; ${allDocPaths.length - limits.maxFiles} omitted`,
		);
	}

	const readmeFiles = considered.filter(
		(path) => !path.includes("/") && README_ROOT.test(path),
	);
	const docsDirectoryFiles = considered.filter((path) =>
		/^(?:docs|documentation)\//.test(path),
	);
	const guideFiles = considered.filter((path) => !README_ROOT.test(path));

	const documented: DocumentationFile[] = [];
	const linkFindings: GuideLink[] = [];
	const mentions = new Map<string, InstructionMention>();
	let descriptionSource: {
		path: string;
		basis: "readme" | "index_md";
		text: string;
		fromHeadingOnly: boolean;
	} | null = null;
	let readmeDescription: {
		path: string;
		text: string;
		fromHeadingOnly: boolean;
	} | null = null;
	let indexDescription: {
		path: string;
		text: string;
		fromHeadingOnly: boolean;
	} | null = null;

	for (const path of considered) {
		const raw = files[path];
		if (raw === undefined) {
			notes.push(`documentation content was not provided for ${path}`);
			documented.push({
				path,
				kind:
					README_ROOT.test(path) && !path.includes("/") ? "readme" : "guide",
				headings: [],
			});
			continue;
		}
		const content = raw.slice(0, limits.maxChars);
		if (raw.length > limits.maxChars) {
			notes.push(`documentation content truncated for ${path}`);
		}
		const parsed = parseDocumentationFile(content);
		documented.push({
			path,
			kind: path.includes("/") ? "guide" : "readme",
			headings: parsed.headings,
		});

		if (!path.includes("/") && README_ROOT.test(path)) {
			for (const link of parsed.links) {
				linkFindings.push({ ...link, file: path, source: "link" });
			}
			addMentions(mentions, parsed, path, limits.maxMentionsPerKind);
			const extracted = extractDescription(parsed);
			if (extracted) readmeDescription ??= { path, ...extracted };
		} else if (
			/^(?:docs|documentation)\/(?:index|readme)(?:\.[a-z]+)?$/i.test(path)
		) {
			for (const link of parsed.links) {
				linkFindings.push({ ...link, file: path, source: "link" });
			}
			addMentions(mentions, parsed, path, limits.maxMentionsPerKind);
			const extracted = extractDescription(parsed);
			if (extracted) indexDescription ??= { path, ...extracted };
		} else {
			for (const link of parsed.links) {
				linkFindings.push({ ...link, file: path, source: "link" });
			}
			addMentions(mentions, parsed, path, limits.maxMentionsPerKind);
		}
	}

	if (readmeDescription) {
		descriptionSource = { ...readmeDescription, basis: "readme" };
	} else if (indexDescription) {
		descriptionSource = { ...indexDescription, basis: "index_md" };
	}

	const description: Reported<RepositoryDescription> = descriptionSource
		? verified(
				{ text: descriptionSource.text, sourceBasis: descriptionSource.basis },
				[
					evidence(
						"documentation",
						descriptionSource.path,
						descriptionSource.fromHeadingOnly
							? "documentation heading"
							: "first descriptive paragraph",
					),
				],
			)
		: unavailable("no README or index documentation found");
	if (descriptionSource?.fromHeadingOnly) {
		notes.push(
			`documentation at ${descriptionSource.path} has no descriptive paragraph; the heading is used`,
		);
	}

	const linkTargets = new Set<string>();
	const guides: GuideLink[] = [];
	for (const link of linkFindings) {
		const normalized = normalizeTarget(link.target);
		linkTargets.add(normalized);
		guides.push(link);
	}
	for (const path of guideFiles) {
		if (linkTargets.has(path)) continue;
		const category = guideCategoryForName(basename(path));
		if (category === "other") continue;
		const file = documented.find((entry) => entry.path === path);
		guides.push({
			label: file?.headings[0] ?? basename(path),
			target: path,
			file: path,
			line: null,
			category,
			source: "filename",
		});
	}
	guides.sort(
		(a, b) =>
			a.category.localeCompare(b.category, "en") ||
			a.target.localeCompare(b.target, "en") ||
			a.file.localeCompare(b.file, "en") ||
			(a.line ?? 0) - (b.line ?? 0),
	);

	const sortedMentions = [...mentions.values()].sort(
		(a, b) =>
			a.file.localeCompare(b.file, "en") ||
			a.line - b.line ||
			a.kind.localeCompare(b.kind, "en") ||
			a.command.localeCompare(b.command, "en"),
	);

	const missing: string[] = [];
	if (readmeFiles.length === 0) missing.push("no README file found");
	if (docsDirectoryFiles.length === 0)
		missing.push("no documentation directory found");
	const hasGuide = (category: GuideCategory): boolean =>
		guides.some((guide) => guide.category === category);
	if (
		!hasGuide("installation") &&
		!sortedMentions.some((mention) => mention.kind === "install")
	) {
		missing.push("no installation instructions found in documentation");
	}
	if (!sortedMentions.some((mention) => mention.kind === "run")) {
		missing.push("no run instructions found in documentation");
	}
	if (!sortedMentions.some((mention) => mention.kind === "test")) {
		missing.push("no test instructions found in documentation");
	}

	const fileEvidence = considered.map((path) =>
		evidence("documentation", path, "documentation file"),
	);
	const guideEvidence: Evidence[] = guides.map((guide) =>
		evidence(
			guide.source === "link" ? "documentation" : "file",
			guide.file,
			guide.line
				? `line ${guide.line}: ${guide.label} -> ${guide.target}`
				: `guide file ${guide.target}`,
		),
	);
	const mentionEvidence: Evidence[] = sortedMentions.map((mention) =>
		evidence(
			"documentation",
			mention.file,
			`line ${mention.line}: ${mention.kind} — ${mention.command}`,
		),
	);

	return {
		description,
		files: considered.length
			? verified(documented, fileEvidence)
			: unavailable("no documentation files found"),
		guides: guides.length
			? verified(guides, guideEvidence)
			: unavailable("no guide links or guide files found"),
		mentions: sortedMentions.length
			? verified(sortedMentions, mentionEvidence)
			: unavailable(
					"no install, run or test instructions mentioned in documentation",
				),
		missing,
		notes,
	};
}

interface ParsedDocumentation {
	headings: string[];
	links: {
		label: string;
		target: string;
		line: number;
		category: GuideCategory;
	}[];
	commands: { command: string; line: number }[];
	paragraphLines: string[];
}

function parseDocumentationFile(content: string): ParsedDocumentation {
	const headings: string[] = [];
	const links: {
		label: string;
		target: string;
		line: number;
		category: GuideCategory;
	}[] = [];
	const commands: { command: string; line: number }[] = [];
	const paragraphLines: string[] = [];
	let inFence = false;
	let paragraphDone = false;

	for (const [index, rawLine] of content.split("\n").entries()) {
		const lineNumber = index + 1;
		const trimmed = rawLine.trim();
		if (FENCE.test(rawLine)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) {
			const command = trimmed.replace(/^\$\s+/, "");
			if (command !== "" && !command.startsWith("#"))
				commands.push({ command, line: lineNumber });
			continue;
		}
		const heading = HEADING.exec(trimmed);
		if (heading?.[2]) {
			headings.push(cleanInline(heading[2]));
			if (paragraphLines.length > 0) paragraphDone = true;
			continue;
		}
		for (const match of trimmed.matchAll(LINK)) {
			const label = cleanInline(match[1] ?? "");
			const target = (match[2] ?? "").trim();
			if (!isLocalDocumentLink(target)) continue;
			const category = guideCategoryForName(`${label} ${target}`);
			links.push({ label, target, line: lineNumber, category });
		}
		for (const match of trimmed.matchAll(INLINE_CODE)) {
			const command = (match[1] ?? "").trim().replace(/^\$\s+/, "");
			if (command !== "" && classifyMention(command))
				commands.push({ command, line: lineNumber });
		}

		const isDecoration =
			trimmed === "" ||
			trimmed.startsWith("<") ||
			trimmed.startsWith("<!--") ||
			trimmed.startsWith("[![") ||
			trimmed.startsWith("![") ||
			trimmed.startsWith("|") ||
			/^[-=*_]{3,}$/.test(trimmed);
		if (isDecoration) {
			if (paragraphLines.length > 0) paragraphDone = true;
			continue;
		}
		if (!paragraphDone && paragraphLines.length < 4) {
			paragraphLines.push(trimmed);
		}
	}
	return { headings, links, commands, paragraphLines };
}

function extractDescription(
	parsed: ParsedDocumentation,
): { text: string; fromHeadingOnly: boolean } | null {
	const paragraph = cleanInline(parsed.paragraphLines.join(" "));
	if (paragraph.length > 0) return { text: paragraph, fromHeadingOnly: false };
	const heading = parsed.headings[0];
	if (heading) return { text: heading, fromHeadingOnly: true };
	return null;
}

function addMentions(
	target: Map<string, InstructionMention>,
	parsed: ParsedDocumentation,
	file: string,
	limit: number,
): void {
	const counts: Record<InstructionMention["kind"], number> = {
		install: 0,
		run: 0,
		test: 0,
	};
	for (const entry of parsed.commands) {
		const kind = classifyMention(entry.command);
		if (!kind) continue;
		const key = `${file}|${entry.line}|${entry.command}|${kind}`;
		if (target.has(key)) continue;
		if (counts[kind] >= limit) continue;
		counts[kind] += 1;
		target.set(key, { kind, command: entry.command, file, line: entry.line });
	}
}

function classifyMention(command: string): InstructionMention["kind"] | null {
	for (const rule of MENTION_PATTERNS) {
		if (rule.pattern.test(command)) return rule.kind;
	}
	return null;
}

function isLocalDocumentLink(target: string): boolean {
	if (
		target === "" ||
		target.startsWith("#") ||
		/^(?:https?:|mailto:|tel:|\/\/)/i.test(target)
	)
		return false;
	const path = target.split("#")[0] ?? "";
	if (path === "") return false;
	return DOC_EXTENSION.test(path) || /^(?:docs|documentation)\//i.test(path);
}

function guideCategoryForName(value: string): GuideCategory {
	const lower = value.toLowerCase();
	for (const rule of GUIDE_KEYWORDS) {
		if (rule.pattern.test(lower)) return rule.category;
	}
	return "other";
}

function cleanInline(text: string): string {
	return text
		.replace(/<[^>]+>/g, " ")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/[`*_~]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

function normalizeTarget(target: string): string {
	return target.split("#")[0]?.replace(/^\.\//, "").replace(/^\/+/, "") ?? "";
}

function basename(path: string): string {
	return path.split("/").pop() ?? path;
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
