import { STATIC_SERVE_COMMAND } from "../sandbox/static-server.js";
import type {
	DetectionInput,
	PackageManager,
	PackageManagerChoice,
	RuntimeDetection,
	SetupPlan,
	WorkspaceInfo,
} from "./types.js";

export const LOCKFILES: Record<string, PackageManager> = {
	"package-lock.json": "npm",
	"yarn.lock": "yarn",
	"pnpm-lock.yaml": "pnpm",
};

export const STATIC_SITE_ENTRIES = ["index.html", "index.htm"];
export const STATIC_SITE_ENTRY = STATIC_SITE_ENTRIES[0] as string;

const ECOSYSTEM_MARKERS: { marker: RegExp; label: string }[] = [
	{ marker: /^(?:pom\.xml|build\.gradle(?:\.kts)?|gradlew)$/i, label: "Java" },
	{ marker: /^Dockerfile(?:\..+)?$/i, label: "Dockerfile-based" },
	{ marker: /^go\.mod$/i, label: "Go" },
	{ marker: /^Cargo\.toml$/i, label: "Rust" },
	{ marker: /^Gemfile$/i, label: "Ruby" },
	{ marker: /^composer\.json$/i, label: "PHP" },
	{ marker: /\.(?:csproj|sln)$/i, label: ".NET" },
];

const PYTHON_UNSUPPORTED_MARKERS =
	/^(?:setup\.py|Pipfile|requirements-[a-z]+\.txt)$/i;
const PYTHON_NESTED_MARKERS =
	/(?:^|\/)(?:requirements(?:-[a-z]+)?\.txt|pyproject\.toml|setup\.py|Pipfile)$/i;

export function detectSetup(input: DetectionInput): SetupPlan {
	const rootPaths = input.paths
		.map(normalizePath)
		.filter((path) => path !== "" && !path.includes("/"));
	const hasPackageJson = rootPaths.includes("package.json");

	if (hasPackageJson) {
		return detectNodeProject(input, rootPaths);
	}
	const python = detectPythonProject(input, rootPaths);
	if (python) return python;
	const staticEntry = STATIC_SITE_ENTRIES.find((entry) =>
		rootPaths.includes(entry),
	);
	if (staticEntry) {
		return {
			kind: "static",
			packageManager: null,
			commands: { install: null, build: null, run: null },
			runtime: {
				command: STATIC_SERVE_COMMAND,
				source: "static-site",
				reason: null,
			},
			detectedFiles: [staticEntry],
			notes: [
				staticEntry === "index.html"
					? "no package.json: the repository is served as static files instead of built"
					: `no package.json: static entry detected as ${staticEntry} and served as static files`,
				"runtime: static site served by the sandbox static server",
			],
			reason: null,
			workspaces: null,
			workspacePackages: workspacePackagesFrom(input.paths),
		};
	}

	const markers = rootPaths.filter((path) =>
		ECOSYSTEM_MARKERS.some((rule) => rule.marker.test(path)),
	);
	if (markers.length > 0) {
		const labels = [
			...new Set(
				markers.map(
					(path) =>
						ECOSYSTEM_MARKERS.find((rule) => rule.marker.test(path))?.label ??
						"unknown",
				),
			),
		];
		const reason = `${labels.join(" and ")} project detected (${markers.join(", ")}); automatic setup is not supported yet`;
		return {
			kind: "unsupported",
			packageManager: null,
			commands: { install: null, build: null, run: null },
			runtime: {
				command: null,
				source: null,
				reason: "runtime startup is not supported for this project",
			},
			detectedFiles: markers,
			notes: [],
			reason,
			workspaces: null,
			workspacePackages: workspacePackagesFrom(input.paths),
		};
	}

	const nested = workspacePackagesFrom(input.paths);
	const nestedPython = nestedPythonManifests(input.paths);
	const reason =
		nested.length > 0
			? `no package.json at the repository root; nested package manifests found at ${nested.slice(0, 5).join(", ")}; automatic setup is not supported for roots without a manifest`
			: nestedPython.length > 0
				? `no package.json or Python manifest at the repository root; nested Python manifests found at ${nestedPython.slice(0, 5).join(", ")}; automatic setup is not supported for roots without a manifest`
				: "no package.json and no index.html at the repository root";
	return {
		kind: "unsupported",
		packageManager: null,
		commands: { install: null, build: null, run: null },
		runtime: {
			command: null,
			source: null,
			reason: "runtime startup is not supported for this project",
		},
		detectedFiles: [],
		notes: [],
		reason,
		workspaces: null,
		workspacePackages: nested,
	};
}

