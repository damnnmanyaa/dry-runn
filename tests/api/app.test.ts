import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/api/app.js";
import type { LlmClient } from "../../src/engine/ai/client.js";
import {
	createAnalysisEngine,
	parseGitHubRepoUrl,
	STEP_TIMEOUT_MS,
} from "../../src/engine/engine.js";
import { reconcilePersistedJobs } from "../../src/jobs/recovery.js";
import { SqliteJobStore } from "../../src/jobs/sqlite-store.js";
import { InMemoryJobStore, type JobStore } from "../../src/jobs/store.js";
import type { Job, JobReport } from "../../src/jobs/types.js";
import {
	auditReportEvidence,
	type RepositoryReportV1,
	validateReport,
} from "../../src/report/schema.js";
import { STATIC_SERVE_COMMAND } from "../../src/sandbox/static-server.js";
import {
	AccessControl,
	type AccessPolicy,
	DEFAULT_ACCESS_POLICY,
} from "../../src/security/access-control.js";
import { authConfigFromEnv, parseAdminToken } from "../../src/security/auth.js";
import { FakeLlmClient, groundedResponse } from "../helpers/fake-llm.js";
import {
	type FakeRepoOptions,
	FakeSandboxProvider,
} from "../helpers/fake-provider.js";

const servers: ReturnType<typeof createApp>[] = [];
const TEST_API_KEY = "test-api-key";
const TEST_ADMIN_TOKEN = "test-admin-token";
const TEST_ACCESS_POLICY: AccessPolicy = {
	...DEFAULT_ACCESS_POLICY,
	requestsPerWindow: 100_000,
	jobsPerWindow: 100_000,
	concurrentJobsPerClient: 100,
	globalConcurrentJobs: 100,
};

interface TestAccessOptions {
	apiKeys?: Record<string, string>;
	adminToken?: string | null;
	policy?: AccessPolicy;
	clock?: () => number;
}

async function startTestApp(
	options: FakeRepoOptions = {},
	preview = {},
	llm: LlmClient | null = null,
	access: TestAccessOptions = {},
	providedStore?: JobStore,
) {
	const provider = new FakeSandboxProvider(options);
	const store = providedStore ?? new InMemoryJobStore();
	const engine = createAnalysisEngine({
		store,
		provider,
		preview: { probe: async () => false, readyTimeoutMs: 20, ...preview },
		llm,
	});
	const apiKeys = access.apiKeys ?? { test: TEST_API_KEY };
	const adminRaw =
		access.adminToken === undefined
			? TEST_ADMIN_TOKEN
			: (access.adminToken ?? undefined);
	const accessControl = new AccessControl({
		auth: authConfigFromEnv({ DRY_RUNN_API_KEYS: JSON.stringify(apiKeys) }),
		adminTokenHash: parseAdminToken(adminRaw),
		policy: access.policy ?? TEST_ACCESS_POLICY,
		clock: access.clock,
		getJobs: () => engine.listJobs(),
		state: store,
	});
	const server = createApp({ engine, accessControl });
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	servers.push(server);
	const { port } = server.address() as AddressInfo;
	return {
		base: `http://127.0.0.1:${port}`,
		provider,
		accessControl,
		store,
	};
}

function authedFetch(url: string, init: RequestInit = {}) {
	const headers = new Headers(init.headers);
	headers.set("authorization", `Bearer ${TEST_API_KEY}`);
	return fetch(url, { ...init, headers });
}

async function submit(
	base: string,
	repoUrl = "https://github.com/owner/repo",
): Promise<Job> {
	const res = await authedFetch(`${base}/jobs`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ repoUrl }),
	});
	expect(res.status).toBe(202);
	return (await res.json()) as Job;
}

