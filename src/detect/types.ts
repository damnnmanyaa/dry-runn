export type PackageManager = "npm" | "yarn" | "pnpm";
export type ProjectKind = "node" | "python" | "static" | "unsupported";

export type PackageManagerBasis =
	| "lockfile"
	| "packageManager-field"
	| "default";

export interface PackageManagerChoice {
	name: PackageManager;
	basis: PackageManagerBasis;
	lockfile: string | null;
}

export interface SetupCommands {
	install: string | null;
	build: string | null;
	run: string | null;
}

export interface DetectionInput {
	paths: string[];
	packageJson: string | null;
	requirementsTxt?: string | null;
	pyprojectToml?: string | null;
}

export interface WorkspaceInfo {
	source: "package.json" | "pnpm-workspace.yaml";
	patterns: string[];
}

export interface SetupPlan {
	kind: ProjectKind;
	packageManager: PackageManagerChoice | null;
	commands: SetupCommands;
	detectedFiles: string[];
	notes: string[];
	reason: string | null;
	workspaces: WorkspaceInfo | null;
	workspacePackages: string[];
}