function detectPythonProject(
	input: DetectionInput,
	rootPaths: string[],
): SetupPlan | null {
	const requirements =
		rootPaths.find((path) => path.toLowerCase() === "requirements.txt") ?? null;
	const pyproject =
		rootPaths.find((path) => path.toLowerCase() === "pyproject.toml") ?? null;
	const unsupported = rootPaths.filter((path) =>
		PYTHON_UNSUPPORTED_MARKERS.test(path),
	);
	const supported = requirements !== null || pyproject !== null;
	if (!supported && unsupported.length === 0) return null;

	const nestedPython = nestedPythonManifests(input.paths);
	if (!supported) {
		return {
			kind: "unsupported",
			packageManager: null,
			commands: { install: null, build: null, run: null },
			runtime: {
				command: null,
				source: null,
				reason: "runtime startup is not supported for this project",
			},
			detectedFiles: unsupported,
			notes: [],
			reason: `Python project detected (${unsupported.join(", ")}); automatic setup supports requirements.txt and pyproject.toml only`,
			workspaces: null,
			workspacePackages: [],
		};
	}

	const notes: string[] = [];
	const detectedFiles = [requirements, pyproject, ...unsupported].filter(
		(path): path is string => path !== null,
	);

	let install: string | null;
	if (requirements) {
		install = `python3 -m venv .venv && .venv/bin/pip install --no-cache-dir -r ${requirements}`;
		if (pyproject) {
			notes.push(
				"both requirements.txt and pyproject.toml found; install uses requirements.txt",
			);
		}
	} else {
		const supportsInstall = /^\s*\[(?:project|build-system)\]/m.test(
			input.pyprojectToml ?? "",
		);
		if (supportsInstall) {
			install =
				"python3 -m venv .venv && .venv/bin/pip install --no-cache-dir .";
		} else {
			install = null;
			notes.push(
				"pyproject.toml has no [project] or [build-system]; no Python install command detected",
			);
		}
	}

	if (unsupported.length > 0) {
		notes.push(
			`unsupported Python manifest(s) alongside supported files: ${unsupported.join(", ")}`,
		);
	}
	if (nestedPython.length > 0) {
		const shown = nestedPython.slice(0, 5).join(", ");
		const more =
			nestedPython.length > 5 ? ` (+${nestedPython.length - 5} more)` : "";
		notes.push(
			`nested Python manifests detected: ${shown}${more}; setup runs from the repository root only`,
		);
	}
	notes.push("no Python build step detected");
	notes.push(
		"no Python start command detected; runtime startup is not supported yet",
	);

	return {
		kind: "python",
		packageManager: null,
		commands: { install, build: null, run: null },
		runtime: {
			command: null,
			source: null,
			reason: "Python start commands are not detected yet",
		},
		detectedFiles,
		notes,
		reason: null,
		workspaces: null,
		workspacePackages: [],
	};
}

function nestedPythonManifests(paths: string[]): string[] {
	return paths
		.map(normalizePath)
		.filter((path) => path.includes("/") && PYTHON_NESTED_MARKERS.test(path))
		.sort();
}

function detectNodeProject(
	input: DetectionInput,
	rootPaths: string[],
): SetupPlan {
	const notes: string[] = [];
	const parsed = parsePackageJson(input.packageJson, notes);
	const detectedLockfiles = Object.keys(LOCKFILES).filter((name) =>
		rootPaths.includes(name),
	);
	const scripts = readScripts(parsed);
	const packageManager = choosePackageManager(parsed, detectedLockfiles, notes);

	if (detectedLockfiles.length > 1) {
		notes.push(
			`multiple lockfiles found (${detectedLockfiles.join(", ")}); using ${packageManager.name}`,
		);
	}

	const install =
		packageManager.name === "npm" &&
		packageManager.lockfile === "package-lock.json"
			? "npm ci"
			: `${packageManager.name} install`;

	const build = scripts.build ? `${packageManager.name} run build` : null;
	const runtime: RuntimeDetection = scripts.start
		? {
				command: `${packageManager.name} start`,
				source: "package.json-start",
				reason: null,
			}
		: scripts.dev
			? {
					command: `${packageManager.name} run dev`,
					source: "package.json-dev",
					reason: null,
				}
			: {
					command: null,
					source: null,
					reason: "no start or dev script in package.json",
				};
	const run = runtime.command;

	const workspaces = readWorkspaces(parsed, rootPaths);
	const workspacePackages = workspacePackagesFrom(input.paths);
	if (workspaces) {
		notes.push(
			workspaces.source === "package.json"
				? `workspace root declared in package.json (${workspaces.patterns.join(", ")})`
				: "workspace root declared by pnpm-workspace.yaml",
		);
	}
	if (workspacePackages.length > 0) {
		const shown = workspacePackages.slice(0, 5).join(", ");
		const more =
			workspacePackages.length > 5
				? ` (+${workspacePackages.length - 5} more)`
				: "";
		notes.push(
			workspaces
				? `workspace sub-packages detected: ${shown}${more}; setup runs from the repository root`
				: `nested package manifests detected: ${shown}${more}; setup runs from the repository root only`,
		);
		if (!build && workspacePackages.length > 0) {
			notes.push(
				"root package.json has no build script; sub-package commands are not guessed",
			);
		}
	}

	if (!build) notes.push("no build script in package.json");
	if (runtime.source === "package.json-start") {
		notes.push("startup command from package.json scripts.start");
	} else if (runtime.source === "package.json-dev") {
		notes.push("startup command from package.json scripts.dev");
	} else if (!run) {
		notes.push("no start or dev script in package.json");
	}

	return {
		kind: "node",
		packageManager,
		commands: { install, build, run },
		runtime,
		detectedFiles: ["package.json", ...detectedLockfiles],
		notes,
		reason: null,
		workspaces,
		workspacePackages,
	};
}

