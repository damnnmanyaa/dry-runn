import type { SandboxHandle, SandboxProvider } from "../../sandbox/provider.js";
import { IGNORED_DIRECTORIES } from "../repository/structure.js";

export const REPOSITORY_READ_LIMITS = {
	maxFiles: 80,
	maxFileBytes: 64 * 1024,
	maxTotalBytes: 512 * 1024,
} as const;

export interface RepositoryReadLimits {
	maxFiles: number;
	maxFileBytes: number;
	maxTotalBytes: number;
}

export interface RepositoryFileStats {
	read: number;
	skipped: number;
	large: number;
	binary: number;
	truncated: boolean;
	totalBytes: number;
}

export interface CollectedRepositoryFiles {
	paths: string[];
	files: Record<string, string>;
	stats: RepositoryFileStats;
}

const IGNORED = new Set<string>(IGNORED_DIRECTORIES);
const EXAMPLE_ENV = /^(?:\.env\.|env\.)(?:example|sample|template|dist)$/i;
const SECRET_FILE =
	/(?:^|\/)(?:\.env[^/]*|\.envrc|\.npmrc|\.netrc|\.git-credentials|id_rsa(?:\..+)?|id_ed25519(?:\..+)?|.*\.(?:pem|key|p12|pfx|keystore))$/i;
const README_PATTERN = /^readme(?:\.[a-z0-9]+)?$/i;
const ROOT_FILE =
	/^(?:package\.json|\.nvmrc|\.python-version|Dockerfile(?:\..+)?|(?:docker-)?compose\.ya?ml|(?:contributing|code_of_conduct|license)(?:\..+)?)$/i;
const DOC_FILE = /^(?:docs?|documentation|guides?)\/.*\.(?:md|mdx|txt|rst)$/i;
const GITHUB_FILE = /^\.github\/.*\.(?:md|yml|yaml)$/i;
const SOURCE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs|vue|svelte)$/i;

export async function collectRepositoryFiles(
	provider: SandboxProvider,
	sandbox: SandboxHandle,
	paths: string[],
	limits: RepositoryReadLimits = REPOSITORY_READ_LIMITS,
): Promise<CollectedRepositoryFiles> {
	const normalized = normalizePaths(paths);
	const candidates = prioritizedCandidates(normalized);
	const files: Record<string, string> = {};
	const stats: RepositoryFileStats = {
		read: 0,
		skipped: 0,
		large: 0,
		binary: 0,
		truncated: false,
		totalBytes: 0,
	};

	for (const path of candidates) {
		if (
			stats.read >= limits.maxFiles ||
			stats.totalBytes >= limits.maxTotalBytes
		) {
			stats.truncated = true;
			break;
		}
		const result = await provider
			.exec(
				sandbox,
				`head -c ${limits.maxFileBytes + 1} -- ${shellQuote(path)}`,
			)
			.catch(() => null);
		if (result?.exitCode !== 0) {
			stats.skipped += 1;
			continue;
		}
		const bytes = Buffer.byteLength(result.stdout, "utf8");
		if (bytes > limits.maxFileBytes) {
			stats.large += 1;
			continue;
		}
		if (result.stdout.includes("\u0000")) {
			stats.binary += 1;
			continue;
		}
		if (stats.totalBytes + bytes > limits.maxTotalBytes) {
			stats.truncated = true;
			break;
		}
		files[path] = result.stdout;
		stats.read += 1;
		stats.totalBytes += bytes;
	}

	return { paths: normalized, files, stats };
}

function normalizePaths(paths: string[]): string[] {
	const unique = new Set<string>();
	for (const raw of paths) {
		const path = raw
			.trim()
			.replace(/^\.\//, "")
			.replace(/^\/+/, "")
			.replace(/\/+/g, "/");
		if (!path || !isSafeRelativePath(path)) continue;
		unique.add(path);
	}
	return [...unique].sort();
}

function isSafeRelativePath(path: string): boolean {
	if (path.includes("\u0000")) return false;
	return !path.split("/").some((segment) => segment === "..");
}

function ignoredPath(path: string): boolean {
	return path.split("/").some((segment) => IGNORED.has(segment));
}

function secretPath(path: string): boolean {
	if (EXAMPLE_ENV.test(path)) return false;
	return SECRET_FILE.test(path);
}

function priority(path: string): number {
	if (path === "package.json") return 0;
	if (
		ROOT_FILE.test(path) ||
		README_PATTERN.test(path) ||
		EXAMPLE_ENV.test(path)
	) {
		return 1;
	}
	if (GITHUB_FILE.test(path) || DOC_FILE.test(path)) return 2;
	return 3;
}

function isCandidate(path: string): boolean {
	if (ignoredPath(path) || secretPath(path)) return false;
	return (
		ROOT_FILE.test(path) ||
		README_PATTERN.test(path) ||
		EXAMPLE_ENV.test(path) ||
		GITHUB_FILE.test(path) ||
		DOC_FILE.test(path) ||
		SOURCE_FILE.test(path)
	);
}

function prioritizedCandidates(paths: string[]): string[] {
	return paths
		.filter(isCandidate)
		.sort(
			(a, b) =>
				priority(a) - priority(b) ||
				a.split("/").length - b.split("/").length ||
				a.localeCompare(b, "en"),
		);
}

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}
