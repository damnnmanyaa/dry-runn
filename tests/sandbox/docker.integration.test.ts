import { describe, expect, it } from "vitest";
import { createAnalysisEngine } from "../../src/engine/engine.js";
import { InMemoryJobStore } from "../../src/jobs/store.js";
import { DockerSandboxProvider } from "../../src/sandbox/docker.js";
import { MAX_COMMAND_OUTPUT_BYTES } from "../../src/sandbox/provider.js";

const enabled = process.env.DOCKER_INTEGRATION === "1";

describe.skipIf(!enabled)("DockerSandboxProvider against Docker", () => {
	it("runs a command in a real container and destroys it", async () => {
		const provider = new DockerSandboxProvider();
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const result = await provider.exec(
				sandbox,
				"node --version && echo err >&2",
			);
			expect(result.exitCode).toBe(0);
			expect(result.stdout).toMatch(/^v\d+\./);
			expect(result.stderr).toContain("err");
			const stats = await provider.stats(sandbox);
			expect(stats.peakMemoryBytes).toBeGreaterThan(0);
			expect(stats.method).toBe("cgroup_v2_memory_peak");
			expect(stats.memoryLimitBytes).toBeGreaterThan(0);
		} finally {
			await provider.destroy(sandbox);
		}
	}, 120_000);

	it("honours a per-call timeout override and reports it", async () => {
		const provider = new DockerSandboxProvider();
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const result = await provider.exec(sandbox, "sleep 5", {
				timeoutMs: 500,
			});
			expect(result.exitCode).toBe(124);
			expect(result.stderr).toContain("timed out after 500 ms");
		} finally {
			await provider.destroy(sandbox);
		}
	}, 60_000);

	it("bounds large command output and notes truncation", async () => {
		const provider = new DockerSandboxProvider();
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const result = await provider.exec(
				sandbox,
				`node -e "process.stdout.write('x'.repeat(${MAX_COMMAND_OUTPUT_BYTES + 100_000}))"`,
			);
			expect(result.exitCode).toBe(0);
			expect(result.stdout.length).toBeLessThanOrEqual(
				MAX_COMMAND_OUTPUT_BYTES,
			);
			expect(result.stderr).toContain(
				`output truncated at ${MAX_COMMAND_OUTPUT_BYTES} bytes`,
			);
		} finally {
			await provider.destroy(sandbox);
		}
	}, 60_000);

	it("runs the Python install command in the sandbox image", async () => {
		const provider = new DockerSandboxProvider();
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			await provider.exec(
				sandbox,
				'printf "# no dependencies\\n" > requirements.txt',
			);
			const setup = await provider.exec(
				sandbox,
				"python3 -m venv .venv && .venv/bin/pip install --no-cache-dir -r requirements.txt",
			);
			expect(setup.exitCode).toBe(0);
			const version = await provider.exec(
				sandbox,
				".venv/bin/python --version",
			);
			expect(version.exitCode).toBe(0);
			expect(version.stdout).toMatch(/^Python 3\./);
		} finally {
			await provider.destroy(sandbox);
		}
	}, 60_000);

	it("installs a real Python repository and records skipped build and runtime", async () => {
		const engine = createAnalysisEngine({
			store: new InMemoryJobStore(),
			provider: new DockerSandboxProvider(),
		});
		const job = engine.startJob("https://github.com/pallets/click");
		for (let attempt = 0; attempt < 1200; attempt += 1) {
			const current = engine.getJob(job.id);
			if (current.lifecycle === "DONE") {
				expect(current.outcome).toBe("SUCCESS");
				const report = current.report;
				expect(report?.repository.projectType).toBe("python");
				expect(
					report?.executedCommands.map((step) => [step.phase, step.outcome]),
				).toEqual([
					["CLONING", "SUCCESS"],
					["INSTALLING", "SUCCESS"],
					["BUILDING", "SKIPPED"],
					["RUNNING", "NOT_SUPPORTED"],
				]);
				expect(report?.executedCommands[2]?.command).toBe(
					"(no Python build step detected)",
				);
				expect(report?.executedCommands[3]?.command).toBe(
					"(no Python start command detected)",
				);
				expect(report?.setupRam?.measuredPeak.method).toBe(
					"cgroup_v2_memory_peak",
				);
				expect(report?.setupRam?.phases[0]?.phase).toBe("INSTALLING");
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
		throw new Error("job did not finish");
	}, 240_000);

	it("runs setup validation against a real repository", async () => {
		const engine = createAnalysisEngine({
			store: new InMemoryJobStore(),
			provider: new DockerSandboxProvider(),
		});
		const job = engine.startJob("https://github.com/jonschlinkert/is-odd");
		for (let attempt = 0; attempt < 600; attempt += 1) {
			const current = engine.getJob(job.id);
			if (current.lifecycle === "DONE") {
				expect(current.outcome).toBe("SUCCESS");
				expect(
					current.report?.executedCommands.map((step) => [
						step.phase,
						step.outcome,
					]),
				).toEqual([
					["CLONING", "SUCCESS"],
					["INSTALLING", "SUCCESS"],
					["BUILDING", "SKIPPED"],
					["RUNNING", "NOT_SUPPORTED"],
				]);
				expect(current.report?.executedCommands[2]?.command).toBe(
					"(no build script detected)",
				);
				const setupRam = current.report?.setupRam;
				expect(setupRam?.measuredPeak).toMatchObject({
					kind: "measured",
					method: "cgroup_v2_memory_peak",
					limitHit: false,
					reliable: true,
				});
				expect(setupRam?.measuredPeak.value).toBeGreaterThan(0);
				expect(setupRam?.localEstimate).toMatchObject({
					kind: "estimated",
				});
				expect(setupRam?.localEstimate.value).toBeGreaterThan(
					setupRam?.measuredPeak.value ?? 0,
				);
				expect(setupRam?.phases[0]?.phase).toBe("INSTALLING");
				expect(setupRam?.phases[0]?.kind).toBe("measured");
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
		throw new Error("job did not finish");
	}, 240_000);
});