function choosePackageManager(
	parsed: Record<string, unknown> | null,
	detectedLockfiles: string[],
	notes: string[],
): PackageManagerChoice {
	const lockfileChoice = detectedLockfiles
		.map((lockfile): PackageManagerChoice | null => {
			const name = LOCKFILES[lockfile];
			return name ? { name, basis: "lockfile", lockfile } : null;
		})
		.find((choice): choice is PackageManagerChoice => choice !== null);
	const declared = readPackageManagerField(parsed);

	if (declared && lockfileChoice) {
		if (declared === lockfileChoice.name) return lockfileChoice;
		notes.push(
			`packageManager field declares ${declared} but lockfile ${lockfileChoice.lockfile} suggests ${lockfileChoice.name}; using ${declared} from the packageManager field`,
		);
		return { name: declared, basis: "packageManager-field", lockfile: null };
	}
	if (declared)
		return { name: declared, basis: "packageManager-field", lockfile: null };
	if (lockfileChoice) return lockfileChoice;

	notes.push(
		"no lockfile and no packageManager field: assuming npm; the package manager is ambiguous",
	);
	return { name: "npm", basis: "default", lockfile: null };
}

function readWorkspaces(
	packageJson: Record<string, unknown> | null,
	rootPaths: string[],
): WorkspaceInfo | null {
	if (packageJson) {
		const raw = packageJson.workspaces;
		const list = Array.isArray(raw)
			? raw.filter((entry): entry is string => typeof entry === "string")
			: typeof raw === "object" &&
					raw !== null &&
					Array.isArray((raw as { packages?: unknown }).packages)
				? ((raw as { packages: unknown[] }).packages.filter(
						(entry): entry is string => typeof entry === "string",
					) as string[])
				: null;
		if (list) return { source: "package.json", patterns: list };
	}
	if (rootPaths.includes("pnpm-workspace.yaml")) {
		return { source: "pnpm-workspace.yaml", patterns: [] };
	}
	return null;
}

function workspacePackagesFrom(paths: string[]): string[] {
	const packages = new Set<string>();
	for (const raw of paths) {
		const path = normalizePath(raw);
		if (path === "package.json" || !path.endsWith("/package.json")) continue;
		const directory = path.slice(0, -"/package.json".length);
		if (directory === "" || path.split("/").includes("node_modules")) continue;
		packages.add(directory);
	}
	return [...packages].sort();
}

function readPackageManagerField(
	parsed: Record<string, unknown> | null,
): PackageManager | null {
	if (!parsed) return null;
	const field = parsed.packageManager;
	if (typeof field !== "string") return null;
	const name = field.split("@")[0];
	if (name === "npm" || name === "yarn" || name === "pnpm") return name;
	return null;
}

function readScripts(
	parsed: Record<string, unknown> | null,
): Record<string, string> {
	if (!parsed) return {};
	const scripts = parsed.scripts;
	if (typeof scripts !== "object" || scripts === null || Array.isArray(scripts))
		return {};
	const entries = Object.entries(scripts).filter(
		(entry): entry is [string, string] => {
			return typeof entry[1] === "string";
		},
	);
	return Object.fromEntries(entries);
}

function parsePackageJson(
	packageJson: string | null,
	notes: string[] = [],
): Record<string, unknown> | null {
	if (packageJson === null) return null;
	try {
		const parsed: unknown = JSON.parse(packageJson);
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			Array.isArray(parsed)
		) {
			notes.push("package.json is not a JSON object");
			return null;
		}
		return parsed as Record<string, unknown>;
	} catch {
		notes.push("package.json could not be parsed");
		return null;
	}
}

function normalizePath(path: string): string {
	return path.replace(/^\.\//, "").replace(/\/+$/, "");
}
