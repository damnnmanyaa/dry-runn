import { readFile } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { PreviewOptions } from "../jobs/preview.js";
import { type InMemoryJobStore, JobNotFoundError } from "../jobs/store.js";
import type { SandboxProvider } from "../sandbox/provider.js";
import { type JobServices, startJob } from "./jobs.js";

export interface AppDependencies {
	store: InMemoryJobStore;
	provider: SandboxProvider;
	memoryLimitBytes?: number;
	preview?: PreviewOptions;
}

const STATIC_FILES: Record<string, { path: string; type: string }> = {
	"/": { path: "index.html", type: "text/html; charset=utf-8" },
	"/tokens.css": { path: "tokens.css", type: "text/css; charset=utf-8" },
	"/style.css": { path: "style.css", type: "text/css; charset=utf-8" },
	"/app.js": { path: "app.js", type: "text/javascript; charset=utf-8" },
};
const WEB_DIR = new URL("../../web/", import.meta.url);

export function createApp(deps: AppDependencies): Server {
	const services: JobServices = {
		store: deps.store,
		provider: deps.provider,
		memoryLimitBytes: deps.memoryLimitBytes,
		preview: deps.preview,
	};
	return createServer(async (req, res) => {
		const url = new URL(req.url ?? "/", "http://localhost");
		const segments = url.pathname.split("/").filter(Boolean);
		try {
			if (req.method === "GET" && url.pathname in STATIC_FILES) {
				const file = STATIC_FILES[url.pathname];
				if (!file) return send(res, 404, { error: "not found" });
				const body = await readFile(new URL(file.path, WEB_DIR));
				res.writeHead(200, { "content-type": file.type });
				return res.end(body);
			}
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
