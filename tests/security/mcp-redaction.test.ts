import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { JobApiClient } from "../../src/mcp/api-client.js";
import { createMcpServer } from "../../src/mcp/server.js";
import {
	createEmptyReport,
	evidence,
	type ReportHeader,
	type RepositoryReportV1,
	unavailable,
	verified,
} from "../../src/report/schema.js";

const header: ReportHeader = {
	repository: {
		owner: "owner",
		name: "repo",
		url: "https://github.com/owner/repo",
		defaultBranch: "main",
		commitSha: "abc",
	},
	analyzedAt: "2026-12-03T00:00:00.000Z",
	overall: verified("success", [
		evidence("observation", null, "overall outcome SUCCESS"),
	]),
	installation: verified("success", [evidence("command", null, "npm ci")]),
	build: verified("success", [evidence("command", null, "npm run build")]),
	runtime: unavailable("not measured"),
};

function reportWithSecrets(): RepositoryReportV1 {
	const report = createEmptyReport(header);
	return {
		...report,
		overview: {
			...report.overview,
			purpose: verified("Deploy with token=mcp-report-secret", [
				evidence("documentation", "README.md", "API_KEY=mcp-evidence-secret"),
			]),
		},
		execution: {
			...report.execution,
			logs: {
				lines: ["Authorization: Bearer mcp-bearer-secret", "normal line"],
				truncated: false,
				omittedLineCount: 0,
			},
		},
	};
}

function fakeFetch(): typeof fetch {
	return (async (input: string | URL) => {
		const url = String(input);
		if (url.endsWith("/report")) {
			return new Response(JSON.stringify(reportWithSecrets()), { status: 200 });
		}
		if (url.endsWith("/jobs/job-1")) {
			return new Response(
				JSON.stringify({
					id: "job-1",
					repoUrl: "https://user:mcp-url-pass@github.com/owner/repo",
					lifecycle: "DONE",
					outcome: "SUCCESS",
					createdAt: "2026-12-03T00:00:00.000Z",
					updatedAt: "2026-12-03T00:00:00.000Z",
					expiresAt: null,
					report: null,
				}),
				{ status: 200 },
			);
		}
		return new Response(
			JSON.stringify({ error: "Bearer mcp-api-error-secret" }),
			{ status: 500 },
		);
	}) as typeof fetch;
}

describe("MCP redaction defense", () => {
	it("redacts API responses before returning MCP structured content", async () => {
		const client = new JobApiClient({
			baseUrl: "http://test.invalid",
			fetchImpl: fakeFetch(),
		});
		const mcpServer = createMcpServer(client);
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		await mcpServer.connect(serverTransport);
		const mcpClient = new Client({ name: "test-client", version: "0.0.0" });
		await mcpClient.connect(clientTransport);
		try {
			const result = await mcpClient.callTool({
				name: "get_job_result",
				arguments: { jobId: "job-1" },
			});
			const json = JSON.stringify(result);
			expect(json).not.toContain("mcp-report-secret");
			expect(json).not.toContain("mcp-evidence-secret");
			expect(json).not.toContain("mcp-bearer-secret");
			expect(json).toContain("[redacted]");
			expect(json).toContain("normal line");

			const status = await mcpClient.callTool({
				name: "get_job_status",
				arguments: { jobId: "job-1" },
			});
			expect(JSON.stringify(status)).not.toContain("mcp-url-pass");
		} finally {
			await mcpClient.close();
			await mcpServer.close();
		}
	});

	it("redacts API error messages surfaced by the MCP client", async () => {
		const client = new JobApiClient({
			baseUrl: "http://test.invalid",
			fetchImpl: fakeFetch(),
		});
		await expect(client.getJobStatus("missing")).rejects.toThrow(
			/\[redacted\]/,
		);
		await expect(client.getJobStatus("missing")).rejects.not.toThrow(
			/mcp-api-error-secret/,
		);
	});
});
