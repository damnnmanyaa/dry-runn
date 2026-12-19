import {
	type Evidence,
	evidence,
	inferred,
	type Reported,
	unavailable,
	verified,
} from "../../report/schema.js";

export interface ContributionInput {
	paths: string[];
	files?: Record<string, string>;
}

export interface ContributionOptions {
	maxFiles?: number;
	maxChars?: number;
	maxGuidanceCommands?: number;
}

export const CONTRIBUTION_LIMITS = {
	maxFiles: 100,
	maxChars: 200_000,
	maxGuidanceCommands: 50,
} as const;

export type ContributionArtifactKind =
	| "contributing"
	| "code_of_conduct"
	| "license"
	| "pull_request_template"
	| "issue_template"
	| "workflow";

export interface ContributionFileFinding {
	kind: ContributionArtifactKind;
	path: string;
	present: Reported<boolean>;
	purpose: Reported<string>;
	evidence: Evidence[];
}

export interface GuidanceItem {
	category: "contributing" | "code_of_conduct" | "development" | "testing";
	text: string;
	file: string;
	line: number | null;
}

export interface ContributionAnalysis {
	files: Reported<ContributionFileFinding[]>;
	license: Reported<string>;
	guidance: Reported<GuidanceItem[]>;
	missing: string[];
	notes: string[];
}

const KIND_ORDER: ContributionArtifactKind[] = [
	"contributing",
	"code_of_conduct",
	"license",
	"pull_request_template",
	"issue_template",
	"workflow",
];

const ARTIFACT_PATTERNS: {
	kind: ContributionArtifactKind;
	pattern: RegExp;
	purpose: string;
}[] = [
	{
		kind: "contributing",
		pattern: /^(?:\.github\/|docs\/)?contributing(?:\.[a-z0-9]+)?$/i,
		purpose: "contribution guide",
	},
	{
		kind: "code_of_conduct",
		pattern: /^(?:\.github\/|docs\/)?code[_-]of[_-]conduct(?:\.[a-z0-9]+)?$/i,
		purpose: "code of conduct",
	},
	{
		kind: "license",
		pattern: /^licen[cs]e(?:\.[a-z0-9]+)?$/i,
		purpose: "licence file",
	},
	{
		kind: "pull_request_template",
		pattern: /(?:^|\/)pull_request_template(?:\.[a-z0-9]+)?$/i,
		purpose: "pull-request template",
	},
	{
		kind: "issue_template",
		pattern:
			/^\.github\/(?:issue_template\/.+\.(?:md|ya?ml)|issue_template\.md)$/i,
		purpose: "issue template",
	},
	{
		kind: "workflow",
		pattern: /^\.github\/workflows\/.+\.ya?ml$/i,
		purpose: "GitHub Actions workflow",
	},
];