async function waitForDone(base: string, id: string): Promise<Job> {
	for (let i = 0; i < 200; i += 1) {
		const job = (await (await authedFetch(`${base}/jobs/${id}`)).json()) as Job;
		if (job.lifecycle === "DONE") return job;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("job did not finish");
}

async function result(base: string, id: string): Promise<JobReport> {
	const res = await authedFetch(`${base}/jobs/${id}/result`);
	expect(res.status).toBe(200);
	return (await res.json()) as JobReport;
}

const MB = 1024 * 1024;

const PROC_HEADER =
	"  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";

function procNet(...ports: number[]): string {
	return (
		PROC_HEADER +
		ports
			.map((port, index) => {
				const hex = port.toString(16).toUpperCase().padStart(4, "0");
				return `${String(index).padStart(2)}: 00000000:${hex} 00000000:0000 0A 00000000:00000000 00:00000000 00000000 0 0 ${1000 + index} 1 0000000000000000 100 0 0 10 0\n`;
			})
			.join("")
	);
}

const unavailableMetric = (caveat: string) => ({
	value: null,
	unit: "",
	kind: "unavailable",
	method: "",
	caveat,
});

const PYTHON_INSTALL_REQUIREMENTS =
	"python3 -m venv .venv && .venv/bin/pip install --no-cache-dir -r requirements.txt";
const PYTHON_INSTALL_PYPROJECT =
	"python3 -m venv .venv && .venv/bin/pip install --no-cache-dir .";

const npmRepo: FakeRepoOptions = {
	files: {
		"package.json": JSON.stringify({
			scripts: { build: "tsc", start: "node dist/index.js" },
		}),
		"package-lock.json": "{}",
		"src/index.ts": "export {};\n",
	},
};

afterEach(async () => {
	await Promise.all(
		servers
			.splice(0)
			.map((server) => new Promise((done) => server.close(done))),
	);
});

describe("parseGitHubRepoUrl", () => {
	it("accepts public GitHub repository URLs", () => {
		expect(parseGitHubRepoUrl("https://github.com/owner/repo.git")).toEqual({
			owner: "owner",
			repo: "repo",
		});
	});

	it("rejects other hosts, extra paths and unsafe characters", () => {
		expect(() => parseGitHubRepoUrl("https://gitlab.com/o/r")).toThrow(
			/github\.com/,
		);
		expect(() => parseGitHubRepoUrl("https://github.com/only-owner")).toThrow(
			/OWNER\/REPO/,
		);
		expect(() =>
			parseGitHubRepoUrl("https://github.com/o/r/tree/main"),
		).toThrow(/OWNER\/REPO/);
		expect(() => parseGitHubRepoUrl("https://github.com/o/r;rm -rf /")).toThrow(
			/not allowed/,
		);
	});
});

describe("API", () => {
	it("starts a job and returns it QUEUED", async () => {
		const { base } = await startTestApp(npmRepo);
		const job = await submit(base);
		expect(job.lifecycle).toBe("QUEUED");
		expect(job.outcome).toBeNull();
	});

	it("rejects a bad repoUrl with 400", async () => {
		const { base } = await startTestApp();
		for (const body of [
			{},
			{ repoUrl: "" },
			{ repoUrl: "https://example.com/o/r" },
			{ repoUrl: "https://github.com/o/r;rm -rf /" },
		]) {
			const res = await authedFetch(`${base}/jobs`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
			expect(res.status).toBe(400);
		}
	});

	it("clones, detects, installs and builds an npm repo", async () => {
		const { base, provider } = await startTestApp(npmRepo);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);

		expect(done.outcome).toBe("PARTIAL");
		const report = await result(base, started.id);
		expect(report.repository).toEqual({
			url: "https://github.com/owner/repo",
			defaultBranch: "main",
			commitSha: "abc1234def",
			projectType: "node",
		});
		expect(report.detectedCommands).toEqual([
			"npm ci",
			"npm run build",
			"npm start",
		]);
		expect(report.executedCommands).toEqual([
			{
				phase: "CLONING",
				command: "git clone --depth 1 <repo>",
				outcome: "SUCCESS",
				exitCode: 0,
			},
			{
				phase: "INSTALLING",
				command: "npm ci",
				outcome: "SUCCESS",
				exitCode: 0,
			},
			{
				phase: "BUILDING",
				command: "npm run build",
				outcome: "SUCCESS",
				exitCode: 0,
			},
			{
				phase: "RUNNING",
				command: "npm start",
				outcome: "TIMED_OUT",
				exitCode: null,
			},
		]);
		expect(report.summary).toContain("Setup completed");
		expect(report.summary).toContain("preview did not start");
		expect(report.logs.length).toBeGreaterThan(0);
		expect(provider.liveCount()).toBe(0);
		expect(
			provider.execCalls.some(
				(call) =>
					call.includes("dogfooding") === false &&
					call.includes("git clone --depth 1 https://github.com/owner/repo ."),
			),
		).toBe(true);
	});

	it("reports measured peak and local estimate separately", async () => {
		const { base } = await startTestApp({
			...npmRepo,
			peakMemoryBytes: 200 * MB,
		});
		const started = await submit(base);
		await waitForDone(base, started.id);
		const report = await result(base, started.id);
		expect(report.setupRam?.measuredPeak).toMatchObject({
			value: 200,
			unit: "MB",
			kind: "measured",
			method: "sampling_1s",
			limitHit: false,
			reliable: true,
		});
		expect(report.setupRam?.measuredPeak.caveat).toMatch(/sandbox measurement/);
		expect(report.setupRam?.localEstimate).toMatchObject({
			value: 762,
			unit: "MB",
			kind: "estimated",
			limitHit: false,
		});
		expect(report.setupRam?.localEstimate.method).toContain("1.25");
		expect(report.setupRam?.localEstimate.caveat).toMatch(/Uncalibrated/);
		expect(report.setupRam?.localEstimate.caveat).not.toMatch(
			/sandbox measurement/,
		);
		expect(
			report.setupRam?.phases.map((phase) => [phase.phase, phase.value]),
		).toEqual([
			["INSTALLING", 200],
			["BUILDING", 200],
		]);
		expect(report.runtimeRam).toBeNull();
	});

	it("records the cgroup peak method and per-phase sampled peaks", async () => {
		const { base } = await startTestApp({
			...npmRepo,
			peakMemoryBytes: 260 * MB,
			peakMethod: "cgroup_v2_memory_peak",
			memoryLimitBytes: 4096 * MB,
			statsByCommand: [
				{
					prefix: "npm ci",
					stats: {
						peakMemoryBytes: 120 * MB,
						currentMemoryBytes: 110 * MB,
						method: "cgroup_v2_memory_peak",
					},
				},
				{
					prefix: "npm run build",
					stats: {
						peakMemoryBytes: 260 * MB,
						currentMemoryBytes: 240 * MB,
						method: "cgroup_v2_memory_peak",
					},
				},
			],
		});
		const started = await submit(base);
		await waitForDone(base, started.id);
		const report = await result(base, started.id);
		expect(report.setupRam?.measuredPeak).toMatchObject({
			value: 260,
			kind: "measured",
			method: "cgroup_v2_memory_peak",
			limitHit: false,
			reliable: true,
		});
		expect(report.setupRam?.measuredPeak.caveat).toMatch(
			/cgroup v2 memory\.peak/,
		);
		expect(report.setupRam?.localEstimate.value).toBe(
			Math.round(260 * 1.25) + 512,
		);
		expect(
			report.setupRam?.phases.map((phase) => [
				phase.phase,
				phase.value,
				phase.method,
				phase.reliable,
			]),
		).toEqual([
			["INSTALLING", 110, "sampling_1s", true],
			["BUILDING", 240, "sampling_1s", true],
		]);
	});

	it("flags a memory limit hit and does not present the peak as reliable", async () => {
		const { base } = await startTestApp({
			...npmRepo,
			peakMemoryBytes: 4096 * MB,
			peakMethod: "cgroup_v2_memory_peak",
			memoryLimitBytes: 4096 * MB,
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("PARTIAL");
		const report = await result(base, started.id);
		expect(report.setupRam?.measuredPeak).toMatchObject({
			value: 4096,
			kind: "measured",
			method: "cgroup_v2_memory_peak",
			limitHit: true,
			reliable: false,
		});
		expect(report.setupRam?.measuredPeak.caveat).toMatch(/memory limit/);
		expect(report.setupRam?.localEstimate.caveat).toMatch(/lower-bound/);
	});

	it("leaves setup RAM empty when the provider reports no peak", async () => {
		const { base } = await startTestApp(npmRepo);
		const started = await submit(base);
		await waitForDone(base, started.id);
		expect((await result(base, started.id)).setupRam).toBeNull();
	});

	it("returns a preview URL and runtime logs when the app starts", async () => {
		const { base, provider } = await startTestApp(
			{
				...npmRepo,
				runtimeLogs: "runtime-ready\nlistening on 3000\n",
				runtimeStats: [
					{
						currentMemoryBytes: 120 * MB,
						memoryLimitBytes: 4096 * MB,
						cpu: { totalUsageNanos: 1_000_000_000, onlineCpus: 2 },
					},
					{
						currentMemoryBytes: 140 * MB,
						memoryLimitBytes: 4096 * MB,
						cpu: { totalUsageNanos: 2_000_000_000, onlineCpus: 2 },
					},
				],
			},
			{ probe: async () => true, lifetimeMs: 60_000 },
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");
		const report = await result(base, started.id);
		expect(report.preview).toMatchObject({ url: "http://127.0.0.1:3000" });
		expect(report.preview?.expiresAt).toEqual(expect.any(String));
		expect(report.summary).toContain("Preview available");
		expect(report.executedCommands.at(-1)).toEqual({
			phase: "RUNNING",
			command: "npm start",
			outcome: "SUCCESS",
			exitCode: null,
		});
		expect(report.runtime).toMatchObject({
			command: "npm start",
			startup: "SUCCESS",
			reason: null,
			durationMs: expect.any(Number),
			logs: ["runtime-ready", "listening on 3000"],
			accessibility: {
				port: 3000,
				status: "accessible",
				reason:
					"listening port detection unavailable: /proc/net/tcp could not be read",
				url: "http://127.0.0.1:3000",
			},
			ram: {
				value: 140,
				unit: "MB",
				kind: "measured",
				method: "sampling_1s",
				limitHit: false,
				reliable: true,
			},
		});
		expect(report.runtime?.ram?.caveat).toContain("startup window");
		expect(report.runtime?.ram?.caveat).toContain("page cache");
		expect(report.runtime?.cpu).toMatchObject({
			unit: "%",
			kind: "measured",
			method: "sampling_1s",
		});
		expect(report.runtime?.cpu?.caveat).toContain(
			"CPU delta / wall delta / 2 online CPUs",
		);
		expect(report.runtime?.cpu?.value).toBeGreaterThan(0);
		expect(report.runtime?.cpu?.value).toBeLessThanOrEqual(100);
		expect(report.logs).not.toContain("runtime-ready");
		expect(provider.execCalls.some((call) => call.includes(".run.log"))).toBe(
			true,
		);
	});

	it("expires the preview and destroys its sandbox", async () => {
		const { base, provider } = await startTestApp(npmRepo, {
			probe: async () => true,
			lifetimeMs: 100,
		});
		const started = await submit(base);
		await waitForDone(base, started.id);
		expect(provider.liveCount()).toBe(1);
		await new Promise((resolve) => setTimeout(resolve, 400));
		const job = (await (
			await authedFetch(`${base}/jobs/${started.id}`)
		).json()) as Job;
		expect(job.lifecycle).toBe("EXPIRED");
		expect(job.report?.preview).toBeNull();
		expect(job.report?.runtime?.startup).toBe("SUCCESS");
		expect(job.report?.runtime?.durationMs).toEqual(expect.any(Number));
		expect(job.report?.runtime?.ram?.kind).toBe("unavailable");
		expect(job.report?.runtime?.cpu?.kind).toBe("unavailable");
		expect(job.report?.runtime?.cleanup).toEqual({
			stopped: true,
			destroyed: true,
			reason: null,
		});
		expect(
			job.report?.logs.some((line) =>
				line.startsWith(
					"preview expired cleanup: runtime stopped, sandbox destroyed",
				),
			),
		).toBe(true);
		expect(provider.liveCount()).toBe(0);

		const reportResponse = await authedFetch(
			`${base}/jobs/${started.id}/report`,
		);
		expect(reportResponse.status).toBe(200);
		const report = (await reportResponse.json()) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
		expect(report.preview).toMatchObject({
			status: "unavailable",
			value: null,
		});
		expect(report.preview.note).toContain("preview expired");
		expect(
			report.execution.logs.lines.some((line) =>
				line.startsWith("preview expired cleanup"),
			),
		).toBe(true);
		expect(report.issues.map((issue) => [issue.code, issue.confirmed])).toEqual(
			[["preview_expired", true]],
		);
		const legacyResponse = await authedFetch(
			`${base}/jobs/${started.id}/result`,
		);
		expect(legacyResponse.status).toBe(404);
	});

	it("records a runtime timeout, cleanup and why when the preview does not start", async () => {
		const { base, provider } = await startTestApp(
			{ ...npmRepo, runtimeLogs: "still starting\n" },
			{ probe: async () => false, readyTimeoutMs: 20, shutdownGraceMs: 30 },
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("PARTIAL");
		const report = await result(base, started.id);
		expect(report.preview).toBeNull();
		expect(report.summary).toContain("preview did not start");
		expect(report.runtime).toEqual({
			command: "npm start",
			startup: "TIMED_OUT",
			reason: "application did not become ready within 20 ms",
			durationMs: expect.any(Number),
			logs: ["still starting"],
			accessibility: {
				port: null,
				status: "not_attempted",
				reason:
					"listening port detection unavailable: /proc/net/tcp could not be read; no configured preview port responded within 20 ms",
				url: null,
			},
			ram: unavailableMetric("runtime did not become ready"),
			cpu: unavailableMetric("runtime did not become ready"),
			cleanup: { stopped: true, destroyed: true, reason: null },
		});
		expect(report.executedCommands.at(-1)).toEqual({
			phase: "RUNNING",
			command: "npm start",
			outcome: "TIMED_OUT",
			exitCode: null,
		});
		expect(
			provider.execCalls.some((call) => call.includes("kill -TERM -")),
		).toBe(true);
		expect(
			provider.execCalls.some((call) => call.includes("kill -KILL -")),
		).toBe(false);
		expect(report.logs).toContain(
			"runtime cleanup: runtime stopped, sandbox destroyed",
		);
		expect(provider.liveCount()).toBe(0);
	});

	it("records a startup failure when the runtime process exits before ready", async () => {
		const { base, provider } = await startTestApp(
			{
				...npmRepo,
				runtimeExitCode: 7,
				runtimeLogs: "startup boom\nlast line\n",
			},
			{ probe: async () => false, readyTimeoutMs: 1_000 },
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("PARTIAL");
		const report = await result(base, started.id);
		expect(report.preview).toBeNull();
		expect(report.runtime).toEqual({
			command: "npm start",
			startup: "FAILED",
			reason: "application process exited with code 7 before becoming ready",
			durationMs: expect.any(Number),
			logs: ["startup boom", "last line"],
			accessibility: {
				port: null,
				status: "not_attempted",
				reason:
					"application process exited with code 7 before accessibility could be checked",
				url: null,
			},
			ram: unavailableMetric("runtime process exited before becoming ready"),
			cpu: unavailableMetric("runtime process exited before becoming ready"),
			cleanup: {
				stopped: true,
				destroyed: true,
				reason: "runtime process was already stopped",
			},
		});
		expect(report.executedCommands.at(-1)).toEqual({
			phase: "RUNNING",
			command: "npm start",
			outcome: "FAILED",
			exitCode: 7,
		});
		expect(report.summary).toContain(
			"The preview did not start: application process exited with code 7 before becoming ready.",
		);
		expect(provider.liveCount()).toBe(0);
	});

	it("bounds runtime logs separately from setup logs", async () => {
		const large = Array.from({ length: 300 }, (_, index) =>
			index === 299 ? "runtime-last" : `runtime-${index}-${"y".repeat(700)}`,
		).join("\n");
		const { base } = await startTestApp(
			{ ...npmRepo, runtimeLogs: large },
			{ probe: async () => true, lifetimeMs: 60_000 },
		);
		const started = await submit(base);
		await waitForDone(base, started.id);
		const report = await result(base, started.id);
		expect(report.runtime?.logs.length).toBeLessThanOrEqual(40);
		expect(report.runtime?.logs).toContain("runtime-last");
		expect(
			report.runtime?.logs.some((line) => line.endsWith("… [truncated]")),
		).toBe(true);
		expect(report.runtime?.logs.every((line) => line.length <= 520)).toBe(true);
		expect(report.logs).not.toContain("runtime-last");
		expect(report.logs.join("\n")).not.toContain("runtime-299");
	});

	it("reports a failed install with a partial report and no leftover sandbox", async () => {
		const { base, provider } = await startTestApp({
			...npmRepo,
			exitCodes: { "npm ci": 1 },
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);

		expect(done.outcome).toBe("FAILED");
		const report = await result(base, started.id);
		expect(report.summary).toBe(
			"Dependency installation failed: `npm ci` exited 1. Build was not attempted.",
		);
		expect(report.repository.commitSha).toBe("abc1234def");
		expect(report.detectedCommands).toContain("npm ci");
		expect(report.executedCommands.map((step) => step.phase)).toEqual([
			"CLONING",
			"INSTALLING",
		]);
		expect(report.executedCommands.at(-1)).toMatchObject({
			phase: "INSTALLING",
			outcome: "FAILED",
			exitCode: 1,
		});
		expect(
			provider.execCalls.some((call) => call.startsWith("npm run build")),
		).toBe(false);
		expect(
			provider.execCalls.some((call) => call.startsWith("npm start")),
		).toBe(false);
		expect(provider.execCalls.some((call) => call.includes(".run.log"))).toBe(
			false,
		);
		expect(report.runtime).toBeNull();
		expect(provider.liveCount()).toBe(0);
	});

	it("maps a per-step timeout to TIMED_OUT with the command recorded", async () => {
		const { base, provider } = await startTestApp({
			...npmRepo,
			exitCodes: { "npm run build": 124 },
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("TIMED_OUT");
		const report = await result(base, started.id);
		expect(report.executedCommands.at(-1)).toEqual({
			phase: "BUILDING",
			command: "npm run build",
			outcome: "TIMED_OUT",
			exitCode: 124,
		});
		expect(report.summary).toBe(
			"Build timed out after 600000 ms: `npm run build`. Preview startup was not attempted.",
		);
		const timeoutFor = (prefix: string) =>
			provider.execOptions.find((option) => option.command.startsWith(prefix))
				?.timeoutMs;
		expect(timeoutFor("git clone")).toBe(STEP_TIMEOUT_MS.CLONING);
		expect(timeoutFor("npm ci")).toBe(STEP_TIMEOUT_MS.INSTALLING);
		expect(timeoutFor("npm run build")).toBe(STEP_TIMEOUT_MS.BUILDING);
		expect(provider.execCalls).not.toContain("npm start");
	});

	it("maps an out-of-memory exit to LIMIT_REACHED and flags the peak", async () => {
		const { base } = await startTestApp({
			...npmRepo,
			exitCodes: { "npm run build": 137 },
			peakMemoryBytes: 800 * MB,
			peakMethod: "cgroup_v2_memory_peak",
			memoryLimitBytes: 4096 * MB,
		});
		const started = await submit(base);
		expect((await waitForDone(base, started.id)).outcome).toBe("LIMIT_REACHED");
		const report = await result(base, started.id);
		expect(report.setupRam?.measuredPeak).toMatchObject({
			limitHit: true,
			reliable: false,
		});
		expect(report.setupRam?.measuredPeak.caveat).toMatch(/memory limit/);
	});

	it("reports an oversized repository checkout as LIMIT_REACHED with repo_size_limit and cleanup", async () => {
		const { base, provider } = await startTestApp({
			...npmRepo,
			outputs: { "du -sk": "2097152\t.\n" },
		});
		const started = await submit(base);
		expect((await waitForDone(base, started.id)).outcome).toBe("LIMIT_REACHED");
		expect(provider.liveCount()).toBe(0);
		expect(provider.execCalls.some((call) => call.startsWith("npm ci"))).toBe(
			false,
		);
		const response = await authedFetch(`${base}/jobs/${started.id}/report`);
		expect(response.status).toBe(200);
		const report = (await response.json()) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
		expect(report.header.overall.value).toBe("failed");
		const codes = report.issues.map((issue) => issue.code);
		expect(codes).toContain("repo_size_limit");
		expect(codes).not.toContain("command_limit_hit");
		const issue = report.issues.find((item) => item.code === "repo_size_limit");
		expect(issue?.confirmed).toBe(true);
		expect(issue?.message).toContain(
			"Repository checkout exceeded the 1024 MiB limit",
		);
		expect(issue?.evidence.length).toBeGreaterThan(0);
	});

	it("reports a clone failure without detecting anything", async () => {
		const { base } = await startTestApp({
			...npmRepo,
			exitCodes: { "git clone": 128 },
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("FAILED");
		const report = await result(base, started.id);
		expect(report.summary).toContain("Cloning");
		expect(report.detectedCommands).toEqual([]);
	});

	it("returns PARTIAL for a repository it cannot detect", async () => {
		const { base } = await startTestApp({ files: { "README.md": "hello\n" } });
		const started = await submit(base);
		expect((await waitForDone(base, started.id)).outcome).toBe("PARTIAL");
		const report = await result(base, started.id);
		expect(report.summary).toContain("not attempted");
		expect(report.logs.some((line) => line.startsWith("detection:"))).toBe(
			true,
		);
		expect(
			report.executedCommands.map((step) => [step.phase, step.outcome]),
		).toEqual([
			["CLONING", "SUCCESS"],
			["INSTALLING", "NOT_SUPPORTED"],
			["BUILDING", "NOT_SUPPORTED"],
			["RUNNING", "NOT_SUPPORTED"],
		]);
	});

	it("records skipped install and build for a static site", async () => {
		const { base } = await startTestApp({
			files: { "index.html": "<h1>hi</h1>\n" },
		});
		const started = await submit(base);
		expect((await waitForDone(base, started.id)).outcome).toBe("PARTIAL");
		const report = await result(base, started.id);
		expect(report.summary).toContain("Static site");
		expect(report.repository.projectType).toBe("static");
		expect(
			report.executedCommands.map((step) => [step.phase, step.outcome]),
		).toEqual([
			["CLONING", "SUCCESS"],
			["INSTALLING", "SKIPPED"],
			["BUILDING", "SKIPPED"],
			["RUNNING", "TIMED_OUT"],
		]);
		expect(report.executedCommands[1]).toMatchObject({
			command: "(static site: no install step)",
			exitCode: null,
		});
		expect(report.executedCommands[2]).toMatchObject({
			command: "(static site: no build step)",
			exitCode: null,
		});
		expect(report.executedCommands[3]).toMatchObject({
			phase: "RUNNING",
			command: STATIC_SERVE_COMMAND,
			outcome: "TIMED_OUT",
		});
	});

	it("reports SUCCESS with NOT_SUPPORTED run when no start script exists", async () => {
		const { base } = await startTestApp({
			files: {
				"package.json": JSON.stringify({ scripts: { build: "tsc" } }),
				"package-lock.json": "{}",
			},
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");
		const report = await result(base, started.id);
		expect(report.summary).toContain("No start or dev script");
		expect(report.executedCommands.at(-1)).toEqual({
			phase: "RUNNING",
			command: "(no start or dev script detected)",
			outcome: "NOT_SUPPORTED",
			exitCode: null,
		});
		expect(report.runtime).toEqual({
			command: null,
			startup: "NOT_SUPPORTED",
			reason: "no start or dev script in package.json",
			durationMs: null,
			logs: [],
			accessibility: {
				port: null,
				status: "not_attempted",
				reason: "no runtime was started",
				url: null,
			},
			ram: unavailableMetric("no runtime was started"),
			cpu: unavailableMetric("no runtime was started"),
		});
	});

	it("records a missing build script as SKIPPED distinct from NOT_SUPPORTED", async () => {
		const { base } = await startTestApp({
			files: {
				"package.json": JSON.stringify({
					scripts: { start: "node server.js" },
				}),
				"package-lock.json": "{}",
			},
		});
		const started = await submit(base);
		await waitForDone(base, started.id);
		const report = await result(base, started.id);
		expect(report.executedCommands).toEqual([
			{
				phase: "CLONING",
				command: "git clone --depth 1 <repo>",
				outcome: "SUCCESS",
				exitCode: 0,
			},
			{
				phase: "INSTALLING",
				command: "npm ci",
				outcome: "SUCCESS",
				exitCode: 0,
			},
			{
				phase: "BUILDING",
				command: "(no build script detected)",
				outcome: "SKIPPED",
				exitCode: null,
			},
			{
				phase: "RUNNING",
				command: "npm start",
				outcome: "TIMED_OUT",
				exitCode: null,
			},
		]);
	});

	it("bounds captured log output to a clipped tail", async () => {
		const large = Array.from({ length: 300 }, (_, index) =>
			index === 299 ? "last-line" : `line-${index}-${"x".repeat(600)}`,
		).join("\n");
		const { base } = await startTestApp({
			...npmRepo,
			outputs: { "npm ci": large },
		});
		const started = await submit(base);
		await waitForDone(base, started.id);
		const report = await result(base, started.id);
		expect(report.logs.length).toBeLessThanOrEqual(200);
		expect(report.logs.includes("last-line")).toBe(true);
		expect(report.logs.some((line) => line.endsWith("… [truncated]"))).toBe(
			true,
		);
		expect(report.logs.every((line) => line.length <= 520)).toBe(true);
	});

	it("runs workspace setup from root commands only", async () => {
		const { base, provider } = await startTestApp({
			files: {
				"package.json": JSON.stringify({
					workspaces: ["packages/*"],
					scripts: { build: "tsc" },
				}),
				"package-lock.json": "{}",
				"packages/sub/package.json": JSON.stringify({
					scripts: { build: "vite build", start: "node sub.js" },
				}),
			},
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");
		const report = await result(base, started.id);
		expect(
			report.executedCommands.map((step) => [
				step.phase,
				step.command,
				step.outcome,
			]),
		).toEqual([
			["CLONING", "git clone --depth 1 <repo>", "SUCCESS"],
			["INSTALLING", "npm ci", "SUCCESS"],
			["BUILDING", "npm run build", "SUCCESS"],
			["RUNNING", "(no start or dev script detected)", "NOT_SUPPORTED"],
		]);
		expect(
			provider.execCalls.some(
				(call) =>
					call.includes("packages/sub") ||
					call.includes("vite") ||
					call.includes("sub.js"),
			),
		).toBe(false);
	});

	it("does not guess a nested workspace build when the root has none", async () => {
		const { base } = await startTestApp({
			files: {
				"package.json": JSON.stringify({ workspaces: ["packages/*"] }),
				"package-lock.json": "{}",
				"packages/sub/package.json": JSON.stringify({
					scripts: { build: "vite build" },
				}),
			},
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");
		const report = await result(base, started.id);
		expect(report.executedCommands.at(-2)).toEqual({
			phase: "BUILDING",
			command: "(no build script detected)",
			outcome: "SKIPPED",
			exitCode: null,
		});
	});

	it("installs a Python requirements project and skips build and runtime", async () => {
		const { base, provider } = await startTestApp({
			files: {
				"requirements.txt": "flask\n",
				"pyproject.toml": '[project]\nname = "demo"\n',
			},
			peakMemoryBytes: 150 * MB,
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");
		const report = await result(base, started.id);
		expect(report.repository.projectType).toBe("python");
		expect(report.detectedCommands).toEqual([PYTHON_INSTALL_REQUIREMENTS]);
		expect(report.executedCommands).toEqual([
			{
				phase: "CLONING",
				command: "git clone --depth 1 <repo>",
				outcome: "SUCCESS",
				exitCode: 0,
			},
			{
				phase: "INSTALLING",
				command: PYTHON_INSTALL_REQUIREMENTS,
				outcome: "SUCCESS",
				exitCode: 0,
			},
			{
				phase: "BUILDING",
				command: "(no Python build step detected)",
				outcome: "SKIPPED",
				exitCode: null,
			},
			{
				phase: "RUNNING",
				command: "(no Python start command detected)",
				outcome: "NOT_SUPPORTED",
				exitCode: null,
			},
		]);
		expect(report.summary).toContain("Python setup completed");
		expect(report.summary).toContain("No Python start command was detected");
		expect(report.runtime).toEqual({
			command: null,
			startup: "NOT_SUPPORTED",
			reason: "Python start commands are not detected yet",
			durationMs: null,
			logs: [],
			accessibility: {
				port: null,
				status: "not_attempted",
				reason: "no runtime was started",
				url: null,
			},
			ram: unavailableMetric("no runtime was started"),
			cpu: unavailableMetric("no runtime was started"),
		});
		expect(report.logs).toContain("detection: no Python build step detected");
		expect(report.setupRam?.measuredPeak).toMatchObject({
			value: 150,
			kind: "measured",
			method: "sampling_1s",
		});
		expect(report.setupRam?.phases.map((phase) => phase.phase)).toEqual([
			"INSTALLING",
		]);
		expect(provider.execCalls).toContain("cat requirements.txt");
		expect(provider.execCalls).toContain("cat pyproject.toml");
		expect(provider.execCalls.some((call) => call.includes("npm"))).toBe(false);
	});

	it("installs a pyproject.toml Python project", async () => {
		const { base } = await startTestApp({
			files: {
				"pyproject.toml": '[project]\nname = "demo"\n',
			},
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");
		const report = await result(base, started.id);
		expect(report.detectedCommands).toEqual([PYTHON_INSTALL_PYPROJECT]);
		expect(report.executedCommands[1]).toEqual({
			phase: "INSTALLING",
			command: PYTHON_INSTALL_PYPROJECT,
			outcome: "SUCCESS",
			exitCode: 0,
		});
	});

	it("records a tool-only pyproject.toml as skipped install and build", async () => {
		const { base, provider } = await startTestApp({
			files: { "pyproject.toml": "[tool.ruff]\nline-length = 88\n" },
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");
		const report = await result(base, started.id);
		expect(report.detectedCommands).toEqual([]);
		expect(
			report.executedCommands.map((step) => [
				step.phase,
				step.command,
				step.outcome,
			]),
		).toEqual([
			["CLONING", "git clone --depth 1 <repo>", "SUCCESS"],
			["INSTALLING", "(no Python install step detected)", "SKIPPED"],
			["BUILDING", "(no Python build step detected)", "SKIPPED"],
			["RUNNING", "(no Python start command detected)", "NOT_SUPPORTED"],
		]);
		expect(report.summary).toBe(
			"Python project detected; no install or build step was detected. No Python start command was detected; runtime startup is not supported yet.",
		);
		expect(
			provider.execCalls.some((call) => call.includes("pip install")),
		).toBe(false);
	});

	it("discovers a listening port on a non-default preview port", async () => {
		const { base, provider } = await startTestApp(
			{ ...npmRepo, procNetTcp: procNet(4173) },
			{
				probe: async (url: string) => url.endsWith(":4173"),
				readyTimeoutMs: 1_000,
			},
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");
		const report = await result(base, started.id);
		expect(report.preview?.url).toBe("http://127.0.0.1:4173");
		expect(report.summary).toContain("Preview available");
		expect(report.runtime).toEqual({
			command: "npm start",
			startup: "SUCCESS",
			reason: null,
			durationMs: expect.any(Number),
			logs: [],
			accessibility: {
				port: 4173,
				status: "accessible",
				reason: null,
				url: "http://127.0.0.1:4173",
			},
			ram: unavailableMetric(
				"provider did not expose current memory usage during the runtime sampling window",
			),
			cpu: unavailableMetric(
				"Docker CPU counters were not available for both samples during the runtime sampling window",
			),
		});
		expect(provider.exposeCalls).toEqual([4173]);
		expect(provider.execCalls).toContain("cat /proc/net/tcp");
	});

	it("reports a listening port outside the published list as not exposed", async () => {
		const { base, provider } = await startTestApp(
			{ ...npmRepo, procNetTcp: procNet(6543) },
			{ probe: async () => false, readyTimeoutMs: 50 },
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("PARTIAL");
		const report = await result(base, started.id);
		expect(report.preview).toBeNull();
		expect(report.summary).toContain(
			"The preview did not start: listening on port(s) 6543, which are not in the published preview port list",
		);
		expect(report.runtime?.startup).toBe("SUCCESS");
		expect(report.runtime?.reason).toBeNull();
		expect(report.runtime?.accessibility).toEqual({
			port: 6543,
			status: "not_exposed",
			reason:
				"listening on port(s) 6543, which are not in the published preview port list (3000, 4173, 5000, 5173, 8000, 8080, 8081, 4321)",
			url: null,
		});
		expect(report.executedCommands.at(-1)).toEqual({
			phase: "RUNNING",
			command: "npm start",
			outcome: "SUCCESS",
			exitCode: null,
		});
		expect(provider.exposeCalls).toEqual([]);
	});

	it("delivers hosted preview access only to the owner and never persists or logs the token", async () => {
		const secret = "sk-1234567890abcdefghij";
		const token = "hosted-preview-capability-token-f7f9-do-not-store";
		const accessUrl = `https://3000-preview.w.modal.host/?_modal_connect_token=${token}`;
		const { base, provider, store } = await startTestApp(
			{
				...npmRepo,
				procNetTcp: procNet(3000),
				outputs: { "npm ci": `secret ${secret}\n` },
				exposeAccessUrl: accessUrl,
			},
			{
				probe: async (url: string) => url === accessUrl,
				readyTimeoutMs: 1_000,
				lifetimeMs: 1_500,
			},
			null,
			{ apiKeys: { test: TEST_API_KEY, other: "other-api-key" } },
		);
		const started = await submit(base);
		await waitForDone(base, started.id);

		const job = (await (
			await authedFetch(`${base}/jobs/${started.id}`)
		).json()) as Job;
		expect(job.report?.preview?.url).toBe(accessUrl);
		const legacy = await result(base, started.id);
		expect(legacy.preview?.url).toBe(accessUrl);
		expect(JSON.stringify(legacy)).not.toContain(secret);

		const reportResponse = await authedFetch(
			`${base}/jobs/${started.id}/report`,
		);
		expect(reportResponse.status).toBe(200);
		const report = (await reportResponse.json()) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
		expect(report.preview.value?.url).toBe(accessUrl);
		expect(JSON.stringify(report)).not.toContain(secret);
		expect(JSON.stringify(report)).toContain("[redacted]");

		const accessResponse = await authedFetch(
			`${base}/jobs/${started.id}/preview-access`,
		);
		expect(accessResponse.status).toBe(200);
		expect(accessResponse.headers.get("cache-control")).toBe("no-store");
		expect(await accessResponse.json()).toEqual({
			url: accessUrl,
			expiresAt: expect.any(String),
		});

		const otherAccess = await fetch(
			`${base}/jobs/${started.id}/preview-access`,
			{ headers: { authorization: "Bearer other-api-key" } },
		);
		expect(otherAccess.status).toBe(404);
		const otherReport = await fetch(`${base}/jobs/${started.id}/report`, {
			headers: { authorization: "Bearer other-api-key" },
		});
		expect(otherReport.status).toBe(404);
		const anonymous = await fetch(`${base}/jobs/${started.id}/preview-access`);
		expect(anonymous.status).toBe(401);

		// Token must never exist in persisted jobs or reports; API overlays it only for the owner.
		expect(JSON.stringify(store.get(started.id))).not.toContain(token);
		expect(JSON.stringify(store.getReportV1(started.id))).not.toContain(token);
		expect(
			provider.execCalls.some(
				(call) => call.includes(token) || call.includes(secret),
			),
		).toBe(false);

		await new Promise((resolve) => setTimeout(resolve, 1_700));
		const expiredAccess = await authedFetch(
			`${base}/jobs/${started.id}/preview-access`,
		);
		expect(expiredAccess.status).toBe(404);
		const expiredReport = (await (
			await authedFetch(`${base}/jobs/${started.id}/report`)
		).json()) as RepositoryReportV1;
		expect(expiredReport.preview.status).toBe("unavailable");
		expect(JSON.stringify(expiredReport)).not.toContain(token);
		expect(provider.liveCount()).toBe(0);
	});

	it("reports startup SUCCESS with not_accessible for a non-HTTP listener", async () => {
		const { base } = await startTestApp(
			{ ...npmRepo, procNetTcp: procNet(3000) },
			{ probe: async () => false, readyTimeoutMs: 30 },
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("PARTIAL");
		const report = await result(base, started.id);
		expect(report.preview).toBeNull();
		expect(report.runtime?.startup).toBe("SUCCESS");
		expect(report.runtime?.reason).toBeNull();
		expect(report.runtime?.accessibility).toEqual({
			port: 3000,
			status: "not_accessible",
			reason: "listening on port(s) 3000, but no HTTP response was received",
			url: null,
		});
		expect(report.summary).toContain("no HTTP response was received");
		expect(report.executedCommands.at(-1)).toMatchObject({
			phase: "RUNNING",
			outcome: "SUCCESS",
			exitCode: null,
		});
	});

	it("records not_attempted accessibility when no listener appears", async () => {
		const { base } = await startTestApp(
			{ ...npmRepo, procNetTcp: procNet() },
			{ probe: async () => false, readyTimeoutMs: 20 },
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("PARTIAL");
		const report = await result(base, started.id);
		expect(report.runtime?.startup).toBe("TIMED_OUT");
		expect(report.runtime?.accessibility).toEqual({
			port: null,
			status: "not_attempted",
			reason: "no listening port was detected within 20 ms",
			url: null,
		});
		expect(report.executedCommands.at(-1)).toMatchObject({
			phase: "RUNNING",
			outcome: "TIMED_OUT",
			exitCode: null,
		});
	});

	it("measures runtime RAM and CPU separately from setup RAM", async () => {
		const { base } = await startTestApp(
			{
				...npmRepo,
				peakMemoryBytes: 700 * MB,
				peakMethod: "cgroup_v2_memory_peak",
				runtimeStats: [
					{
						currentMemoryBytes: 100 * MB,
						memoryLimitBytes: 4096 * MB,
						cpu: { totalUsageNanos: 1_000_000_000, onlineCpus: 2 },
					},
					{
						currentMemoryBytes: 160 * MB,
						memoryLimitBytes: 4096 * MB,
						cpu: { totalUsageNanos: 2_000_000_000, onlineCpus: 2 },
					},
				],
			},
			{ probe: async () => true, lifetimeMs: 60_000 },
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");
		const report = await result(base, started.id);
		expect(report.setupRam?.measuredPeak.value).toBe(700);
		expect(report.runtime?.durationMs).toEqual(expect.any(Number));
		expect(report.runtime?.ram).toMatchObject({
			value: 160,
			unit: "MB",
			kind: "measured",
			method: "sampling_1s",
			limitHit: false,
			reliable: true,
		});
		expect(report.runtime?.ram?.caveat).toContain("startup window");
		expect(report.runtime?.ram?.caveat).toContain("page cache");
		expect(report.runtime?.cpu).toMatchObject({
			unit: "%",
			kind: "measured",
			method: "sampling_1s",
		});
		expect(report.runtime?.cpu?.caveat).toContain(
			"CPU delta / wall delta / 2 online CPUs",
		);
		expect(report.runtime?.cpu?.value).toBeGreaterThan(0);
		expect(report.runtime?.cpu?.value).toBeLessThanOrEqual(100);
		expect(report.runtimeRam).toBeNull();
		expect(report.setupRam?.measuredPeak.value).not.toBe(
			report.runtime?.ram?.value,
		);
	});

	it("flags runtime RAM when it reaches the sandbox memory limit", async () => {
		const { base } = await startTestApp(
			{
				...npmRepo,
				runtimeStats: [
					{
						currentMemoryBytes: 2000 * MB,
						memoryLimitBytes: 4096 * MB,
					},
					{
						currentMemoryBytes: 4096 * MB,
						memoryLimitBytes: 4096 * MB,
					},
				],
			},
			{ probe: async () => true, lifetimeMs: 60_000 },
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");
		const report = await result(base, started.id);
		expect(report.runtime?.ram).toMatchObject({
			value: 4096,
			unit: "MB",
			kind: "measured",
			method: "sampling_1s",
			limitHit: true,
			reliable: false,
		});
		expect(report.runtime?.ram?.caveat).toContain("memory limit");
		expect(report.runtime?.ram?.caveat).toContain(
			"not a reliable runtime peak",
		);
		expect(report.runtime?.cpu).toEqual(
			unavailableMetric(
				"Docker CPU counters were not available for both samples during the runtime sampling window",
			),
		);
	});

	it("marks runtime CPU unavailable when Docker CPU counters are missing", async () => {
		const { base } = await startTestApp(
			{
				...npmRepo,
				runtimeStats: [
					{ currentMemoryBytes: 100 * MB, cpu: null },
					{ currentMemoryBytes: 120 * MB, cpu: null },
				],
			},
			{ probe: async () => true, lifetimeMs: 60_000 },
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");
		const report = await result(base, started.id);
		expect(report.runtime?.ram).toMatchObject({
			value: 120,
			unit: "MB",
			kind: "measured",
			method: "sampling_1s",
			reliable: true,
		});
		expect(report.runtime?.cpu).toEqual(
			unavailableMetric(
				"Docker CPU counters were not available for both samples during the runtime sampling window",
			),
		);
	});

	it("forces SIGKILL when the runtime ignores SIGTERM", async () => {
		const { base, provider } = await startTestApp(
			{ ...npmRepo, runtimeIgnoresTerm: true },
			{ probe: async () => false, readyTimeoutMs: 20, shutdownGraceMs: 30 },
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("PARTIAL");
		const report = await result(base, started.id);
		expect(report.runtime?.cleanup).toEqual({
			stopped: true,
			destroyed: true,
			reason: "runtime process required SIGKILL after 30 ms",
		});
		expect(
			provider.execCalls.some((call) => call.includes("kill -KILL -")),
		).toBe(true);
		expect(provider.liveCount()).toBe(0);
	});

	it("records cleanup failure when the runtime never stops", async () => {
		const { base, provider } = await startTestApp(
			{ ...npmRepo, runtimeNeverStops: true },
			{ probe: async () => false, readyTimeoutMs: 20, shutdownGraceMs: 5 },
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("PARTIAL");
		const report = await result(base, started.id);
		expect(report.runtime?.cleanup).toEqual({
			stopped: false,
			destroyed: true,
			reason: "runtime process did not stop after SIGTERM and SIGKILL",
		});
		expect(report.logs).toContain(
			"runtime cleanup: runtime not stopped, sandbox destroyed (runtime process did not stop after SIGTERM and SIGKILL)",
		);
		expect(provider.liveCount()).toBe(0);
	});

	it("does not attempt build or runtime when Python install fails", async () => {
		const { base, provider } = await startTestApp({
			files: { "requirements.txt": "flask\n" },
			exitCodes: { "python3 -m venv": 1 },
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("FAILED");
		const report = await result(base, started.id);
		expect(report.summary).toBe(
			`Dependency installation failed: \`${PYTHON_INSTALL_REQUIREMENTS}\` exited 1. Build was not attempted.`,
		);
		expect(report.executedCommands.map((step) => step.phase)).toEqual([
			"CLONING",
			"INSTALLING",
		]);
		expect(report.executedCommands.at(-1)).toMatchObject({
			outcome: "FAILED",
			exitCode: 1,
		});
		expect(provider.execCalls).not.toContain("(no Python build step detected)");
	});

	it("maps a Python install timeout to TIMED_OUT with its command and timeout", async () => {
		const { base, provider } = await startTestApp({
			files: { "requirements.txt": "flask\n" },
			exitCodes: { "python3 -m venv": 124 },
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("TIMED_OUT");
		const report = await result(base, started.id);
		expect(report.executedCommands.at(-1)).toEqual({
			phase: "INSTALLING",
			command: PYTHON_INSTALL_REQUIREMENTS,
			outcome: "TIMED_OUT",
			exitCode: 124,
		});
		expect(report.summary).toBe(
			`Dependency installation timed out after ${STEP_TIMEOUT_MS.INSTALLING} ms: \`${PYTHON_INSTALL_REQUIREMENTS}\`. Build was not attempted.`,
		);
		expect(
			provider.execOptions.find((option) =>
				option.command.startsWith(PYTHON_INSTALL_REQUIREMENTS),
			)?.timeoutMs,
		).toBe(STEP_TIMEOUT_MS.INSTALLING);
	});

	it("reports unsupported Python manifests without executing them", async () => {
		const { base, provider } = await startTestApp({
			files: { "setup.py": "print('hi')\n" },
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("PARTIAL");
		const report = await result(base, started.id);
		expect(report.summary).toContain(
			"Python project detected (setup.py); automatic setup supports requirements.txt and pyproject.toml only",
		);
		expect(report.detectedCommands).toEqual([]);
		expect(
			report.executedCommands.map((step) => [step.phase, step.outcome]),
		).toEqual([
			["CLONING", "SUCCESS"],
			["INSTALLING", "NOT_SUPPORTED"],
			["BUILDING", "NOT_SUPPORTED"],
			["RUNNING", "NOT_SUPPORTED"],
		]);
		expect(provider.execCalls.some((call) => call.includes("python"))).toBe(
			false,
		);
	});

	it("returns a merged v1 report at /jobs/:id/report after DONE", async () => {
		const { base } = await startTestApp(npmRepo);
		const started = await submit(base);
		await waitForDone(base, started.id);

		const response = await authedFetch(`${base}/jobs/${started.id}/report`);
		expect(response.status).toBe(200);
		const report = (await response.json()) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
		expect(report.schemaVersion).toBe("1.2.0");
		expect(report.completeness).toBe("partial");
		expect(report.header.repository).toMatchObject({
			owner: "owner",
			name: "repo",
			url: "https://github.com/owner/repo",
			defaultBranch: "main",
			commitSha: "abc1234def",
		});
		expect(report.header.overall).toMatchObject({
			status: "verified",
			value: "partial",
		});
		expect(report.header.installation).toMatchObject({
			status: "verified",
			value: "success",
		});
		expect(report.header.build).toMatchObject({
			status: "verified",
			value: "success",
		});
		expect(report.header.runtime).toMatchObject({
			status: "verified",
			value: "timed_out",
		});
		expect(
			report.stack.categories.package_manager.map(
				(technology: { name: string }) => technology.name,
			),
		).toContain("npm");
		expect(report.architecture.tree.status).toBe("verified");
		expect(
			report.execution.steps.map((step) => [step.phase, step.status]),
		).toEqual([
			["CLONING", "success"],
			["INSTALLING", "success"],
			["BUILDING", "success"],
			["RUNNING", "timed_out"],
		]);
		expect(
			report.execution.steps.every((step) => step.durationMs === null),
		).toBe(true);
		expect(report.execution.startup).toMatchObject({
			status: "verified",
			value: "timed_out",
		});
		expect(report.execution.accessibility.status).toBe("unavailable");
		expect(report.execution.durationMs).toMatchObject({
			status: "verified",
			value: expect.any(Number),
		});
		expect(report.execution.logs.lines.length).toBeGreaterThan(0);
		expect(report.requirements.setupRam.measuredPeak.kind).toBe("unavailable");
		expect(report.requirements.runtimeRam.kind).toBe("unavailable");
		expect(report.requirements.disk.kind).toBe("unavailable");
		expect(report.preview.status).toBe("unavailable");
		expect(
			report.issues.map((issue) => [
				issue.code,
				issue.severity,
				issue.confirmed,
			]),
		).toEqual([
			["runtime_startup_timed_out", "error", true],
			["validation_incomplete", "warning", false],
		]);
		expect(report.issues.every((issue) => issue.evidence.length > 0)).toBe(
			true,
		);
		expect(report.developerNotes.length).toBeGreaterThan(0);
		expect(report.developerNotes.every((note) => note.kind === "fact")).toBe(
			true,
		);
		expect(
			report.developerNotes.every((note) => note.evidence.length > 0),
		).toBe(true);
		expect(report.aiExplanations).toEqual([]);
		expect("logs" in report).toBe(false);

		const legacy = (await (
			await authedFetch(`${base}/jobs/${started.id}/result`)
		).json()) as { schemaVersion?: string; repository: { commitSha: string } };
		expect(legacy.schemaVersion).toBeUndefined();
		expect(legacy.repository.commitSha).toBe("abc1234def");
	});

	it("returns 404 for /report before DONE and for an unknown job", async () => {
		const { base } = await startTestApp({ ...npmRepo, createDelayMs: 100 });
		const started = await submit(base);
		const early = await authedFetch(`${base}/jobs/${started.id}/report`);
		expect(early.status).toBe(404);
		expect(((await early.json()) as { error?: string }).error).toBe(
			"report not ready",
		);
		await waitForDone(base, started.id);
		expect(
			(await authedFetch(`${base}/jobs/${started.id}/report`)).status,
		).toBe(200);

		const missing = await authedFetch(`${base}/jobs/missing/report`);
		expect(missing.status).toBe(404);
		expect(((await missing.json()) as { error?: string }).error).toBe(
			"job not found",
		);
	});

	it("builds a deterministic report even for unsupported repositories", async () => {
		const { base } = await startTestApp({
			files: {
				"README.md": "# Unsupported demo\n\nThis repository has no manifest.\n",
			},
		});
		const started = await submit(base);
		await waitForDone(base, started.id);
		const response = await authedFetch(`${base}/jobs/${started.id}/report`);
		expect(response.status).toBe(200);
		const report = (await response.json()) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
		expect(report.overview.purpose.value).toContain("no manifest");
		expect(report.completeness).toBe("partial");
		expect(report.header.overall).toMatchObject({
			status: "verified",
			value: "partial",
		});
		expect(report.execution.startup).toMatchObject({
			status: "verified",
			value: "not_supported",
		});
		expect(report.preview.status).toBe("unavailable");
		expect(
			report.issues.map((issue) => [
				issue.code,
				issue.severity,
				issue.confirmed,
			]),
		).toEqual([
			["unsupported_ecosystem", "warning", false],
			["validation_incomplete", "warning", false],
		]);
		expect(report.issues[0]?.message).toContain(
			"Automatic setup is not supported",
		);
	});

	it("merges setup and runtime observations and resources into a complete v1 report", async () => {
		const { base } = await startTestApp(
			{
				files: {
					"package.json": JSON.stringify({
						scripts: { build: "tsc", start: "node server.js" },
					}),
					"package-lock.json": "{}",
					"README.md": "# Demo app\n\nHelps teams inspect repositories.\n",
				},
				peakMemoryBytes: 200 * MB,
				peakMethod: "cgroup_v2_memory_peak",
				memoryLimitBytes: 4096 * MB,
				procNetTcp: procNet(3000),
				runtimeLogs: "runtime-ready\n",
				runtimeStats: [
					{
						currentMemoryBytes: 120 * MB,
						memoryLimitBytes: 4096 * MB,
						cpu: { totalUsageNanos: 1_000_000_000, onlineCpus: 2 },
					},
					{
						currentMemoryBytes: 140 * MB,
						memoryLimitBytes: 4096 * MB,
						cpu: { totalUsageNanos: 2_000_000_000, onlineCpus: 2 },
					},
				],
			},
			{ probe: async () => true, lifetimeMs: 60_000 },
		);
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");
		const response = await authedFetch(`${base}/jobs/${started.id}/report`);
		expect(response.status).toBe(200);
		const report = (await response.json()) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
		expect(report.completeness).toBe("complete");
		expect(report.header.overall.value).toBe("success");
		expect(report.header.installation.value).toBe("success");
		expect(report.header.build.value).toBe("success");
		expect(report.header.runtime.value).toBe("success");
		expect(report.overview.purpose.value).toContain("inspect repositories");
		expect(
			report.execution.steps.map((step) => [step.phase, step.status]),
		).toEqual([
			["CLONING", "success"],
			["INSTALLING", "success"],
			["BUILDING", "success"],
			["RUNNING", "success"],
		]);
		expect(report.execution.startup).toMatchObject({
			status: "verified",
			value: "success",
		});
		expect(report.execution.accessibility).toMatchObject({
			status: "verified",
			value: true,
		});
		expect(report.execution.durationMs.status).toBe("verified");
		expect(report.execution.logs.lines).toContain("runtime-ready");
		expect(report.execution.logs.omittedLineCount).toBe(0);
		expect(report.requirements.setupRam.measuredPeak).toMatchObject({
			value: 200,
			kind: "measured",
			method: "cgroup_v2_memory_peak",
			limitHit: false,
			reliable: true,
		});
		expect(report.requirements.setupRam.localEstimate).toMatchObject({
			value: 762,
			kind: "estimated",
		});
		expect(
			report.requirements.setupRam.phases?.map((phase) => phase.phase),
		).toEqual(["installing", "building"]);
		expect(report.requirements.runtimeRam).toMatchObject({
			value: 140,
			unit: "MB",
			kind: "measured",
			method: "sampling_1s",
			limitHit: false,
			reliable: true,
		});
		expect(report.requirements.runtimeCpu).toMatchObject({
			unit: "%",
			kind: "measured",
			method: "sampling_1s",
		});
		expect(report.requirements.disk.kind).toBe("unavailable");
		expect(report.preview).toMatchObject({
			status: "verified",
			value: {
				url: "http://127.0.0.1:3000",
				expiresAt: expect.any(String),
			},
		});
		expect(report.requirements.runtimes.value).toEqual([
			expect.stringContaining("Node.js"),
		]);
		expect(report.issues).toEqual([]);
	});

	it("maps a failed run to a valid partial v1 report", async () => {
		const { base } = await startTestApp({
			...npmRepo,
			exitCodes: { "npm ci": 1 },
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("FAILED");
		const response = await authedFetch(`${base}/jobs/${started.id}/report`);
		expect(response.status).toBe(200);
		const report = (await response.json()) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
		expect(report.completeness).toBe("partial");
		expect(report.header.overall).toMatchObject({
			status: "verified",
			value: "failed",
		});
		expect(report.header.installation.value).toBe("failed");
		expect(report.header.build.status).toBe("unavailable");
		expect(report.header.runtime.status).toBe("unavailable");
		expect(report.execution.steps).toEqual([
			{
				phase: "CLONING",
				command: "git clone --depth 1 <repo>",
				status: "success",
				exitCode: 0,
				durationMs: null,
				evidence: [
					{
						kind: "command",
						path: null,
						detail: "git clone --depth 1 <repo> (SUCCESS, exit 0)",
					},
				],
			},
			{
				phase: "INSTALLING",
				command: "npm ci",
				status: "failed",
				exitCode: 1,
				durationMs: null,
				evidence: [
					{
						kind: "command",
						path: null,
						detail: "npm ci (FAILED, exit 1)",
					},
				],
			},
		]);
		expect(report.execution.startup.status).toBe("unavailable");
		expect(report.execution.accessibility.status).toBe("unavailable");
		expect(report.preview.status).toBe("unavailable");
		expect(
			report.issues.map((issue) => [
				issue.code,
				issue.severity,
				issue.confirmed,
			]),
		).toEqual([
			["install_failed", "error", true],
			["validation_incomplete", "warning", false],
		]);
		expect(report.issues[0]?.evidence[0]?.kind).toBe("command");
	});

	it("builds a valid failed v1 report when cloning fails", async () => {
		const { base } = await startTestApp({
			...npmRepo,
			exitCodes: { "git clone": 128 },
		});
		const started = await submit(base);
		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("FAILED");
		const response = await authedFetch(`${base}/jobs/${started.id}/report`);
		expect(response.status).toBe(200);
		const report = (await response.json()) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
		expect(report.completeness).toBe("partial");
		expect(report.header.overall.value).toBe("failed");
		expect(report.execution.steps).toEqual([
			{
				phase: "CLONING",
				command: "git clone --depth 1 <repo>",
				status: "failed",
				exitCode: 128,
				durationMs: null,
				evidence: [
					{
						kind: "command",
						path: null,
						detail: "git clone --depth 1 <repo> (FAILED, exit 128)",
					},
				],
			},
		]);
		expect(report.header.installation.status).toBe("unavailable");
		expect(report.header.build.status).toBe("unavailable");
		expect(report.header.runtime.status).toBe("unavailable");
		expect(report.overview.purpose.status).toBe("unavailable");
		expect(report.preview.status).toBe("unavailable");
		expect(report.issues.map((issue) => [issue.code, issue.confirmed])).toEqual(
			[
				["clone_failed", true],
				["validation_incomplete", false],
			],
		);
	});

	it("reports system status with sandbox availability", async () => {
		const available = await startTestApp(npmRepo);
		const up = await (await fetch(`${available.base}/status`)).json();
		expect(up).toEqual({
			service: "ok",
			sandbox: "available",
			preview: "local_only",
			version: "0.0.0",
		});

		const offline = await startTestApp({ ...npmRepo, available: false });
		const down = (await (await fetch(`${offline.base}/status`)).json()) as {
			sandbox: string;
			service: string;
		};
		expect(down.sandbox).toBe("unavailable");
		expect(down.service).toBe("ok");
	});

	it("streams status and log events and ends at a terminal state", async () => {
		const { base } = await startTestApp(npmRepo);
		const started = await submit(base);
		const res = await authedFetch(`${base}/jobs/${started.id}/events`);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/event-stream");
		const text = await res.text();
		const events = text
			.split("\n\n")
			.filter((block) => block.trim() !== "")
			.map((block) => {
				const [eventLine = "", dataLine = ""] = block.split("\n");
				return {
					event: eventLine.replace("event: ", ""),
					data: JSON.parse(dataLine.replace("data: ", "")) as Record<
						string,
						unknown
					>,
				};
			});
		const statuses = events.filter((event) => event.event === "status");
		expect(statuses.length).toBeGreaterThan(0);
		expect(statuses.at(-1)?.data.lifecycle).toBe("DONE");
		expect(statuses.at(-1)?.data.outcome).toBe("PARTIAL");
		expect(events.some((event) => event.event === "log")).toBe(true);
	});

	it("returns 404 for events of an unknown job", async () => {
		const { base } = await startTestApp();
		const res = await authedFetch(`${base}/jobs/missing/events`);
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: "job not found" });
	});

	it("serves the website and nothing else from web/", async () => {
		const { base } = await startTestApp();
		const page = await fetch(`${base}/`);
		expect(page.status).toBe(200);
		expect(page.headers.get("content-type")).toContain("text/html");
		const html = await page.text();
		expect(html).toContain("Dry-runn");
		expect(html).toContain("System status");
		expect(html).toContain('id="report-nav"');
		expect(html).toContain('id="copy-preview"');
		expect((await fetch(`${base}/app.js`)).status).toBe(200);
		expect((await fetch(`${base}/style.css`)).status).toBe(200);
		const tokens = await fetch(`${base}/tokens.css`);
		expect(tokens.status).toBe(200);
		expect(await tokens.text()).toContain("--color-bg");
		expect((await fetch(`${base}/index.html`)).status).toBe(404);
	});

	it("returns 404 for an unknown job", async () => {
		const { base } = await startTestApp();
		expect((await authedFetch(`${base}/jobs/missing`)).status).toBe(404);
	});

	it("keeps the health endpoint", async () => {
		const { base } = await startTestApp();
		expect(await (await fetch(`${base}/health`)).json()).toEqual({
			status: "ok",
		});
	});
});

describe("F6.3 AI explanations", () => {
	async function reportFor(
		base: string,
		id: string,
	): Promise<RepositoryReportV1> {
		const res = await authedFetch(`${base}/jobs/${id}/report`);
		expect(res.status).toBe(200);
		return (await res.json()) as RepositoryReportV1;
	}

	it("returns grounded, audited AI explanations alongside the deterministic report", async () => {
		const llm = new FakeLlmClient((request) => groundedResponse(request));
		const { base } = await startTestApp(npmRepo, {}, llm);
		const job = await submit(base, "https://github.com/owner/npm-repo");
		await waitForDone(base, job.id);
		const report = await reportFor(base, job.id);
		expect(report.schemaVersion).toBe("1.2.0");
		expect(report.aiStatus?.status).toBe("verified");
		expect(report.aiStatus?.value).toBe("available");
		expect(report.aiExplanations).toHaveLength(3);
		expect(report.aiExplanations.map((item) => item.section)).toEqual([
			"overview",
			"architecture",
			"execution",
		]);
		expect(
			report.aiExplanations.every((item) => item.label === "ai_explanation"),
		).toBe(true);
		expect(
			report.aiExplanations.every((item) => item.evidence.length > 0),
		).toBe(true);
		expect(report.execution.logs.lines.join("\n")).toContain(
			"ai: generated 3 explanation(s)",
		);
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
		expect(JSON.stringify(report)).not.toContain("UNTRUSTED_REPOSITORY_DATA");
		expect(llm.requests).toHaveLength(4);
	});

	it("records AI unavailable without credentials and keeps the deterministic report", async () => {
		const { base } = await startTestApp(npmRepo);
		const job = await submit(base, "https://github.com/owner/npm-repo");
		await waitForDone(base, job.id);
		const report = await reportFor(base, job.id);
		expect(report.aiExplanations).toEqual([]);
		expect(report.aiStatus?.status).toBe("unavailable");
		expect(report.aiStatus?.note).toContain("not configured");
		expect(report.execution.steps.length).toBeGreaterThan(0);
		expect(report.execution.logs.lines.join("\n")).toContain(
			"ai: explanations not configured",
		);
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
	});

	it("degrades silently when the provider fails", async () => {
		const llm = new FakeLlmClient(() => {
			throw new Error("provider down Bearer secret-token");
		});
		const { base } = await startTestApp(npmRepo, {}, llm);
		const job = await submit(base, "https://github.com/owner/npm-repo");
		await waitForDone(base, job.id);
		const report = await reportFor(base, job.id);
		expect(report.aiExplanations).toEqual([]);
		expect(report.aiStatus?.status).toBe("unavailable");
		expect(report.aiStatus?.note).toContain("LLM request failed");
		expect(report.aiStatus?.note).not.toContain("secret-token");
		expect(JSON.stringify(report)).not.toContain("secret-token");
		expect(report.execution.steps.length).toBeGreaterThan(0);
		expect(auditReportEvidence(report)).toEqual([]);
	});

	it("drops invalid AI output while preserving valid explanations", async () => {
		const llm = new FakeLlmClient((request) => {
			if (request.target === "overview") {
				const line = request.user
					.split("\n")
					.find((row) => row.startsWith("{"));
				const payload = JSON.parse(line ?? "{}") as {
					evidenceCandidates: unknown[];
				};
				return JSON.stringify({
					text: "Run `npm run evil` to complete setup.",
					evidence: payload.evidenceCandidates.slice(0, 1),
				});
			}
			return groundedResponse(request);
		});
		const { base } = await startTestApp(npmRepo, {}, llm);
		const job = await submit(base, "https://github.com/owner/npm-repo");
		await waitForDone(base, job.id);
		const report = await reportFor(base, job.id);
		expect(report.aiExplanations.map((item) => item.section)).toEqual([
			"architecture",
			"execution",
		]);
		expect(report.aiStatus?.status).toBe("verified");
		expect(report.execution.logs.lines.join("\n")).toContain(
			"explanation for overview dropped: unknown command",
		);
	});

	it("explains partial runs from recorded outcomes and bounded logs", async () => {
		const llm = new FakeLlmClient((request) => groundedResponse(request));
		const { base } = await startTestApp(
			{ ...npmRepo, exitCodes: { "npm ci": 1 } },
			{},
			llm,
		);
		const job = await submit(base, "https://github.com/owner/npm-repo");
		await waitForDone(base, job.id);
		const report = await reportFor(base, job.id);
		expect(report.completeness).toBe("partial");
		expect(report.aiExplanations.map((item) => item.section)).toEqual([
			"overview",
			"architecture",
			"execution",
		]);
		const failure = report.aiExplanations.find(
			(item) => item.section === "execution",
		);
		expect(failure?.text).toContain("partial");
		expect(failure?.evidence.length).toBeGreaterThan(0);
		expect(llm.requests.map((request) => request.target)).toContain("failure");
		expect(auditReportEvidence(report)).toEqual([]);
	});
});

describe("F6.5 developer notes", () => {
	async function reportFor(
		base: string,
		id: string,
	): Promise<RepositoryReportV1> {
		const res = await authedFetch(`${base}/jobs/${id}/report`);
		expect(res.status).toBe(200);
		return (await res.json()) as RepositoryReportV1;
	}

	it("returns deterministic facts plus grounded, labelled, non-executed AI suggestions", async () => {
		const llm = new FakeLlmClient((request) => {
			if (request.target !== "notes") return groundedResponse(request);
			const line = request.user.split("\n").find((row) => row.startsWith("{"));
			const payload = JSON.parse(line ?? "{}") as {
				evidenceCandidates: unknown[];
			};
			return JSON.stringify({
				suggestions: [
					{
						text: "Consider documenting the recorded setup and start commands for new contributors.",
						evidence: payload.evidenceCandidates.slice(0, 1),
					},
					{
						text: "Document required environment variables before sharing setup instructions.",
						evidence: payload.evidenceCandidates.slice(0, 1),
					},
				],
			});
		});
		const { base, provider } = await startTestApp(npmRepo, {}, llm);
		const job = await submit(base, "https://github.com/owner/npm-repo");
		await waitForDone(base, job.id);
		const report = await reportFor(base, job.id);
		const facts = report.developerNotes.filter((note) => note.kind === "fact");
		const suggestions = report.developerNotes.filter(
			(note) => note.kind === "suggestion",
		);
		expect(facts.length).toBeGreaterThan(0);
		expect(suggestions).toHaveLength(2);
		expect(suggestions.every((note) => note.evidence.length > 0)).toBe(true);
		expect(suggestions.map((note) => note.text)).toEqual([
			"Consider documenting the recorded setup and start commands for new contributors.",
			"Document required environment variables before sharing setup instructions.",
		]);
		expect(
			report.developerNotes.every((note) => note.evidence.length > 0),
		).toBe(true);
		expect(report.execution.logs.lines.join("\n")).toContain(
			"ai: generated 2 developer suggestion(s)",
		);
		expect(llm.requests.map((request) => request.target)).toContain("notes");
		expect(
			provider.execCalls.some(
				(command) =>
					command.includes("Consider documenting") ||
					command.includes("Document required"),
			),
		).toBe(false);
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
	});

	it("keeps deterministic fact notes available when AI is disabled", async () => {
		const { base } = await startTestApp(npmRepo);
		const job = await submit(base, "https://github.com/owner/npm-repo");
		await waitForDone(base, job.id);
		const report = await reportFor(base, job.id);
		expect(report.developerNotes.length).toBeGreaterThan(0);
		expect(report.developerNotes.every((note) => note.kind === "fact")).toBe(
			true,
		);
		expect(report.aiStatus?.status).toBe("unavailable");
		expect(auditReportEvidence(report)).toEqual([]);
	});

	it("drops invalid suggestions while preserving facts and valid explanations", async () => {
		const llm = new FakeLlmClient((request) => {
			if (request.target !== "notes") return groundedResponse(request);
			const line = request.user.split("\n").find((row) => row.startsWith("{"));
			const payload = JSON.parse(line ?? "{}") as {
				evidenceCandidates: unknown[];
			};
			return JSON.stringify({
				suggestions: [
					{
						text: "Run `npm run evil` automatically to finish setup.",
						evidence: payload.evidenceCandidates.slice(0, 1),
					},
				],
			});
		});
		const { base } = await startTestApp(npmRepo, {}, llm);
		const job = await submit(base, "https://github.com/owner/npm-repo");
		await waitForDone(base, job.id);
		const report = await reportFor(base, job.id);
		expect(report.developerNotes.every((note) => note.kind === "fact")).toBe(
			true,
		);
		expect(report.aiExplanations.length).toBeGreaterThan(0);
		expect(report.execution.logs.lines.join("\n")).toContain(
			"developer suggestion dropped: unknown command",
		);
		expect(auditReportEvidence(report)).toEqual([]);
	});
});

describe("F7.7 secret redaction", () => {
	const seededSecrets = [
		"env-db-pass",
		"actual-env-secret",
		"example-placeholder-value",
		"example-db-password",
		"readme-secret-value",
		"readme-pass",
		"setup-bearer-secret",
		"setup-log-secret",
		"ci-pass",
		"runtime-bearer-secret",
		"runtime-password-secret",
	];

	const seededRepo: FakeRepoOptions = {
		...npmRepo,
		files: {
			...(npmRepo.files ?? {}),
			".env":
				"DATABASE_URL=postgres://admin:env-db-pass@db.internal/app\nAPI_KEY=actual-env-secret\n",
			".env.example":
				"API_KEY=example-placeholder-value\n# required\nDB_PASSWORD=example-db-password\n",
			"README.md":
				"# Demo\n\nDeploy with token=readme-secret-value and https://user:readme-pass@example.com/repo\n",
		},
		outputs: {
			"npm ci":
				"npm notice Authorization: Bearer setup-bearer-secret\nnpm notice API_KEY=setup-log-secret\nhttps://ci-user:ci-pass@registry.example.com/pkg\nnormal install line\n",
		},
		runtimeLogs:
			"runtime-ready\nAuthorization: Bearer runtime-bearer-secret\nDB_PASSWORD=runtime-password-secret\n",
	};

	it("redacts seeded secrets from job payloads, SSE, legacy result and v1 report", async () => {
		const { base } = await startTestApp(seededRepo, {
			probe: async () => true,
			lifetimeMs: 60_000,
		});
		const job = await submit(base, "https://github.com/owner/seeded-repo");
		await waitForDone(base, job.id);

		const jobResponse = await authedFetch(`${base}/jobs/${job.id}`);
		const legacyResponse = await authedFetch(`${base}/jobs/${job.id}/result`);
		const reportResponse = await authedFetch(`${base}/jobs/${job.id}/report`);
		const eventsResponse = await authedFetch(`${base}/jobs/${job.id}/events`);
		expect(jobResponse.status).toBe(200);
		expect(legacyResponse.status).toBe(200);
		expect(reportResponse.status).toBe(200);
		expect(eventsResponse.status).toBe(200);
		const jobText = await jobResponse.text();
		const legacyText = await legacyResponse.text();
		const reportText = await reportResponse.text();
		const eventsText = await eventsResponse.text();

		for (const secret of seededSecrets) {
			for (const [label, text] of [
				["job", jobText],
				["legacy", legacyText],
				["report", reportText],
				["events", eventsText],
			] as const) {
				expect(text, `${secret} in ${label}`).not.toContain(secret);
			}
		}
		expect(reportText).toContain("[redacted]");
		expect(jobText).toContain("[redacted]");
		expect(eventsText).toContain("[redacted]");
		expect(reportText).toContain("runtime-ready");
		expect(reportText).toContain("normal install line");
		expect(reportText).toContain("API_KEY");

		const report = JSON.parse(reportText) as RepositoryReportV1;
		expect(validateReport(report)).toEqual([]);
		expect(auditReportEvidence(report)).toEqual([]);
		expect(
			report.execution.logs.lines.some((line) => line.includes("[redacted]")),
		).toBe(true);
	});

	it("rejects credential-bearing repo URLs without echoing the credentials", async () => {
		const { base } = await startTestApp(npmRepo);
		const response = await authedFetch(`${base}/jobs`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				repoUrl: "https://deploy:url-pass-secret@github.com/owner/repo",
			}),
		});
		expect(response.status).toBe(400);
		const text = await response.text();
		expect(text).not.toContain("url-pass-secret");
		expect(text).toContain("credentials");
	});

	it("redacts secrets in malformed-request error responses", async () => {
		const { base } = await startTestApp(npmRepo);
		const response = await authedFetch(`${base}/jobs`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: '{"repoUrl":"password=api-error-secret"',
		});
		expect(response.status).toBe(500);
		const text = await response.text();
		expect(text).not.toContain("api-error-secret");
	});
});

describe("F7.6 authentication, quotas, rate limiting and kill switch", () => {
	const ALICE = "alice-api-key-123";
	const BOB = "bob-api-key-456";
	const ADMIN = "operator-admin-token";
	const keys = { alice: ALICE, bob: BOB };

	function keyFetch(
		base: string,
		path: string,
		key?: string,
		init: RequestInit = {},
	) {
		const headers = new Headers(init.headers);
		if (key) headers.set("authorization", `Bearer ${key}`);
		return fetch(`${base}${path}`, { ...init, headers });
	}

	async function startAndWait(base: string, key: string, repoUrl?: string) {
		const res = await keyFetch(base, "/jobs", key, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				repoUrl: repoUrl ?? "https://github.com/owner/repo",
			}),
		});
		expect(res.status).toBe(202);
		const job = (await res.json()) as Job;
		for (let i = 0; i < 300; i += 1) {
			const current = (await (
				await keyFetch(base, `/jobs/${job.id}`, key)
			).json()) as Job;
			if (current.lifecycle === "DONE") return current;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		throw new Error("job did not finish");
	}

	it("keeps health/status/static public and rejects missing or invalid keys on /jobs routes", async () => {
		const { base } = await startTestApp(npmRepo, {}, null, {
			apiKeys: keys,
		});
		expect((await fetch(`${base}/health`)).status).toBe(200);
		expect((await fetch(`${base}/status`)).status).toBe(200);
		expect((await fetch(`${base}/`)).status).toBe(200);

		for (const [path, init] of [
			["/jobs", { method: "POST", body: "{}" }],
			["/jobs/missing", undefined],
			["/jobs/missing/report", undefined],
			["/jobs/missing/result", undefined],
			["/jobs/missing/events", undefined],
		] as const) {
			const missing = await fetch(`${base}${path}`, init);
			expect(missing.status, path).toBe(401);
			expect(missing.headers.get("www-authenticate")).toBe("Bearer");
			const invalid = await keyFetch(base, path, "wrong-key", init);
			expect(invalid.status, path).toBe(401);
			expect(await invalid.text()).not.toContain("wrong-key");
		}
		const notFound = await keyFetch(base, "/jobs/missing", ALICE);
		expect(notFound.status).toBe(404);
		expect(await notFound.json()).toEqual({ error: "job not found" });
	});

	it("authenticates valid keys and restricts job reads to the owning client", async () => {
		const { base } = await startTestApp(npmRepo, {}, null, {
			apiKeys: keys,
		});
		const started = await keyFetch(base, "/jobs", ALICE, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ repoUrl: "https://github.com/owner/repo" }),
		});
		expect(started.status).toBe(202);
		const job = (await started.json()) as Job;
		for (let i = 0; i < 300; i += 1) {
			const current = (await (
				await keyFetch(base, `/jobs/${job.id}`, ALICE)
			).json()) as Job;
			if (current.lifecycle === "DONE") break;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		for (const suffix of ["", "/report", "/result", "/events"]) {
			expect(
				(await keyFetch(base, `/jobs/${job.id}${suffix}`, ALICE)).status,
				suffix,
			).toBe(200);
			expect(
				(await keyFetch(base, `/jobs/${job.id}${suffix}`, BOB)).status,
				suffix,
			).toBe(404);
		}
	});

	it("enforces per-key request rate limits with Retry-After and rolling reset", async () => {
		let now = 100_000;
		const { base } = await startTestApp(npmRepo, {}, null, {
			apiKeys: keys,
			clock: () => now,
			policy: {
				...TEST_ACCESS_POLICY,
				requestsPerWindow: 2,
				requestWindowMs: 60_000,
			},
		});
		expect((await keyFetch(base, "/jobs/missing", ALICE)).status).toBe(404);
		expect((await keyFetch(base, "/jobs/missing", ALICE)).status).toBe(404);
		const limited = await keyFetch(base, "/jobs/missing", ALICE);
		expect(limited.status).toBe(429);
		expect(limited.headers.get("retry-after")).toBe("60");
		expect(await limited.json()).toEqual({
			error: "request rate limit exceeded",
		});
		expect((await keyFetch(base, "/jobs/missing", BOB)).status).toBe(404);
		now += 60_000;
		expect((await keyFetch(base, "/jobs/missing", ALICE)).status).toBe(404);
	});

	it("enforces per-key job quotas, rolls back invalid starts, and resets after the window", async () => {
		let now = 200_000;
		const { base } = await startTestApp(npmRepo, {}, null, {
			apiKeys: keys,
			clock: () => now,
			policy: {
				...TEST_ACCESS_POLICY,
				jobsPerWindow: 2,
				jobWindowMs: 3_600_000,
			},
		});
		const invalid = await keyFetch(base, "/jobs", ALICE, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ repoUrl: "https://gitlab.com/owner/repo" }),
		});
		expect(invalid.status).toBe(400);
		await startAndWait(base, ALICE);
		await startAndWait(base, ALICE);
		const limited = await keyFetch(base, "/jobs", ALICE, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ repoUrl: "https://github.com/owner/repo" }),
		});
		expect(limited.status).toBe(429);
		expect(limited.headers.get("retry-after")).toBe("3600");
		expect(await limited.json()).toEqual({ error: "job quota exceeded" });
		await startAndWait(base, BOB);
		now += 3_600_000;
		await startAndWait(base, ALICE);
	});

	it("enforces per-key and global concurrent job caps", async () => {
		const slowRepo = { ...npmRepo, createDelayMs: 250 };
		const { base } = await startTestApp(slowRepo, {}, null, {
			apiKeys: keys,
			policy: {
				...TEST_ACCESS_POLICY,
				concurrentJobsPerClient: 1,
				globalConcurrentJobs: 2,
			},
		});
		const submitRaw = (key: string) =>
			keyFetch(base, "/jobs", key, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ repoUrl: "https://github.com/owner/repo" }),
			});
		const waitJob = async (key: string, id: string) => {
			for (let i = 0; i < 300; i += 1) {
				const current = (await (
					await keyFetch(base, `/jobs/${id}`, key)
				).json()) as Job;
				if (current.lifecycle === "DONE") return;
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
			throw new Error("job did not finish");
		};
		const aliceJob = await submitRaw(ALICE);
		expect(aliceJob.status).toBe(202);
		const aliceBody = (await aliceJob.json()) as Job;
		const aliceSecond = await submitRaw(ALICE);
		expect(aliceSecond.status).toBe(429);
		expect(aliceSecond.headers.get("retry-after")).toBe("1");
		expect(await aliceSecond.json()).toEqual({
			error: "concurrent job limit reached",
		});
		const bobJob = await submitRaw(BOB);
		expect(bobJob.status).toBe(202);
		const bobBody = (await bobJob.json()) as Job;
		const bobSecond = await submitRaw(BOB);
		expect(bobSecond.status).toBe(503);
		expect(await bobSecond.json()).toEqual({
			error: "global concurrent job limit reached",
		});
		await waitJob(ALICE, aliceBody.id);
		await waitJob(BOB, bobBody.id);
		await startAndWait(base, ALICE);
	});

	it("allows the admin kill switch to block new jobs while existing jobs drain and status reads continue", async () => {
		const slowRepo = { ...npmRepo, createDelayMs: 150 };
		const { base, provider } = await startTestApp(slowRepo, {}, null, {
			apiKeys: keys,
			adminToken: ADMIN,
		});
		const unauthorized = await fetch(`${base}/admin/kill-switch`);
		expect(unauthorized.status).toBe(401);
		expect((await keyFetch(base, "/admin/kill-switch", ALICE)).status).toBe(
			401,
		);
		const initial = await keyFetch(base, "/admin/kill-switch", ADMIN);
		expect(initial.status).toBe(200);
		expect(await initial.json()).toEqual({ active: false });

		const started = await keyFetch(base, "/jobs", ALICE, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ repoUrl: "https://github.com/owner/repo" }),
		});
		expect(started.status).toBe(202);
		const job = (await started.json()) as Job;

		const activate = await keyFetch(base, "/admin/kill-switch", ADMIN, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ active: true }),
		});
		expect(activate.status).toBe(200);
		expect(await activate.json()).toEqual({ active: true });

		const blocked = await keyFetch(base, "/jobs", ALICE, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ repoUrl: "https://github.com/owner/repo" }),
		});
		expect(blocked.status).toBe(503);
		expect(blocked.headers.get("retry-after")).toBeNull();
		expect(await blocked.json()).toEqual({ error: "kill switch active" });

		for (let i = 0; i < 300; i += 1) {
			const current = (await (
				await keyFetch(base, `/jobs/${job.id}`, ALICE)
			).json()) as Job;
			if (current.lifecycle === "DONE") break;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		expect((await keyFetch(base, `/jobs/${job.id}/report`, ALICE)).status).toBe(
			200,
		);
		expect(provider.liveCount()).toBe(0);
		const deactivate = await keyFetch(base, "/admin/kill-switch", ADMIN, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ active: false }),
		});
		expect(await deactivate.json()).toEqual({ active: false });
		await startAndWait(base, ALICE);

		const invalidBody = await keyFetch(base, "/admin/kill-switch", ADMIN, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ active: "yes" }),
		});
		expect(invalidBody.status).toBe(400);
	});

	it("locks the kill-switch endpoint when no admin token is configured", async () => {
		const { base } = await startTestApp(npmRepo, {}, null, {
			apiKeys: keys,
			adminToken: null,
		});
		expect((await keyFetch(base, "/admin/kill-switch", ADMIN)).status).toBe(
			401,
		);
		expect(
			(
				await keyFetch(base, "/admin/kill-switch", ADMIN, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ active: true }),
				})
			).status,
		).toBe(401);
	});
});

describe("F7.5 persistent storage, retention and deletion", () => {
	const ALICE = "alice-api-key-123";
	const BOB = "bob-api-key-456";
	const ADMIN = "operator-admin-token";
	const keys = { alice: ALICE, bob: BOB };
	const noPreviewRepo: FakeRepoOptions = {
		files: {
			"package.json": JSON.stringify({ scripts: { build: "tsc" } }),
			"package-lock.json": "{}",
			"src/index.ts": "export {};\n",
		},
	};

	function keyFetch(
		base: string,
		path: string,
		key?: string,
		init: RequestInit = {},
	) {
		const headers = new Headers(init.headers);
		if (key) headers.set("authorization", `Bearer ${key}`);
		return fetch(`${base}${path}`, { ...init, headers });
	}

	async function submitKey(
		base: string,
		key: string,
		repoUrl = "https://github.com/owner/repo",
	) {
		return keyFetch(base, "/jobs", key, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ repoUrl }),
		});
	}

	async function waitJob(
		base: string,
		key: string,
		id: string,
		until: (job: Job) => boolean = (job) =>
			job.lifecycle === "DONE" || job.lifecycle === "EXPIRED",
	) {
		for (let i = 0; i < 400; i += 1) {
			const response = await keyFetch(base, `/jobs/${id}`, key);
			if (response.status === 404) return null;
			const job = (await response.json()) as Job;
			if (until(job)) return job;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		throw new Error("job did not reach expected state");
	}

	it("lets the owner delete only finished jobs without an active preview", async () => {
		const { base, store } = await startTestApp(noPreviewRepo, {}, null, {
			apiKeys: keys,
		});
		const started = await submitKey(base, ALICE);
		expect(started.status).toBe(202);
		const job = (await started.json()) as Job;
		const done = await waitJob(base, ALICE, job.id);
		expect(done?.lifecycle).toBe("DONE");
		expect(
			(await fetch(`${base}/jobs/${job.id}`, { method: "DELETE" })).status,
		).toBe(401);
		expect(
			(await keyFetch(base, `/jobs/${job.id}`, BOB, { method: "DELETE" }))
				.status,
		).toBe(404);
		const deleted = await keyFetch(base, `/jobs/${job.id}`, ALICE, {
			method: "DELETE",
		});
		expect(deleted.status).toBe(204);
		expect(await deleted.text()).toBe("");
		expect((await keyFetch(base, `/jobs/${job.id}`, ALICE)).status).toBe(404);
		expect((await keyFetch(base, `/jobs/${job.id}/report`, ALICE)).status).toBe(
			404,
		);
		expect((await keyFetch(base, `/jobs/${job.id}/result`, ALICE)).status).toBe(
			404,
		);
		expect(store.list()).toEqual([]);
	});

	it("refuses delete for active jobs and live previews until they finish", async () => {
		const active = await startTestApp(
			{ ...noPreviewRepo, createDelayMs: 250 },
			{},
			null,
			{ apiKeys: keys },
		);
		const started = await submitKey(active.base, ALICE);
		expect(started.status).toBe(202);
		const job = (await started.json()) as Job;
		const early = await keyFetch(active.base, `/jobs/${job.id}`, ALICE, {
			method: "DELETE",
		});
		expect(early.status).toBe(409);
		expect(await early.json()).toEqual({
			error: "job is still active; only finished jobs can be deleted",
		});
		await waitJob(active.base, ALICE, job.id);
		expect(
			(
				await keyFetch(active.base, `/jobs/${job.id}`, ALICE, {
					method: "DELETE",
				})
			).status,
		).toBe(204);

		const preview = await startTestApp(
			npmRepo,
			{ probe: async () => true, lifetimeMs: 500 },
			null,
			{ apiKeys: keys },
		);
		const previewStart = await submitKey(preview.base, ALICE);
		expect(previewStart.status).toBe(202);
		const previewJob = (await previewStart.json()) as Job;
		const previewDone = await waitJob(preview.base, ALICE, previewJob.id);
		expect(previewDone?.lifecycle).toBe("DONE");
		const live = await keyFetch(preview.base, `/jobs/${previewJob.id}`, ALICE, {
			method: "DELETE",
		});
		expect(live.status).toBe(409);
		expect(await live.json()).toEqual({
			error: "job has an active preview; wait for expiry before deleting",
		});
		const expired = await waitJob(
			preview.base,
			ALICE,
			previewJob.id,
			(job) => job.lifecycle === "EXPIRED",
		);
		expect(expired?.lifecycle).toBe("EXPIRED");
		expect(
			(
				await keyFetch(preview.base, `/jobs/${previewJob.id}`, ALICE, {
					method: "DELETE",
				})
			).status,
		).toBe(204);
	});

	it("purges jobs after the 3-day retention deadline and returns 404", async () => {
		let now = Date.parse("2026-12-03T00:00:00.000Z");
		const retentionMs = 3 * 24 * 60 * 60 * 1000;
		const store = new InMemoryJobStore({
			retentionMs,
			clock: () => now,
		});
		const { base } = await startTestApp(
			noPreviewRepo,
			{},
			null,
			{
				apiKeys: keys,
			},
			store,
		);
		const started = await submitKey(base, ALICE);
		expect(started.status).toBe(202);
		const job = (await started.json()) as Job;
		const done = await waitJob(base, ALICE, job.id);
		expect(done?.lifecycle).toBe("DONE");
		now += retentionMs - 1;
		expect(store.purgeExpired()).toBe(0);
		expect((await keyFetch(base, `/jobs/${job.id}`, ALICE)).status).toBe(200);
		now += 1;
		expect(store.purgeExpired()).toBe(1);
		expect((await keyFetch(base, `/jobs/${job.id}`, ALICE)).status).toBe(404);
		expect((await keyFetch(base, `/jobs/${job.id}/report`, ALICE)).status).toBe(
			404,
		);
	});

	it("survives a simulated restart with jobs, reports, ownership and kill switch state", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dry-runn-api-store-"));
		const path = join(dir, "jobs.sqlite");
		const repo: FakeRepoOptions = {
			...noPreviewRepo,
			files: {
				...noPreviewRepo.files,
				"README.md": "# Demo\nDeploy with token=persisted-secret-value\n",
			},
		};
		try {
			const store1 = new SqliteJobStore({ path });
			const app1 = await startTestApp(
				repo,
				{},
				null,
				{
					apiKeys: keys,
					adminToken: ADMIN,
				},
				store1,
			);
			const started = await submitKey(app1.base, ALICE);
			expect(started.status).toBe(202);
			const job = (await started.json()) as Job;
			const done = await waitJob(app1.base, ALICE, job.id);
			expect(done?.lifecycle).toBe("DONE");
			const reportBefore = (await (
				await keyFetch(app1.base, `/jobs/${job.id}/report`, ALICE)
			).json()) as RepositoryReportV1;
			const activate = await keyFetch(app1.base, "/admin/kill-switch", ADMIN, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ active: true }),
			});
			expect(activate.status).toBe(200);
			store1.close();

			const store2 = new SqliteJobStore({ path });
			try {
				const recovery = reconcilePersistedJobs(store2);
				expect(recovery.interrupted).toBe(0);
				const app2 = await startTestApp(
					repo,
					{},
					null,
					{
						apiKeys: keys,
						adminToken: ADMIN,
					},
					store2,
				);
				expect(
					(await keyFetch(app2.base, `/jobs/${job.id}`, ALICE)).status,
				).toBe(200);
				const reportAfter = (await (
					await keyFetch(app2.base, `/jobs/${job.id}/report`, ALICE)
				).json()) as RepositoryReportV1;
				expect(reportAfter).toEqual(reportBefore);
				expect(JSON.stringify(reportAfter)).not.toContain(
					"persisted-secret-value",
				);
				expect((await keyFetch(app2.base, `/jobs/${job.id}`, BOB)).status).toBe(
					404,
				);
				const state = await keyFetch(app2.base, "/admin/kill-switch", ADMIN);
				expect(await state.json()).toEqual({ active: true });
				const blocked = await submitKey(app2.base, ALICE);
				expect(blocked.status).toBe(503);
				const deactivate = await keyFetch(
					app2.base,
					"/admin/kill-switch",
					ADMIN,
					{
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ active: false }),
					},
				);
				expect(await deactivate.json()).toEqual({ active: false });
				const next = await submitKey(app2.base, ALICE);
				expect(next.status).toBe(202);
				const nextJob = (await next.json()) as Job;
				expect((await waitJob(app2.base, ALICE, nextJob.id))?.lifecycle).toBe(
					"DONE",
				);
			} finally {
				store2.close();
			}
			const raw = readFileSync(path).toString("utf8");
			expect(raw).not.toContain("persisted-secret-value");
			for (const secret of [ALICE, BOB, ADMIN]) {
				expect(raw).not.toContain(secret);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("expires persisted live previews on restart and records cleanup without stale preview claims", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dry-runn-api-preview-restart-"));
		const path = join(dir, "jobs.sqlite");
		try {
			const store1 = new SqliteJobStore({ path });
			const previewOptions = { probe: async () => true, lifetimeMs: 3_600_000 };
			const app1 = await startTestApp(
				npmRepo,
				previewOptions,
				null,
				{ apiKeys: keys, adminToken: ADMIN },
				store1,
			);
			const started = await submitKey(app1.base, ALICE);
			expect(started.status).toBe(202);
			const job = (await started.json()) as Job;
			const done = await waitJob(app1.base, ALICE, job.id);
			expect(done?.lifecycle).toBe("DONE");
			expect(done?.report?.preview).not.toBeNull();
			store1.close();

			const store2 = new SqliteJobStore({ path });
			try {
				const recovery = reconcilePersistedJobs(store2);
				expect(recovery.expiredPreviews).toBe(1);
				const app2 = await startTestApp(
					npmRepo,
					previewOptions,
					null,
					{ apiKeys: keys, adminToken: ADMIN },
					store2,
				);
				const jobAfter = (await (
					await keyFetch(app2.base, `/jobs/${job.id}`, ALICE)
				).json()) as Job;
				expect(jobAfter.lifecycle).toBe("EXPIRED");
				expect(jobAfter.report?.preview).toBeNull();
				expect(jobAfter.report?.runtime?.cleanup).toMatchObject({
					stopped: false,
					destroyed: true,
					reason: expect.stringContaining("startup"),
				});
				expect(jobAfter.report?.logs.join("\n")).toContain(
					"restart preview cleanup",
				);
				const report = (await (
					await keyFetch(app2.base, `/jobs/${job.id}/report`, ALICE)
				).json()) as RepositoryReportV1;
				expect(report.preview.status).toBe("unavailable");
				expect(report.preview.value).toBeNull();
				expect(report.execution.logs.lines.join("\n")).toContain(
					"restart preview cleanup",
				);
				expect(validateReport(report)).toEqual([]);
				expect(auditReportEvidence(report)).toEqual([]);
				expect(
					(await keyFetch(app2.base, `/jobs/${job.id}/result`, ALICE)).status,
				).toBe(404);
				expect(
					(await keyFetch(app2.base, `/jobs/${job.id}/report`, ALICE)).status,
				).toBe(200);
				expect((await keyFetch(app2.base, `/jobs/${job.id}`, BOB)).status).toBe(
					404,
				);
			} finally {
				store2.close();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
