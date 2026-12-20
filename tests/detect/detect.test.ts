import { describe, expect, it } from "vitest";
import { detectSetup } from "../../src/detect/detect.js";
import { loadDetectionInput } from "../../src/detect/load.js";
import { STATIC_SERVE_COMMAND } from "../../src/sandbox/static-server.js";

const fixture = (name: string): string =>
	new URL(`../fixtures/${name}/`, import.meta.url).pathname;

describe("detectSetup", () => {
	it("detects an npm project from package-lock.json", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("npm")));
		expect(plan.kind).toBe("node");
		expect(plan.packageManager).toEqual({
			name: "npm",
			basis: "lockfile",
			lockfile: "package-lock.json",
		});
		expect(plan.commands).toEqual({
			install: "npm ci",
			build: "npm run build",
			run: "npm start",
		});
		expect(plan.detectedFiles).toEqual(["package.json", "package-lock.json"]);
		expect(plan.runtime).toEqual({
			command: "npm start",
			source: "package.json-start",
			reason: null,
		});
		expect(plan.notes.join(" ")).toMatch(/scripts\.start/);
		expect(plan.reason).toBeNull();
	});

	it("detects a Yarn project from yarn.lock", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("yarn")));
		expect(plan.packageManager?.name).toBe("yarn");
		expect(plan.commands.install).toBe("yarn install");
		expect(plan.commands.build).toBe("yarn run build");
		expect(plan.commands.run).toBe("yarn run dev");
		expect(plan.runtime).toEqual({
			command: "yarn run dev",
			source: "package.json-dev",
			reason: null,
		});
		expect(plan.notes.join(" ")).toMatch(/scripts\.dev/);
	});

	it("detects a pnpm project from pnpm-lock.yaml", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("pnpm")));
		expect(plan.packageManager).toEqual({
			name: "pnpm",
			basis: "lockfile",
			lockfile: "pnpm-lock.yaml",
		});
		expect(plan.commands).toEqual({
			install: "pnpm install",
			build: "pnpm run build",
			run: "pnpm start",
		});
		expect(plan.runtime).toEqual({
			command: "pnpm start",
			source: "package.json-start",
			reason: null,
		});
	});

	it("records an ambiguous package manager when there is no lockfile or field", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("ambiguous")));
		expect(plan.packageManager).toEqual({
			name: "npm",
			basis: "default",
			lockfile: null,
		});
		expect(plan.notes.join(" ")).toMatch(/ambiguous/);
		expect(plan.commands.run).toBeNull();
		expect(plan.runtime).toEqual({
			command: null,
			source: null,
			reason: "no start or dev script in package.json",
		});
	});

	it("detects a static site without a package.json", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("static-site")));
		expect(plan.kind).toBe("static");
		expect(plan.packageManager).toBeNull();
		expect(plan.commands).toEqual({ install: null, build: null, run: null });
		expect(plan.runtime).toEqual({
			command: STATIC_SERVE_COMMAND,
			source: "static-site",
			reason: null,
		});
		expect(plan.notes.join(" ")).toMatch(/static/);
		expect(plan.notes.join(" ")).toMatch(
			/runtime: static site served by the sandbox static server/,
		);
	});

	it("reports no match as unsupported with a reason", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("none")));
		expect(plan.kind).toBe("unsupported");
		expect(plan.reason).toMatch(/no package.json and no index.html/);
	});

	it("keeps going when package.json cannot be parsed", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("broken")));
		expect(plan.kind).toBe("node");
		expect(plan.packageManager?.name).toBe("npm");
		expect(plan.commands).toEqual({
			install: "npm ci",
			build: null,
			run: null,
		});
		expect(plan.notes.join(" ")).toMatch(/could not be parsed/);
	});

	it("ignores files in nested directories when deciding the project kind", () => {
		const plan = detectSetup({ paths: ["web/index.html"], packageJson: null });
		expect(plan.kind).toBe("unsupported");
	});

	it("uses the packageManager field when there is no lockfile", () => {
		const plan = detectSetup({
			paths: ["package.json"],
			packageJson: JSON.stringify({
				packageManager: "pnpm@9.1.0",
				scripts: { build: "x" },
			}),
		});
		expect(plan.packageManager).toEqual({
			name: "pnpm",
			basis: "packageManager-field",
			lockfile: null,
		});
		expect(plan.commands.install).toBe("pnpm install");
	});

	it("notes when several lockfiles exist and still picks one", () => {
		const plan = detectSetup({
			paths: ["package.json", "package-lock.json", "yarn.lock"],
			packageJson: JSON.stringify({ scripts: {} }),
		});
		expect(plan.packageManager?.name).toBeDefined();
		expect(plan.notes.join(" ")).toMatch(/multiple lockfiles/);
	});

	it("lets the packageManager field win over a conflicting lockfile and records it", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("conflict-pm")));
		expect(plan.kind).toBe("node");
		expect(plan.packageManager).toEqual({
			name: "pnpm",
			basis: "packageManager-field",
			lockfile: null,
		});
		expect(plan.commands.install).toBe("pnpm install");
		expect(plan.commands.build).toBe("pnpm run build");
		expect(plan.notes.join(" ")).toMatch(/declares pnpm/);
		expect(plan.notes.join(" ")).toMatch(/package-lock\.json suggests npm/);
	});

	it("detects package.json workspaces without inventing sub-package commands", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("workspace")));
		expect(plan.workspaces).toEqual({
			source: "package.json",
			patterns: ["packages/*"],
		});
		expect(plan.workspacePackages).toEqual(["packages/app", "packages/lib"]);
		expect(plan.commands).toEqual({
			install: "npm install",
			build: "npm run build",
			run: "npm start",
		});
		const notes = plan.notes.join(" ");
		expect(notes).toMatch(/workspace root declared in package\.json/);
		expect(notes).toMatch(
			/workspace sub-packages detected: packages\/app, packages\/lib/,
		);
		expect(notes).not.toMatch(/vite/);
	});

	it("detects pnpm workspaces from pnpm-workspace.yaml", async () => {
		const plan = detectSetup(
			await loadDetectionInput(fixture("workspace-pnpm")),
		);
		expect(plan.workspaces).toEqual({
			source: "pnpm-workspace.yaml",
			patterns: [],
		});
		expect(plan.workspacePackages).toEqual(["apps/web"]);
		expect(plan.notes.join(" ")).toMatch(/pnpm-workspace\.yaml/);
		expect(plan.commands.build).toBe("npm run build");
	});

	it("reports nested manifests without a workspace declaration and does not guess sub-package commands", () => {
		const plan = detectSetup({
			paths: ["package.json", "apps/web/package.json"],
			packageJson: JSON.stringify({ scripts: {} }),
		});
		expect(plan.workspaces).toBeNull();
		expect(plan.workspacePackages).toEqual(["apps/web"]);
		const notes = plan.notes.join(" ");
		expect(notes).toMatch(/nested package manifests detected: apps\/web/);
		expect(notes).toMatch(/sub-package commands are not guessed/);
		expect(plan.commands.build).toBeNull();
	});

	it("treats index.htm as a static entry variant", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("static-htm")));
		expect(plan.kind).toBe("static");
		expect(plan.detectedFiles).toEqual(["index.htm"]);
		expect(plan.notes.join(" ")).toMatch(/index\.htm/);
	});

	it("detects Python projects and installs from requirements.txt", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("python")));
		expect(plan.kind).toBe("python");
		expect(plan.packageManager).toBeNull();
		expect(plan.commands).toEqual({
			install:
				"python3 -m venv .venv && .venv/bin/pip install --no-cache-dir -r requirements.txt",
			build: null,
			run: null,
		});
		expect(plan.detectedFiles).toEqual(["requirements.txt", "pyproject.toml"]);
		const notes = plan.notes.join(" ");
		expect(notes).toMatch(/both requirements\.txt and pyproject\.toml/);
		expect(notes).toMatch(/no Python build step detected/);
		expect(notes).toMatch(
			/no Python start command detected; runtime startup is not supported yet/,
		);
	});

	it("installs pyproject.toml projects that declare project or build-system", () => {
		const project = detectSetup({
			paths: ["pyproject.toml"],
			packageJson: null,
			pyprojectToml: '[project]\nname = "demo"\n',
		});
		expect(project.kind).toBe("python");
		expect(project.commands.install).toBe(
			"python3 -m venv .venv && .venv/bin/pip install --no-cache-dir .",
		);
		const buildSystem = detectSetup({
			paths: ["pyproject.toml"],
			packageJson: null,
			pyprojectToml: '[build-system]\nrequires = ["setuptools"]\n',
		});
		expect(buildSystem.kind).toBe("python");
		expect(buildSystem.commands.install).toContain(
			"pip install --no-cache-dir .",
		);
	});

	it("records tool-only pyproject.toml with no install command", () => {
		const plan = detectSetup({
			paths: ["pyproject.toml"],
			packageJson: null,
			pyprojectToml: "[tool.ruff]\nline-length = 88\n",
		});
		expect(plan.kind).toBe("python");
		expect(plan.commands.install).toBeNull();
		expect(plan.commands.build).toBeNull();
		expect(plan.notes.join(" ")).toMatch(
			/pyproject\.toml has no \[project\] or \[build-system\]/,
		);
	});

	it("reports Python manifests outside requirements.txt and pyproject.toml", () => {
		const setupPy = detectSetup({
			paths: ["setup.py", "Pipfile"],
			packageJson: null,
		});
		expect(setupPy.kind).toBe("unsupported");
		expect(setupPy.reason).toBe(
			"Python project detected (setup.py, Pipfile); automatic setup supports requirements.txt and pyproject.toml only",
		);
		const devRequirements = detectSetup({
			paths: ["requirements-dev.txt"],
			packageJson: null,
		});
		expect(devRequirements.kind).toBe("unsupported");
		expect(devRequirements.reason).toMatch(
			/requirements\.txt and pyproject\.toml only/,
		);
	});

	it("still installs from requirements.txt when setup.py is also present", () => {
		const plan = detectSetup({
			paths: ["requirements.txt", "setup.py"],
			packageJson: null,
			requirementsTxt: "flask\n",
		});
		expect(plan.kind).toBe("python");
		expect(plan.detectedFiles).toEqual(["requirements.txt", "setup.py"]);
		expect(plan.notes.join(" ")).toMatch(/unsupported Python manifest\(s\)/);
	});

	it("prefers Python manifests over a static index", () => {
		const plan = detectSetup({
			paths: ["index.html", "requirements.txt"],
			packageJson: null,
			requirementsTxt: "flask\n",
		});
		expect(plan.kind).toBe("python");
	});

	it("notes nested Python manifests and explains a nested-only root", () => {
		const root = detectSetup({
			paths: ["requirements.txt", "services/api/requirements.txt"],
			packageJson: null,
			requirementsTxt: "flask\n",
		});
		expect(root.kind).toBe("python");
		expect(root.workspacePackages).toEqual([]);
		expect(root.notes.join(" ")).toMatch(
			/nested Python manifests detected: services\/api\/requirements\.txt; setup runs from the repository root only/,
		);

		const nestedOnly = detectSetup({
			paths: ["services/api/pyproject.toml"],
			packageJson: null,
		});
		expect(nestedOnly.kind).toBe("unsupported");
		expect(nestedOnly.reason).toMatch(
			/nested Python manifests found at services\/api\/pyproject\.toml/,
		);
	});

	it("prefers scripts.start over scripts.dev and records the source", () => {
		const plan = detectSetup({
			paths: ["package.json"],
			packageJson: JSON.stringify({
				scripts: { start: "node server.js", dev: "vite" },
			}),
		});
		expect(plan.runtime).toEqual({
			command: "npm start",
			source: "package.json-start",
			reason: null,
		});
		expect(plan.notes).toContain(
			"startup command from package.json scripts.start",
		);
	});

	it("records a dev-only startup command with its source", () => {
		const plan = detectSetup({
			paths: ["package.json"],
			packageJson: JSON.stringify({ scripts: { dev: "vite" } }),
		});
		expect(plan.runtime).toEqual({
			command: "npm run dev",
			source: "package.json-dev",
			reason: null,
		});
		expect(plan.notes).toContain(
			"startup command from package.json scripts.dev",
		);
	});

	it("explains when a Node project has no startup script", () => {
		const plan = detectSetup({
			paths: ["package.json"],
			packageJson: JSON.stringify({ scripts: { build: "tsc" } }),
		});
		expect(plan.commands.run).toBeNull();
		expect(plan.runtime).toEqual({
			command: null,
			source: null,
			reason: "no start or dev script in package.json",
		});
		expect(plan.notes).toContain("no start or dev script in package.json");
	});

	it("does not promote sub-package start scripts in a workspace", () => {
		const plan = detectSetup({
			paths: ["package.json", "packages/app/package.json"],
			packageJson: JSON.stringify({
				workspaces: ["packages/*"],
				scripts: { build: "tsc" },
			}),
		});
		expect(plan.runtime).toEqual({
			command: null,
			source: null,
			reason: "no start or dev script in package.json",
		});
		expect(
			plan.notes.some(
				(note) => note.includes("packages/app") && /start/i.test(note),
			),
		).toBe(false);
	});

	it("records an unsupported runtime reason for unsupported projects", () => {
		const none = detectSetup({ paths: ["README.md"], packageJson: null });
		expect(none.kind).toBe("unsupported");
		expect(none.runtime).toEqual({
			command: null,
			source: null,
			reason: "runtime startup is not supported for this project",
		});
		const python = detectSetup({
			paths: ["setup.py"],
			packageJson: null,
		});
		expect(python.kind).toBe("unsupported");
		expect(python.runtime).toEqual({
			command: null,
			source: null,
			reason: "runtime startup is not supported for this project",
		});
	});

	it("reports detected unsupported ecosystems with a reason", async () => {
		const docker = detectSetup(await loadDetectionInput(fixture("dockerfile")));
		expect(docker.kind).toBe("unsupported");
		expect(docker.reason).toMatch(
			/Dockerfile-based project detected \(Dockerfile\)/,
		);

		const java = detectSetup({
			paths: ["pom.xml", "build.gradle"],
			packageJson: null,
		});
		expect(java.kind).toBe("unsupported");
		expect(java.reason).toMatch(
			/Java project detected \(pom\.xml, build\.gradle\)/,
		);

		const rust = detectSetup({ paths: ["Cargo.toml"], packageJson: null });
		expect(rust.reason).toMatch(/Rust project detected/);
	});

	it("reports nested manifests as an unsupported root without a manifest", () => {
		const plan = detectSetup({
			paths: ["apps/web/package.json", "packages/api/package.json"],
			packageJson: null,
		});
		expect(plan.kind).toBe("unsupported");
		expect(plan.workspacePackages).toEqual(["apps/web", "packages/api"]);
		expect(plan.reason).toMatch(/no package\.json at the repository root/);
		expect(plan.reason).toMatch(
			/nested package manifests found at apps\/web, packages\/api/,
		);
	});
});
