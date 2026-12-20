import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { DetectionInput } from "./types.js";

const IGNORED_DIRECTORIES = new Set(["node_modules", ".git"]);

function findRootFile(paths: string[], name: string): string | null {
	return (
		paths.find((path) => !path.includes("/") && path.toLowerCase() === name) ??
		null
	);
}

export async function loadDetectionInput(
	root: string,
): Promise<DetectionInput> {
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	const paths: string[] = [];
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		const full = join(entry.parentPath, entry.name);
		const path = relative(root, full).split(sep).join("/");
		if (path.split("/").some((part) => IGNORED_DIRECTORIES.has(part))) continue;
		paths.push(path);
	}
	const packageJsonPath = join(root, "package.json");
	const packageJson = paths.includes("package.json")
		? await readFile(packageJsonPath, "utf8").catch(() => null)
		: null;
	const requirementsPath = findRootFile(paths, "requirements.txt");
	const requirementsTxt = requirementsPath
		? await readFile(join(root, requirementsPath), "utf8").catch(() => null)
		: null;
	const pyprojectPath = findRootFile(paths, "pyproject.toml");
	const pyprojectToml = pyprojectPath
		? await readFile(join(root, pyprojectPath), "utf8").catch(() => null)
		: null;
	return { paths, packageJson, requirementsTxt, pyprojectToml };
}
