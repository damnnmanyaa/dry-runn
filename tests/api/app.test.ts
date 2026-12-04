import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/api/app.js";
import { parseGitHubRepoUrl } from "../../src/api/jobs.js";
import { InMemoryJobStore } from "../../src/jobs/store.js";
import type { Job, JobReport } from "../../src/jobs/types.js";
import { StubSandboxProvider } from "../../src/sandbox/stub.js";

const servers: ReturnType<typeof createApp>[] = [];

async function startTestApp() {
	const provider = new StubSandboxProvider();
	const server = createApp({ store: new InMemoryJobStore(), provider });
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	servers.push(server);
	const { port } = server.address() as AddressInfo;
	return { base: `http://127.0.0.1:${port}`, provider };
}

async function waitForDone(base: string, id: string): Promise<Job> {
	for (let i = 0; i < 100; i += 1) {
		const job = (await (await fetch(`${base}/jobs/${id}`)).json()) as Job;
		if (job.lifecycle === "DONE") return job;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("job did not finish");
}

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

	it("rejects other hosts and non-repository paths", () => {
		expect(() => parseGitHubRepoUrl("https://gitlab.com/o/r")).toThrow(
			/github\.com/,
		);
		expect(() => parseGitHubRepoUrl("https://github.com/only-owner")).toThrow(
			/OWNER\/REPO/,
		);
		expect(() =>
			parseGitHubRepoUrl("https://github.com/o/r/tree/main"),
		).toThrow(/OWNER\/REPO/);
	});
});

describe("API", () => {
	it("starts a job and returns it QUEUED", async () => {
		const { base } = await startTestApp();
		const res = await fetch(`${base}/jobs`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ repoUrl: "https://github.com/owner/repo" }),
		});
		expect(res.status).toBe(202);
		const job = (await res.json()) as Job;
		expect(job.lifecycle).toBe("QUEUED");
		expect(job.outcome).toBeNull();
	});

	it("rejects a bad repoUrl with 400", async () => {
		const { base } = await startTestApp();
		for (const body of [
			{},
			{ repoUrl: "" },
			{ repoUrl: "https://example.com/o/r" },
		]) {
			const res = await fetch(`${base}/jobs`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
			expect(res.status).toBe(400);
		}
	});

	it("runs the stub job to DONE and returns a clearly labelled stub result", async () => {
		const { base, provider } = await startTestApp();
		const started = (await (
			await fetch(`${base}/jobs`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ repoUrl: "https://github.com/owner/repo" }),
			})
		).json()) as Job;

		const before = await fetch(`${base}/jobs/${started.id}/result`);
		expect([200, 404]).toContain(before.status);

		const done = await waitForDone(base, started.id);
		expect(done.outcome).toBe("SUCCESS");

		const report = (await (
			await fetch(`${base}/jobs/${started.id}/result`)
		).json()) as JobReport;
		expect(report.summary).toMatch(/^Stub result/);
		expect(report.setupRam?.caveat).toMatch(/stub/);
		expect(report.executedCommands).toHaveLength(5);
		expect(provider.liveCount()).toBe(0);
	});

	it("returns 404 for an unknown job", async () => {
		const { base } = await startTestApp();
		expect((await fetch(`${base}/jobs/missing`)).status).toBe(404);
	});

	it("serves the website and nothing else from web/", async () => {
		const { base } = await startTestApp();
		const page = await fetch(`${base}/`);
		expect(page.status).toBe(200);
		expect(page.headers.get("content-type")).toContain("text/html");
		expect(await page.text()).toContain("Any Repo Preview");
		expect((await fetch(`${base}/app.js`)).status).toBe(200);
		expect((await fetch(`${base}/style.css`)).status).toBe(200);
		expect((await fetch(`${base}/index.html`)).status).toBe(404);
	});

	it("keeps the health endpoint", async () => {
		const { base } = await startTestApp();
		expect(await (await fetch(`${base}/health`)).json()).toEqual({
			status: "ok",
		});
	});
});
