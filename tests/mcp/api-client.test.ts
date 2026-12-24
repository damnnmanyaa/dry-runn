import { describe, expect, it } from "vitest";
import { JobApiClient, JobApiError } from "../../src/mcp/api-client.js";
import { startTestServer } from "../helpers/test-server.js";

const npmRepo = {
	files: {
		"package.json": JSON.stringify({ scripts: { build: "tsc" } }),
		"package-lock.json": "{}",
	},
};

describe("JobApiClient", () => {
	it("starts a job, reads its status and result", async () => {
		const server = await startTestServer(npmRepo);
		const client = new JobApiClient({
			baseUrl: server.base,
			apiKey: server.apiKey,
		});
		try {
			const job = await client.startRepoPreview(
				"https://github.com/owner/repo",
			);
			expect(job.lifecycle).toBe("QUEUED");

			let status = await client.getJobStatus(job.id);
			for (let i = 0; i < 200 && status.lifecycle !== "DONE"; i += 1) {
				await new Promise((resolve) => setTimeout(resolve, 10));
				status = await client.getJobStatus(job.id);
			}
			expect(status.outcome).toBe("SUCCESS");

			const report = await client.getJobResult(job.id);
			expect(report.schemaVersion).toBe("1.2.0");
			expect(report.completeness).toBe("partial");
			expect(report.header.repository).toMatchObject({
				owner: "owner",
				name: "repo",
				url: "https://github.com/owner/repo",
			});
			expect(
				report.stack.categories.package_manager.map(
					(technology) => technology.name,
				),
			).toContain("npm");
		} finally {
			await server.close();
		}
	});

	it("requires the API key and sends it as a Bearer token", async () => {
		const server = await startTestServer(npmRepo);
		try {
			const anonymous = new JobApiClient({
				baseUrl: server.base,
				apiKey: null,
			});
			await expect(
				anonymous.startRepoPreview("https://github.com/owner/repo"),
			).rejects.toMatchObject({
				status: 401,
				message: "missing or invalid API key",
			});
			const authenticated = new JobApiClient({
				baseUrl: server.base,
				apiKey: server.apiKey,
			});
			const job = await authenticated.startRepoPreview(
				"https://github.com/owner/repo",
			);
			expect(job.lifecycle).toBe("QUEUED");
		} finally {
			await server.close();
		}
	});

	it("surfaces the API error message and status", async () => {
		const server = await startTestServer(npmRepo);
		const client = new JobApiClient({
			baseUrl: server.base,
			apiKey: server.apiKey,
		});
		try {
			await expect(
				client.startRepoPreview("https://gitlab.com/owner/repo"),
			).rejects.toBeInstanceOf(JobApiError);
			await expect(client.getJobStatus("missing")).rejects.toMatchObject({
				status: 404,
			});
		} finally {
			await server.close();
		}
	});
});
