import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { JobApiClient } from "./api-client.js";

const JOB_ID = z.string().describe("Job id returned by start_repo_preview");

const JOB_SUMMARY_SCHEMA = z.object({
	jobId: z.string(),
	lifecycle: z.string(),
	outcome: z.string().nullable(),
});

export function createMcpServer(
	client: JobApiClient = new JobApiClient(),
): McpServer {
	const server = new McpServer({ name: "dry-runn", version: "0.1.0" });

	server.registerTool(
		"start_repo_preview",
		{
			title: "Start a repository preview job",
			description:
				"Starts a setup run for a public GitHub repository URL (https://github.com/OWNER/REPO) and returns a job id to poll.",
			inputSchema: {
				repoUrl: z.string().describe("Public GitHub repository URL"),
			},
			outputSchema: JOB_SUMMARY_SCHEMA.extend({ repoUrl: z.string() }),
		},
		async ({ repoUrl }) => {
			const job = await client.startRepoPreview(repoUrl);
			return {
				content: [
					{
						type: "text",
						text: `Job ${job.id} started for ${job.repoUrl} (lifecycle ${job.lifecycle}). Poll get_job_status, then read get_job_result when it is DONE.`,
					},
				],
				structuredContent: {
					jobId: job.id,
					lifecycle: job.lifecycle,
					outcome: job.outcome,
					repoUrl: job.repoUrl,
				},
			};
		},
	);

	server.registerTool(
		"get_job_status",
		{
			title: "Get a job's status",
			description:
				"Returns the lifecycle and outcome of a job started with start_repo_preview.",
			inputSchema: { jobId: JOB_ID },
			outputSchema: JOB_SUMMARY_SCHEMA,
		},
		async ({ jobId }) => {
			const job = await client.getJobStatus(jobId);
			return {
				content: [
					{
						type: "text",
						text: `Job ${job.id}: lifecycle ${job.lifecycle}, outcome ${job.outcome ?? "(pending)"}.`,
					},
				],
				structuredContent: {
					jobId: job.id,
					lifecycle: job.lifecycle,
					outcome: job.outcome,
				},
			};
		},
	);

	server.registerTool(
		"get_job_result",
		{
			title: "Get a job's result",
			description:
				"Returns the versioned intelligence report for a DONE or EXPIRED job: repository overview, stack, architecture, setup, environment, execution and resources.",
			inputSchema: { jobId: JOB_ID },
			outputSchema: z.object({
				jobId: z.string(),
				summary: z.string(),
				report: z.any(),
			}),
		},
		async ({ jobId }) => {
			const report = await client.getJobResult(jobId);
			const overall = report.header.overall.value ?? "unknown";
			const purpose = report.overview.purpose.value;
			const summary = `Report ${report.schemaVersion} (${report.completeness}): overall ${overall}${purpose ? ` — ${purpose}` : ""}`;
			return {
				content: [{ type: "text", text: summary }],
				structuredContent: { jobId, summary, report },
			};
		},
	);

	return server;
}