const FENCE = /^\s*```/;
const HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/;
const DECORATION = /^$|^<|^<!--|^\[!\[|^!\[|^\||^[-=*_]{3,}$/;

const LICENSE_RULES: { name: string; pattern: RegExp }[] = [
	{
		name: "MIT",
		pattern: /mit license|permission is hereby granted, free of charge/i,
	},
	{ name: "Apache-2.0", pattern: /apache license[^\n]*version 2\.0/i },
	{
		name: "AGPL-3.0",
		pattern: /gnu affero general public license[^\n]*version 3/i,
	},
	{ name: "GPL-3.0", pattern: /gnu general public license[^\n]*version 3/i },
	{ name: "GPL-2.0", pattern: /gnu general public license[^\n]*version 2/i },
	{ name: "MPL-2.0", pattern: /mozilla public license[^\n]*2\.0/i },
	{
		name: "Unlicense",
		pattern: /free and unencumbered software released into the public domain/i,
	},
	{ name: "CC0-1.0", pattern: /cc0 1\.0|creative commons zero/i },
	{
		name: "ISC",
		pattern: /isc license|permission to use, copy, modify, and\/or distribute/i,
	},
	{ name: "BSD-3-Clause", pattern: /bsd 3[- ]clause|neither the name of/i },
	{ name: "BSD-2-Clause", pattern: /bsd 2[- ]clause/i },
];

const DEV_COMMAND =
	/^(?:npm|yarn|pnpm|bun)\s+(?:install|ci|i)\b|^(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?(?:dev|build|start|serve)\b|^pip3?\s+install\b|^make\b|^docker(?:-compose)?\s+(?:build|up)\b/i;
const TEST_COMMAND =
	/^(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?test\b|^pytest\b|^vitest\b|^jest\b|^go\s+test\b|^cargo\s+test\b/i;

export function analyzeContribution(
	input: ContributionInput,
	options: ContributionOptions = {},
): ContributionAnalysis {
	const limits = { ...CONTRIBUTION_LIMITS, ...options };
	const paths = [...normalizePaths(input.paths)];
	const files = input.files ?? {};
	const notes: string[] = [];

	const artifacts = paths
		.map((path) => {
			const rule = ARTIFACT_PATTERNS.find((candidate) =>
				candidate.pattern.test(path),
			);
			return rule ? { kind: rule.kind, path, purpose: rule.purpose } : null;
		})
		.filter(
			(
				entry,
			): entry is {
				kind: ContributionArtifactKind;
				path: string;
				purpose: string;
			} => entry !== null,
		)
		.sort(
			(a, b) =>
				KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
				a.path.localeCompare(b.path, "en"),
		)
		.slice(0, limits.maxFiles);
	if (countArtifacts(paths) > limits.maxFiles) {
		notes.push(
			`contribution files limited to the first ${limits.maxFiles}; the rest were omitted`,
		);
	}

	const findings: ContributionFileFinding[] = [];
	for (const artifact of artifacts) {
		const raw = files[artifact.path];
		const content = raw === undefined ? "" : raw.slice(0, limits.maxChars);
		if (raw !== undefined && raw.length > limits.maxChars) {
			notes.push(`contribution content truncated for ${artifact.path}`);
		}
		let purpose = artifact.purpose;
		if (artifact.kind === "issue_template") {
			const name = /^name:\s*["']?(.+?)["']?\s*$/m.exec(content)?.[1]?.trim();
			if (name) purpose = `issue template: ${name}`;
		}
		if (artifact.kind === "workflow") {
			const name = /^name:\s*["']?(.+?)["']?\s*$/m.exec(content)?.[1]?.trim();
			if (name) purpose = `GitHub Actions workflow: ${name}`;
		}
		if (artifact.kind === "license" && raw === undefined) {
			notes.push(`licence content was not provided for ${artifact.path}`);
		}
		const source = evidence(
			"file",
			artifact.path,
			artifact.kind === "license"
				? "licence file"
				: `${artifact.purpose} present`,
		);
		findings.push({
			kind: artifact.kind,
			path: artifact.path,
			present: verified(true, [source]),
			purpose: inferred(purpose, [source]),
			evidence: [source],
		});
	}

	const licenseFinding = detectLicense(artifacts, files, limits);
	const guidance = extractGuidance(paths, files, limits);

	const missing: string[] = [];
	if (!artifacts.some((artifact) => artifact.kind === "contributing")) {
		missing.push("CONTRIBUTING guide not found");
	}
	if (!artifacts.some((artifact) => artifact.kind === "code_of_conduct")) {
		missing.push("code of conduct not found");
	}
	if (!artifacts.some((artifact) => artifact.kind === "license")) {
		missing.push("LICENSE file not found");
	}
	if (!artifacts.some((artifact) => artifact.kind === "issue_template")) {
		missing.push("issue templates not found");
	}
	if (
		!artifacts.some((artifact) => artifact.kind === "pull_request_template")
	) {
		missing.push("pull request template not found");
	}
	if (!artifacts.some((artifact) => artifact.kind === "workflow")) {
		missing.push("GitHub Actions workflows not found");
	}
	if (!guidance.some((item) => item.category === "development")) {
		missing.push("no development setup instructions found in documentation");
	}
	if (!guidance.some((item) => item.category === "testing")) {
		missing.push("no testing instructions found in documentation");
	}
	if (
		!artifacts.some(
			(artifact) =>
				artifact.kind === "contributing" || artifact.kind === "code_of_conduct",
		)
	) {
		notes.push(
			"missing contribution files are reported as absent, not as a prohibition on contributing",
		);
	}

	return {
		files: findings.length
			? verified(
					findings,
					findings.map((finding) =>
						evidence("file", finding.path, `${finding.kind} present`),
					),
				)
			: unavailable("no contribution files found"),
		license: licenseFinding,
		guidance: guidance.length
			? verified(
					guidance,
					guidance.map((item) =>
						evidence(
							"documentation",
							item.file,
							item.line === null
								? item.category
								: `line ${item.line}: ${item.category} — ${item.text}`,
						),
					),
				)
			: unavailable("no contribution or development guidance found"),
		missing,
		notes,
	};
}

function detectLicense(
	artifacts: { kind: ContributionArtifactKind; path: string }[],
	files: Record<string, string>,
	limits: ContributionLimits,
): Reported<string> {
	const licenseFile = artifacts.find((artifact) => artifact.kind === "license");
	if (licenseFile && files[licenseFile.path] !== undefined) {
		const content = (files[licenseFile.path] ?? "").slice(0, limits.maxChars);
		for (const rule of LICENSE_RULES) {
			if (rule.pattern.test(content)) {
				return verified(rule.name, [
					evidence(
						"file",
						licenseFile.path,
						`licence text matches ${rule.name}`,
					),
				]);
			}
		}
	}
	const manifest = files["package.json"];
	if (manifest !== undefined) {
		try {
			const parsed = JSON.parse(manifest) as { license?: unknown };
			if (typeof parsed.license === "string" && parsed.license.trim() !== "") {
				return verified(parsed.license.trim(), [
					evidence("manifest", "package.json", "license"),
				]);
			}
		} catch {
			// manifest notes are reported by other analyzers.
		}
	}
	if (licenseFile) return unavailable("licence text not recognised");
	return unavailable("no licence file or package.json license field found");
}

interface ContributionLimits {
	maxFiles: number;
	maxChars: number;
	maxGuidanceCommands: number;
}

function extractGuidance(
	paths: string[],
	files: Record<string, string>,
	limits: ContributionLimits,
): GuidanceItem[] {
	const items = new Map<string, GuidanceItem>();
	const add = (item: GuidanceItem): void => {
		if (items.size >= limits.maxGuidanceCommands * 4) return;
		const key = `${item.file}|${item.line ?? ""}|${item.category}|${item.text}`;
		if (!items.has(key)) items.set(key, item);
	};

	let commandCount = 0;
	const addCommand = (
		category: "development" | "testing",
		text: string,
		file: string,
		line: number,
	): void => {
		if (commandCount >= limits.maxGuidanceCommands) return;
		const key = `${file}|${line}|${category}|${text}`;
		if (items.has(key)) return;
		commandCount += 1;
		add({ category, text, file, line });
	};

	for (const file of paths) {
		const artifact = ARTIFACT_PATTERNS.find((rule) => rule.pattern.test(file));
		const isContributing = artifact?.kind === "contributing";
		const isConduct = artifact?.kind === "code_of_conduct";
		const isReadme = !file.includes("/") && /^readme(?:\..+)?$/i.test(file);
		if (!isContributing && !isConduct && !isReadme) continue;
		const raw = files[file];
		if (raw === undefined) continue;
		const content = raw.slice(0, limits.maxChars);
		const lines = content.split("\n");

		if (isContributing || isConduct) {
			const paragraph = firstParagraph(lines);
			if (paragraph) {
				add({
					category: isConduct ? "code_of_conduct" : "contributing",
					text: paragraph.text,
					file,
					line: paragraph.line,
				});
			}
		}

		let inFence = false;
		for (const [index, rawLine] of lines.entries()) {
			const lineNumber = index + 1;
			const trimmed = rawLine.trim();
			if (FENCE.test(rawLine)) {
				inFence = !inFence;
				continue;
			}
			if (inFence) {
				const command = trimmed.replace(/^\$\s+/, "");
				classifyCommand(command, file, lineNumber, addCommand);
				continue;
			}
			for (const match of trimmed.matchAll(/`([^`]+)`/g)) {
				const command = (match[1] ?? "").trim().replace(/^\$\s+/, "");
				classifyCommand(command, file, lineNumber, addCommand);
			}
		}
	}

	return [...items.values()].sort(
		(a, b) =>
			a.file.localeCompare(b.file, "en") ||
			(a.line ?? 0) - (b.line ?? 0) ||
			a.category.localeCompare(b.category, "en") ||
			a.text.localeCompare(b.text, "en"),
	);
}

