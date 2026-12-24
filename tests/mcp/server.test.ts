import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { JobApiClient } from "../../src/mcp/api-client.js";
import { createMcpServer } from "../../src/mcp/server.js";
import type { RepositoryReportV1 } from "../../src/report/schema.js";
import { startTestServer } from "../helpers/test-server.js";

const npmRepo = {
	files: {
		"package.json": JSON.stringify({ scripts: { build: "tsc" } }),
		"package-lock.json": "{}",
	},
};

async function connect(baseUrl: string, apiKey?: string | null) {
	const server = await startTestServer(npmRepo);
	const mcpServer = createMcpServer(
		new JobApiClient({
			baseUrl,
			apiKey: apiKey === undefined ? server.apiKey : apiKey,
		}),
	);
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	await mcpServer.connect(serverTransport);
	const client = new Client({ name: "test-client", version: "0.0.0" });
	await client.connect(clientTransport);
	return { client, close: () => server.close() };
}

describe("MCP server", () => {
	it("registers the three job tools", async () => {
		const { client, close } = await connect("http://127.0.0.1:1");
		try {
			const tools = await client.listTools();
			expect(tools.tools.map((tool) => tool.name)).toEqual([
				"start_repo_preview",
				"get_job_status",
				"get_job_result",
			]);
			const start = tools.tools.find(
				(tool) => tool.name === "start_repo_preview",
			);
			expect(start?.inputSchema.required).toContain("repoUrl");
		} finally {
			await close();
		}
	});

	it("starts a job, polls it and returns the report", async () => {
		const { base, apiKey } = await startTestServer(npmRepo);
		const { client, close } = await connect(base, apiKey);
		try {
			const started = await client.callTool({
				name: "start_repo_preview",
				arguments: { repoUrl: "https://github.com/owner/repo" },
			});
			const { jobId } = started.structuredContent as { jobId: string };
			expect(jobId).toMatch(/^[0-9a-f-]{36}$/);

			let status = started;
			for (let i = 0; i < 300; i += 1) {
				status = await client.callTool({
					name: "get_job_status",
					arguments: { jobId },
				});
				const fields = status.structuredContent as { lifecycle: string };
				if (fields.lifecycle === "DONE") break;
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
			expect(status.structuredContent).toMatchObject({
				jobId,
				lifecycle: "DONE",
				outcome: "SUCCESS",
			});

			const result = await client.callTool({
				name: "get_job_result",
				arguments: { jobId },
			});
			const structured = result.structuredContent as {
				summary: string;
				report: RepositoryReportV1;
			};
			expect(structured.summary).toContain("Report 1.2.0");
			expect(structured.summary).toContain("overall success");
			expect(structured.report.schemaVersion).toBe("1.2.0");
			expect(structured.report.completeness).toBe("partial");
			expect(structured.report.header.repository.name).toBe("repo");
			expect(
				structured.report.execution.steps.map((step) => step.command),
			).toContain("npm ci");
			const content = result.content as { type: string; text?: string }[];
			expect(content[0]).toMatchObject({ type: "text" });
			expect(content[0]?.text).toContain("Report 1.2.0");
		} finally {
			await close();
		}
	});

	it("reports missing API credentials as a tool error", async () => {
		const { base } = await startTestServer(npmRepo);
		const { client, close } = await connect(base, null);
		try {
			const result = await client.callTool({
				name: "start_repo_preview",
				arguments: { repoUrl: "https://github.com/owner/repo" },
			});
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result)).toContain("missing or invalid API key");
		} finally {
			await close();
		}
	});

	it("reports an API failure as a tool error", async () => {
		const { client, close } = await connect("http://127.0.0.1:1");
		try {
			const result = await client.callTool({
				name: "get_job_status",
				arguments: { jobId: "missing" },
			});
			expect(result.isError).toBe(true);
		} finally {
			await close();
		}
	});
});
