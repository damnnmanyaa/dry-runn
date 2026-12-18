import { detectSetup } from "../../detect/detect.js";
import {
	type Evidence,
	evidence,
	inferred,
	type Reported,
	type SetupStep,
	unavailable,
	verified,
} from "../../report/schema.js";
import { detectEnvironmentVariables } from "./environment.js";
import { detectTechnologyStack } from "./stack.js";

export interface SetupExtractionInput {
	paths: string[];
	files?: Record<string, string>;
	repositoryUrl?: string;
}

export const SETUP_LIMITS = {
	maxDocCommands: 50,
	maxDocFileChars: 200_000,
} as const;

export interface DetectedSetupStep extends SetupStep {
	source: "documented" | "detected";
	alsoDocumented: boolean;
}

export interface SetupAnalysis {
	steps: DetectedSetupStep[];
	missingRequirements: Reported<string[]>;
	notes: Reported<string[]>;
}

type StepCategory =
	| "clone"
	| "runtime"
	| "install"
	| "env"
	| "migrate"
	| "build"
	| "run"
	| "test";

interface DocCommand {
	category: StepCategory | null;
	command: string;
	file: string;
	line: number;
}

const KNOWN_COMMAND_PREFIX =
	/^(?:sudo\s+)?(?:git|npm|npx|yarn|pnpm|bun|node|nvm|fnm|asdf|pyenv|cp|copy|pip|pip3|poetry|bundle|composer|go|cargo|docker|docker-compose|make|python|python3|flask|uvicorn|prisma|pytest|mvn|gradle|tsc)\b/i;

const EXTERNAL_DATABASES: Record<string, string> = {
	PostgreSQL: "PostgreSQL",
	MySQL: "MySQL",
	MongoDB: "MongoDB",
	Redis: "Redis",
};

const COMPOSE_DATABASE_IMAGES: Record<string, string> = {
	postgres: "PostgreSQL",
	postgresql: "PostgreSQL",
	mysql: "MySQL",
	mariadb: "MySQL",
	mongo: "MongoDB",
	redis: "Redis",
};

