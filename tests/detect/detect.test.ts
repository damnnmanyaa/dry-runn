import { describe, expect, it } from "vitest";
import { detectSetup } from "../../src/detect/detect.js";
import { loadDetectionInput } from "../../src/detect/load.js";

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
		expect(plan.reason).toBeNull();
	});

	it("detects a Yarn project from yarn.lock", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("yarn")));
		expect(plan.packageManager?.name).toBe("yarn");
		expect(plan.commands.install).toBe("yarn install");
		expect(plan.commands.build).toBe("yarn run build");
		expect(plan.commands.run).toBe("yarn run dev");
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
	});

	it("detects a static site without a package.json", async () => {
		const plan = detectSetup(await loadDetectionInput(fixture("static-site")));
		expect(plan.kind).toBe("static");
		expect(plan.packageManager).toBeNull();
		expect(plan.commands).toEqual({ install: null, build: null, run: null });
		expect(plan.notes.join(" ")).toMatch(/static/);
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

	it("reports detected unsupported ecosystems with a reason", async () => {
		const python = detectSetup(await loadDetectionInput(fixture("python")));
		expect(python.kind).toBe("unsupported");
		expect(python.reason).toMatch(/Python project detected/);
		expect(python.reason).toMatch(/not supported yet/);
		expect(python.detectedFiles).toEqual([
			"pyproject.toml",
			"requirements.txt",
		]);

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
