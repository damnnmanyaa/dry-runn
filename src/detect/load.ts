import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { DetectionInput } from "./types.js";

const IGNORED_DIRECTORIES = new Set(["node_modules", ".git"]);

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
	return { paths, packageJson };
}
