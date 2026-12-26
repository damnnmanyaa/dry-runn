import { describe, expect, it } from "vitest";
import { createAnalysisEngine } from "../../src/engine/engine.js";
import {
	shutdownRuntimeApplication,
	startRuntimeApplication,
} from "../../src/jobs/preview.js";
import { sampleRuntimeMetrics } from "../../src/jobs/runtime-metrics.js";
import { InMemoryJobStore } from "../../src/jobs/store.js";
import {
	auditReportEvidence,
	validateReport,
} from "../../src/report/schema.js";
import { DockerSandboxProvider } from "../../src/sandbox/docker.js";
import { MAX_COMMAND_OUTPUT_BYTES } from "../../src/sandbox/provider.js";
import { FakeLlmClient, groundedResponse } from "../helpers/fake-llm.js";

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
		expect(await provider.destroyAll()).toBe(0);
	}, 60_000);

	it("enforces configured CPU and memory limits, hits OOM and cleans up", async () => {
		const provider = new DockerSandboxProvider({
			memoryBytes: 96 * 1024 * 1024,
			cpus: 1,
		});
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const cpuMax = await provider.exec(sandbox, "cat /sys/fs/cgroup/cpu.max");
			expect(cpuMax.exitCode).toBe(0);
			expect(cpuMax.stdout.trim()).toBe("100000 100000");
			const memoryMax = await provider.exec(
				sandbox,
				"cat /sys/fs/cgroup/memory.max",
			);
			expect(Number(memoryMax.stdout.trim())).toBe(96 * 1024 * 1024);
			const oom = await provider.exec(
				sandbox,
				`python3 -c "a=bytearray(200*1024*1024)"`,
				{ timeoutMs: 20_000 },
			);
			expect(oom.exitCode).toBe(137);
			expect(oom.stderr).toContain("Killed");
		} finally {
			await provider.destroy(sandbox);
		}
		expect(await provider.destroyAll()).toBe(0);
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

	it("starts a real server, captures runtime logs and exposes a preview", async () => {
		const provider = new DockerSandboxProvider({ publishedPorts: [3000] });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const server =
				"console.log('runtime-ready'); require('http').createServer((q, s) => s.end('ok')).listen(3000)";
			const result = await startRuntimeApplication(
				provider,
				sandbox,
				`node -e ${JSON.stringify(server)}`,
				{ readyTimeoutMs: 15_000 },
			);
			expect(result.startup).toBe("SUCCESS");
			expect(result.reason).toBeNull();
			expect(result.exitCode).toBeNull();
			expect(result.logs).toContain("runtime-ready");
			expect(result.durationMs).toBeGreaterThanOrEqual(0);
			expect(result.preview).not.toBeNull();
			expect(result.accessibility).toEqual({
				port: 3000,
				status: "accessible",
				reason: null,
				url: result.preview?.url,
			});
			const response = await fetch(result.preview?.url ?? "");
			expect(response.status).toBe(200);
			expect(await response.text()).toBe("ok");
			const metrics = await sampleRuntimeMetrics(provider, sandbox);
			expect(metrics.windowMs).toBeGreaterThanOrEqual(800);
			expect(metrics.ram).toMatchObject({
				kind: "measured",
				unit: "MB",
				method: "sampling_1s",
				limitHit: false,
				reliable: true,
			});
			expect(metrics.ram.value).toBeGreaterThan(0);
			expect(metrics.ram.caveat).toContain("startup window");
			expect(metrics.cpu).toMatchObject({
				kind: "measured",
				unit: "%",
				method: "sampling_1s",
			});
			expect(metrics.cpu.value).toBeGreaterThanOrEqual(0);
			expect(metrics.cpu.value).toBeLessThanOrEqual(100);
			expect(metrics.cpu.caveat).toContain("CPU delta / wall delta");
		} finally {
			await provider.destroy(sandbox);
		}
	}, 60_000);

	it("reports a real runtime startup failure with exit code and logs", async () => {
		const provider = new DockerSandboxProvider({ publishedPorts: [3000] });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const result = await startRuntimeApplication(
				provider,
				sandbox,
				`node -e ${JSON.stringify("console.error('startup boom'); process.exit(3)")}`,
				{ readyTimeoutMs: 5_000 },
			);
			expect(result.startup).toBe("FAILED");
			expect(result.preview).toBeNull();
			expect(result.exitCode).toBe(3);
			expect(result.reason).toContain("exited with code 3");
			expect(result.logs).toContain("startup boom");
			expect(result.accessibility).toMatchObject({
				port: null,
				status: "not_attempted",
				url: null,
			});
			expect(result.accessibility.reason).toContain(
				"exited with code 3 before accessibility could be checked",
			);
		} finally {
			await provider.destroy(sandbox);
		}
	}, 60_000);

	it("reports a real runtime timeout when no port becomes ready", async () => {
		const provider = new DockerSandboxProvider({ publishedPorts: [3000] });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const result = await startRuntimeApplication(
				provider,
				sandbox,
				`node -e ${JSON.stringify("setTimeout(() => {}, 10000)")}`,
				{ readyTimeoutMs: 800 },
			);
			expect(result.startup).toBe("TIMED_OUT");
			expect(result.preview).toBeNull();
			expect(result.reason).toContain("within 800 ms");
			expect(result.logs).toEqual([]);
			expect(result.accessibility).toEqual({
				port: null,
				status: "not_attempted",
				reason: "no listening port was detected within 800 ms",
				url: null,
			});
		} finally {
			await provider.destroy(sandbox);
		}
	}, 60_000);

	it("discovers a listening port on a non-default preview port", async () => {
		const provider = new DockerSandboxProvider({ publishedPorts: [4173] });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const server =
				"require('http').createServer((q, s) => s.end('non-default')).listen(4173)";
			const result = await startRuntimeApplication(
				provider,
				sandbox,
				`node -e ${JSON.stringify(server)}`,
				{ publishedPorts: [4173], readyTimeoutMs: 15_000 },
			);
			expect(result.startup).toBe("SUCCESS");
			expect(result.preview).not.toBeNull();
			expect(result.accessibility).toEqual({
				port: 4173,
				status: "accessible",
				reason: null,
				url: result.preview?.url,
			});
			expect(await (await fetch(result.preview?.url ?? "")).text()).toBe(
				"non-default",
			);
		} finally {
			await provider.destroy(sandbox);
		}
	}, 60_000);

	it("reports a real listening port outside the published list as not_exposed", async () => {
		const provider = new DockerSandboxProvider({ publishedPorts: [3000] });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const server =
				"require('http').createServer((q, s) => s.end('hidden')).listen(4173)";
			const result = await startRuntimeApplication(
				provider,
				sandbox,
				`node -e ${JSON.stringify(server)}`,
				{ publishedPorts: [3000], readyTimeoutMs: 5_000 },
			);
			expect(result.startup).toBe("SUCCESS");
			expect(result.preview).toBeNull();
			expect(result.accessibility).toMatchObject({
				port: 4173,
				status: "not_exposed",
				url: null,
			});
			expect(result.accessibility.reason).toContain(
				"not in the published preview port list",
			);
		} finally {
			await provider.destroy(sandbox);
		}
	}, 60_000);

	it("reports startup SUCCESS with not_accessible for a real non-HTTP listener", async () => {
		const provider = new DockerSandboxProvider({ publishedPorts: [3000] });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const server =
				"require('net').createServer((sock) => { sock.on('data', () => {}); }).listen(3000)";
			const result = await startRuntimeApplication(
				provider,
				sandbox,
				`node -e ${JSON.stringify(server)}`,
				{ publishedPorts: [3000], readyTimeoutMs: 800 },
			);
			expect(result.startup).toBe("SUCCESS");
			expect(result.reason).toBeNull();
			expect(result.preview).toBeNull();
			expect(result.accessibility).toMatchObject({
				port: 3000,
				status: "not_accessible",
				url: null,
			});
			expect(result.accessibility.reason).toContain(
				"no HTTP response was received",
			);
		} finally {
			await provider.destroy(sandbox);
		}
	}, 60_000);

	it("gracefully stops a real running server and is idempotent", async () => {
		const provider = new DockerSandboxProvider({ publishedPorts: [3000] });
		const sandbox = await provider.create({
			repoUrl: "https://github.com/owner/repo",
		});
		try {
			const server =
				"console.log('shutdown-ready'); const s=require('http').createServer((q,r)=>r.end('ok')).listen(3000); process.on('SIGTERM',()=>{s.close(()=>process.exit(0)); setTimeout(()=>process.exit(0),100).unref();});";
			const result = await startRuntimeApplication(
				provider,
				sandbox,
				`node -e ${JSON.stringify(server)}`,
				{ publishedPorts: [3000], readyTimeoutMs: 15_000 },
			);
			expect(result.startup).toBe("SUCCESS");
			const url = result.preview?.url ?? "";
			expect((await fetch(url)).status).toBe(200);

			const cleanup = await shutdownRuntimeApplication(provider, sandbox, {
				graceMs: 2_000,
			});
			expect(cleanup).toEqual({
				stopped: true,
				destroyed: true,
				reason: null,
			});
			await new Promise((resolve) => setTimeout(resolve, 150));
			await expect(fetch(url)).rejects.toThrow();
			await expect(provider.exec(sandbox, "true")).rejects.toThrow(
				/unknown sandbox/,
			);

			const second = await shutdownRuntimeApplication(provider, sandbox, {
				graceMs: 2_000,
			});
			expect(second).toEqual({
				stopped: true,
				destroyed: true,
				reason: "sandbox was already destroyed",
			});
		} finally {
			await provider.destroy(sandbox).catch(() => undefined);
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
		const llm = new FakeLlmClient((request) => {
			if (request.target === "notes") {
				const line = request.user
					.split("\n")
					.find((row) => row.startsWith("{"));
				const payload = JSON.parse(line ?? "{}") as {
					evidenceCandidates: unknown[];
				};
				return JSON.stringify({
					suggestions: [
						{
							text: "Document the recorded install command so new contributors can set up the project.",
							evidence: payload.evidenceCandidates.slice(0, 1),
						},
					],
				});
			}
			return groundedResponse(request);
		});
		const engine = createAnalysisEngine({
			store: new InMemoryJobStore(),
			provider: new DockerSandboxProvider(),
			llm,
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
				const deterministic = engine.getReport(job.id);
				expect(deterministic).not.toBeNull();
				if (deterministic) {
					expect(validateReport(deterministic)).toEqual([]);
					expect(auditReportEvidence(deterministic)).toEqual([]);
					expect(deterministic.completeness).toBe("partial");
					expect(deterministic.header.repository.url).toBe(
						"https://github.com/pallets/click",
					);
					expect(
						deterministic.stack.categories.language.map(
							(technology) => technology.name,
						),
					).toContain("Python");
					expect(deterministic.architecture.tree.status).toBe("verified");
					expect(
						deterministic.execution.steps.map((step) => [
							step.phase,
							step.status,
						]),
					).toEqual([
						["CLONING", "success"],
						["INSTALLING", "success"],
						["BUILDING", "skipped"],
						["RUNNING", "not_supported"],
					]);
					expect(deterministic.header.overall.value).toBe("success");
					expect(deterministic.aiStatus?.status).toBe("verified");
					expect(
						deterministic.aiExplanations.map((item) => item.section),
					).toEqual(["overview", "architecture", "execution"]);
					expect(llm.requests).toHaveLength(4);
					expect(
						deterministic.developerNotes.some((note) => note.kind === "fact"),
					).toBe(true);
					const suggestions = deterministic.developerNotes.filter(
						(note) => note.kind === "suggestion",
					);
					expect(suggestions).toHaveLength(1);
					expect(suggestions[0]?.text).toContain("recorded install command");
				}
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