function classifyCommand(
	command: string,
	file: string,
	line: number,
	add: (
		category: "development" | "testing",
		text: string,
		file: string,
		line: number,
	) => void,
): void {
	if (command === "") return;
	if (TEST_COMMAND.test(command)) {
		add("testing", command, file, line);
	} else if (DEV_COMMAND.test(command)) {
		add("development", command, file, line);
	}
}

function firstParagraph(
	lines: string[],
): { text: string; line: number } | null {
	let inFence = false;
	const collected: string[] = [];
	let startLine: number | null = null;
	for (const [index, rawLine] of lines.entries()) {
		const trimmed = rawLine.trim();
		if (FENCE.test(rawLine)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;
		if (HEADING.test(trimmed) || DECORATION.test(trimmed)) {
			if (collected.length > 0) break;
			continue;
		}
		if (startLine === null) startLine = index + 1;
		collected.push(trimmed);
		if (collected.length >= 4) break;
	}
	if (collected.length === 0 || startLine === null) return null;
	const text = collected
		.join(" ")
		.replace(/<[^>]+>/g, " ")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/[`*_~]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return text === "" ? null : { text, line: startLine };
}

function countArtifacts(paths: string[]): number {
	return paths.filter((path) =>
		ARTIFACT_PATTERNS.some((rule) => rule.pattern.test(path)),
	).length;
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
