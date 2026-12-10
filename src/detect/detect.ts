import type {
	DetectionInput,
	PackageManager,
	PackageManagerChoice,
	SetupPlan,
} from "./types.js";

export const LOCKFILES: Record<string, PackageManager> = {
	"package-lock.json": "npm",
	"yarn.lock": "yarn",
	"pnpm-lock.yaml": "pnpm",
};

export const STATIC_SITE_ENTRY = "index.html";

export function detectSetup(input: DetectionInput): SetupPlan {
	const rootPaths = input.paths
		.map(normalizePath)
		.filter((path) => path !== "" && !path.includes("/"));
	const hasPackageJson = rootPaths.includes("package.json");

	if (hasPackageJson) {
		return detectNodeProject(input, rootPaths);
	}
	if (rootPaths.includes(STATIC_SITE_ENTRY)) {
		return {
			kind: "static",
			packageManager: null,
			commands: { install: null, build: null, run: null },
			detectedFiles: [STATIC_SITE_ENTRY],
			notes: [
				"no package.json: the repository is served as static files instead of built",
			],
			reason: null,
		};
	}
	return {
		kind: "unsupported",
		packageManager: null,
		commands: { install: null, build: null, run: null },
		detectedFiles: [],
		notes: [],
		reason: "no package.json and no index.html at the repository root",
	};
}

function detectNodeProject(
	input: DetectionInput,
	rootPaths: string[],
): SetupPlan {
	const notes: string[] = [];
	const detectedLockfiles = Object.keys(LOCKFILES).filter((name) =>
		rootPaths.includes(name),
	);
	const scripts = readScripts(input.packageJson, notes);
	const packageManager = choosePackageManager(input, detectedLockfiles, notes);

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
	const run = scripts.start
		? `${packageManager.name} start`
		: scripts.dev
			? `${packageManager.name} run dev`
			: null;

	if (!build) notes.push("no build script in package.json");
	if (!run) notes.push("no start or dev script in package.json");

	return {
		kind: "node",
		packageManager,
		commands: { install, build, run },
		detectedFiles: ["package.json", ...detectedLockfiles],
		notes,
		reason: null,
	};
}

function choosePackageManager(
	input: DetectionInput,
	detectedLockfiles: string[],
	notes: string[],
): PackageManagerChoice {
	for (const lockfile of detectedLockfiles) {
		const name = LOCKFILES[lockfile];
		if (name) return { name, basis: "lockfile", lockfile };
	}

	const declared = readPackageManagerField(input.packageJson);
	if (declared)
		return { name: declared, basis: "packageManager-field", lockfile: null };

	notes.push(
		"no lockfile and no packageManager field: assuming npm; the package manager is ambiguous",
	);
	return { name: "npm", basis: "default", lockfile: null };
}

function readPackageManagerField(
	packageJson: string | null,
): PackageManager | null {
	const parsed = parsePackageJson(packageJson);
	if (!parsed) return null;
	const field = parsed.packageManager;
	if (typeof field !== "string") return null;
	const name = field.split("@")[0];
	if (name === "npm" || name === "yarn" || name === "pnpm") return name;
	return null;
}

function readScripts(
	packageJson: string | null,
	notes: string[],
): Record<string, string> {
	const parsed = parsePackageJson(packageJson, notes);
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
