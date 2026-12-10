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
});
