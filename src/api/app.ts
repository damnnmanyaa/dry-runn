import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import { type InMemoryJobStore, JobNotFoundError } from "../jobs/store.js";
import type { SandboxProvider } from "../sandbox/provider.js";
import { type JobServices, startJob } from "./jobs.js";

export interface AppDependencies {
	store: InMemoryJobStore;
	provider: SandboxProvider;
}

export function createApp(deps: AppDependencies): Server {
	const services: JobServices = { store: deps.store, provider: deps.provider };
	return createServer(async (req, res) => {
		const url = new URL(req.url ?? "/", "http://localhost");
		const segments = url.pathname.split("/").filter(Boolean);
		try {
			if (req.method === "GET" && url.pathname === "/health") {
				return send(res, 200, { status: "ok" });
			}
			if (req.method === "POST" && url.pathname === "/jobs") {
				const body = await readJson(req);
				const repoUrl = body.repoUrl;
				if (typeof repoUrl !== "string" || repoUrl.length === 0) {
					return send(res, 400, {
						error: "repoUrl must be a non-empty string",
					});
				}
				try {
					return send(res, 202, startJob(services, { repoUrl }));
				} catch (error) {
					return send(res, 400, { error: message(error) });
				}
			}
			if (
				req.method === "GET" &&
				segments.length === 2 &&
				segments[0] === "jobs"
			) {
				return send(res, 200, services.store.get(segments[1] ?? ""));
			}
			if (
				req.method === "GET" &&
				segments.length === 3 &&
				segments[0] === "jobs" &&
				segments[2] === "result"
			) {
				const job = services.store.get(segments[1] ?? "");
				if (job.lifecycle !== "DONE" || !job.report) {
					return send(res, 404, { error: "result not ready" });
				}
				return send(res, 200, job.report);
			}
			return send(res, 404, { error: "not found" });
		} catch (error) {
			if (error instanceof JobNotFoundError)
				return send(res, 404, { error: "job not found" });
			return send(res, 500, { error: message(error) });
		}
	});
}

async function readJson(
	req: IncomingMessage,
): Promise<Record<string, unknown>> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) chunks.push(Buffer.from(chunk));
	const raw = Buffer.concat(chunks).toString("utf8");
	if (raw.length === 0) return {};
	const parsed: unknown = JSON.parse(raw);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("request body must be a JSON object");
	}
	return parsed as Record<string, unknown>;
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function send(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(body));
}