export function extractSetupInstructions(
	input: SetupExtractionInput,
): SetupAnalysis {
	const files = input.files ?? {};
	const paths = normalizePaths(input.paths);
	const pathList = [...paths];
	const notes: string[] = [];

	const plan = detectSetup({
		paths: pathList,
		packageJson: files["package.json"] ?? null,
	});
	notes.push(...plan.notes);
	const packageManager = plan.packageManager?.name ?? "npm";
	const scripts = readScripts(files["package.json"]);
	const docCommands = parseDocCommands(paths, files);

	const findDoc = (category: StepCategory): DocCommand | undefined =>
		docCommands.find((command) => command.category === category);
	const docEvidence = (category: StepCategory): Evidence[] =>
		docCommands
			.filter((command) => command.category === category)
			.map((command) =>
				evidence(
					"documentation",
					command.file,
					`line ${command.line}: ${command.command}`,
				),
			);

	const steps: DetectedSetupStep[] = [];
	let order = 0;
	const pushStep = (
		category: StepCategory,
		title: string,
		command: Reported<string>,
		explanation: string,
		required: boolean,
		evidenceList: Evidence[],
		source: "documented" | "detected",
	): void => {
		order += 1;
		const documented = findDoc(category);
		const alsoDocumented = documented !== undefined;
		const allEvidence = [...evidenceList];
		for (const item of docEvidence(category)) {
			if (
				!allEvidence.some(
					(seen) =>
						seen.kind === item.kind &&
						seen.path === item.path &&
						seen.detail === item.detail,
				)
			) {
				allEvidence.push(item);
			}
		}
		steps.push({
			order,
			title,
			command,
			explanation: inferred(
				explanation,
				allEvidence.length
					? allEvidence
					: [evidence("observation", null, "setup evidence")],
			),
			required,
			evidence: allEvidence,
			source,
			alsoDocumented,
		});
	};

	const cloneTarget = input.repositoryUrl?.trim() || "<repository-url>";
	pushStep(
		"clone",
		"Clone the repository",
		inferred(`git clone ${cloneTarget}`, [
			input.repositoryUrl
				? evidence("observation", null, "repository source URL")
				: evidence("observation", null, "repository URL was not provided"),
		]),
		input.repositoryUrl
			? "Clone the repository, then enter its directory."
			: "Clone the repository from its Git URL, then enter its directory.",
		true,
		[evidence("observation", null, "first setup step for any repository")],
		"detected",
	);

	const runtime = detectRuntime(paths, files);
	if (runtime) {
		pushStep(
			"runtime",
			runtime.title,
			runtime.command,
			runtime.explanation,
			true,
			runtime.evidence,
			"detected",
		);
	}

	if (plan.kind === "node" && plan.commands.install) {
		const pm = plan.packageManager;
		const evidenceList = [
			evidence(
				pm?.lockfile ? "file" : "manifest",
				pm?.lockfile ?? "package.json",
				pm?.lockfile
					? "lockfile present"
					: `package manager from ${pm?.basis ?? "default"}`,
			),
		];
		pushStep(
			"install",
			"Install dependencies",
			verified(plan.commands.install, evidenceList),
			`Install dependencies using ${packageManager}.`,
			true,
			evidenceList,
			"detected",
		);
	}

	const environment = detectEnvironmentVariables(input);
	const exampleFiles = environment.exampleFiles.value ?? [];
	const example = exampleFiles[0];
	if (example) {
		pushStep(
			"env",
			"Configure environment variables",
			inferred(`cp ${example} .env`, [
				evidence("file", example, "example env file"),
			]),
			"Copy the example env file and fill in the values locally; never commit real secrets.",
			true,
			[evidence("file", example, "example env file")],
			"detected",
		);
	}

	const migrateScript = findScript(scripts, (name) =>
		/^(db:)?migrate|migrate$|prisma:migrate|db:push|prisma:db:push/i.test(name),
	);
	if (migrateScript) {
		const evidenceList = [
			evidence("manifest", "package.json", `scripts.${migrateScript.name}`),
		];
		pushStep(
			"migrate",
			"Run database migrations",
			verified(scriptCommand(packageManager, migrateScript.name), evidenceList),
			"Apply database migrations using the repository's script.",
			true,
			evidenceList,
			"detected",
		);
	}

	if (plan.kind === "node" && plan.commands.build) {
		const evidenceList = [
			evidence("manifest", "package.json", "scripts.build"),
		];
		pushStep(
			"build",
			"Build the application",
			verified(plan.commands.build, evidenceList),
			`Build the project with ${packageManager}.`,
			true,
			evidenceList,
			"detected",
		);
	}

	if (plan.kind === "node" && plan.commands.run) {
		const scriptName = scripts.dev ? "dev" : "start";
		const evidenceList = [
			evidence("manifest", "package.json", `scripts.${scriptName}`),
		];
		pushStep(
			"run",
			"Start the application",
			verified(plan.commands.run, evidenceList),
			"Start the development server or application.",
			true,
			evidenceList,
			"detected",
		);
	}

	const testScript = findScript(scripts, (name) => name === "test");
	if (testScript) {
		const evidenceList = [evidence("manifest", "package.json", "scripts.test")];
		pushStep(
			"test",
			"Run the test suite",
			verified(scriptCommand(packageManager, testScript.name), evidenceList),
			"Run the repository's tests locally; the sandbox does not run them.",
			false,
			evidenceList,
			"detected",
		);
	}

	if (plan.kind === "static") {
		notes.push(
			"static site detected: no install, build or run commands were found; serve the files with a static server",
		);
	}
	if (
		plan.kind === "unsupported" &&
		!findDoc("install") &&
		!findDoc("build") &&
		!findDoc("run")
	) {
		notes.push(
			"no package manifest and no documented setup commands were found",
		);
	}

	const documentedOnlyCategories: StepCategory[] = [
		"runtime",
		"install",
		"env",
		"migrate",
		"build",
		"run",
		"test",
	];
	for (const category of documentedOnlyCategories) {
		const documented = docCommands.find(
			(command) => command.category === category,
		);
		if (!documented) continue;
		const detectedStep = steps.find(
			(step) => stepTitleCategory(step.title) === category,
		);
		if (detectedStep) {
			const detectedCommand = detectedStep.command.value;
			if (detectedCommand && detectedCommand !== documented.command) {
				notes.push(
					`README documents \`${documented.command}\` for ${category}; kept as evidence alongside detected \`${detectedCommand}\``,
				);
			}
			continue;
		}
		const documentedEvidence = [
			evidence(
				"documentation",
				documented.file,
				`line ${documented.line}: ${documented.command}`,
			),
		];
		pushStep(
			category,
			titleForCategory(category),
			inferred(documented.command, documentedEvidence),
			explanationForCategory(documented.file),
			category !== "test",
			documentedEvidence,
			"documented",
		);
	}

	const unmatched = [
		...new Set(
			docCommands
				.filter((command) => command.category === null)
				.map((command) => command.command),
		),
	];
	for (const command of unmatched) {
		notes.push(`documented command not mapped to a setup step: ${command}`);
	}

	const missing: string[] = [];
	const undocumented = environment.variables.filter(
		(variable) => variable.referencedInCode && !variable.documented,
	);
	if (undocumented.length > 0) {
		missing.push(
			`needs a .env file: ${undocumented.map((variable) => variable.name).join(", ")} referenced in code without an example env file`,
		);
	}

	const stack = detectTechnologyStack({ paths: pathList, files });
	const composeFiles = pathList.filter((path) =>
		/^((docker-)?compose)\.ya?ml$/.test(path),
	);
	const composeServices = new Set<string>();
	for (const compose of composeFiles) {
		const content = files[compose] ?? "";
		for (const match of content.matchAll(
			/image:\s*["']?([a-z0-9_-]+)(?::|["'\s]|$)/gi,
		)) {
			const image = (match[1] ?? "").toLowerCase().split("/").pop() ?? "";
			const name = COMPOSE_DATABASE_IMAGES[image];
			if (name) composeServices.add(name);
		}
	}
	const databaseNames = new Map<string, string[]>();
	for (const technology of stack.stack.categories.database) {
		const label = EXTERNAL_DATABASES[technology.name];
		if (!label) continue;
		const sources = databaseNames.get(label) ?? [];
		if (!sources.includes("package dependency"))
			sources.push("package dependency");
		databaseNames.set(label, sources);
	}
	for (const name of composeServices) {
		const sources = databaseNames.get(name) ?? [];
		if (!sources.includes("docker-compose service"))
			sources.push("docker-compose service");
		databaseNames.set(name, sources);
	}
	for (const [name, sources] of [...databaseNames.entries()].sort((a, b) =>
		a[0].localeCompare(b[0], "en"),
	)) {
		missing.push(`needs ${name} server (${sources.join(", ")})`);
	}

	return {
		steps,
		missingRequirements: missing.length
			? verified(missing, [
					evidence(
						"observation",
						null,
						"derived from manifests, env references and compose files",
					),
				])
			: verified([]),
		notes: verified(notes),
	};
}

function stepTitleCategory(title: string): StepCategory | null {
	switch (title) {
		case "Clone the repository":
			return "clone";
		case "Set up the runtime":
			return "runtime";
		case "Install dependencies":
			return "install";
		case "Configure environment variables":
			return "env";
		case "Run database migrations":
			return "migrate";
		case "Build the application":
			return "build";
		case "Start the application":
			return "run";
		case "Run the test suite":
			return "test";
		default:
			return null;
	}
}

function titleForCategory(category: StepCategory): string {
	switch (category) {
		case "runtime":
			return "Set up the runtime";
		case "install":
			return "Install dependencies";
		case "env":
			return "Configure environment variables";
		case "migrate":
			return "Run database migrations";
		case "build":
			return "Build the application";
		case "run":
			return "Start the application";
		case "test":
			return "Run the test suite";
		default:
			return "Repository setup";
	}
}

function explanationForCategory(file: string): string {
	return `Documented in ${file}.`;
}

interface RuntimeStep {
	title: string;
	command: Reported<string>;
	explanation: string;
	evidence: Evidence[];
}

function detectRuntime(
	paths: Set<string>,
	files: Record<string, string>,
): RuntimeStep | null {
	if (paths.has(".nvmrc")) {
		const version = files[".nvmrc"]?.trim();
		const source = evidence(
			"file",
			".nvmrc",
			version ? `Node ${version} pin` : "Node version pin",
		);
		return {
			title: "Set up the runtime",
			command: inferred("nvm use", [source]),
			explanation:
				"Use the Node.js version pinned in .nvmrc (install it first if nvm reports it missing).",
			evidence: [source],
		};
	}
	if (paths.has(".python-version")) {
		const version = files[".python-version"]?.trim();
		const source = evidence(
			"file",
			".python-version",
			version ? `Python ${version} pin` : "Python version pin",
		);
		return {
			title: "Set up the runtime",
			command: version
				? inferred(`pyenv install ${version}`, [source])
				: unavailable("version not declared"),
			explanation:
				"Install and select the Python version pinned in .python-version.",
			evidence: [source],
		};
	}
	const nodeRange = readEnginesNode(files["package.json"]);
	if (nodeRange) {
		const source = evidence("manifest", "package.json", "engines.node");
		return {
			title: "Set up the runtime",
			command: unavailable(
				`install Node.js ${nodeRange} with your version manager`,
			),
			explanation: `The repository declares Node.js ${nodeRange} in engines.node; install a matching version before setup.`,
			evidence: [source],
		};
	}
	return null;
}

function readEnginesNode(raw: string | undefined): string | null {
	if (raw === undefined) return null;
	try {
		const parsed = JSON.parse(raw) as { engines?: { node?: unknown } };
		return typeof parsed.engines?.node === "string"
			? parsed.engines.node
			: null;
	} catch {
		return null;
	}
}

function parseDocCommands(
	paths: Set<string>,
	files: Record<string, string>,
): DocCommand[] {
	const docs = [...paths]
		.filter(
			(path) => /^readme(\..+)?$/i.test(path) && files[path] !== undefined,
		)
		.sort();
	const commands: DocCommand[] = [];
	for (const file of docs) {
		const content = (files[file] ?? "").slice(0, SETUP_LIMITS.maxDocFileChars);
		let inFence = false;
		const lines = content.split("\n");
		for (const [index, rawLine] of lines.entries()) {
			const trimmed = rawLine.trim();
			if (trimmed.startsWith("```")) {
				inFence = !inFence;
				continue;
			}
			if (!inFence || trimmed === "" || trimmed.startsWith("#")) continue;
			const cleaned = trimmed.replace(/^\$\s+/, "");
			for (const segment of cleaned.split(/\s*&&\s*/)) {
				const command = segment.trim();
				if (!KNOWN_COMMAND_PREFIX.test(command)) continue;
				if (commands.length >= SETUP_LIMITS.maxDocCommands) break;
				commands.push({
					category: classifyDocCommand(command),
					command,
					file,
					line: index + 1,
				});
			}
			if (commands.length >= SETUP_LIMITS.maxDocCommands) break;
		}
	}
	return commands;
}

function classifyDocCommand(command: string): StepCategory | null {
	const lower = command.toLowerCase();
	if (/^git\s+clone\b/.test(lower)) return "clone";
	if (/^(?:sudo\s+)?(?:nvm|fnm|asdf|pyenv)\b/.test(lower)) return "runtime";
	if (/^(?:cp|copy)\b.*\.env/.test(lower)) return "env";
	if (/^(?:npm|yarn|pnpm|bun)\s+(?:install|ci|i)\b/.test(lower))
		return "install";
	if (/^(?:pip3?|poetry|bundle|composer)\s+(?:install|add)\b/.test(lower))
		return "install";
	if (/^go\s+mod\s+download\b/.test(lower)) return "install";
	if (/^(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?build\b/.test(lower)) return "build";
	if (/^(?:tsc|make)\b/.test(lower) && /build/.test(lower)) return "build";
	if (/migrate|db:push|db:pull/i.test(lower)) return "migrate";
	if (/^(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?test\b/.test(lower)) return "test";
	if (/^(?:pytest|go\s+test|cargo\s+test|mvn\s+test)\b/.test(lower))
		return "test";
	if (/^(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?(?:dev|start|serve)\b/.test(lower))
		return "run";
	if (/^(?:docker(-compose)?\s+up|go\s+run|flask\s+run|uvicorn)\b/.test(lower))
		return "run";
	if (/^make\s+(?:dev|run|start)\b/.test(lower)) return "run";
	return null;
}

interface ScriptEntry {
	name: string;
	command: string;
}

function readScripts(packageJson: string | undefined): Record<string, string> {
	if (packageJson === undefined) return {};
	try {
		const parsed = JSON.parse(packageJson) as { scripts?: unknown };
		if (
			typeof parsed.scripts !== "object" ||
			parsed.scripts === null ||
			Array.isArray(parsed.scripts)
		)
			return {};
		return Object.fromEntries(
			Object.entries(parsed.scripts as Record<string, unknown>).filter(
				(entry): entry is [string, string] => typeof entry[1] === "string",
			),
		);
	} catch {
		return {};
	}
}

function findScript(
	scripts: Record<string, string>,
	predicate: (name: string) => boolean,
): ScriptEntry | null {
	const names = Object.keys(scripts).filter(predicate).sort();
	const name = names[0];
	if (!name) return null;
	return { name, command: scripts[name] ?? "" };
}

function scriptCommand(packageManager: string, script: string): string {
	if (script === "start") return `${packageManager} start`;
	if (script === "test" && packageManager === "npm") return "npm test";
	return `${packageManager} run ${script}`;
}

function normalizePaths(paths: string[]): Set<string> {
	const result = new Set<string>();
	for (const raw of paths) {
		const path = raw
			.trim()
			.replace(/^\.\//, "")
			.replace(/^\/+/, "")
			.replace(/\/+/g, "");
		if (path !== "") result.add(path);
	}
	return result;
}
