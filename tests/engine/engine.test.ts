import { describe, expect, it } from "vitest";
import {
	createAnalysisEngine,
	parseGitHubRepoUrl,
} from "../../src/engine/engine.js";
import {
	DEFAULT_RESOURCE_LIMITS,
	type ResourceLimits,
} from "../../src/jobs/limits.js";
import { InMemoryJobStore, JobNotFoundError } from "../../src/jobs/store.js";
import { FakeSandboxProvider } from "../helpers/fake-provider.js";

const npmRepo = {
	files: {
		"package.json": JSON.stringify({ scripts: { build: "tsc" } }),
		"package-lock.json": "{}",
	},
};

function engineWith(
	provider = new FakeSandboxProvider(npmRepo),
	limits?: ResourceLimits,
) {
	const store = new InMemoryJobStore();
	return {
		engine: createAnalysisEngine({ store, provider, limits }),
		store,
		provider,
	};
}

async function untilDone(
	engine: ReturnType<typeof createAnalysisEngine>,
	id: string,
) {
	for (let i = 0; i < 200; i += 1) {
		const job = engine.getJob(id);
		if (job.lifecycle === "DONE") return job;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("job did not finish");
}

describe("analysis engine", () => {
	it("starts a job in QUEUED and exposes it by id", () => {
		const { engine } = engineWith();
		const job = engine.startJob("https://github.com/owner/repo");
		expect(job.lifecycle).toBe("QUEUED");
		expect(engine.getJob(job.id).repoUrl).toBe("https://github.com/owner/repo");
	});

	it("runs the full analysis without the HTTP layer", async () => {
		const { engine, provider } = engineWith();
		const job = engine.startJob("https://github.com/owner/repo");
		const done = await untilDone(engine, job.id);
		expect(done.outcome).toBe("SUCCESS");
		expect(
			done.report?.executedCommands.map((step) => [step.command, step.outcome]),
		).toEqual([
			["git clone --depth 1 <repo>", "SUCCESS"],
			["npm ci", "SUCCESS"],
			["npm run build", "SUCCESS"],
			["(no start or dev script detected)", "NOT_SUPPORTED"],
		]);
		expect(provider.liveCount()).toBe(0);
	});

	it("uses configured step timeouts and reports custom timeout values", async () => {
		const provider = new FakeSandboxProvider({
			...npmRepo,
			exitCodes: { "npm ci": 124 },
		});
		const limits: ResourceLimits = {
			...DEFAULT_RESOURCE_LIMITS,
			cloneTimeoutMs: 1_111,
			installTimeoutMs: 2_222,
			buildTimeoutMs: 3_333,
		};
		const { engine } = engineWith(provider, limits);
		const job = engine.startJob("https://github.com/owner/repo");
		const done = await untilDone(engine, job.id);
		expect(done.outcome).toBe("TIMED_OUT");
		expect(done.report?.summary).toContain("timed out after 2222 ms");
		expect(
			done.report?.executedCommands.map((step) => [step.phase, step.outcome]),
		).toEqual([
			["CLONING", "SUCCESS"],
			["INSTALLING", "TIMED_OUT"],
		]);
		expect(
			provider.execOptions.find((entry) =>
				entry.command.startsWith("git clone"),
			)?.timeoutMs,
		).toBe(1_111);
		expect(
			provider.execOptions.find((entry) => entry.command === "npm ci")
				?.timeoutMs,
		).toBe(2_222);
		expect(provider.liveCount()).toBe(0);
	});

	it("uses the configured build timeout for build steps", async () => {
		const provider = new FakeSandboxProvider(npmRepo);
		const { engine } = engineWith(provider, {
			...DEFAULT_RESOURCE_LIMITS,
			buildTimeoutMs: 4_444,
		});
		const job = engine.startJob("https://github.com/owner/repo");
		await untilDone(engine, job.id);
		expect(
			provider.execOptions.find((entry) => entry.command === "npm run build")
				?.timeoutMs,
		).toBe(4_444);
	});

	it("aborts oversized repository checkouts before install with LIMIT_REACHED and cleanup", async () => {
		const provider = new FakeSandboxProvider({
			...npmRepo,
			outputs: { "du -sk": "2097152\t.\n" },
		});
		const { engine } = engineWith(provider, {
			...DEFAULT_RESOURCE_LIMITS,
			maxRepoCheckoutMiB: 1024,
		});
		const job = engine.startJob("https://github.com/owner/repo");
		const done = await untilDone(engine, job.id);
		expect(done.outcome).toBe("LIMIT_REACHED");
		const reason =
			"Repository checkout exceeded the 1024 MiB limit (2048 MiB measured).";
		expect(done.report?.errors).toContain(reason);
		expect(done.report?.summary).toBe(reason);
		expect(
			done.report?.executedCommands.map((step) => [step.phase, step.outcome]),
		).toEqual([["CLONING", "SUCCESS"]]);
		expect(
			done.report?.logs.some((line) => line.includes("repository size:")),
		).toBe(true);
		expect(provider.execCalls.some((call) => call.startsWith("npm ci"))).toBe(
			false,
		);
		expect(provider.liveCount()).toBe(0);
	});

	it("surfaces sandbox cleanup failure after a repository size limit hit", async () => {
		const provider = new FakeSandboxProvider({
			...npmRepo,
			outputs: { "du -sk": "2097152\t.\n" },
			failDestroy: true,
		});
		const { engine } = engineWith(provider, {
			...DEFAULT_RESOURCE_LIMITS,
			maxRepoCheckoutMiB: 1024,
		});
		const job = engine.startJob("https://github.com/owner/repo");
		const done = await untilDone(engine, job.id);
		expect(done.outcome).toBe("LIMIT_REACHED");
		expect(done.report?.errors).toContain(
			"sandbox cleanup failed: destroy failed",
		);
		expect(provider.liveCount()).toBe(1);
	});

	it("records the active network policy and failed setup outcome in logs", async () => {
		const description =
			"outbound TLS/443 allowlist enforced (default deny; TLS SNI routes)";
		const provider = new FakeSandboxProvider({
			...npmRepo,
			exitCodes: { "npm ci": 1 },
			networkPolicy: { enforced: true, description },
		});
		const { engine } = engineWith(provider);
		const job = engine.startJob("https://github.com/owner/repo");
		const done = await untilDone(engine, job.id);
		expect(done.outcome).not.toBe("SUCCESS");
		expect(done.report?.logs).toContain(`network policy: ${description}`);
		expect(
			done.report?.executedCommands.find((step) => step.command === "npm ci")
				?.outcome,
		).toBe("FAILED");
	});

	it("surfaces sandbox cleanup failure after a failed setup", async () => {
		const provider = new FakeSandboxProvider({
			...npmRepo,
			exitCodes: { "git clone": 128 },
			failDestroy: true,
		});
		const { engine } = engineWith(provider);
		const job = engine.startJob("https://github.com/owner/repo");
		const done = await untilDone(engine, job.id);
		expect(done.outcome).toBe("FAILED");
		expect(done.report?.errors).toContain(
			"sandbox cleanup failed: destroy failed",
		);
		expect(
			done.report?.logs.some((line) => line.includes("sandbox not destroyed")),
		).toBe(true);
	});

	it("rejects invalid repository URLs before creating a job", () => {
		const { engine, store } = engineWith();
		expect(() => engine.startJob("https://gitlab.com/owner/repo")).toThrow(
			/github\.com/,
		);
		expect(() => engine.startJob("https://github.com/o/r;rm")).toThrow(
			/not allowed/,
		);
		expect(store.list()).toHaveLength(0);
	});

	it("keeps unknown ids a JobNotFoundError", () => {
		const { engine } = engineWith();
		expect(() => engine.getJob("missing")).toThrow(JobNotFoundError);
	});

	it("reports hosted preview mode only when configured", async () => {
		const { engine } = engineWith();
		expect((await engine.getStatus()).preview).toBe("local_only");
		const store = new InMemoryJobStore();
		const hostedEngine = createAnalysisEngine({
			store,
			provider: new FakeSandboxProvider(npmRepo),
			previewMode: "hosted",
		});
		expect((await hostedEngine.getStatus()).preview).toBe("hosted");
	});

	it("reports sandbox availability from the provider", async () => {
		const up = engineWith();
		expect((await up.engine.getStatus()).sandbox).toBe("available");
		const down = engineWith(
			new FakeSandboxProvider({ ...npmRepo, available: false }),
		);
		expect((await down.engine.getStatus()).sandbox).toBe("unavailable");
	});

	it("parses owner and repo from a GitHub URL", () => {
		expect(parseGitHubRepoUrl("https://github.com/Owner/Repo.git")).toEqual({
			owner: "Owner",
			repo: "Repo",
		});
	});
});
