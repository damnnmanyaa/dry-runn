import type { Job } from "../jobs/types.js";
import type { RepositoryReportV1 } from "../report/schema.js";
import { redactText, redactValue } from "../security/redaction.js";

export interface JobApiClientOptions {
	baseUrl?: string;
	apiKey?: string | null;
	fetchImpl?: typeof fetch;
}

export const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";

export class JobApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
		this.name = "JobApiError";
	}
}

export class JobApiClient {
	private readonly baseUrl: string;
	private readonly apiKey: string | null;
	private readonly fetchImpl: typeof fetch;

	constructor(options: JobApiClientOptions = {}) {
		this.baseUrl = (
			options.baseUrl ??
			process.env.DRY_RUNN_API ??
			DEFAULT_API_BASE_URL
		).replace(/\/+$/, "");
		this.apiKey =
			options.apiKey !== undefined
				? options.apiKey
				: (process.env.DRY_RUNN_API_KEY ?? null);
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	async startRepoPreview(repoUrl: string): Promise<Job> {
		return this.request<Job>("POST", "/jobs", { repoUrl });
	}

	async getJobStatus(jobId: string): Promise<Job> {
		return this.request<Job>("GET", `/jobs/${encodeURIComponent(jobId)}`);
	}

	async getJobResult(jobId: string): Promise<RepositoryReportV1> {
		return this.request<RepositoryReportV1>(
			"GET",
			`/jobs/${encodeURIComponent(jobId)}/report`,
		);
	}

	private async request<T>(
		method: string,
		path: string,
		body?: unknown,
	): Promise<T> {
		const headers: Record<string, string> = {};
		if (body !== undefined) headers["content-type"] = "application/json";
		if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
		const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
			method,
			headers: Object.keys(headers).length > 0 ? headers : undefined,
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const payload = (await response.json().catch(() => ({}))) as Record<
			string,
			unknown
		>;
		if (!response.ok) {
			const message =
				typeof payload.error === "string"
					? payload.error
					: `API request failed (${response.status})`;
			throw new JobApiError(redactText(message), response.status);
		}
		return redactValue(payload as T);
	}
}
